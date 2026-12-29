import test from 'node:test'
import { existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import * as recovery from '../recovery/index.mjs'

const { createRecovery } = recovery

function tab() {
  const values = new Map()
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
    read: () => JSON.parse(values.values().next().value ?? 'null'),
    get size() { return values.size }
  }
}

function welcome(token) {
  return { v: 1, type: 'welcome', token, seat: 1, room: {
    code: 'K7M4PX', seats: [{ connected: true }, { connected: true }], phase: 'live'
  } }
}

function client(t, storage = tab()) {
  const sent = [], statuses = []
  const connect = t.mock.fn()
  const recovery = createRecovery({
    send: msg => sent.push(msg), connect, storage, onStatus: status => statuses.push(status)
  })
  t.after(recovery.dispose)
  recovery.onOpen()
  return { ...recovery, connect, storage, sent, statuses }
}

test('retries share one 45 s deadline across failed dials, duplicate closes and reload', t => {
  const clock = t.mock.timers
  clock.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
  const a = client(t)
  a.receive(welcome('private'))
  a.connect.mock.mockImplementationOnce(() => { throw new Error('offline') })
  a.onClose()
  a.onClose()
  clock.tick(250)
  assert.equal(a.connect.mock.callCount(), 1)
  clock.tick(500)
  assert.equal(a.connect.mock.callCount(), 2)
  a.onClose()
  a.dispose()
  const b = client(t, a.storage)
  assert.deepEqual(b.sent, [{ v: 1, type: 'resume', token: 'private' }])
  b.onClose()
  clock.tick(44_249)
  assert.equal(b.storage.size, 1)
  clock.tick(1)
  assert.deepEqual(b.statuses.at(-1), { type: 'expired', seat: 1 })
  assert.equal(b.storage.size, 0)
  b.onOpen()
  clock.tick(45_000)
  assert.equal(b.sent.length, 1)
  assert.equal(a.connect.mock.callCount(), 2)
})

test('resume races retry on the open socket, stale credentials are forgotten', t => {
  const clock = t.mock.timers
  clock.enable({ apis: ['Date', 'setTimeout'] })
  const a = client(t)
  a.receive(welcome('previous'))
  a.receive(welcome('rotated'))
  a.onClose()
  clock.tick(250)
  a.onOpen()
  a.onOpen()
  assert.equal(a.sent.length, 1)
  a.receive({ v: 1, type: 'error', code: 'ALREADY_CONNECTED' })
  clock.tick(500)
  assert.deepEqual(a.sent, Array(2).fill({ v: 1, type: 'resume', token: 'rotated' }))
  a.receive({ v: 1, type: 'error', code: 'INVALID_TOKEN', message: 'expired' })
  a.onClose()
  clock.tick(60_000)
  assert.equal(a.connect.mock.callCount(), 1)
  assert.deepEqual(a.statuses.at(-1), { type: 'rejected', seat: 1 })
  assert.equal(a.storage.size, 0)
  assert.doesNotMatch(JSON.stringify(a.statuses), /previous|rotated|token/)
})

test('a lost swap welcome retries the original credential and saves the new seat before receipt', t => {
  const clock = t.mock.timers
  clock.enable({ apis: ['Date', 'setTimeout'] })
  const storage = tab()
  const order = []
  const a = createRecovery({
    storage, connect() {},
    send(msg) {
      if (msg.type === 'resume') assert.equal(msg.token, 'first')
      if (msg.type === 'resumed') {
        assert.deepEqual(msg, { v: 1, type: 'resumed', resumeId: 'Opaque/Case-Sensitive' })
        assert.deepEqual(storage.read(), { token: 'second', seat: 0, until: 45_000 })
      }
      order.push(msg.type)
    },
    onStatus(status) { order.push(status.type) }
  })
  t.after(a.dispose)
  a.onOpen()
  a.receive(welcome('first'))
  a.onClose()
  a.onOpen()
  a.onClose() // Server accepted the resume but its welcome never arrived.
  a.receive({ ...welcome('late'), resumeId: 'retired' })
  assert.equal(storage.read().token, 'first')
  a.onOpen()
  a.receive({ v: 1, type: 'error', code: 'ALREADY_CONNECTED' })
  clock.tick(1000)
  assert.equal(order.filter(type => type === 'resume').length, 3)
  assert.ok(!order.includes('resumed'))
  const fresh = { ...welcome('second'), seat: 0, resumeId: 'Opaque/Case-Sensitive' }
  a.receive(fresh)
  assert.deepEqual(order.slice(-2), ['resumed', 'connected'])
  a.receive(fresh)
  assert.equal(order.filter(type => type === 'resumed').length, 1)
  assert.equal(storage.read().until, 45_000)
  a.receive({ v: 1, type: 'resumed', resumeId: fresh.resumeId })
  clock.tick(45_000)
  assert.equal(order.filter(type => type === 'resumed').length, 1)
  assert.deepEqual(storage.read(), { token: 'second', seat: 0, until: null })
})

