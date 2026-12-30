import { randomBytes, randomUUID } from 'node:crypto'
import { createMatch } from './match.mjs'
import { check, elapsedMs, limiter, parse, Rejection, settingsPatch, tactics } from './protocol.mjs'

const defaults = { halfSeconds: 360, knockout: false, weather: 'dry', stadium: 'Harbour' }
const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const graceMs = 45_000
const heartbeatMs = 10_000
const receiptEchoIntervalMs = 250
const directoryErrors = new Set(['INVALID_CODE', 'ROOM_EXPIRED', 'ROOM_FULL', 'INVALID_NICKNAME',
  'INVALID_TOKEN', 'ALREADY_CONNECTED', 'RATE_LIMITED'])

function send(socket, packet) {
  if (socket?.readyState !== 1) return
  if (socket.bufferedAmount > 2 ** 20) return socket.terminate()
  socket.send(typeof packet === 'string' ? packet : JSON.stringify(packet))
}

// Control frames keep checking the transport even when the match clock stops.
// Each socket owns one timer and at most one unanswered ping.
function heartbeat(socket) {
  let pending, timer, expiry

  function schedule() {
    clearTimeout(timer)
    clearImmediate(expiry)
    timer = setTimeout(() => {
      if (!pending) return ping()
      // A stalled event loop can wake with both the deadline and a pong
      // ready. Give the poll phase a chance to deliver queued I/O first.
      expiry = setImmediate(() => {
        if (pending) socket.terminate()
        else ping()
      })
    }, heartbeatMs)
    timer.unref()
  }

  function ping() {
    if (socket.readyState !== 1) return
    const challenge = randomBytes(8)
    pending = challenge
    schedule() // Bound a blocked write, too.
    socket.ping(challenge, error => {
      if (pending !== challenge) return
      if (error) return socket.terminate()
      schedule() // Allow the full reply interval from the actual write.
    })
  }

  function pong(data) {
    if (pending?.equals(data)) pending = null
  }

  socket.on('pong', pong)
  schedule()
  return () => {
    pending = null
    clearTimeout(timer)
    clearImmediate(expiry)
    socket.off('pong', pong)
  }
}

function publicRoom(room) {
  const { code, hostSeat, paired, phase, settings, config } = room
  const seats = room.seats.map(p => p && ({
    nickname: p.nickname, connected: Boolean(p.socket), clubId: p.clubId,
    ready: p.ready, loaded: p.loaded, swap: p.swap, rematch: p.rematch, tacticsSeq: p.tacticsSeq,
    ...(p.lineup && { lineup: p.lineup })
  }))
  return { code, hostSeat, paired, phase, settings, seats, ...(config && { matchId: config.matchId }) }
}

function broadcast(room, message) {
  for (const p of room.seats) send(p?.socket, message)
}

/**
 * @param {0|1} seat Disconnected seat in playing order.
 * @param {number} until Original reconnect deadline in server epoch milliseconds.
 */
function disconnectMessage(seat, until) {
  // A restored peer may see only the last few milliseconds of grace.
  return { v: 1, type: 'disconnect', seat, until, serverTime: Date.now() }
}

function lobby(room) {
  broadcast(room, { v: 1, type: 'lobby', room: publicRoom(room) })
}

function both(room) {
  return room.seats.every(p => p?.socket)
}

function resetVotes(room) {
  for (const p of room.seats) {
    if (p) p.ready = p.loaded = p.swap = p.rematch = p.pause = false
  }
}

/**
 * Attach one authoritative host to an already mounted /ws server.
 * A04 owns reservations. The room's seats are in playing order and may swap
 * independently of directory slots. No directory credential goes on the wire.
 * @param {object} deps
 * @param {import('ws').WebSocketServer} deps.wss
 * @param {{create:Function,step:Function,message:Function,lobbyMessage?:Function}} deps.simulation
 * @param {Array<{id:string,players:object[]}>} deps.clubs
 * @param {string} deps.rosterVersion
 * @param {Function} deps.createLoop
 * @param {Function} deps.createDirectory
 * @param {{encodeSnapshot:Function}} deps.codec
 * @param {object} [deps.recovery]
 * @param {{testMode?:boolean,onStepMs?:(durationMs:number)=>void,monotonicNow?:()=>number}} [deps.options]
 * @returns {{close:()=>void,rooms:Map}} Server-local rooms, never exposed as a listing.
 */