test('lost swap welcome and lost first echo still allow a new drop 750 ms past grace', t => {
  const clock = t.mock.timers
  clock.enable({ apis: ['Date', 'setTimeout'] })
  const a = client(t)
  a.receive(welcome('joined'))
  a.onClose() // Swap welcome was lost.
  clock.tick(250)
  a.onOpen()
  a.receive({ ...welcome('rotated'), seat: 0, resumeId: 'swap' })
  const receipt = { v: 1, type: 'resumed', resumeId: 'swap' }
  assert.deepEqual(a.sent, [{ v: 1, type: 'resume', token: 'joined' }, receipt])
  // Host accepted the receipt, but only the duplicate's echo arrives.
  clock.tick(499)
  assert.equal(a.sent.length, 2)
  clock.tick(1)
  assert.deepEqual(a.sent[2], receipt)
  assert.equal(a.storage.read().until, 45_000)
  a.receive(receipt)
  clock.tick(45_000)
  assert.equal(a.sent.length, 3)
  assert.equal(a.storage.read().until, null)
  a.onClose()
  assert.deepEqual(a.storage.read(), { token: 'rotated', seat: 0, until: 90_750 })
  a.onOpen()
  assert.deepEqual(a.sent[3], { v: 1, type: 'resume', token: 'rotated' })
})

test('two retries without delivery never renew the original grace or poll indefinitely', t => {
  const clock = t.mock.timers
  clock.enable({ apis: ['Date', 'setTimeout'] })
  const a = client(t)
  a.receive(welcome('joined'))
  a.onClose()
  a.onOpen()
  a.receive({ ...welcome('rotated'), resumeId: 'lost' })
  clock.tick(500)
  clock.tick(999)
  assert.equal(a.sent.length, 3)
  clock.tick(1)
  assert.deepEqual(a.sent.slice(1), Array(3).fill({ v: 1, type: 'resumed', resumeId: 'lost' }))
  clock.tick(43_499)
  assert.equal(a.sent.length, 4)
  assert.equal(a.storage.read().until, 45_000)
  a.onClose()
  clock.tick(1)
  assert.equal(a.storage.size, 0)
  assert.equal(a.statuses.at(-1).type, 'expired')
})

test('a replaced transport cannot retry the previous socket’s receipt', t => {
  const clock = t.mock.timers
  clock.enable({ apis: ['Date', 'setTimeout'] })
  const a = client(t)
  a.receive(welcome('joined'))
  a.receive({ ...welcome('rotated'), resumeId: 'old' })
  clock.tick(500)
  a.onClose()
  a.onOpen()
  clock.tick(2000)
  assert.deepEqual(a.sent.slice(2), [{ v: 1, type: 'resume', token: 'rotated' }])
})

test('connected swaps and rematches acknowledge each new ID without starting a countdown', t => {
  const clock = t.mock.timers
  clock.enable({ apis: ['Date', 'setTimeout'] })
  const a = client(t)
  a.receive(welcome('joined'))
  a.receive({ ...welcome('provisional'), seat: 0, resumeId: 'swap' })
  assert.deepEqual(a.storage.read(), { token: 'provisional', seat: 0, until: null })
  assert.deepEqual(a.statuses.at(-1), { type: 'connected', seat: 0 })
  clock.tick(250)
  a.receive({ ...welcome('provisional'), seat: 0, resumeId: 'rematch' })
  clock.tick(500)
  assert.deepEqual(a.sent, [
    { v: 1, type: 'resumed', resumeId: 'swap' },
    { v: 1, type: 'resumed', resumeId: 'rematch' },
    { v: 1, type: 'resumed', resumeId: 'rematch' }
  ])
  clock.tick(59_250)
  assert.equal(a.storage.read().until, null)
  a.onClose()
  assert.equal(a.storage.read().until, 105_000)
})

test('reload before close retains the original deadline and only the latest credential', t => {
  const clock = t.mock.timers
  clock.enable({ apis: ['Date', 'setTimeout'] })
  const a = client(t)
  a.receive(welcome('first'))
  a.onClose()
  clock.tick(40_000)
  a.onOpen()
  a.receive({ ...welcome('second'), resumeId: 'opaque' })
  // Receipt queued locally but lost on the wire. Reload without a close event.
  a.dispose()
  clock.tick(2000)
  const b = client(t, a.storage)
  a.receive({ ...welcome('stale'), resumeId: 'late' })
  assert.deepEqual(b.sent, [{ v: 1, type: 'resume', token: 'second' }])
  assert.deepEqual(b.storage.read(), { token: 'second', seat: 1, until: 45_000 })
  b.receive({ ...welcome('third'), resumeId: 'another' })
  assert.deepEqual(b.sent[1], { v: 1, type: 'resumed', resumeId: 'another' })
  b.receive({ ...welcome('third'), seat: 0, resumeId: 'swap' })
  a.receive({ v: 1, type: 'resumed', resumeId: 'swap' })
  b.receive({ v: 1, type: 'resumed', resumeId: 'another' })
  assert.deepEqual(b.storage.read(), { token: 'third', seat: 0, until: 45_000 })
  b.onClose()
  b.receive({ v: 1, type: 'resumed', resumeId: 'swap' })
  clock.tick(2999)
  b.onOpen()
  assert.deepEqual(b.sent.slice(3), [{ v: 1, type: 'resume', token: 'third' }])
  clock.tick(1)
  assert.equal(b.storage.size, 0)
  assert.deepEqual(b.statuses.at(-1), { type: 'expired', seat: 0 })
  assert.doesNotMatch(JSON.stringify([...a.statuses, ...b.statuses]), /opaque|another|resumeId|token/)
})

test('a missing final echo never expires an open seat or blocks opponent updates', t => {
  const clock = t.mock.timers
  clock.enable({ apis: ['Date', 'setTimeout'] })
  const a = client(t)
  a.receive(welcome('old'))
  a.onClose()
  a.onOpen()
  a.receive({ ...welcome('new'), resumeId: 'lost' })
  a.receive({ v: 1, type: 'error', code: 'STALE_SEQ' })
  clock.tick(60_000)
  assert.deepEqual(a.statuses.at(-1), { type: 'connected', seat: 1 })
  assert.deepEqual(a.storage.read(), { token: 'new', seat: 1, until: 45_000 })
  a.receive({ v: 1, type: 'disconnect', seat: 0, until: 105_000 })
  assert.equal(a.statuses.at(-1).type, 'opponent-disconnected')
  a.receive({ v: 1, type: 'resumed', resumeId: 'lost' })
  a.onClose()
  assert.deepEqual(a.storage.read(), { token: 'new', seat: 1, until: 105_000 })
})

test('plain welcome completes legacy recovery without a receipt', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const a = client(t)
  a.receive(welcome('first'))
  a.onClose()
  a.onOpen()
  a.receive(welcome('legacy'))
  t.mock.timers.tick(5000)
  assert.deepEqual(a.sent, [{ v: 1, type: 'resume', token: 'first' }])
  assert.deepEqual(a.storage.read(), { token: 'legacy', seat: 1, until: null })
})

for (const failure of ['throws', 'returns false']) {
  test('receipt send ' + failure + ' keeps the rotated token and original expiry', t => {
    const clock = t.mock.timers
    clock.enable({ apis: ['Date', 'setTimeout'] })
    const storage = tab()
    const statuses = []
    const a = createRecovery({
      storage, connect() {}, onStatus: s => statuses.push(s),
      send(msg) {
        if (msg.type !== 'resumed') return
        if (failure === 'throws') throw new Error('socket closed')
        return false
      }
    })
    t.after(a.dispose)
    a.receive(welcome('first'))
    a.onClose()
    clock.tick(43_000)
    a.onOpen()
    assert.equal(a.receive({ ...welcome('second'), resumeId: 'receipt' }), false)
    assert.deepEqual(statuses.at(-1), { type: 'reconnecting', seat: 1, until: 45_000 })
    a.onClose()
    a.dispose()
    const b = client(t, storage)
    assert.deepEqual(b.sent, [{ v: 1, type: 'resume', token: 'second' }])
    b.receive({ v: 1, type: 'error', code: 'ALREADY_CONNECTED' })
    clock.tick(2000)
    assert.equal(b.statuses.at(-1).type, 'expired')
    assert.equal(storage.size, 0)
  })
}