export function createHost({ wss, simulation, clubs, rosterVersion, createLoop, createDirectory,
  codec, options = {} }) {
  const { monotonicNow = elapsedMs } = options
  const directory = createDirectory({ now: () => Date.now(), ttlMs: 900_000, graceMs })
  const rooms = new Map()
  const tokens = new Map()
  const clients = new Map()
  const sources = new Map()

  function qa(room) {
    return options.testMode === true && room.seats.every(p => !p || p.local)
  }

  function retirePrevious(p) {
    if (!p.pendingResume) return
    tokens.delete(p.pendingResume.token)
    p.pendingResume = null
  }

  function welcome(p, retryToken) {
    p.lastReceipt = null
    // Both keys follow the owner object across seat changes. A retry proves
    // which key reached the client, so keep only that one as predecessor.
    if (retryToken || !p.pendingResume) {
      const previous = retryToken ?? p.token
      retirePrevious(p)
      tokens.delete(p.token)
      if (previous) {
        p.pendingResume = { token: previous, until: p.until }
        tokens.set(previous, p)
      }
      p.token = randomBytes(32).toString('base64url')
      tokens.set(p.token, p)
    }
    // Overlapping live rotations reuse the pending key pair and deadline.
    // Only the receipt for the latest seat assignment can finalize it.
    if (p.pendingResume) p.pendingResume.id = randomUUID()
    p.until = null
    send(p.socket, { v: 1, type: 'welcome', token: p.token,
      ...(p.pendingResume && { resumeId: p.pendingResume.id }),
      seat: p.room.seats.indexOf(p), room: publicRoom(p.room) })
  }

  function reserve(client, msg) {
    if (msg.type === 'resume') {
      const p = tokens.get(msg.token)
      // The directory can expire an idle room before the next host sweep.
      const now = Date.now()
      const deadline = p?.pendingResume?.until
      check(p && (msg.token === p.token || deadline == null || now < deadline) &&
        (p.socket ? directory.get(p.room.code) : now < p.until),
        'INVALID_TOKEN', 'Request a fresh invite.')
      check(!p.socket, 'ALREADY_CONNECTED', 'This seat is already connected.')
      check(client.local || p.room.settings.halfSeconds >= 60, 'LOCAL_ONLY', 'Use the loopback server.')
      p.credential = directory.resume(p.credential).token
      p.local = client.local
      p.socket = client.socket
      client.player = p
      welcome(p, msg.token)
      const room = p.room
      if (room.match) room.match.restore(room.seats.indexOf(p))
      if (room.phase === 'loading') send(p.socket, loadMessage(room))
      for (const [seat, other] of room.seats.entries()) {
        if (other?.until) send(p.socket, disconnectMessage(seat, other.until))
      }
      lobby(room)
      return
    }

    const creating = msg.type === 'create'
    check(creating || msg.type === 'join', 'NOT_SEATED', 'Create, join or resume a room.')
    const result = creating ? directory.create(msg.nickname) : directory.join(msg.code, msg.nickname)
    const { code } = result.room
    if (creating) {
      if (rooms.has(code)) dispose(rooms.get(code), 'expired')
      rooms.set(code, { code, hostSeat: result.seat, phase: 'lobby', settings: { ...defaults }, seats: [null, null],
        config: null, match: null, paired: false })
    }
    const room = rooms.get(code)
    const p = {
      room, credential: result.token, socket: client.socket, local: client.local,
      nickname: result.room.seats[result.seat].nickname, clubId: clubs[result.seat].id, until: null, tacticsSeq: -1
    }
    client.player = p
    room.seats[result.seat] = p
    if (!creating) room.paired = true
    if (!qa(room) && room.settings.halfSeconds < 60) room.settings.halfSeconds = defaults.halfSeconds
    resetVotes(room)
    welcome(p)
    // A first guest missed the original broadcast if the creator dropped while waiting.
    const until = room.seats[room.hostSeat]?.until
    if (until != null) send(p.socket, disconnectMessage(room.hostSeat, until))
    lobby(room)
  }

  function loadMessage(room) {
    const { matchId, seed } = room.config
    return { v: 1, type: 'load', matchId, seed, rosterVersion, room: publicRoom(room) }
  }

  function load(room, rematch) {
    room.match?.stop()
    room.match = null
    room.phase = 'loading'
    room.deadline = Date.now() + 30_000
    room.config = { matchId: randomUUID(), seed: randomBytes(4).readUInt32BE(),
      settings: { ...room.settings }, clubs: room.seats.map(p => p.clubId) }
    for (const p of room.seats) {
      p.tacticsSeq = -1
      p.ready = true
      p.loaded = p.rematch = p.swap = p.pause = false
    }
    if (rematch) room.seats.forEach(p => welcome(p))
    broadcast(room, loadMessage(room))
  }

  function start(room) {
    try {
      room.match = createMatch({
        config: { ...room.config, room: publicRoom(room) },
        seats: room.seats, simulation, createLoop, codec, send, monotonicNow,
        onStepMs: qa(room) ? options.onStepMs : undefined,
        changed(phase) {
          room.phase = phase
          lobby(room)
        },
        failed() { dispose(room, 'simulation failed') }
      })
      room.phase = room.match.state.phase
      lobby(room)
      room.match.start()
    } catch {
      dispose(room, 'simulation failed')
    }
  }

  function reset(room) {
    room.match?.stop()
    room.match = room.config = null
    for (const p of room.seats) if (p) p.tacticsSeq = -1
    room.phase = 'lobby'
    resetVotes(room)
    lobby(room)
  }

  function configure(room, p, msg) {
    check(room.phase === 'lobby', 'LOCKED', 'Match settings are locked.')
    switch (msg.type) {
      case 'settings': {
        check(room.seats[room.hostSeat] === p, 'FORBIDDEN', 'Only the creator can change settings.')
        const patch = settingsPatch(msg.settings, qa(room))
        if (Object.keys(patch).some(k => room.settings[k] !== patch[k])) resetVotes(room)
        Object.assign(room.settings, patch)
        break
      }
      case 'choose':
        check(clubs.some(c => c.id === msg.clubId), 'INVALID_CLUB', 'Choose a listed club.')
        if (p.clubId !== msg.clubId) {
          resetVotes(room)
          p.lineup = null
        }
        p.clubId = msg.clubId
        break
      case 'swap':
        check(both(room))
        p.swap = !p.swap
        if (room.seats.every(player => player.swap)) {
          room.seats.reverse()
          room.hostSeat = 1 - room.hostSeat
          resetVotes(room)
          room.seats.forEach(p => welcome(p))
        }
        break
      case 'ready':
        check(typeof msg.ready === 'boolean' && both(room), 'NOT_READY', 'Wait for both seats.')
        check(room.seats[0].clubId !== room.seats[1].clubId, 'SAME_CLUB', 'Choose different clubs.')
        p.ready = msg.ready
        if (room.seats.every(player => player.ready)) return load(room, false)
        break
    }
    lobby(room)
  }

  function route(client, msg) {
    if (msg.type === 'ping') {
      check(Number.isFinite(msg.time))
      return send(client.socket, { v: 1, type: 'pong', time: msg.time })
    }
    const p = client.player
    if (!p) {
      let source = sources.get(client.address)
      if (!source) {
        source = { limit: limiter(5, 12, monotonicNow) }
        sources.set(client.address, source)
      }
      source.used = monotonicNow()
      source.limit()
      return reserve(client, msg)
    }
    const { room } = p
    const seat = room.seats.indexOf(p)
    const { match, phase } = room
    const active = match && phase !== 'fulltime' && phase !== 'forfeit'
    switch (msg.type) {
      case 'resumed': {
        check(typeof msg.resumeId === 'string' && msg.resumeId.length === 36)
        if (p.socket !== client.socket) return
        const now = monotonicNow()
        // A lost confirmation can be echoed again without repeating the handoff.
        if (p.pendingResume?.id === msg.resumeId) retirePrevious(p)
        else if (p.lastReceipt?.id !== msg.resumeId || now < p.lastReceipt.nextEcho) return
        p.lastReceipt = { id: msg.resumeId, nextEcho: now + receiptEchoIntervalMs }
        return send(client.socket, { v: 1, type: 'resumed', resumeId: msg.resumeId })
      }
      case 'settings': case 'choose': case 'swap': case 'ready':
        return configure(room, p, msg)
      case 'loaded':
        check(phase === 'loading' && msg.matchId === room.config.matchId, 'STALE_MATCH', 'Check the load ID.')
        p.loaded = true
        if (both(room) && room.seats.every(player => player.loaded)) return start(room)
        return lobby(room)
      case 'input':
        check(active, 'NOT_PLAYING', 'Wait for the match.')
        return match.input(seat, msg.command)
      case 'tactics': {
        check(active || phase === 'lobby', 'LOCKED', 'Wait for the lobby or match.')
        const club = clubs.find(c => c.id === p.clubId)
        const lineup = tactics(msg, room.config?.matchId ?? null, p.tacticsSeq, club, match?.state, seat)
        if (lineup) {
          // Give C17 a mutable public projection, never socket or token references.
          const view = structuredClone(publicRoom(room))
          const result = simulation.lobbyMessage?.(view, seat, msg)
          check(result?.ok !== false, 'INVALID_LINEUP', result?.reason || 'Check the starting lineup.')
          const updated = view.seats[seat]
          p.lineup = result?.ok ? updated.lineup : lineup
          p.tacticsSeq = result?.ok ? updated.tacticsSeq : msg.seq
          resetVotes(room)
          return lobby(room)
        }
        const result = match.message(seat, msg)
        check(result?.ok !== false, 'INVALID_TACTICS', result?.reason || 'Change unavailable.')
        p.tacticsSeq = msg.seq
        return
      }
      case 'skip':
        check(active, 'NOT_PLAYING', 'Wait for the match.')
        return match.message(seat, msg)
      case 'pause':
        check(active && both(room))
        p.pause = !p.pause
        if (phase === 'paused' || room.seats.every(player => player.pause)) {
          const paused = phase !== 'paused'
          match.pause(paused)
          room.phase = paused ? 'paused' : match.state.phase
          if (!paused) for (const player of room.seats) player.pause = false
        }
        return lobby(room)
      case 'rematch':
        check(phase === 'fulltime' && both(room))
        p.rematch = true
        if (room.seats.every(player => player.rematch)) return load(room, true)
        return lobby(room)
      case 'changeTeams':
        check(['fulltime', 'forfeit', 'loading'].includes(phase) || (room.paired && !room.seats[1 - seat]))
        if (!room.seats[1 - seat]) {
          // A04 permanently seals a paired invite. Return the survivor to a fresh lobby.
          dispose(room, null)
          return reserve(client, { type: 'create', nickname: p.nickname })
        }
        return reset(room)
      case 'forfeit':
        check(phase === 'forfeit' && !room.seats[1 - seat])
        return match.forfeit(seat)
      case 'leave':
        return release(p, true)
      default:
        throw new Rejection('ALREADY_SEATED', 'Leave your current room first.')
    }
  }

  function detach(p) {
    if (p.socket) clients.get(p.socket).player = null
    p.lastReceipt = null
    p.socket = null
  }

  function forget(p) {
    retirePrevious(p)
    tokens.delete(p.token)
    detach(p)
    try { directory.leave(p.credential) } catch (error) {
      if (error.code !== 'INVALID_TOKEN') throw error // already swept
    }
  }

  function dispose(room, reason) {
    room.match?.stop()
    rooms.delete(room.code)
    if (reason) broadcast(room, { v: 1, type: 'closed', reason })
    for (const p of room.seats) if (p) forget(p)
  }

  function release(p, intentional) {
    const { room } = p
    const seat = room.seats.indexOf(p)
    if (intentional) send(p.socket, { v: 1, type: 'closed', reason: 'left' })
    forget(p)
    room.seats[seat] = null
    if (!room.seats[1 - seat]) return dispose(room, 'empty')
    if (!room.match) return reset(room)
    if (room.phase === 'fulltime') return lobby(room)
    room.match.stop()
    room.phase = 'forfeit'
    if (intentional) return room.match.forfeit(1 - seat)
    lobby(room)
  }

  function disconnected(client) {
    const p = client.player
    if (!p || p.socket !== client.socket) return
    const room = p.room
    const seat = room.seats.indexOf(p)
    detach(p)
    // Live rotations start grace on loss. A retry keeps the original deadline.
    p.until = p.pendingResume?.until ?? Date.now() + graceMs
    try { directory.disconnect(p.credential) } catch (error) {
      if (error.code !== 'INVALID_TOKEN') throw error
      return release(p, false)
    }
    room.match?.clear(seat)
    if (room.phase === 'paused') {
      room.phase = room.match.state.phase
      room.match.pause(false)
    }
    for (const other of room.seats) if (other) other.pause = other.swap = other.rematch = false
    if (room.phase === 'lobby') resetVotes(room)
    if (room.phase === 'loading') p.loaded = false
    broadcast(room, disconnectMessage(seat, p.until))
    lobby(room)
  }

  // Keep the host deadline independently. A04 may already have expired a
  // credential during a lookup before this sweep.
  function sweep() {
    const now = Date.now()
    directory.sweep()
    for (const room of rooms.values()) {
      if (!directory.get(room.code)) {
        dispose(room, 'expired')
        continue
      }
      for (const p of room.seats) {
        if (p?.until && p.until <= now) release(p, false)
        else if (p?.pendingResume?.token && p.pendingResume.until != null && p.pendingResume.until <= now) {
          // A still-open socket may send a late receipt. Keep the ID and
          // original deadline, but never let the old token recover again.
          tokens.delete(p.pendingResume.token)
          p.pendingResume.token = null
        }
      }
      if (room.phase === 'loading' && room.deadline <= now) {
        broadcast(room, { v: 1, type: 'error', code: 'LOAD_TIMEOUT', message: 'Load timed out. Ready up again.' })
        reset(room)
      }
    }
    const elapsed = monotonicNow()
    for (const [address, entry] of sources) if (elapsed - entry.used > 10_000) sources.delete(address)
  }

  function connection(socket, request) {
    const address = request?.socket?.remoteAddress
    const client = { socket, address, local: loopback.has(address), player: null, stopHeartbeat: heartbeat(socket) }
    clients.set(socket, client)
    const limit = limiter(100, 120, monotonicNow)
    function message(data, binary) {
      if (socket.readyState !== 1) return
      try {
        limit()
        route(client, parse(data, binary))
      } catch (error) {
        if (error instanceof Rejection || directoryErrors.has(error?.code)) {
          send(socket, { v: 1, type: 'error', code: error.code, message: error.message })
        } else {
          send(socket, { v: 1, type: 'error', code: 'INVALID_MESSAGE', message: 'Check the v1 request.' })
        }
      }
    }
    function close() {
      client.stopHeartbeat()
      socket.off('message', message)
      disconnected(client)
      clients.delete(socket)
    }
    socket.on('message', message)
    socket.once('close', close)
    socket.on('error', () => socket.terminate())
  }

  const timer = setInterval(sweep, 250)
  timer.unref()
  wss.on('connection', connection)
  return {
    rooms,
    close() {
      wss.off('connection', connection)
      clearInterval(timer)
      for (const room of rooms.values()) dispose(room, 'shutdown')
      for (const client of clients.values()) {
        client.stopHeartbeat()
        client.socket.close()
      }
      sources.clear()
    }
  }
}