test('confirmed leave, server closure and disposal cancel recovery', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const a = client(t)
  a.receive(welcome('quit'))
  a.leave()
  a.leave()
  a.receive(welcome('delayed'))
  a.onClose()
  assert.deepEqual(a.sent, [{ v: 1, type: 'leave' }])
  assert.equal(a.storage.size, 0)
  const b = client(t)
  b.receive(welcome('closed'))
  b.receive({ v: 1, type: 'closed', reason: 'expired' })
  b.onClose()
  assert.equal(b.storage.size, 0)
  const c = client(t)
  c.receive(welcome('reload'))
  c.onClose()
  c.dispose()
  c.onOpen()
  t.mock.timers.tick(60_000)
  assert.equal(c.storage.size, 1)
  assert.deepEqual(c.sent, [])
  for (const peer of [a, b, c]) assert.equal(peer.connect.mock.callCount(), 0)
})

test('opponent countdown uses server time, cancels on return and never claims a win', t => {
  const clock = t.mock.timers
  clock.enable({ apis: ['Date', 'setTimeout'], now: 1234 })
  const a = client(t)
  a.receive(welcome('private'))
  a.receive({ v: 1, type: 'snapshot', serverTime: 90_000 })
  const lost = { v: 1, type: 'disconnect', seat: 0, until: 135_000 }
  a.receive(lost)
  a.receive(lost)
  clock.tick(44_999)
  a.receive({ v: 1, type: 'lobby', room: welcome('unused').room })
  clock.tick(1)
  a.receive({ ...lost, until: 180_000 })
  clock.tick(45_000)
  assert.deepEqual(a.statuses.map(s => s.type), [
    'connected', 'opponent-disconnected', 'opponent-reconnected',
    'opponent-disconnected', 'opponent-timeout'
  ])
  assert.deepEqual(a.sent, [])
})

test('storage failures do not prevent in-memory recovery', t => {
  const fail = () => { throw new Error('disabled') }
  const a = client(t, { getItem: fail, setItem: fail, removeItem: fail })
  a.receive(welcome('memory'))
  a.onClose()
  a.onOpen()
  assert.deepEqual(a.sent, [{ v: 1, type: 'resume', token: 'memory' }])
  a.receive(welcome('fresh'))
  a.leave()
})

// Exercise the wire path with the integration dependencies and a deterministic
// match. Control full time explicitly so the test doesn't need a 12-minute game.
test('live WebSockets recover a seat, reject pre-rematch tokens and expire absent owners', { timeout: 65_000 }, async t => {
  const missing = ['rooms', 'host', 'runtime', 'contracts', 'roster', 'sync', 'movement'].filter(
    name => !existsSync(new URL('../' + name + '/index.mjs', import.meta.url))
  )
  if (missing.length) {
    const reason = 'Integration checkout required for ' + missing.join(', ')
    if (process.env.C02_REALTIME === '1') assert.fail(reason)
    return t.skip(reason)
  }
  const { once } = await import('node:events')
  const { WebSocketServer, WebSocket } = await import('ws')
  const { createDirectory } = await import('../rooms/index.mjs')
  const { createHost } = await import('../host/index.mjs')
  const { createLoop } = await import('../runtime/index.mjs')
  const { clubs, rosterVersion } = await import('../roster/index.mjs')
  const { samples } = await import('../contracts/samples.mjs')
  const codec = await import('../sync/index.mjs')

  let directory, finish = false, aiTick, humanTick
  const simulation = {
    create(options) {
      return { ...samples().live, ...options, tick: 0, clock: 0 }
    },
    step(state, inputs, connected) {
      state.tick++
      state.clock = state.tick / 60
      if (!connected[1]) aiTick = state.tick
      else if (aiTick && inputs[1]) humanTick = state.tick
      if (finish) state.phase = 'fulltime'
    },
    message() {}
  }
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/ws' })
  await once(wss, 'listening')
  const host = createHost({
    wss, simulation, clubs, rosterVersion, codec, recovery, createLoop,
    createDirectory(options) {
      directory = createDirectory(options)
      return directory
    },
    options: { testMode: process.env.C02_REALTIME !== '1' }
  })
  const peers = []
  t.after(() => {
    for (const peer of peers) peer.stop()
    host.close()
    wss.close()
  })

  async function dial(interrupt = [], storage = tab()) {
    const queue = []
    let socket, waiting, sync, seat, lostReceipt
    function send(msg) {
      if (msg.type === 'resumed' && msg.resumeId === lostReceipt) return true
      if (msg.type === 'resumed' && ['failed', 'queued'].includes(interrupt[0])) {
        // A successful local enqueue does not guarantee delivery.
        if (interrupt.shift() === 'failed') return false
        lostReceipt = msg.resumeId
        return true
      }
      socket.send(JSON.stringify({ v: 1, ...msg }))
    }
    const statuses = []
    const control = createRecovery({ send, connect, storage, onStatus: s => statuses.push(s) })
    function connect() {
      const ws = socket = new WebSocket('ws://127.0.0.1:' + wss.address().port + '/ws')
      ws.on('open', () => { if (ws === socket) control.onOpen() })
      ws.on('close', () => { if (ws === socket) control.onClose() })
      ws.on('message', data => {
        if (ws !== socket || ws.readyState !== WebSocket.OPEN) return
        const msg = JSON.parse(data)
        if (msg.type === 'welcome' && msg.resumeId && ['welcome', 'hold'].includes(interrupt[0])) {
          if (interrupt.shift() === 'welcome') ws.terminate()
          return
        }
        if (msg.type === 'resumed' && interrupt[0] === 'echo') {
          interrupt.shift()
          return
        }
        if (control.receive(msg) === false) return ws.terminate()
        // Keep the seat's sync history across sockets. Welcome resets prediction
        // on recovery and load retires the previous match on rematch.
        if (msg.type === 'welcome' && msg.seat !== seat) {
          sync?.dispose()
          seat = msg.seat
          sync = codec.createSync({ send, seat })
        }
        sync?.receive(msg)
        if (waiting?.matches(msg)) waiting.resolve(msg)
        else if (msg.type !== 'delta') queue.push(msg)
      })
    }
    function next(type, filter = () => true) {
      const matches = msg => (msg.type === type ||
        (type === 'ack' && (msg.type === 'snapshot' || msg.type === 'delta'))) && filter(msg)
      const index = queue.findIndex(matches)
      if (index >= 0) return queue.splice(index, 1)[0]
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Missing ' + type)), 6000)
        waiting = { matches, resolve(msg) {
          waiting = null
          clearTimeout(timer)
          resolve(msg)
        } }
      })
    }
    const peer = {
      send, next, statuses, storage,
      input(command) { return sync.input(command) },
      drop() { queue.length = 0; socket.terminate() },
      stop() { control.dispose(); sync?.dispose(); socket.terminate() },
      sample() { return sync.sample(performance.now()) }
    }
    peers.push(peer)
    connect()
    await once(socket, 'open')
    return peer
  }

  async function confirmed(peer) {
    const msg = await peer.next('welcome')
    assert.ok(msg.resumeId)
    await peer.next('resumed', echo => echo.resumeId === msg.resumeId)
    assert.equal(peer.storage.read().until, null)
    return msg
  }

  const home = await dial()
  home.send({ type: 'create', nickname: 'Ada' })
  const { room: { code } } = await home.next('welcome')
  const interrupt = ['hold', 'queued']
  let away = await dial(interrupt)
  away.send({ type: 'join', nickname: 'Paz', code })
  const joined = await away.next('welcome')
  const stale = await dial()

  // Lose Paz's swap welcome. Even the original credential cannot evict
  // the active socket. After disconnect it must recover Paz in seat 0.
  for (const peer of [home, away]) peer.send({ type: 'swap' })
  assert.equal((await confirmed(home)).seat, 1)
  stale.send({ type: 'resume', token: joined.token })
  assert.equal((await stale.next('error')).code, 'ALREADY_CONNECTED')
  away.drop()
  assert.equal((await home.next('disconnect')).seat, 0)
  const swapped = await away.next('welcome')
  assert.equal(swapped.seat, 0)
  assert.equal(swapped.room.seats[0].nickname, 'Paz')
  assert.equal(away.storage.read().seat, 0)
  assert.ok(away.storage.read().until)
  stale.send({ type: 'resume', token: joined.token })
  assert.equal((await stale.next('error')).code, 'ALREADY_CONNECTED')
  // The resume receipt never reached the host. A second swap must issue
  // another receipt for the same key pair, now bound to the new seat.
  for (const peer of [home, away]) peer.send({ type: 'swap' })
  assert.equal((await confirmed(home)).seat, 0)
  const back = await confirmed(away)
  assert.equal(back.seat, 1)
  assert.ok(back.token === swapped.token && back.resumeId !== swapped.resumeId)
  stale.send({ type: 'resume', token: joined.token })
  assert.equal((await stale.next('error')).code, 'INVALID_TOKEN')

  home.send({ type: 'ready', ready: true })
  away.send({ type: 'ready', ready: true })
  async function start(previousId) {
    const isNew = msg => msg.matchId !== previousId
    const load = await away.next('load', isNew)
    assert.equal((await home.next('load', isNew)).matchId, load.matchId)
    for (const peer of [home, away]) peer.send({ type: 'loaded', matchId: load.matchId })
    return away.next('snapshot', msg => msg.state.phase === 'live' && msg.state.matchId === load.matchId)
  }

  const first = await start()
  // The host accepts the third attempt. Lose only its first echo.
  interrupt.push('welcome', 'failed', 'echo')
  away.drop()
  const notice = await home.next('disconnect')
  assert.equal(notice.seat, 1)
  assert.equal(directory.get(code).seats[1].connected, false)
  assert.throws(() => directory.join(code, 'Third'), { code: 'ROOM_FULL' })
  const returned = await confirmed(away)
  assert.deepEqual(interrupt, [])
  // Both failed attempts belong to the same original grace period.
  assert.equal((await home.next('disconnect')).until, notice.until)
  assert.equal((await home.next('disconnect')).until, notice.until)
  assert.equal(returned.seat, 1)
  assert.ok(returned.token !== joined.token)
  const restored = await away.next('snapshot')
  assert.equal(restored.state.matchId, first.state.matchId)
  assert.ok(aiTick > first.state.tick && restored.state.tick >= aiTick)
  assert.equal(away.sample().matchId, first.state.matchId)
  assert.equal(away.sample().players.length, 22)
  const command = { ...samples().command, matchId: restored.state.matchId, tick: restored.state.tick + 1 }
  assert.equal(away.input(command), true)
  await away.next('ack', m => m.ack === command.seq)
  assert.ok(humanTick > aiTick)
  assert.ok(home.statuses.some(s => s.type === 'opponent-reconnected'))

  finish = true
  await away.next('snapshot', m => m.state.phase === 'fulltime')
  finish = false
  interrupt.push('welcome')
  for (const peer of [home, away]) peer.send({ type: 'rematch' })
  const homeRematch = await confirmed(home)
  assert.equal((await home.next('disconnect')).seat, 1)
  const rematch = await confirmed(away)
  assert.equal(rematch.seat, 1)
  assert.equal(rematch.room.seats[1].nickname, 'Paz')
  assert.equal(rematch.room.matchId, homeRematch.room.matchId)
  assert.ok(rematch.token !== returned.token)
  assert.equal(rematch.room.code, code)
  const second = await start(first.state.matchId)
  assert.notEqual(second.state.matchId, first.state.matchId)
  assert.equal(away.sample().matchId, second.state.matchId)
  assert.equal(away.input(command), false)

  interrupt.push('queued')
  away.drop()
  const loss = await home.next('disconnect')
  assert.ok(loss.until > notice.until)
  assert.equal(directory.get(code).seats[1].connected, false)
  stale.send({ type: 'resume', token: returned.token })
  assert.equal((await stale.next('error')).code, 'INVALID_TOKEN')
  await away.next('welcome')
  const localDeadline = away.statuses.findLast(s => s.type === 'reconnecting').until
  assert.equal(away.storage.read().until, localDeadline)
  // Reload without an onClose callback after a locally successful receipt
  // was lost. Keep only the tab's storage across the two instances.
  away.stop()
  assert.equal((await home.next('disconnect')).until, loss.until)
  away = await dial([], away.storage)
  assert.equal(away.statuses[0].until, localDeadline)
  const finalSeat = await confirmed(away)
  assert.equal(finalSeat.seat, 1)
  assert.ok(finalSeat.token !== rematch.token)
  assert.equal((await away.next('snapshot')).state.matchId, second.state.matchId)
  assert.equal(away.sample().matchId, second.state.matchId)

  away.stop()
  const { until } = await home.next('disconnect')
  const deadline = directory.get(code).seats[1].reconnectUntil
  assert.ok(Math.abs(deadline - until) < 100)
  if (process.env.C02_REALTIME === '1') assert.ok(deadline - Date.now() > 44_000)
  await new Promise(resolve => setTimeout(resolve, Math.max(0, deadline - Date.now()) + 100))
  const late = await dial()
  late.send({ type: 'resume', token: finalSeat.token })
  assert.equal((await late.next('error')).code, 'INVALID_TOKEN')
  assert.equal(directory.get(code).seats[1], null)
  assert.ok(home.statuses.some(s => s.type === 'opponent-timeout'))
})
