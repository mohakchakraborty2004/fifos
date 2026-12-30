import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { WebSocket, WebSocketServer } from 'ws'
import { createInput } from '../input/index.mjs'
import { movePlayer } from '../movement/index.mjs'
import { createHost } from '../host/index.mjs'
import { createDirectory } from '../rooms/index.mjs'
import { createLoop } from '../runtime/index.mjs'
import { clubs, rosterVersion } from '../roster/index.mjs'
import { samples } from '../contracts/samples.mjs'
import { effectiveKeeper } from '../contracts/keeper.mjs'
import { createSync, encodeSnapshot } from '../sync/index.mjs'
import { createMatch } from '../match/index.mjs'
import { startShootout } from '../match/shootout.mjs'
import * as integrated from '../integration/simulation.mjs'
import { applyTactics } from '../lineup/index.mjs'

// In-process WebSocket boundary. Exercise A02 via advance() and A04 with real
// credentials and C01. Tests can substitute the full integrated simulation.
function setup(t, options = {}, wss = new EventEmitter()) {
  const loops = [], steps = [], messages = [], configs = []
  const simulation = {
    create(config) {
      configs.push(config)
      const { room, ...match } = config
      return { ...samples().live, ...match, tick: 0, clock: 0 }
    },
    step(state, inputs, connected, carry, authoritativeHeld = false) {
      state.tick++
      steps.push({ state, inputs, connected, carry, authoritativeHeld })
      for (const [seat, command] of inputs.entries()) {
        if (command) state.players[seat * 11].pos.x += command.move.x
      }
    },
    message(state, seat, msg) { messages.push({ state, seat, msg }) },
    lobbyMessage: /** @type {Function|undefined} */ (undefined)
  }
  const codec = { encodeSnapshot }
  const host = createHost({ wss, simulation, clubs, rosterVersion, codec, createDirectory, options,
    createLoop(config) {
      assert.equal(config.hz, 60)
      const loop = createLoop(config)
      return { ...loop, start() { loops.push(loop) } }
    }
  })
  t.after(() => host.close())

  function connect(address = '127.0.0.1') {
    const socket = new EventEmitter()
    const received = []
    socket.readyState = 1
    socket.send = frame => received.push(JSON.parse(frame))
    socket.ping = (data, done) => {
      done()
      socket.emit('pong', data)
    }
    socket.close = () => {
      socket.readyState = 3
      socket.emit('close')
    }
    socket.terminate = socket.close
    wss.emit('connection', socket, { socket: { remoteAddress: address } })
    return {
      socket, received, close: socket.close,
      last: type => received.findLast(m => m.type === type),
      post(type, data) {
        socket.emit('message', Buffer.from(JSON.stringify({ v: 1, type, ...data })), false)
        return received.at(-1)
      }
    }
  }

  function pair(address) {
    const a = connect(address), b = connect(address)
    a.post('create', { nickname: 'Ada' })
    const code = a.last('welcome').room.code
    b.post('join', { code: ' ' + code.toLowerCase() + ' ', nickname: 'Bea' })
    assert.equal(b.last('welcome').seat, 1)
    function load() {
      a.post('ready', { ready: true })
      b.post('ready', { ready: true })
      assert.deepEqual(a.last('load'), b.last('load'))
      const { matchId } = a.last('load')
      a.post('loaded', { matchId })
      b.post('loaded', { matchId })
      return matchId
    }
    return { a, b, code, load }
  }
  return { host, pair, connect, loops, steps, messages, configs, simulation }
}

/** @type {ReturnType<typeof setup>['simulation']['step']} */
const hostStep = integrated.step

function input(matchId, overrides = {}) {
  return { command: { ...samples().command, matchId, tick: 1, seq: 1, ...overrides } }
}

test('two active rooms advance independently, with seat-local input and 20 Hz deltas', t => {
  const { pair, loops, steps, host } = setup(t)
  const one = pair(), two = pair()
  one.a.post('settings', { settings: { weather: 'rain' } })
  const id = one.load(), other = two.load()
  assert.equal(host.rooms.size, 2)
  assert.notEqual(id, other)
  const before = one.a.last('snapshot').state
  assert.deepEqual(before, one.b.last('snapshot').state)
  assert.equal(before.settings.weather, 'rain')
  assert.equal(two.a.last('snapshot').state.settings.weather, 'dry')
  one.a.post('input', input(id))
  two.b.post('input', input(other, { move: { x: -1, z: 0 } }))
  loops[0].advance(1 / 60)
  loops[1].advance(3 / 60)
  loops[0].advance(5 / 60)
  assert.deepEqual(steps[0].inputs, [input(id, { held: 0 }).command, null])
  assert.deepEqual(steps[1].inputs, [null, input(other, { move: { x: -1, z: 0 }, held: 0 }).command])
  assert.ok(steps.slice(2).every(s => s.inputs.every(c => c === null)))
  assert.equal(steps[0].state.tick, 6)
  assert.equal(steps[1].state.tick, 3)
  assert.equal(steps[0].state.players[0].pos.x, before.players[0].pos.x + 1)
  assert.equal(steps[1].state.players[0].pos.x, before.players[0].pos.x)
  assert.deepEqual(one.a.received.filter(m => m.type === 'delta').map(d => [d.baseTick, d.tick]), [[0, 3], [3, 6]])
  assert.equal(one.a.last('delta').ack, 1)
  assert.equal(one.b.last('delta').ack, -1)
  assert.equal(two.b.last('delta').ack, 1)
  assert.equal(two.a.last('delta').matchId, other)
  assert.ok(!JSON.stringify(one.a.received).includes(one.b.last('welcome').token))
})

test('forged writes, extra fields, stale inputs, duplicate actions and bursts never reach the simulation', t => {
  const { pair, loops, steps, messages } = setup(t)
  const room = pair()
  const id = room.load()
  const { a } = room
  for (const [type, data] of [
    ['score', { score: [9, 0] }], ['snapshot', { state: { score: [9, 0] } }],
    ['input', { ...input(id), seat: 1 }], ['input', input(id, { team: 1 })],
    ['input', input(id, { playerId: clubs[1].xi[0] })], ['input', input(id, { score: [9, 0] })],
    ['input', input(id, { move: { x: 1, z: 0, team: 1 } })], ['input', input(id, { tick: 900 })],
    ['input', input('wrong')], ['skip', { team: 1 }], ['forfeit', {}],
    ['tactics', { matchId: id, seq: 1, score: [8, 0] }]
  ]) assert.equal(a.post(type, data).type, 'error', type)
  loops[0].advance(1 / 60)
  assert.deepEqual(steps[0].inputs, [null, null])
  assert.deepEqual(steps[0].state.score, [0, 0])
  assert.equal(messages.length, 0)
  a.post('input', input(id))
  assert.equal(a.post('input', input(id)).code, 'STALE_SEQ')
  for (let seq = 2; seq <= 30; seq++) a.post('input', input(id, { seq, action: 'none' }))
  assert.equal(a.last('error').code, 'RATE_LIMITED')
  loops[0].advance(3 / 60)
  assert.equal(steps.filter(s => s.inputs[0]?.action === 'through').length, 1)
  assert.ok(steps.every(s => s.inputs[1] === null))
})

test('WS weather defaults to dry on creation and changes only by a supported settings patch',
  { timeout: 5000 }, /** @param {test.TestContext} t */ async t => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/ws' })
    t.after(() => wss.close())
    const { host } = setup(t, {}, wss)
    await once(wss, 'listening')
    const peer = await wirePeer(t, wss.address().port)
    const create = { type: 'create', nickname: 'Ada' }
    await peer.send({ ...create, settings: { weather: 'sunny' } })
    assert.equal(peer.last('error').code, 'INVALID_MESSAGE')
    assert.equal(host.rooms.size, 0)
    await peer.send(create)
    assert.equal(peer.last('welcome').room.settings.weather, 'dry')
    await peer.send({ type: 'settings', settings: { weather: 'sunny' } })
    const response = peer.frames.at(-2) // before the pong barrier
    assert.deepEqual([response.type, response.code], ['error', 'INVALID_MESSAGE'])
    await peer.send({ type: 'settings', settings: { halfSeconds: 180 } })
    const partial = peer.last('lobby').room.settings
    assert.deepEqual([partial.halfSeconds, partial.weather], [180, 'dry'])
    for (const weather of ['rain', 'dry']) {
      await peer.send({ type: 'settings', settings: { weather } })
      assert.equal(peer.last('lobby').room.settings.weather, weather)
    }
  })

test('invalid weather preserves room settings and readiness for both seats', /** @param {test.TestContext} t */ t => {
  const { pair } = setup(t)
  const { a, b } = pair()
  a.post('settings', { settings: { weather: 'rain' } })
  b.post('ready', { ready: true })
  const before = b.last('lobby').room
  assert.equal(before.settings.weather, 'rain')
  assert.equal(before.seats[1].ready, true)
  const count = b.received.length
  assert.equal(a.post('settings', {}).code, 'INVALID_MESSAGE')
  for (const weather of ['sunny', 'wet', 'Rain', 'dry ', '', null, 1, ['rain']]) {
    const error = a.post('settings', { settings: { weather, knockout: true } })
    assert.equal(error.code, 'INVALID_MESSAGE')
  }
  assert.equal(b.received.length, count)
  assert.equal(a.post('settings', { settings: {} }).type, 'lobby')
  for (const peer of [a, b]) assert.deepEqual(peer.last('lobby').room, before)
})

test('only Harbour is accepted and invalid venue patches preserve settings and readiness', t => {
  const { pair } = setup(t)
  const { a, b } = pair()
  for (const peer of [a, b]) assert.equal(peer.last('welcome').room.settings.stadium, 'Harbour')
  const patch = { halfSeconds: 240, knockout: true, weather: 'rain' }
  a.post('settings', { settings: patch })
  b.post('ready', { ready: true })
  const before = b.last('lobby').room
  assert.deepEqual(before.settings, { ...patch, stadium: 'Harbour' })
  assert.equal(before.seats[1].ready, true)
  assert.equal(b.post('settings', { settings: { stadium: 'Harbour' } }).code, 'FORBIDDEN')
  const count = b.received.length
  for (const stadium of [clubs[0].stadium, 'Other', 'Harbor', 'harbour', 'Harbour ', '', null, 1]) {
    const error = a.post('settings', { settings: { stadium, weather: 'dry', halfSeconds: 360 } })
    assert.equal(error.code, 'INVALID_MESSAGE')
  }
  assert.equal(b.received.length, count)
  // Force a new projection of the authoritative room, including both ready flags.
  assert.equal(a.post('settings', { settings: { stadium: 'Harbour' } }).type, 'lobby')
  for (const peer of [a, b]) assert.deepEqual(peer.last('lobby').room, before)
})

test('both seats keep Harbour through match creation, rematch and Change Teams', t => {
  const { pair, loops, simulation } = setup(t)
  const { a, b, load } = pair()
  simulation.step = state => {
    state.tick++
    state.phase = 'fulltime'
  }
  const settings = { stadium: 'Harbour', halfSeconds: 180, weather: 'rain', knockout: true }
  a.post('settings', { settings })
  const first = load()
  for (const peer of [a, b]) assert.deepEqual(peer.last('snapshot').state.settings, settings)
  loops[0].advance(1 / 60)
  for (const peer of [a, b]) peer.post('rematch')
  const { matchId } = a.last('load')
  assert.notEqual(matchId, first)
  for (const peer of [a, b]) {
    assert.deepEqual(peer.last('load').room.settings, settings)
    peer.post('loaded', { matchId })
  }
  loops[1].advance(1 / 60)
  b.post('changeTeams')
  for (const peer of [a, b]) {
    assert.deepEqual(peer.last('snapshot').state.settings, settings)
    assert.equal(peer.last('lobby').room.phase, 'lobby')
    assert.deepEqual(peer.last('lobby').room.settings, settings)
  }
})

test('loading barrier, mutual swap, creator settings and shared pause', t => {
  const { pair, loops, configs } = setup(t)
  const { a, b } = pair()
  a.post('swap')
  assert.equal(a.last('welcome').seat, 0)
  b.post('swap')
  assert.equal(a.last('welcome').seat, 1)
  assert.equal(b.post('settings', { settings: { halfSeconds: 240 } }).code, 'FORBIDDEN')
  b.post('ready', { ready: true })
  a.post('settings', { settings: { halfSeconds: 240 } })
  assert.equal(b.last('lobby').room.seats[0].ready, false)
  a.post('ready', { ready: true })
  b.post('ready', { ready: true })
  const { matchId } = b.last('load')
  a.post('loaded', { matchId })
  assert.equal(a.post('settings', { settings: {} }).code, 'LOCKED')
  assert.equal(b.post('loaded', { matchId: 'stale' }).code, 'STALE_MATCH')
  assert.equal(loops.length, 0)
  b.post('loaded', { matchId })
  assert.deepEqual(configs[0].clubs, ['VGR', 'CBA'])
  a.post('pause')
  loops[0].advance(0.05)
  assert.equal(b.last('delta').tick, 3)
  b.post('pause')
  loops[0].advance(0.05)
  assert.equal(b.last('delta').tick, 3)
  a.post('pause')
  loops[0].advance(0.05)
  assert.equal(b.last('delta').tick, 6)
})

test('a fresh connection learns creator authority after a swap from the public room alone', t => {
  const { pair, connect } = setup(t)
  const { a, b } = pair()
  assert.equal(a.last('welcome').room.hostSeat, 0)
  assert.equal(b.last('lobby').room.hostSeat, 0)
  a.post('swap')
  assert.equal(b.last('lobby').room.hostSeat, 0)
  b.post('swap')
  const { token } = a.last('welcome')
  for (const peer of [a, b]) {
    assert.equal(peer.last('welcome').room.hostSeat, 1)
    assert.equal(peer.last('lobby').room.hostSeat, 1)
  }

  a.close()
  assert.equal(b.last('lobby').room.hostSeat, 1)
  const fresh = connect()
  fresh.post('resume', { token })
  const welcome = fresh.last('welcome')
  assert.notEqual(welcome.token, token)
  assert.equal(welcome.seat, 1)
  assert.equal(welcome.room.hostSeat, welcome.seat)
  assert.deepEqual(welcome.room, b.last('lobby').room)
  const settings = { halfSeconds: 240 }
  assert.equal(b.post('settings', { settings }).code, 'FORBIDDEN')
  assert.equal(fresh.last('lobby').room.settings.halfSeconds, 360)
  fresh.post('settings', { settings })
  assert.equal(b.last('lobby').room.settings.halfSeconds, 240)
  for (const peer of [fresh, b]) peer.post('ready', { ready: true })
  assert.equal(fresh.last('load').room.hostSeat, 1)

  for (const peer of [a, b, fresh]) {
    for (const { room } of peer.received) {
      if (!room) continue
      assert.doesNotMatch(JSON.stringify(room), /token|credential|socket/i)
      assert.ok(!JSON.stringify(room).includes(token))
    }
  }
})

test('C17 lobby sequence follows its owner through a swap and a fresh resume', t => {
  const { pair, connect, simulation } = setup(t)
  simulation.lobbyMessage = (room, seat, msg) => applyTactics(room, seat, msg, { clubs })
  const { a, b } = pair()
  const { xi, formation } = clubs[0]
  const edit = { matchId: null, xi, formation, seq: 2, width: 'wide' }
  a.post('tactics', { ...edit, seq: 1, width: 'compact' })
  a.post('tactics', edit)
  assert.equal(b.last('lobby').room.seats[0].tacticsSeq, 2)
  a.post('swap')
  b.post('swap')
  const { token, room } = a.last('welcome')
  assert.deepEqual(room.seats.map(p => p.tacticsSeq), [-1, 2])
  a.close()
  const fresh = connect()
  fresh.post('resume', { token })
  const welcome = fresh.last('welcome')
  const seat = welcome.room.seats[welcome.seat]
  assert.equal(seat.tacticsSeq, 2)
  assert.equal(fresh.post('tactics', edit).code, 'STALE_SEQ')
  fresh.post('tactics', { ...edit, seq: seat.tacticsSeq + 1, width: 'balanced' })
  for (const peer of [fresh, b]) {
    const updated = peer.last('lobby').room.seats[1]
    assert.equal(updated.tacticsSeq, 3)
    assert.equal(updated.lineup.width, 'balanced')
    assert.doesNotMatch(JSON.stringify(peer.last('lobby').room), /token|credential|socket/i)
  }
  assert.ok(!JSON.stringify(b.received).includes(welcome.token))
})

test('resume during socket cleanup can retry without taking over or rotating the active seat', t => {
  const { pair, connect } = setup(t)
  const { a, b } = pair()
  const { token } = a.last('welcome')
  const fresh = connect()
  assert.equal(fresh.post('resume', { token: 'unknown' }).code, 'INVALID_TOKEN')
  const conflict = fresh.post('resume', { token })
  assert.equal(conflict.code, 'ALREADY_CONNECTED')
  assert.deepEqual(Object.keys(conflict).sort(), ['code', 'message', 'type', 'v'])
  assert.ok(!JSON.stringify(fresh.received).includes(token))
  assert.equal(fresh.last('welcome'), undefined)
  const settings = { settings: { halfSeconds: 240 } }
  assert.equal(fresh.post('settings', settings).code, 'NOT_SEATED')
  a.post('settings', settings)
  assert.equal(b.last('lobby').room.settings.halfSeconds, 240)
  a.close()
  fresh.post('resume', { token })
  const resumed = fresh.last('welcome')
  assert.equal(resumed.seat, 0)
  assert.notEqual(resumed.token, token)
  fresh.post('resumed', { resumeId: resumed.resumeId })
  const other = connect()
  assert.equal(other.post('resume', { token }).code, 'INVALID_TOKEN')
  assert.equal(other.post('resume', { token: resumed.token }).code, 'ALREADY_CONNECTED')
  assert.ok(!JSON.stringify([other.received, b.received, resumed.room]).includes(resumed.token))
  for (const peer of [fresh, b]) peer.post('ready', { ready: true })
  assert.equal(fresh.last('load').room.paired, true)
})

test('a connected seat in an expired waiting room cannot request a resume retry', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const { connect } = setup(t)
  const host = connect()
  host.post('create', { nickname: 'Ada' })
  const { token } = host.last('welcome')
  t.mock.timers.tick(900_000)
  assert.equal(connect().post('resume', { token }).code, 'INVALID_TOKEN')
})

test('paired history survives lobby departure and reload until Change Teams creates a fresh invite', t => {
  const { connect } = setup(t)
  const creator = connect(), guest = connect()
  creator.post('create', { nickname: 'Ada' })
  const { code, paired } = creator.last('welcome').room
  assert.equal(paired, false)
  assert.equal(creator.last('lobby').room.paired, false)
  guest.post('join', { code, nickname: 'Bea' })
  const { token, room } = guest.last('welcome')
  assert.equal(room.paired, true)
  assert.equal(creator.last('lobby').room.paired, true)
  creator.post('leave')
  const remaining = guest.last('lobby').room
  assert.equal(remaining.seats[0], null)
  assert.equal(remaining.paired, true)
  guest.close()
  const reload = connect()
  reload.post('resume', { token })
  const restored = reload.last('welcome')
  assert.equal(restored.seat, 1)
  assert.deepEqual(restored.room, remaining)
  assert.deepEqual(reload.last('lobby').room, remaining)
  assert.equal(connect().post('join', { code, nickname: 'Third' }).code, 'ROOM_EXPIRED')
  reload.post('changeTeams')
  const replacement = reload.last('welcome')
  assert.notEqual(replacement.room.code, code)
  assert.equal(replacement.room.paired, false)
  assert.equal(replacement.seat, 0)
  assert.equal(connect().post('resume', { token: restored.token }).code, 'INVALID_TOKEN')
})

test('two successive drops delegate to AI, rotate tokens, and restore only the original seat', t => {
  const { pair, connect, loops, steps } = setup(t)
  const room = pair()
  const matchId = room.load()
  let client = room.b
  for (let seq = 1; seq <= 2; seq++) {
    const { token } = client.last('welcome')
    client.post('input', input(matchId, { seq }))
    const now = Date.now()
    client.close()
    assert.ok(room.a.last('disconnect').until >= now + 45_000)
    assert.equal(connect().post('join', { code: room.code, nickname: 'third' }).code, 'ROOM_FULL')
    loops[0].advance(1 / 60)
    assert.deepEqual(steps.at(-1).connected, [true, false])
    assert.deepEqual(steps.at(-1).inputs, [null, null])
    client = connect()
    client.post('resume', { token })
    assert.equal(client.last('welcome').seat, 1)
    assert.notEqual(client.last('welcome').token, token)
    assert.equal(client.last('snapshot').state.tick, steps.length)
    client.post('resumed', { resumeId: client.last('welcome').resumeId })
    assert.equal(connect().post('resume', { token }).code, 'INVALID_TOKEN')
    loops[0].advance(1 / 60)
    assert.deepEqual(steps.at(-1).connected, [true, true])
  }
})

test('the forfeit decision survives directory expiry without allowing a replacement', t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 100000 })
  const { pair, connect, host } = setup(t)
  const room = pair()
  room.load()
  const { token } = room.b.last('welcome')
  room.b.close()
  t.mock.timers.tick(44_999)
  assert.equal(room.a.post('forfeit').type, 'error')
  t.mock.timers.tick(1)
  assert.equal(room.a.last('lobby').room.phase, 'forfeit')
  assert.equal(connect().post('resume', { token }).code, 'INVALID_TOKEN')
  assert.equal(connect().post('join', { code: room.code, nickname: 'third' }).code, 'ROOM_EXPIRED')
  room.a.post('forfeit')
  assert.equal(room.a.last('event').event.team, 0)
  assert.equal(room.a.last('snapshot').state.phase, 'fulltime')
  assert.deepEqual(room.a.last('snapshot').state.score, [0, 0])
  room.a.post('changeTeams')
  assert.notEqual(room.a.last('welcome').room.code, room.code)
  room.a.post('leave')
  assert.equal(host.rooms.size, 0)
})

test('lineups use the seat roster, clear ready and club preferences, and stay distinct from match tactics', t => {
  const { pair, configs, messages, simulation } = setup(t)
  const { a, b, load } = pair()
  const { xi, formation } = clubs[0]
  const lineup = { xi, formation, width: 'balanced' }
  const msg = { matchId: null, seq: 1, ...lineup }
  let calls = 0
  simulation.lobbyMessage = (view, seat, update) => {
    calls++
    assert.equal(view.phase, 'lobby')
    assert.equal(seat, 0)
    assert.equal(view.seats[0].token, undefined)
    assert.deepEqual(update.xi, xi)
    view.seats[seat].lineup = lineup
    view.seats[seat].tacticsSeq = update.seq
    return { ok: true }
  }
  b.post('ready', { ready: true })
  assert.equal(a.post('tactics', { ...msg, xi: xi.toReversed() }).code, 'INVALID_LINEUP')
  assert.equal(b.post('tactics', msg).code, 'INVALID_LINEUP')
  a.post('tactics', msg)
  assert.equal(a.post('tactics', msg).code, 'STALE_SEQ')
  assert.equal(b.last('lobby').room.seats[1].ready, false)
  assert.deepEqual(b.last('lobby').room.seats[0].lineup, lineup)
  a.post('choose', { clubId: clubs[1].id })
  assert.equal(b.last('lobby').room.seats[0].lineup, undefined)
  a.post('choose', { clubId: clubs[0].id })
  a.post('tactics', { ...msg, seq: 2 })
  assert.equal(calls, 2)
  const matchId = load()
  assert.equal(configs[0].lineups, undefined)
  assert.equal(configs[0].room.matchId, matchId)
  assert.deepEqual(configs[0].room.seats[0].lineup, lineup)
  assert.deepEqual(Object.keys(configs[0].room.seats[0]).sort(),
    ['clubId', 'connected', 'lineup', 'loaded', 'nickname', 'ready', 'rematch', 'swap', 'tacticsSeq'])
  assert.ok(configs[0].room.seats.every(seat => seat.loaded))
  const update = { matchId, seq: 1, formation, width: 'wide' }
  assert.equal(a.post('tactics', { ...update, matchId: 'old' }).code, 'STALE_MATCH')
  assert.equal(a.post('tactics', { ...update, seat: 1 }).type, 'error')
  assert.equal(a.post('tactics', { matchId, seq: 1, outId: clubs[1].xi[1], inId: xi[1] }).code, 'INVALID_SUB')
  a.post('tactics', update)
  assert.equal(a.post('tactics', update).code, 'STALE_SEQ')
  b.post('skip')
  assert.deepEqual(messages.map(m => [m.seat, m.msg.type]), [[0, 'tactics'], [1, 'skip']])
})

test('only accepted match tactics advance the sequence across retries, reloads and rematches', t => {
  const { pair, connect, loops, simulation } = setup(t, { testMode: true })
  Object.assign(simulation, integrated)
  const { a, b, load } = pair()
  const peers = [a, b]
  a.post('settings', { settings: { halfSeconds: 1 } })
  const matchId = load()
  const edits = ['narrow', 'wide'].map(width => ({ matchId, seq: 1, formation: '4-4-2', width }))
  const loop = loops[0]
  function kick(seat) {
    const { tick } = peers[seat].last('snapshot').state
    peers[seat].post('input', input(matchId, { tick, action: 'pass', edge: 'release', held: 0.1 }))
    loop.advance(1 / 60)
    assert.equal(peers[seat].last('snapshot').state.phase, 'live')
  }
  function reload(seat, expected) {
    const { token } = peers[seat].last('welcome')
    peers[seat].close()
    const fresh = peers[seat] = connect()
    fresh.post('resume', { token })
    const welcome = fresh.last('welcome')
    assert.equal(welcome.seat, seat)
    assert.notEqual(welcome.token, token)
    assert.deepEqual(welcome.room.seats.map(p => p.tacticsSeq), expected)
    assert.deepEqual(fresh.last('snapshot').state.lineup.map(plan => plan.seq), expected)
  }
  loop.advance(3)
  kick(0)
  for (const seat of [0, 1]) {
    const error = peers[seat].post('tactics', edits[seat])
    assert.equal(error.code, 'INVALID_TACTICS')
    assert.equal(error.message, 'play-in-progress')
  }
  // Home retries in place. Away starts a fresh editor from the restore snapshot.
  reload(1, [-1, -1])
  loop.advance(1)
  assert.equal(a.last('snapshot').state.phase, 'halftime')
  for (const seat of [0, 1]) {
    const peer = peers[seat]
    const before = peer.received.length
    peer.post('tactics', edits[seat])
    assert.equal(peer.received.slice(before).find(m => m.type === 'error'), undefined)
    assert.equal(peer.post('tactics', edits[seat]).code, 'STALE_SEQ')
    // Transport-valid but unsupported by C17. Keep the last accepted value.
    const invalid = { ...edits[seat], seq: 2, formation: '9-1' }
    assert.equal(peer.post('tactics', invalid).code, 'INVALID_TACTICS')
  }
  for (const seat of [0, 1]) {
    reload(seat, [1, 1])
    assert.equal(peers[seat].last('snapshot').state.lineup[seat].width, edits[seat].width)
    assert.equal(peers[seat].post('tactics', edits[seat]).code, 'STALE_SEQ')
  }
  loop.advance(5)
  kick(1)
  loop.advance(1)
  assert.equal(peers[0].last('snapshot').state.phase, 'fulltime')
  for (const peer of peers) peer.post('rematch')
  const next = peers[0].last('load').matchId
  assert.notEqual(next, matchId)
  for (const peer of peers) peer.post('loaded', { matchId: next })
  for (const peer of peers) {
    assert.deepEqual(peer.last('welcome').room.seats.map(p => p.tacticsSeq), [-1, -1])
    assert.deepEqual(peer.last('snapshot').state.lineup.map(plan => plan.seq), [-1, -1])
  }
})

for (const team of [0, 1]) for (const kind of ['corner', 'throw', 'direct']) {
  test(`replacing the prepared ${kind} taker on seat ${team} drops only their pending controls`, t => {
    let ms = 0
    const { pair, connect, loops, simulation } = setup(t, { monotonicNow: () => ms })
    const sign = team ? -1 : 1
    const outId = clubs[team].xi[9]
    const inId = team ? 'VGR-cor' : 'CBA-nor'
    let state
    Object.assign(simulation, integrated)
    simulation.create = config => {
      state = integrated.create({ ...config, seed: 42 })
      state.lifecycle.started = true
      state.phase = 'restart'
      state.restart = { kind, team, takerId: outId, pos: { x: 35 * sign, z: kind === 'direct' ? 0 : 34 } }
      const keeper = effectiveKeeper(state, team)
      keeper.red = true
      state.personnel[team].dismissed.push(keeper.id)
      effectiveKeeper(state, team).pos = { x: (kind === 'corner' ? 51 : 34) * sign, z: kind === 'direct' ? 0 : 33 }
      return state
    }
    const { a, b, load } = pair()
    const matchId = load()
    const [owner, opponent] = team ? [b, a] : [a, b]
    const advance = ticks => loops[0].advance(ticks / 60)
    const pass = (seq, edge) => input(matchId, { tick: state.tick + 1, seq, action: 'pass', edge,
      held: 0.1, aim: { x: -0.5 * sign, z: -1 }, move: { x: 0, z: 0 } })
    advance(3)
    owner.post('input', pass(1, 'press'))
    advance(3)
    ms += 50
    assert.equal(state.restart.charge.action, 'pass')
    const old = pass(2, 'release')
    owner.post('input', old)
    owner.post('input', pass(3, 'press'))
    opponent.post('input', input(matchId, { tick: 7, seq: 8, action: 'none', edge: 'hold' }))
    owner.post('tactics', { matchId, seq: 1, outId, inId })
    assert.equal(owner.last('error'), undefined)
    assert.ok(!state.players.some(p => p.id === outId))
    advance(3)
    assert.equal(state.phase, 'restart')
    assert.equal(state.restart.charge, undefined)
    const replacement = state.restart.takerId
    assert.ok(replacement && replacement !== outId)
    assert.equal(opponent.last('snapshot').ack, 8)
    const frame = owner.last('snapshot')
    assert.deepEqual([frame.state.tick, frame.ack, frame.inputSeq], [9, 1, 3])
    assert.equal(owner.post('input', old).code, 'STALE_SEQ')

    owner.close()
    const fresh = connect()
    fresh.post('resume', { token: owner.last('welcome').token })
    const restored = fresh.last('snapshot')
    assert.deepEqual([restored.ack, restored.inputSeq], [1, 3])
    assert.equal(fresh.post('input', old).code, 'STALE_SEQ')
    const quick = pass(4, 'release')
    fresh.post('input', quick)
    advance(1)
    assert.equal(state.phase, 'live')
    assert.equal(fresh.last('snapshot').ack, 4)
    assert.equal(fresh.post('input', quick).code, 'STALE_SEQ')
    advance(3)
    assert.deepEqual(state.events.filter(e => e.reason === 'taken').map(e => e.playerId), [replacement])
  })
}

test('only an accepted substitution of the active prepared taker invalidates a queued quick kick', t => {
  const { pair, loops, steps, simulation } = setup(t)
  const { a, load } = pair()
  const matchId = load()
  const tick = () => loops[0].advance(1 / 60)
  tick()
  const state = steps[0].state
  const [takerId, other] = clubs[0].xi.slice(8)
  const cmd = controls(matchId)
  const cases = [{ rejected: true }, { outId: other }, { team: 1 }, { preparedTick: null },
    { released: true }, { phase: 'stoppage' }, { phase: 'kickoff', replace: true }]
  for (const { phase = 'restart', rejected, outId = takerId, replace, ...restart } of cases) {
    state.phase = phase
    state.restart = { kind: phase === 'kickoff' ? 'kickoff' : 'direct', team: 0, takerId, preparedTick: 0, ...restart }
    simulation.message = () => {
      if (rejected) return { ok: false }
      if (outId === takerId) delete state.restart.takerId
      return { ok: true }
    }
    const queued = cmd('pass', 'release')
    a.post('input', queued)
    a.post('tactics', { matchId, seq: queued.command.seq, outId, inId: 'CBA-fel' })
    const expected = replace ? cmd('pass', 'release') : queued
    if (replace) a.post('input', expected)
    tick()
    assert.deepEqual(steps.at(-1).inputs[0], expected.command)
  }
})

// Queue a keeper commitment and a taker hold between ticks 9 and 10, then
// change personnel before either command can be consumed.
function penaltyQueue(t, defending, { standIn = false, shootout = false } = {}) {
  let elapsed = 0
  const { pair, connect, loops, simulation } = setup(t, { monotonicNow: () => elapsed })
  const team = 1 - defending
  let state
  Object.assign(simulation, integrated)
  simulation.create = config => {
    state = integrated.create({ ...config, seed: 42 })
    state.lifecycle.started = true
    if (standIn) {
      const keeper = effectiveKeeper(state, defending)
      keeper.red = true
      state.personnel[defending].dismissed.push(keeper.id)
    }
    if (shootout) {
      state.competition.shootoutKick = team
      startShootout(state, { emit() {} })
    } else {
      state.phase = 'restart'
      state.restart = { kind: 'penalty', team, pos: { x: 41.5 * state.attack[team], z: 0 } }
    }
    return state
  }
  const { a, b, load } = pair()
  const matchId = load()
  const [owner, taker] = defending ? [b, a] : [a, b]
  const advance = ticks => {
    elapsed += ticks * 1000 / 60
    loops[0].advance(ticks / 60)
  }
  const defend = controls(matchId), attack = controls(matchId)
  const rush = z => defend('rush', 'press', 0, { tick: state.tick + 1, aim: { x: 0, z } })
  advance(3)
  owner.post('input', defend())
  taker.post('input', attack('shot', 'press', 0, { tick: 4 }))
  advance(3)
  taker.post('input', attack('shot', 'hold', 0.05, { tick: 7 }))
  advance(3)
  const { keeperId, takerId } = state.restart
  assert.equal(keeperId, effectiveKeeper(state, defending).id)
  assert.equal(state.selected[defending], keeperId)
  assert.equal(state.restart.charge.held, 0.05)
  const old = rush(1)
  owner.post('input', old)
  taker.post('input', attack('shot', 'hold', 0.1, { tick: 10 }))
  const reserve = defending ? 'VGR-cor' : 'CBA-nor'
  const sub = (outId, inId = reserve) => owner.post('tactics', { matchId, seq: 1, outId, inId })
  return { owner, taker, advance, connect, state, old, rush, sub, reserve, keeperId, takerId }
}

for (const side of [0, 1]) {
  for (const role of ['natural keeper', 'stand-in staying on', 'stand-in coming off']) {
    test(`prepared penalty on seat ${side} drops queued rush from ${role} only`, t => {
      const { owner, taker, advance, connect, state, old, rush, sub, reserve, keeperId, takerId } =
        penaltyQueue(t, side, { standIn: role !== 'natural keeper' })
      const stays = role === 'stand-in staying on'
      sub(stays ? clubs[side].xi[9] : keeperId)
      assert.equal(owner.last('error'), undefined)
      assert.equal(state.players.some(p => p.id === keeperId), stays)
      assert.equal(state.restart.keeperId, reserve)
      assert.equal(state.selected[side], reserve)
      assert.equal(state.restart.charge.held, 0.05)
      const immediate = role === 'stand-in coming off'
      if (immediate) owner.post('input', rush(-1))
      advance(1)
      assert.equal(state.restart.dive, immediate ? -1 : undefined)
      assert.equal(state.restart.keeperZ, immediate ? -0.1 : 0)
      assert.equal(state.restart.takerId, takerId)
      assert.equal(state.restart.charge.held, 0.1)
      advance(2)
      assert.equal(taker.last('snapshot').ack, 3)
      const frame = owner.last('snapshot')
      assert.deepEqual([frame.ack, frame.inputSeq], immediate ? [3, 3] : [1, 2])
      assert.equal(owner.post('input', old).code, 'STALE_SEQ')
      if (immediate) return

      owner.close()
      const fresh = connect()
      fresh.post('resume', { token: owner.last('welcome').token })
      const restored = fresh.last('snapshot')
      assert.deepEqual([restored.ack, restored.inputSeq, restored.state.selected[side]], [1, 2, reserve])
      assert.equal(fresh.post('input', old).code, 'STALE_SEQ')
      const next = rush(-1)
      fresh.post('input', next)
      advance(3)
      assert.equal(state.restart.dive, -1)
      assert.equal(fresh.last('delta').ack, 3)
      assert.equal(fresh.post('input', next).code, 'STALE_SEQ')
    })
  }

  for (const scenario of ['unrelated', 'rejected', 'shootout']) {
    test(`prepared penalty on seat ${side} keeps rush through ${scenario} substitution attempt`, t => {
      const { owner, state, advance, sub, keeperId } = penaltyQueue(t, side, { shootout: scenario === 'shootout' })
      const field = side ? 'VGR-dun' : 'CBA-fel'
      if (scenario === 'unrelated') {
        sub(clubs[side].xi[9], field)
        assert.equal(owner.last('error'), undefined)
        assert.ok(state.players.some(p => p.id === field))
      } else {
        assert.equal(sub(keeperId, scenario === 'shootout' ? undefined : field).code, 'INVALID_TACTICS')
      }
      advance(1)
      assert.equal(state.restart.keeperId, keeperId)
      assert.equal(state.restart.dive, 1)
      assert.equal(state.restart.keeperZ, 0.1)
      assert.equal(state.restart.charge.held, 0.1)
    })
  }
}

test('reliable events, major snapshots, two votes, fresh rematch tokens and stale match rejection', t => {
  const { pair, loops, simulation, connect } = setup(t)
  const { a, b, load } = pair()
  const original = a.last('welcome').token
  const matchId = load()
  simulation.step = state => {
    if (++state.tick === 1) {
      state.score[0]++
      state.phase = 'goal'
      const event = { type: 'goal', tick: 1, team: 0, id: matchId + ':1' }
      state.events.push(event, event)
    } else state.phase = 'fulltime'
  }
  loops[0].advance(0.1)
  assert.equal(a.received.filter(m => m.type === 'event').length, 1)
  assert.deepEqual(a.last('event'), b.last('event'))
  assert.deepEqual(a.last('snapshot').state.score, [1, 0])
  assert.equal(a.last('snapshot').state.tick, 2)
  a.post('rematch')
  assert.equal(a.last('load').matchId, matchId)
  b.post('rematch')
  const { matchId: next } = a.last('load')
  assert.notEqual(next, matchId)
  assert.ok(a.last('welcome').token !== original)
  for (const peer of [a, b]) {
    const { resumeId } = peer.last('welcome')
    assert.ok(resumeId)
    peer.post('resumed', { resumeId })
    assert.ok(peer.last('resumed')?.resumeId === resumeId)
  }
  a.post('loaded', { matchId: next })
  b.post('loaded', { matchId: next })
  assert.equal(loops.length, 2)
  assert.equal(a.post('input', input(matchId)).code, 'STALE_MATCH')
  assert.deepEqual(a.last('snapshot').state.score, [0, 0])
  a.close()
  const other = connect()
  assert.equal(other.post('resume', { token: original }).code, 'INVALID_TOKEN')
  other.post('resume', { token: a.last('welcome').token })
  assert.equal(other.last('snapshot').state.matchId, next)
})

test('QA timing and short halves require explicit test mode and both peers on loopback', t => {
  const timings = []
  const { pair, loops } = setup(t, { testMode: true, onStepMs: ms => timings.push(ms) })
  const local = pair(), remote = pair('192.0.2.1')
  const short = { settings: { halfSeconds: 15 } }
  assert.equal(remote.a.post('settings', short).type, 'error')
  local.a.post('settings', short)
  local.load()
  remote.load()
  assert.equal(local.b.last('snapshot').state.settings.halfSeconds, 15)
  assert.equal(remote.b.last('snapshot').state.settings.halfSeconds, 360)
  loops.forEach(loop => loop.advance(0.05))
  assert.equal(timings.length, 3)
  assert.ok(timings.every(ms => ms >= 0))
  assert.equal(setup(t).pair().a.post('settings', short).type, 'error')
})

test('load timeout, voluntary quit and both players lost are distinct', t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 100000 })
  const { pair, host } = setup(t)
  const { a, b, load } = pair()
  a.post('ready', { ready: true })
  b.post('ready', { ready: true })
  t.mock.timers.tick(30_000)
  assert.equal(a.last('error').code, 'LOAD_TIMEOUT')
  assert.equal(a.last('lobby').room.phase, 'lobby')
  load()
  a.post('leave')
  assert.equal(b.last('event').event.reason, 'forfeit')
  assert.equal(b.last('event').event.team, 1)
  b.post('leave')
  const second = pair()
  second.load()
  second.a.close()
  second.b.close()
  t.mock.timers.tick(45_000)
  assert.equal(host.rooms.size, 0)
})

test('C01 reconciles processed sequences per seat across a keyframe, recovery and rematch', t => {
  const { pair, connect, simulation, loops } = setup(t)
  const { a, b, load } = pair()
  const peers = [a, b]
  const clients = peers.map((_, seat) => createSync({
    seat, send: msg => peers[seat].post(msg.type, msg)
  }))
  t.after(() => clients.forEach(client => client.dispose()))
  const cursors = [0, 0]
  const revisions = [0, 0]
  function deliver(expected) {
    for (const [seat, peer] of peers.entries()) {
      for (const msg of peer.received.slice(cursors[seat])) {
        if (msg.type === 'welcome' && !msg.room.matchId) continue
        if (msg.type === 'load') revisions[seat] = 0
        if (msg.type === 'snapshot' || msg.type === 'delta') {
          assert.equal(msg.revision, ++revisions[seat])
        }
        if (['welcome', 'load', 'snapshot', 'delta'].includes(msg.type)) {
          assert.equal(clients[seat].receive(msg), true, msg.type)
        }
      }
      cursors[seat] = peer.received.length
      const frame = peer.received.findLast(m => m.type === 'delta' || m.type === 'snapshot')
      assert.equal(frame.ack, expected[seat])
      assert.equal(clients[seat].sample().tick, frame.tick ?? frame.state.tick)
    }
  }

  const matchId = load()
  deliver([-1, -1])
  for (const seq of [1, 2, 3, 4]) assert.ok(clients[0].input(input(matchId, { seq }).command))
  assert.ok(clients[1].input(input(matchId, { seq: 7 }).command))
  loops[0].advance(3 / 60)
  deliver([3, 7]) // fourth action still queued
  loops[0].advance(27 / 60)
  deliver([4, 7])
  const keyframe = b.last('snapshot')
  assert.equal(keyframe.state.tick, 30)
  assert.deepEqual(peers.map(peer => peer.last('snapshot').inputSeq), [4, 7])
  assert.equal(keyframe.state.inputSeq, undefined)
  b.close()
  loops[0].advance(1 / 60)
  peers[1] = connect()
  cursors[1] = 0
  peers[1].post('resume', { token: b.last('welcome').token })
  deliver([4, 7])
  assert.equal(clients[1].sample().tick, 31)
  loops[0].advance(2 / 60)
  deliver([4, 7])
  assert.equal(a.last('delta').baseTick, 30)
  assert.equal(peers[1].last('delta').baseTick, 31)

  const step = simulation.step
  simulation.step = (...args) => { step(...args); args[0].phase = 'fulltime' }
  loops[0].advance(1 / 60)
  simulation.step = step
  deliver([4, 7])
  for (const peer of peers) peer.post('rematch')
  const next = a.last('load').matchId
  assert.notEqual(next, matchId)
  for (const peer of peers) peer.post('loaded', { matchId: next })
  deliver([-1, -1])
  assert.deepEqual(peers.map(peer => peer.last('snapshot').inputSeq), [-1, -1])
  assert.equal(clients[1].receive(keyframe), false)
  assert.equal(clients[0].sample().matchId, next)
  assert.ok(clients[0].input(input(next, { seq: 5 }).command))
  assert.ok(clients[1].input(input(next, { seq: 1 }).command))
  loops[1].advance(3 / 60)
  deliver([5, 1])
})

test('back-to-back loaded and leave send two ordered full snapshots at B12 tick zero', t => {
  const { pair, simulation, steps } = setup(t)
  simulation.create = createMatch
  const { a, b } = pair()
  a.post('ready', { ready: true })
  b.post('ready', { ready: true })
  const { matchId } = a.last('load')
  a.post('loaded', { matchId })
  assert.equal(b.last('lobby').room.seats[0].loaded, true)
  b.post('loaded', { matchId })
  b.post('leave')
  const frames = a.received.filter(m => m.type === 'snapshot' || m.type === 'delta')
  assert.deepEqual(frames.map(m => [m.type, m.state.tick, m.state.phase, m.ack, m.revision]), [
    ['snapshot', 0, 'kickoff', -1, 1],
    ['snapshot', 0, 'fulltime', -1, 2]
  ])
  assert.equal(steps.length, 0)
  const final = frames[1].state
  assert.equal(final.matchId, matchId)
  assert.equal(final.winner, 0)
  assert.equal(final.endReason, 'forfeit')
  assert.equal(final.clock, 0)
  assert.deepEqual(final.score, [0, 0])
  assert.equal(final.events.at(-1).tick, final.tick)
  assert.equal(final.revision, undefined)
})

for (const winner of [0, 1]) {
  test(`forfeit to seat ${winner} trims a full history once without consuming pending input`, t => {
    const { pair, loops, simulation } = setup(t)
    simulation.create = config => {
      const state = integrated.create(config)
      // The window has already slid, so the count exceeds the history length.
      state.tick = state.eventSeq = 81
      state.events = Array.from({ length: 64 }, (_, i) => ({
        id: state.matchId + ':' + (18 + i), tick: 18 + i, type: 'touch'
      }))
      return state
    }
    simulation.step = integrated.step
    const { a, b, load } = pair()
    const matchId = load()
    const survivor = [a, b][winner], quitter = [a, b][1 - winner]
    const history = survivor.last('snapshot').state.events
    survivor.post('input', input(matchId, { tick: 82, seq: 4 }))
    loops[0].advance(3 / 60)
    const before = survivor.last('delta')
    assert.deepEqual([before.tick, before.ack], [84, 4])
    survivor.post('input', input(matchId, { tick: 85, seq: 5 }))
    quitter.post('leave')
    assert.equal(quitter.post('leave').code, 'NOT_SEATED')
    loops[0].advance(3 / 60)

    const finals = survivor.received.filter(m => m.type === 'snapshot' && m.state.phase === 'fulltime')
    assert.equal(finals.length, 1)
    const [{ state, revision, ack, inputSeq }] = finals
    assert.deepEqual([state.tick, revision, ack, inputSeq], [before.tick, before.revision + 1, 4, 5])
    assert.equal(state.events.length, 64)
    assert.equal(state.eventSeq, 82)
    const result = { id: matchId + ':82', tick: 84, type: 'fulltime', team: winner, winner, reason: 'forfeit' }
    assert.deepEqual(state.events, [...history.slice(1), result])
    const delivered = survivor.received.filter(m => m.type === 'event').map(m => m.event)
    assert.deepEqual(delivered, [...history, result])
  })
}

function controls(matchId) {
  let seq = 0
  return (action = 'none', edge = 'hold', held = 0, fields = {}) => ({
    command: { matchId, seq: ++seq, tick: 1, action, edge, held,
      move: { x: 0, z: 0 }, aim: { x: -1, z: 0 }, assist: 0.5,
      sprint: false, shield: false, ...fields }
  })
}

// Use a pong as a barrier so every frame in the burst reaches B05 before
// advancing the clock, independent of how TCP splits the writes.
async function wirePeer(t, port, options = {}) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, options)
  t.after(() => socket.terminate())
  await once(socket, 'open')
  const frames = []
  let time = 0
  socket.on('message', data => frames.push(JSON.parse(data)))
  return {
    socket, frames,
    last: type => frames.findLast(m => m.type === type),
    async send(...messages) {
      for (const msg of messages) socket.send(JSON.stringify({ v: 1, ...msg }))
      socket.send(JSON.stringify({ v: 1, type: 'ping', time: ++time }))
      while (frames.at(-1)?.time !== time) await once(socket, 'message')
    }
  }
}

for (const delay of [40_000, 44_999]) {
  test(`WS first join after ${delay} ms inherits the absent creator's deadline`, { timeout: 5000 },
    /** @param {test.TestContext} t */
    async t => {
      t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 100_000 })
      const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/ws' })
      t.after(() => wss.close())
      setup(t, {}, wss)
      await once(wss, 'listening')
      const dial = () => wirePeer(t, wss.address().port)
      const creator = await dial()
      await creator.send({ type: 'create', nickname: 'Ada' })
      const { token, room } = creator.last('welcome')
      const until = Date.now() + 45_000
      const closed = once([...wss.clients][0], 'close')
      creator.socket.terminate()
      await closed
      t.mock.timers.tick(delay)
      const guest = await dial()
      await guest.send({ type: 'join', nickname: 'Bea', code: room.code })
      assert.deepEqual(guest.frames.map(m => m.type), ['welcome', 'disconnect', 'lobby', 'pong'])
      assert.equal(guest.last('welcome').room.seats[0].connected, false)
      assert.deepEqual(guest.last('disconnect'), { v: 1, type: 'disconnect', seat: 0, until, serverTime: Date.now() })

      const retry = await dial()
      if (delay === 40_000) {
        await retry.send({ type: 'resume', token })
        assert.equal(retry.last('welcome').seat, 0)
        assert.equal(retry.last('disconnect'), undefined)
        await retry.send({ type: 'resumed', resumeId: retry.last('welcome').resumeId })
      }
      t.mock.timers.tick(until - Date.now())
      await guest.send()
      const hostSeat = guest.last('lobby').room.seats[0]
      if (delay === 40_000) {
        assert.equal(hostSeat.connected, true)
      } else {
        assert.equal(hostSeat, null)
        await retry.send({ type: 'resume', token })
        assert.equal(retry.last('error').code, 'INVALID_TOKEN')
      }
    })
}

for (const seat of [0, 1]) {
  test(`WS lobby disconnect for seat ${seat} keeps the original deadline on late restore`, { timeout: 5000 }, async t => {
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 100_000 })
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/ws' })
    t.after(() => wss.close())
    setup(t, {}, wss)
    await once(wss, 'listening')
    const dial = () => wirePeer(t, wss.address().port)
    const home = await dial(), away = await dial()
    await home.send({ type: 'create', nickname: 'Ada' })
    await away.send({ type: 'join', nickname: 'Bea', code: home.last('welcome').room.code })
    assert.equal(away.last('disconnect'), undefined)
    const peers = [home, away], sockets = [...wss.clients]
    const observer = peers[1 - seat]
    const until = Date.now() + 45_000
    async function drop(i) {
      const closed = once(sockets[i], 'close')
      peers[i].socket.terminate()
      await closed
    }
    function checkNotice(peer, remaining) {
      const notice = peer.last('disconnect')
      assert.deepEqual(notice, { v: 1, type: 'disconnect', seat, until, serverTime: Date.now() })
      assert.equal(notice.until - notice.serverTime, remaining)
    }
    await drop(seat)
    await observer.send()
    checkNotice(observer, 45_000)
    t.mock.timers.tick(10_000)
    await drop(1 - seat)
    t.mock.timers.tick(34_999)
    const restored = await dial()
    await restored.send({ type: 'resume', token: observer.last('welcome').token })
    assert.equal(restored.last('welcome').seat, 1 - seat)
    checkNotice(restored, 1)
    t.mock.timers.tick(1)
    await restored.send()
    assert.equal(restored.last('lobby').room.seats[seat], null)
  })
}

test('WS: two lost resume welcomes can retry the same credential until confirmed', { timeout: 5000 }, async t => {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/ws' })
  t.after(() => wss.close())
  const { host } = setup(t, {}, wss)
  await once(wss, 'listening')
  const dial = () => wirePeer(t, wss.address().port)
  const home = await dial()
  const away = await dial()
  await home.send({ type: 'create', nickname: 'Ada' })
  await away.send({ type: 'join', nickname: 'Bea', code: home.last('welcome').room.code })
  const { token, resumeId } = away.last('welcome')
  assert.equal(resumeId, undefined)
  async function drop(peer) {
    const serverSocket = [...wss.clients].at(-1)
    const closed = once(serverSocket, 'close')
    peer.socket.terminate()
    await closed
    await home.send()
    return home.last('disconnect').until
  }
  const until = await drop(away)
  for (let i = 0; i < 2; i++) {
    // Drop the transport before the resumed welcome can be delivered.
    let intercepted = false
    wss.once('connection', socket => {
      const send = socket.send.bind(socket)
      socket.send = frame => {
        if (JSON.parse(frame).type !== 'welcome') return send(frame)
        intercepted = true
        socket.terminate()
      }
    })
    const lost = await dial()
    const closed = once([...wss.clients].at(-1), 'close')
    lost.socket.send(JSON.stringify({ v: 1, type: 'resume', token }))
    await closed
    await home.send()
    assert.equal(intercepted, true)
    assert.ok(!lost.last('welcome'))
    assert.equal(home.last('disconnect').until, until)
  }
  const fresh = await dial()
  await fresh.send({ type: 'resume', token })
  const restored = fresh.last('welcome')
  assert.equal(restored.seat, 1)
  assert.ok(restored.token !== token)
  assert.match(restored.resumeId, /^[a-f0-9-]{36}$/)
  await fresh.send({ type: 'resumed', resumeId: restored.resumeId })
  assert.equal(fresh.last('error'), undefined)
  const stale = await dial()
  await stale.send({ type: 'resume', token })
  assert.equal(stale.last('error').code, 'INVALID_TOKEN')
  const publicFrames = JSON.stringify([home.frames, stale.frames, restored.room])
  for (const secret of [token, restored.token, restored.resumeId]) assert.ok(!publicFrames.includes(secret))
  const done = [...wss.clients, home.socket, fresh.socket, stale.socket].map(s => once(s, 'close'))
  host.close()
  await Promise.all(done)
})

test('receipts are socket-bound, idempotent and specific to the latest rotation', t => {
  const { pair, connect } = setup(t)
  const { a, b } = pair()
  const { token } = a.last('welcome')
  a.close()
  const first = connect()
  first.post('resume', { token })
  const lost = first.last('welcome')
  const other = connect('127.0.0.2')
  const probe = token => other.post('resume', { token }).code
  assert.equal(probe(token), 'ALREADY_CONNECTED')
  assert.equal(probe(lost.token), 'ALREADY_CONNECTED')
  b.post('resumed', { resumeId: lost.resumeId })
  first.post('ping', { time: 1 })
  first.close()
  const second = connect()
  second.post('resume', { token })
  const retry = second.last('welcome')
  assert.ok(retry.resumeId !== lost.resumeId && retry.token !== lost.token)
  assert.equal(probe(lost.token), 'INVALID_TOKEN')
  second.post('resumed', { resumeId: lost.resumeId })
  first.post('resumed', { resumeId: retry.resumeId })
  assert.equal(probe(token), 'ALREADY_CONNECTED')
  second.close()

  // Using the newest credential proves receipt even if its echo was lost.
  const final = connect()
  final.post('resume', { token: retry.token })
  const welcome = final.last('welcome')
  assert.equal(welcome.seat, 0)
  assert.equal(probe(token), 'INVALID_TOKEN')
  assert.equal(probe(retry.token), 'ALREADY_CONNECTED')
  final.post('resumed', { resumeId: retry.resumeId })
  assert.equal(probe(retry.token), 'ALREADY_CONNECTED')
  for (let i = 0; i < 2; i++) final.post('resumed', { resumeId: welcome.resumeId })
  assert.equal(final.last('error'), undefined)
  assert.equal(probe(retry.token), 'INVALID_TOKEN')
  assert.equal(probe(welcome.token), 'ALREADY_CONNECTED')
  final.close()
  assert.equal(probe(retry.token), 'INVALID_TOKEN')
  other.post('resume', { token: welcome.token })
  assert.equal(other.last('welcome').seat, 0)
  other.post('leave')
  for (const key of [welcome.token, other.last('welcome').token]) {
    assert.equal(connect().post('resume', { token: key }).code, 'INVALID_TOKEN')
  }
})

for (const transition of ['swap', 'rematch']) {
  test(`WS: both owners recover after lost ${transition} welcomes`, { timeout: 5000 }, async t => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/ws' })
    t.after(() => wss.close())
    let elapsed = 0
    const { host, loops, simulation } = setup(t, { monotonicNow: () => elapsed }, wss)
    await once(wss, 'listening')
    const dial = () => wirePeer(t, wss.address().port)
    const a = await dial(), b = await dial()
    await a.send({ type: 'create', nickname: 'Ada' })
    const code = a.last('welcome').room.code
    await b.send({ type: 'join', nickname: 'Bea', code })
    const owners = [a, b]
    const before = owners.map(peer => peer.last('welcome'))
    for (const msg of before) assert.equal(msg.resumeId, undefined)
    if (transition === 'rematch') {
      simulation.step = s => { s.tick++; s.phase = 'fulltime' }
      for (const peer of owners) await peer.send({ type: 'ready', ready: true })
      const { matchId } = b.last('load')
      for (const peer of owners) await peer.send({ type: 'loaded', matchId })
      loops[0].advance(1 / 60)
    }

    await a.send({ type: transition })
    // Cut each connection as the host writes the rotated welcome. Neither
    // browser can learn the new credential or its potentially changed seat.
    const closed = [...wss.clients].map(socket => {
      const send = socket.send.bind(socket)
      socket.send = frame => JSON.parse(frame).type === 'welcome' ? socket.terminate() : send(frame)
      return once(socket, 'close')
    })
    b.socket.send(JSON.stringify({ v: 1, type: transition }))
    await Promise.all(closed)
    const fresh = [await dial(), await dial()]
    const probe = await dial()
    for (const i of [1, 0]) {
      const { token } = before[i]
      await fresh[i].send({ type: 'resume', token })
      assert.equal(fresh[i].last('error')?.code, undefined)
      const { seat, room, resumeId } = fresh[i].last('welcome')
      assert.equal(seat, transition === 'swap' ? 1 - i : i)
      assert.equal(room.code, code)
      assert.equal(room.seats[seat].nickname, i === 0 ? 'Ada' : 'Bea')
      assert.equal(room.hostSeat === seat, i === 0)
      if (transition === 'rematch') {
        assert.equal(room.phase, 'loading')
        assert.equal(fresh[i].last('load').matchId, room.matchId)
        assert.notEqual(room.matchId, owners[i].last('load').matchId)
      }
      await probe.send({ type: 'resume', token })
      assert.equal(probe.last('error').code, 'ALREADY_CONNECTED')
      const receipt = { type: 'resumed', resumeId }
      await fresh[i].send(receipt, receipt)
      const echoes = fresh[i].frames.filter(m => m.type === 'resumed')
      assert.equal(echoes.length, 1)
      assert.deepEqual(Object.keys(echoes[0]).sort(), ['resumeId', 'type', 'v'])
      assert.ok(echoes[0].v === 1 && echoes[0].resumeId === resumeId)
      elapsed += 500
      await fresh[i].send(receipt, receipt)
      const repeated = fresh[i].frames.filter(m => m.type === 'resumed')
      assert.equal(repeated.length, 2)
      assert.ok(repeated[1].resumeId === resumeId)
      await probe.send({ type: 'resume', token })
      assert.equal(probe.last('error').code, 'INVALID_TOKEN')
      const publicFrames = JSON.stringify([room, probe.frames, fresh[1 - i].frames])
      for (const secret of [token, resumeId, fresh[i].last('welcome').token]) assert.ok(!publicFrames.includes(secret))
    }
    const done = [...wss.clients, ...fresh.map(p => p.socket), probe.socket].map(s => once(s, 'close'))
    host.close()
    await Promise.all(done)
  })
}

test('overlapping swaps retain one predecessor and accept only the latest owner receipt', t => {
  let elapsed = 0
  const { pair, connect } = setup(t, { monotonicNow: () => elapsed })
  const { a, b } = pair()
  const original = a.last('welcome').token
  const guest = b.last('welcome').token
  const swap = () => {
    a.post('swap')
    b.post('swap')
    return a.last('welcome')
  }
  const first = swap()
  assert.ok(first.resumeId && first.token !== original)
  // Only the guest confirmed the first rotation before the next vote.
  const confirmed = b.last('welcome')
  b.post('resumed', { resumeId: confirmed.resumeId })
  assert.ok(b.last('resumed')?.resumeId === confirmed.resumeId)
  const latest = swap()
  elapsed += 500
  b.post('resumed', { resumeId: confirmed.resumeId })
  assert.equal(b.received.filter(m => m.type === 'resumed').length, 1)
  assert.ok(latest.resumeId !== first.resumeId && latest.token === first.token)
  assert.ok(b.last('welcome').token !== confirmed.token)
  assert.equal(latest.seat, 0)
  a.post('resumed', { resumeId: first.resumeId })
  b.post('resumed', { resumeId: latest.resumeId })
  assert.ok(!a.last('resumed') && b.last('resumed')?.resumeId === confirmed.resumeId)
  const probe = connect()
  assert.equal(probe.post('resume', { token: guest }).code, 'INVALID_TOKEN')
  assert.equal(probe.post('resume', { token: confirmed.token }).code, 'ALREADY_CONNECTED')
  for (const token of [original, latest.token]) assert.equal(probe.post('resume', { token }).code, 'ALREADY_CONNECTED')
  a.close()
  probe.post('resume', { token: original })
  const recovered = probe.last('welcome')
  assert.equal(recovered.seat, 0)
  assert.equal(connect().post('resume', { token: first.token }).code, 'INVALID_TOKEN')
  probe.post('resumed', { resumeId: latest.resumeId })
  assert.ok(!probe.last('resumed'))
  probe.post('resumed', { resumeId: recovered.resumeId })
  assert.ok(probe.last('resumed')?.resumeId === recovered.resumeId)
  assert.equal(connect().post('resume', { token: original }).code, 'INVALID_TOKEN')
})

test('a live swap starts grace only on loss and retry rotations cannot reset it', t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 100000 })
  const { pair, connect } = setup(t)
  const { a, b } = pair()
  const { token } = a.last('welcome')
  a.post('swap')
  b.post('swap')
  t.mock.timers.tick(60000)
  assert.equal(connect().post('resume', { token }).code, 'ALREADY_CONNECTED')
  a.close()
  const { seat, until } = b.last('disconnect')
  assert.equal(seat, 1)
  assert.equal(until, Date.now() + 45000)
  t.mock.timers.tick(40000)
  const fresh = connect()
  fresh.post('resume', { token })
  const pending = fresh.last('welcome')
  fresh.post('swap')
  b.post('swap')
  assert.equal(fresh.last('welcome').seat, 0)
  fresh.post('resumed', { resumeId: pending.resumeId })
  fresh.close()
  assert.equal(b.last('disconnect').until, until)
  t.mock.timers.tick(4999)
  const last = connect()
  last.post('resume', { token })
  assert.equal(last.last('welcome').seat, 0)
  last.close()
  assert.equal(b.last('disconnect').until, until)
  t.mock.timers.tick(1)
  assert.equal(b.last('lobby').room.seats[0], null)
  for (const key of [token, pending.token, last.last('welcome').token]) {
    assert.equal(connect().post('resume', { token: key }).code, 'INVALID_TOKEN')
  }
})

test('a lost swap recovery echo can be repeated privately without another rotation', t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 100000 })
  let elapsed = 0
  const { pair, connect } = setup(t, { monotonicNow: () => elapsed })
  const { a, b } = pair()
  const { token } = a.last('welcome')
  a.post('swap')
  b.post('swap')
  a.close() // Swap welcome lost. Retry with the last credential the owner saw.
  const { until } = b.last('disconnect')
  t.mock.timers.tick(44000)
  const fresh = connect()
  fresh.post('resume', { token })
  const active = fresh.last('welcome')
  assert.equal(active.seat, 1)
  const receipt = { resumeId: active.resumeId }
  const send = fresh.socket.send
  fresh.socket.send = frame => {
    if (JSON.parse(frame).type !== 'resumed') return send(frame)
    fresh.socket.send = send // Lose only the first confirmation.
  }
  const count = fresh.received.length
  fresh.post('resumed', receipt)
  assert.equal(connect().post('resume', { token }).code, 'INVALID_TOKEN')
  t.mock.timers.tick(500)
  elapsed = 249
  for (let i = 0; i < 30; i++) fresh.post('resumed', receipt)
  assert.equal(fresh.received.length, count)
  elapsed = 250
  b.post('resumed', receipt)
  assert.ok(!b.last('resumed'))
  fresh.post('resumed', receipt)
  assert.equal(fresh.received.length, count + 1)
  assert.ok(fresh.last('resumed')?.resumeId === active.resumeId)
  t.mock.timers.tick(1250)
  assert.equal(Date.now(), until + 750)
  fresh.close()
  assert.equal(b.last('disconnect').until, Date.now() + 45000)
  elapsed += 500
  const retry = connect()
  retry.post('resume', { token: active.token })
  assert.equal(retry.last('welcome').seat, 1)
  retry.post('resumed', receipt)
  assert.ok(!retry.last('resumed'))
  t.mock.timers.tick(1000)
  retry.close()
  assert.equal(b.last('disconnect').until, until + 750 + 45000)
})

test('losing the final receipt echo never revives a confirmed predecessor or evicts the owner', t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 100000 })
  const { pair, connect } = setup(t)
  const { a, b } = pair()
  const { token } = a.last('welcome')
  a.close()
  t.mock.timers.tick(44000)
  const fresh = connect()
  fresh.post('resume', { token })
  const active = fresh.last('welcome')
  const send = fresh.socket.send
  let dropped = 0
  fresh.socket.send = frame => {
    if (JSON.parse(frame).type === 'resumed') dropped++
    else send(frame)
  }
  fresh.post('resumed', { resumeId: active.resumeId })
  assert.equal(dropped, 1)
  t.mock.timers.tick(60000)
  assert.equal(fresh.post('settings', { settings: { halfSeconds: 240 } }).type, 'lobby')
  assert.equal(b.last('lobby').room.settings.halfSeconds, 240)
  assert.equal(connect().post('resume', { token }).code, 'INVALID_TOKEN')
  fresh.close()
  assert.equal(b.last('disconnect').until, Date.now() + 45000)
  const retry = connect()
  assert.equal(retry.post('resume', { token }).code, 'INVALID_TOKEN')
  retry.post('resume', { token: active.token })
  assert.equal(retry.last('welcome').seat, 0)
})

test('unconfirmed retries cannot extend the original forfeit deadline', t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 100000 })
  const { pair, connect } = setup(t)
  const { a, b, load } = pair()
  load()
  const { token } = b.last('welcome')
  b.close()
  const { until } = a.last('disconnect')
  const keys = [token]
  for (const delay of [20000, 24999]) {
    t.mock.timers.tick(delay)
    const attempt = connect()
    attempt.post('resume', { token: keys.at(-1) })
    keys.push(attempt.last('welcome').token)
    attempt.close()
    assert.equal(a.last('disconnect').until, until)
    assert.equal(a.last('disconnect').serverTime, Date.now())
  }
  assert.equal(a.last('lobby').room.seats[1].connected, false)
  t.mock.timers.tick(1)
  assert.equal(a.last('lobby').room.phase, 'forfeit')
  assert.equal(a.last('lobby').room.seats[1], null)
  for (const key of keys) assert.equal(connect().post('resume', { token: key }).code, 'INVALID_TOKEN')
})

test('a provisional socket surviving the deadline cannot revive the expired credential', t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 100000 })
  const { pair, connect } = setup(t)
  const { a, b } = pair()
  const { token } = b.last('welcome')
  b.close()
  const { until } = a.last('disconnect')
  t.mock.timers.tick(44999)
  const fresh = connect()
  fresh.post('resume', { token })
  const latest = fresh.last('welcome').token
  t.mock.timers.tick(1)
  assert.equal(connect().post('resume', { token }).code, 'INVALID_TOKEN')
  assert.equal(connect().post('resume', { token: latest }).code, 'ALREADY_CONNECTED')
  fresh.close()
  assert.equal(a.last('disconnect').until, until)
  for (const key of [token, latest]) assert.equal(connect().post('resume', { token: key }).code, 'INVALID_TOKEN')
  t.mock.timers.tick(250)
  assert.equal(a.last('lobby').room.seats[1], null)
})

test('a confirmed resume grants a fresh grace period only on the next disconnect', t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 100000 })
  const { pair, connect } = setup(t)
  const { a, b } = pair()
  const { token } = b.last('welcome')
  b.close()
  t.mock.timers.tick(44000)
  const fresh = connect()
  fresh.post('resume', { token })
  const welcome = fresh.last('welcome')
  fresh.post('resumed', { resumeId: welcome.resumeId })
  fresh.close()
  assert.equal(a.last('disconnect').until, Date.now() + 45000)
  t.mock.timers.tick(1001)
  assert.equal(connect().post('resume', { token }).code, 'INVALID_TOKEN')
  const retry = connect()
  retry.post('resume', { token: welcome.token })
  assert.equal(retry.last('welcome').seat, 1)
})

for (const paused of [false, true]) {
  test(`WS heartbeat recovers a silent seat in a ${paused ? 'paused match' : 'paired lobby'}`, { timeout: 5000 }, async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/ws' })
    t.after(() => { wss.close() })
    const { host, loops, steps } = setup(t, {}, wss)
    await once(wss, 'listening')
    const port = wss.address().port
    const a = await wirePeer(t, port)
    const b = await wirePeer(t, port, { autoPong: false })
    const [idle, silent] = wss.clients
    await a.send({ type: 'create', nickname: 'Ada' })
    await b.send({ type: 'join', nickname: 'Bea', code: a.last('welcome').room.code })
    const { token } = b.last('welcome')
    if (paused) {
      for (const p of [a, b]) await p.send({ type: 'ready', ready: true })
      const { matchId } = b.last('load')
      for (const p of [a, b]) await p.send({ type: 'loaded', matchId })
      for (const p of [a, b]) await p.send({ type: 'pause' })
      assert.equal(b.last('lobby').room.phase, 'paused')
    }
    const idlePong = once(idle, 'pong')
    const missing = once(b.socket, 'ping')
    t.mock.timers.tick(10_000)
    await idlePong
    const [challenge] = await missing
    t.mock.timers.tick(9_999)
    const retry = await wirePeer(t, port)
    await retry.send({ type: 'resume', token })
    assert.equal(retry.last('error').code, 'ALREADY_CONNECTED')
    const closed = once(silent, 'close')
    const nextPong = once(idle, 'pong')
    t.mock.timers.tick(1)
    await Promise.all([closed, nextPong])
    await a.send()
    assert.equal(a.last('disconnect').seat, 1)
    assert.equal(a.last('disconnect').until, Date.now() + 45_000)
    assert.equal(a.last('lobby').room.phase, paused ? 'live' : 'lobby')
    if (paused) {
      loops[0].advance(1 / 60)
      assert.deepEqual(steps.at(-1).connected, [true, false])
    }
    await retry.send({ type: 'resume', token })
    const restored = retry.last('welcome')
    assert.equal(restored.seat, 1)
    assert.notEqual(restored.token, token)
    assert.ok(restored.room.seats.every(p => p.connected))
    if (paused) assert.equal(retry.last('snapshot').state.tick, 1)
    await retry.send({ type: 'resumed', resumeId: restored.resumeId })
    silent.emit('pong', challenge)
    silent.emit('close')
    const stale = await wirePeer(t, port)
    await stale.send({ type: 'resume', token })
    assert.equal(stale.last('error').code, 'INVALID_TOKEN')
    await a.send()
    assert.equal(a.frames.filter(m => m.type === 'disconnect').length, 1)
    assert.ok(a.last('lobby').room.seats.every(p => p.connected))
    if (paused) {
      loops[0].advance(1 / 60)
      assert.deepEqual(steps.at(-1).connected, [true, true])
    }
    // Finish both sides of the close handshake before restoring real timers.
    const done = [...wss.clients, a.socket, retry.socket, stale.socket].map(s => once(s, 'close'))
    host.close()
    await Promise.all(done)
    assert.equal(a.last('closed').reason, 'shutdown')
    assert.equal(idle.listenerCount('pong'), 0)
  })
}

test('heartbeat allows a delayed write and queued pong but ignores stale replies', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const { pair, host } = setup(t)
  const { a, b } = pair()
  const probes = []
  b.socket.ping = (data, done) => probes.push({ data, done })
  t.mock.timers.tick(10_000)
  t.mock.timers.tick(8_000)
  probes[0].done()
  t.mock.timers.tick(9_999)
  assert.equal(a.last('disconnect'), undefined)
  // Both the deadline and a matching pong are ready after a server stall.
  t.mock.timers.tick(2_000)
  b.socket.emit('pong', probes[0].data)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(probes.length, 2)
  probes[1].done()
  b.socket.emit('pong', probes[0].data)
  assert.equal(b.post('ping', { time: 7 }).type, 'pong')
  t.mock.timers.tick(10_000)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(a.last('disconnect').seat, 1)
  assert.equal(a.last('disconnect').until, Date.now() + 45_000)
  assert.equal(b.socket.listenerCount('pong'), 0)
  host.close()
})

test('a blocked ping write is bounded and its late completion cannot evict a resumed seat', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const { pair, connect, host } = setup(t)
  const { a, b } = pair()
  let written
  b.socket.ping = (_, done) => { written = done }
  t.mock.timers.tick(10_000)
  t.mock.timers.tick(10_000)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(a.last('disconnect').seat, 1)
  const fresh = connect()
  fresh.post('resume', { token: b.last('welcome').token })
  assert.equal(fresh.last('welcome').seat, 1)
  written(new Error('old socket closed'))
  t.mock.timers.tick(10_000)
  assert.equal(a.received.filter(m => m.type === 'disconnect').length, 1)
  assert.equal(a.last('lobby').room.seats[1].connected, true)
  host.close()
})

test('leave and shutdown disarm a pending heartbeat without manufacturing a disconnect', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const { pair, host } = setup(t)
  const { a, b, load } = pair()
  load()
  let written
  b.socket.ping = (_, done) => { written = done }
  t.mock.timers.tick(10_000)
  b.post('leave')
  assert.equal(a.last('snapshot').state.endReason, 'forfeit')
  t.mock.timers.tick(10_000)
  host.close()
  written()
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(30_000)
  assert.equal(a.last('disconnect'), undefined)
  assert.equal(b.socket.listenerCount('pong'), 0)
  assert.equal(a.received.filter(m => m.event?.reason === 'forfeit').length, 1)
  assert.equal(host.rooms.size, 0)
})

test('both seats sustain 60 Hz across rollback, resume and wall clock recovery', t => {
  let elapsed = 0, wall = 100000
  t.mock.method(Date, 'now', () => wall)
  t.mock.method(performance, 'now', () => elapsed)
  const { pair, connect, loops, steps } = setup(t)
  const { a, b, load } = pair()
  const id = load()
  const commands = [controls(id), controls(id)]
  let peers = [a, b]
  for (let tick = 1; tick <= 150; tick++) {
    elapsed = Math.round((tick - 1) * 1000 / 60)
    wall = 100000 + elapsed
    if (tick > 30 && tick <= 90) wall -= tick <= 60 ? 3000 : 6000
    if (tick === 31) {
      for (const peer of peers) peer.close()
      peers = peers.map((peer, seat) => {
        const fresh = connect()
        fresh.post('resume', { token: peer.last('welcome').token })
        assert.equal(fresh.last('welcome').seat, seat)
        const frame = fresh.last('snapshot')
        assert.deepEqual([frame.ack, frame.inputSeq, frame.serverTime], [30, 30, wall])
        return fresh
      })
    }
    const expected = commands.map((cmd, seat) => {
      const msg = tick === 60 ? cmd('pass', 'release', 0.4, { tick })
        : tick === 61 ? cmd('none', 'hold', 0, { tick })
        : cmd('pass', 'hold', 0.3, { tick, move: { x: seat ? -1 : 1, z: 0 } })
      peers[seat].post('input', msg)
      const first = tick < 31 ? 1 : tick < 62 ? 31 : 62
      const seconds = Math.max(0, tick - first) / 60
      const ms = elapsed - Math.round((first - 1) * 1000 / 60)
      return { ...msg.command, held: Math.max(0, Math.min(msg.command.held, seconds, ms / 1000)) }
    })
    loops[0].advance(1 / 60)
    for (const peer of peers) {
      assert.equal(peer.last('error'), undefined, 'input ' + tick)
      if (tick % 3 === 0) {
        const frame = peer.received.findLast(m => m.type === 'snapshot' || m.type === 'delta')
        assert.deepEqual([frame.ack, frame.serverTime], [tick, wall])
      }
    }
    assert.deepEqual(steps.at(-1).inputs, expected)
  }
})

test('wall clock changes cannot refill a burst, reopen edge loans or extend movement', t => {
  let elapsed = 0, wall = 100000
  t.mock.method(Date, 'now', () => wall)
  const { pair, loops, steps } = setup(t, { monotonicNow: () => elapsed })
  const { a, b, load } = pair()
  const id = load()
  const cmd = controls(id)
  for (let i = 0; i < 18; i++) a.post('input', cmd('pass'))
  a.post('input', cmd('pass', 'release'))
  a.post('input', cmd('tackle', 'press'))
  assert.equal(a.last('error'), undefined)
  b.post('input', input(id, { move: { x: 1, z: 0 }, sprint: true }))
  loops[0].advance(1 / 60)
  function limited(msg) {
    const count = a.received.length
    assert.equal(a.post('input', msg).code, 'RATE_LIMITED')
    assert.equal(a.received.length, count + 1)
  }
  for (wall of [97000, 100000, 97000, 100000, 103000]) {
    limited(cmd())
    limited(cmd('tackle', 'press'))
  }
  elapsed = 49
  limited(cmd())
  elapsed = 50
  const stop = cmd()
  a.post('input', stop)
  loops[0].advance(3 / 60)
  assert.deepEqual(steps.map(s => s.inputs[0]?.seq), [18, 19, 20, stop.command.seq])
  assert.equal(a.last('delta').ack, 20)
  elapsed = 99
  wall = 97000
  loops[0].advance(1 / 60)
  assert.equal(steps.at(-1).carry[1]?.sprint, true)
  elapsed = 100
  wall = 100000
  loops[0].advance(1 / 60)
  assert.equal(steps.at(-1).carry[1], null)
  assert.equal(a.last('delta').ack, stop.command.seq)
  assert.equal(b.last('delta').ack, 1)
})

test('returning to an earlier wall timestamp cannot replenish source or socket budgets', t => {
  let elapsed = 0, wall = 100000
  t.mock.method(Date, 'now', () => wall)
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { connect } = setup(t, { monotonicNow: () => elapsed })
  const peer = connect()
  const ping = () => peer.post('ping', { time: 1 })
  const resume = () => connect().post('resume', { token: 'invalid' })
  for (let i = 0; i < 120; i++) assert.equal(ping().type, 'pong')
  for (let i = 0; i < 12; i++) assert.equal(resume().code, 'INVALID_TOKEN')
  for (wall of [97000, 100000, 97000, 100000]) {
    assert.equal(ping().code, 'RATE_LIMITED')
    assert.equal(resume().code, 'RATE_LIMITED')
  }
  wall += 11000
  t.mock.timers.tick(250) // A wall correction must not evict the source before it refills.
  assert.equal(resume().code, 'RATE_LIMITED')
  elapsed = 10
  assert.equal(ping().type, 'pong')
  assert.equal(ping().code, 'RATE_LIMITED')
  elapsed = 200
  assert.equal(resume().code, 'INVALID_TOKEN')
  assert.equal(resume().code, 'RATE_LIMITED')
})

for (const size of [21, 26]) {
  test(`WS: through release and tackle press survive ${size}-frame bursts once per seat`, { timeout: 5000 }, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: 100000 })
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/ws' })
    t.after(() => { wss.close() })
    const { loops, simulation } = setup(t, { monotonicNow: Date.now }, wss)
    Object.assign(simulation, integrated)
    await once(wss, 'listening')
    const a = await wirePeer(t, wss.address().port)
    const b = await wirePeer(t, wss.address().port)
    await a.send({ type: 'create', nickname: 'Ada' })
    await b.send({ type: 'join', nickname: 'Bea', code: a.last('welcome').room.code })
    await a.send({ type: 'ready', ready: true })
    await b.send({ type: 'ready', ready: true })
    const { matchId } = b.last('load')
    for (const peer of [a, b]) await peer.send({ type: 'loaded', matchId })
    loops[0].advance(3)

    for (const peer of [a, b]) {
      const attacking = peer === a
      const target = new EventTarget()
      const device = createInput({ target })
      const burst = []
      for (let i = 1; i <= size; i++) {
        if (i === 1) target.dispatchEvent(Object.assign(new Event('keydown'), { code: attacking ? 'KeyI' : 'KeyW' }))
        if (i === size) target.dispatchEvent(Object.assign(new Event(attacking ? 'keyup' : 'keydown'),
          { code: attacking ? 'KeyI' : 'KeyK' }))
        const command = device.sample({ matchId, tick: 180 - size + i, attacking, dt: 1 / 60 })
        burst.push({ type: 'input', command })
      }
      device.dispose()
      const edge = burst.at(-1)
      assert.deepEqual([edge.command.action, edge.command.edge], attacking ? ['through', 'release'] : ['tackle', 'press'])
      await peer.send(...burst)
      loops[0].advance(3 / 60)
      await peer.send(edge)
    }
    loops[0].advance(6 / 60)
    await Promise.all([a.send(), b.send()])
    const acks = [a, b].map(peer => peer.frames.findLast(m => m.type === 'snapshot' || m.type === 'delta').ack)
    assert.deepEqual(acks, [size, size])
    for (const peer of [a, b]) {
      assert.equal(peer.frames.filter(m => m.code === 'RATE_LIMITED').length, size - 19)
      assert.equal(peer.last('error').code, 'STALE_SEQ')
      const events = peer.frames.filter(m => m.type === 'event').map(m => m.event)
      assert.equal(events.filter(e => e.team === 0 && e.type === 'kick' && e.kind === 'through').length, 1)
      assert.equal(events.filter(e => e.team === 1 && e.type === 'tackle').length, 1)
    }
  })
}

for (const mode of ['tap', 'orphan', 'instant', 'sparse', 'full']) {
  test(`WS seed 42 kickoff bounds shot charge at receipt: ${mode}`, { timeout: 5000 },
    /** @param {test.TestContext} t */
    async t => {
      let ms = 0
      const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/ws' })
      t.after(() => wss.close())
      const { loops, simulation } = setup(t, { monotonicNow: () => ms }, wss)
      Object.assign(simulation, integrated)
      simulation.create = config => integrated.create({ ...config, seed: 42 })
      await once(wss, 'listening')
      const a = await wirePeer(t, wss.address().port), b = await wirePeer(t, wss.address().port)
      await a.send({ type: 'create', nickname: 'Ada' })
      await b.send({ type: 'join', nickname: 'Bea', code: a.last('welcome').room.code })
      for (const p of [a, b]) await p.send({ type: 'ready', ready: true })
      const { matchId } = a.last('load')
      for (const p of [a, b]) await p.send({ type: 'loaded', matchId })
      const cmd = controls(matchId)
      const advance = (n = 1) => {
        ms += n * 1000 / 60
        loops[0].advance(n / 60)
      }
      advance(181)
      const charged = mode === 'full' || mode === 'sparse'
      const shot = (edge = 'release', held = 0.85) => ({ type: 'input',
        ...cmd('shot', edge, held, { tick: 182, aim: { x: 1, z: 0 } }) })
      if (charged || mode === 'instant') await a.send(shot('press', charged ? 0 : 60))
      if (mode === 'full') {
        advance(12)
        await a.send(shot('hold', 0.2), shot('hold', 60))
        advance(39)
        await a.send()
        assert.ok(!a.frames.some(m => m.event?.type === 'kick'))
      }
      if (mode === 'sparse') advance(51)
      const release = shot('release', mode === 'tap' ? 0 : 0.85)
      await a.send(release)
      // Neither time spent waiting for a tick nor time draining queued edges counts.
      ms += 1000
      advance(mode === 'instant' ? 2 : 1)
      await Promise.all([a.send(release), b.send()])
      assert.equal(a.last('error').code, 'STALE_SEQ')
      assert.equal(a.last('snapshot').ack, release.command.seq)
      for (const peer of [a, b]) {
        const { state } = peer.last('snapshot')
        assert.equal(state.tick, charged ? 233 : mode === 'instant' ? 183 : 182)
        assert.equal(state.phase, 'live')
        assert.ok(Math.abs(state.ball.vel.x - (charged ? 32.768 : 16.929)) < 0.001)
        assert.equal(peer.frames.filter(m => m.event?.type === 'kick').length, 1)
      }
    })
}

for (const side of [0, 1]) {
  test(`seat ${side} earns live kick power only between accepted receipts`, /** @param {test.TestContext} t */ t => {
    let ms = 0, tick = 0
    const { pair, loops, steps } = setup(t, { monotonicNow: () => ms })
    const { a, b, load } = pair()
    const peer = [a, b][side], cmd = controls(load())
    const advance = (ticks = 1, elapsed = ticks * 1000 / 60) => {
      ms += elapsed
      tick += ticks
      loops[0].advance(ticks / 60)
    }
    const send = (action = 'shot', edge = 'press', held = 60) => {
      const msg = cmd(action, edge, held, { tick })
      assert.notEqual(peer.post('input', msg).type, 'error')
    }
    const check = (held = 0) => {
      advance()
      assert.equal(steps.at(-1).authoritativeHeld, true)
      assert.ok(Math.abs(steps.at(-1).inputs[side].held - held) < 1e-10)
    }
    for (const action of ['pass', 'driven', 'through', 'loft', 'cross', 'cutback', 'oneTwo',
      'shot', 'placed', 'power', 'chip', 'volley', 'header']) {
      send(action, 'release')
      check()
      send(action, 'hold')
      advance(9, 150)
      assert.equal(steps.at(-9).inputs[side].held, 0)
      send(action, 'release')
      check(0.15)
    }
    for (const [ticks, elapsed, claim, expected] of [
      [0, 850, 1, 0], [51, 0, 1, 0], [9, 149, 1, 0.149], [6, 850, 1, 0.1],
      [42, 700, 1, 0.7], [108, 1800, 1.8, 0.7], [12, 200, 0.0126, 0.0126]
    ]) {
      send()
      advance(ticks, elapsed)
      send('shot', 'release', claim)
      if (!ticks) check()
      check(expected)
    }
    for (const [action, edge] of [['cancel', 'press'], ['none', 'hold'], ['pass', 'hold'],
      ['switch', 'press'], ['shot', 'release'], ['shot', 'press']]) {
      send()
      advance(15)
      send(action, edge)
      send('shot', 'release')
      advance()
      check()
    }

    // At 30 Hz a continuing press reaches full power once, without
    // accumulating client jitter or triggering an automatic release.
    const s = steps.at(-1).state
    s.phase = 'restart'
    s.restart = { kind: 'direct', team: side, preparedTick: s.tick, takerId: s.selected[side] }
    for (let i = 0; i <= 108; i += 2) {
      send('shot', !i ? 'press' : i === 108 ? 'release' : 'hold', i / 60)
      advance(2)
      const applied = steps.at(-2).inputs[side]
      assert.equal(applied.edge === 'release', i === 108)
      assert.ok(Math.abs(applied.held - Math.min(0.85, i / 60)) < 1e-10)
      assert.equal(steps.at(-1).inputs[side], null)
    }
  })
}

test('only admitted samples affect charge, including a real sequence-zero neutral', /** @param {test.TestContext} t */ t => {
  let ms = 0
  const { pair, loops, steps } = setup(t, { monotonicNow: () => ms })
  const { a, b, load } = pair()
  const matchId = load()
  const advance = (n = 1) => {
    ms += n * 1000 / 60
    loops[0].advance(n / 60)
  }
  const neutral = input(matchId, { action: 'none', edge: 'hold', seq: 0, held: 0 })
  a.post('input', neutral)
  advance()
  advance()
  assert.deepEqual(steps[0].inputs, [neutral.command, null])
  assert.deepEqual(steps[1].inputs, [null, null])
  assert.equal(steps[1].carry[0].playerId, steps[0].state.selected[0])
  assert.ok(steps.every(s => s.authoritativeHeld === true))
  const press = input(matchId, { action: 'shot', edge: 'press' })
  a.post('input', press)
  advance(6)
  assert.equal(a.post('input', press).code, 'STALE_SEQ')
  assert.equal(a.post('input', input(matchId, { seq: 2, action: 'cancel', tick: 999 })).code, 'STALE_TICK')
  assert.equal(b.post('input', input('wrong', { action: 'shot', edge: 'press' })).code, 'STALE_MATCH')
  for (const p of [a, b]) p.post('input', input(matchId, { seq: 2, action: 'shot', held: 1 }))
  advance()
  assert.deepEqual([0, 1].map(i => steps.at(-1).inputs[i].held), [0.1, 0])

  const cmd = controls(matchId)
  for (let seq = 3; seq <= 10; seq++) b.post('input', cmd('switch', 'press', 0, { seq }))
  assert.equal(b.post('input', cmd('pass', 'press', 0, { seq: 11 })).code, 'RATE_LIMITED')
  advance(9)
  b.post('input', cmd('pass', 'release', 0.7, { seq: 12 }))
  advance()
  assert.equal(steps.at(-1).inputs[1].held, 0)
})

test('paused and reloaded seats lose old wind-ups and can immediately start fresh ones', /** @param {test.TestContext} t */ t => {
  let ms = 0
  const { pair, connect, steps, loops } = setup(t, { monotonicNow: () => ms })
  const { a, b, load } = pair()
  const id = load()
  const peers = [a, b], commands = [controls(id), controls(id)]
  const advance = (n = 1) => {
    ms += n * 1000 / 60
    loops[0].advance(n / 60)
  }
  const send = (edge = 'press') => peers.forEach((p, i) => p.post('input', commands[i]('pass', edge, 0.8)))
  for (const mode of ['pause', 'immediate', 'AI']) {
    send()
    advance(9)
    if (mode === 'pause') {
      a.post('pause')
      b.post('pause')
      advance(60)
      assert.equal(a.post('input', commands[0]('pass', 'hold')).code, 'NOT_PLAYING')
      a.post('pause')
    } else {
      const side = mode === 'immediate' ? 0 : 1
      const old = peers[side]
      old.post('input', commands[side]('pass', 'hold', 1))
      old.close()
      if (mode === 'AI') advance(3)
      const fresh = peers[side] = connect()
      fresh.post('resume', { token: old.last('welcome').token })
      assert.equal(fresh.last('welcome').seat, side)
      fresh.post('resumed', { resumeId: fresh.last('welcome').resumeId })
    }
    send('release')
    advance()
    const expected = mode === 'pause' ? [0, 0] : mode === 'immediate' ? [0, 0.15] : [0.2, 0]
    assert.deepEqual([0, 1].map(i => steps.at(-1).inputs[i].held), expected)
    send()
    advance(6)
    send('release')
    advance()
    assert.deepEqual([0, 1].map(i => steps.at(-1).inputs[i].held), [0.1, 0.1])
  }
})

for (const side of /** @type {const} */ ([0, 1])) {
  for (const mode of ['uninterrupted', 'snapshot', 'opponent disconnect', 'pause', 'reconnect', 'cancel', 'switch']) {
    test(`seat ${side} buffered receiving pass, ${mode}`, /** @param {test.TestContext} t */ t => {
      const { host, pair, connect, loops, simulation } = setup(t)
      const sign = side ? -1 : 1
      simulation.create = config => {
        const s = integrated.create({ ...config, seed: 42 })
        s.phase = 'live'
        s.restart = null
        s.possession = null
        // Isolate a receiver and an incoming ball just outside kicking range.
        const receiver = s.players[side * 11 + 8]
        for (const [i, p] of s.players.entries()) {
          p.pos = p === receiver ? { x: 0, z: 0 } : { x: (i % 11 - 5) * 7, z: p.team ? -29 : 29 }
          p.home = { ...p.pos }
        }
        receiver.facing = { x: sign, z: 0 }
        s.selected[side] = receiver.id
        s.ball.pos = { x: 2.35 * sign, y: 0.11, z: 0 }
        s.ball.vel = { x: -5 * sign, y: 0, z: 0 }
        return s
      }
      simulation.step = hostStep
      const { a, b, code, load } = pair()
      const matchId = load(), match = host.rooms.get(code).match
      const s = match.state, receiver = s.players[side * 11 + 8]
      const [owner, opponent] = side ? [b, a] : [a, b]
      const loop = loops[0]
      loop.advance(12 / 60)
      const tap = { tick: 13, seq: 1, action: 'pass', edge: 'release', held: 0,
        move: { x: 0, z: 0 }, aim: { x: sign, z: 0 } }
      owner.post('input', input(matchId, tap))
      loop.advance(1 / 60)
      assert.equal(s.selected[side], receiver.id)
      assert.equal(receiver.pendingStrike?.tick, 13)

      // Check the scope of clear before AI gets another simulation step.
      const teammate = s.players[side * 11 + 7]
      const buffered = receiver.pendingStrike
      teammate.pendingStrike = buffered
      if (mode === 'snapshot') match.restore(side)
      if (mode === 'opponent disconnect') opponent.close()
      if (mode === 'pause') {
        a.post('pause')
        b.post('pause')
        loop.advance(3)
        assert.equal(s.tick, 13)
        a.post('pause')
      }
      if (mode === 'reconnect') {
        owner.close()
        const fresh = connect()
        fresh.post('resume', { token: owner.last('welcome').token })
        const snapshot = fresh.last('snapshot')
        assert.deepEqual([snapshot.state.tick, snapshot.ack, snapshot.inputSeq], [13, 1, 1])
        fresh.post('resumed', { resumeId: fresh.last('welcome').resumeId })
      }
      assert.equal(teammate.pendingStrike, buffered)
      delete teammate.pendingStrike
      if (mode === 'cancel' || mode === 'switch') {
        const press = { ...tap, action: mode, edge: 'press', aim: { x: 0, z: 0 } }
        owner.post('input', input(matchId, { ...press, tick: 14, seq: 2 }))
        loop.advance(1 / 60)
        if (mode === 'switch') {
          assert.notEqual(s.selected[side], receiver.id)
          owner.post('input', input(matchId, { ...press, tick: 15, seq: 3 }))
          loop.advance(1 / 60)
          assert.equal(s.selected[side], receiver.id)
        }
      }
      loop.advance((21 - s.tick) / 60)
      assert.equal(s.tick, 21)
      const uninterrupted = ['uninterrupted', 'snapshot', 'opponent disconnect'].includes(mode)
      assert.deepEqual(s.lastTouch && [s.lastTouch.kind, s.lastTouch.tick, s.lastTouch.playerId],
        uninterrupted ? ['pass', 20, receiver.id] : null)
      assert.equal(receiver.pendingStrike, undefined)
    })
  }

  // Mirror the same Ban → Osk kickoff. A hold on input tick 370 traps
  // the pass at simulation tick 371. A release instead shoots first time.
  for (const queued of [false, true]) {
    for (const release of queued ? [369, 370] : [369, 370, 371, 372, 380]) {
      test(`seat ${side} keeps shot charge through reception, release ${release}, queued ${queued}`,
        /** @param {test.TestContext} t */ t => {
          let ms = 0, applied = -1
          const { pair, loops, simulation } = setup(t, { monotonicNow: () => ms })
          simulation.create = config => {
            const s = integrated.create({ ...config, seed: 42 })
            if (!s.restart) throw new Error('Missing opening kickoff')
            s.restart.team = side
            return s
          }
          simulation.step = (...args) => {
            const c = args[1][side]
            if (c?.action === 'shot' && c.edge === 'release') applied = c.held
            hostStep(...args)
          }
          const { a, b, load } = pair()
          if (side) {
            a.post('choose', { clubId: 'VGR' })
            b.post('choose', { clubId: 'CBA' })
          }
          const matchId = load(), sign = side ? -1 : 1
          const [owner, opponent] = side ? [b, a] : [a, b]
          loops[0].advance(183 / 60)
          for (let i = 183; i < 420; i++) {
            ms = i * 1000 / 60
            const neutral = { tick: i, seq: queued ? 3 * i : i, move: { x: 0, z: 0 }, aim: { x: 0, z: 0 },
              action: 'none', edge: 'hold', held: 0 }
            opponent.post('input', input(matchId, neutral))
            const pass = i >= 244 && i <= 256
            if (pass || (i >= 335 && i <= release)) {
              const start = pass ? 244 : 335, end = pass ? 256 : release
              const kick = { ...neutral, action: pass ? 'pass' : 'shot', aim: { x: pass ? -sign : sign, z: 0 },
                held: (i - start) / 60, edge: i === start ? 'press' : i === end ? 'release' : 'hold' }
              if (queued && i === release) owner.post('input', input(matchId, { ...kick, seq: 3 * i - 1, edge: 'hold' }))
              owner.post('input', input(matchId, kick))
            } else owner.post('input', input(matchId, neutral))
            loops[0].advance(1 / 60)
          }
          assert.ok(!owner.last('error') && !opponent.last('error'))
          assert.ok(Math.abs(applied - Math.min(0.7, (release - 335) / 60)) < 1e-10, `held=${applied}`)
          const shotTick = release + (queued ? 2 : 1)
          const kicks = owner.received.filter(m => m.event?.type === 'kick' && m.event.team === side)
          assert.deepEqual(kicks.map(({ event: e }) => [e.tick, e.playerId, e.kind]), [
            [257, 'CBA-ban', 'pass'],
            ...(shotTick > 371 ? [[371, 'CBA-osk', 'dribble']] : []),
            [shotTick, 'CBA-osk', 'shot']
          ])
        })
    }
  }

  test(`seat ${side} cannot retain queued power across a turnover or a different receiver`,
    /** @param {test.TestContext} t */ t => {
      let ms = 0
      const { pair, loops, steps } = setup(t, { monotonicNow: () => ms })
      const { a, b, load } = pair()
      const owner = [a, b][side], cmd = controls(load())
      const advance = (n = 1) => {
        ms += n * 1000 / 60
        loops[0].advance(n / 60)
      }
      advance()
      const s = steps[0].state
      const receiver = s.selected[side], teammate = s.nextSelected[side]
      const incoming = { team: side, playerId: teammate, kind: 'pass' }
      const opponent = { team: 1 - side, playerId: s.selected[1 - side], kind: 'pass' }
      const reception = { team: side, playerId: receiver, kind: 'dribble' }
      for (const change of ['missing', 'opponent pass', 'other receiver', 'loose', 'opponent touch', 'opponent control', 'handoff']) {
        s.possession = null
        s.lastTouch = change === 'missing' ? null : change === 'opponent pass' ? opponent : incoming
        owner.post('input', cmd('shot', 'press'))
        advance(6)
        s.lastTouch = change === 'other receiver' ? incoming : reception
        s.possession = side
        advance()
        owner.post('input', cmd('shot', 'hold', 1))
        owner.post('input', cmd('shot', 'release', 1))
        if (change === 'loose') s.possession = null
        if (change === 'opponent touch') s.lastTouch = opponent
        if (change === 'opponent control') s.possession = 1 - side
        if (change === 'handoff') s.selected[side] = teammate
        advance()
        assert.equal(steps.at(-1).inputs[side].held, 0, change)
        s.selected[side] = receiver
        s.possession = side
        s.lastTouch = reception
        advance()
        assert.equal(steps.at(-1).inputs[side].held, 0, change)
      }
    })
}

test('lost control invalidates queued charge even if the player is selected again', /** @param {test.TestContext} t */ t => {
  let ms = 0
  const { pair, loops, steps } = setup(t, { monotonicNow: () => ms })
  const { a, load } = pair()
  const cmd = controls(load())
  const advance = (n = 1) => {
    ms += n * 1000 / 60
    loops[0].advance(n / 60)
  }
  advance()
  const s = steps[0].state
  const previous = s.selected[0]
  for (const field of /** @type {const} */ (['phase', 'period', 'selected', 'possession', 'ball', 'restart'])) {
    const original = s[field]
    const changed = { phase: 'stoppage', period: 2, selected: [clubs[0].xi[1], s.selected[1]],
      possession: 1, ball: { ...s.ball, heldBy: s.selected[1] }, restart: { kind: 'direct', team: 0 } }
    a.post('input', cmd('power', 'press'))
    advance(12)
    a.post('input', cmd('power', 'hold', 0.2))
    a.post('input', cmd('power', 'release', 0.2))
    s[field] = changed[field]
    advance()
    assert.equal(steps.at(-1).inputs[0].held, 0)
    s[field] = original
    advance()
    assert.equal(steps.at(-1).inputs[0].held, 0)
  }
  s.phase = 'countdown'
  a.post('input', cmd('shot', 'press'))
  advance(9)
  s.phase = 'restart'
  s.restart = { kind: 'direct', team: 0, preparedTick: s.tick, takerId: previous }
  a.post('input', cmd('shot', 'release', 0.7))
  advance()
  assert.equal(steps.at(-1).inputs[0].held, 0)
  a.post('input', cmd('shot', 'press'))
  advance(9)
  s.restart.takerId = clubs[0].xi[1]
  advance()
  s.restart.takerId = previous
  a.post('input', cmd('shot', 'release', 0.7))
  advance()
  assert.equal(steps.at(-1).inputs[0].held, 0)
})

test('a delayed kickoff release 20 uses the original charge once despite a second release 25', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const { pair, loops, simulation } = setup(t, { monotonicNow: Date.now })
  const consumed = []
  simulation.create = integrated.create
  simulation.step = (...args) => {
    const [s, commands] = args
    hostStep(...args)
    if (commands[0]) consumed.push([s.tick, commands[0].seq])
  }
  const { a, b, load } = pair()
  const matchId = load()
  const loop = loops[0]
  loop.advance(205 / 60)
  const send = (seq, edge, held, action = 'pass') =>
    a.post('input', input(matchId, { tick: 205, seq, action, edge, held, aim: { x: -1, z: 0 } }))
  send(1, 'press', 1 / 60)
  loop.advance(19 / 60)
  t.mock.timers.tick(317)
  for (let seq = 2; seq <= 19; seq++) send(seq, 'hold', seq / 60)
  send(20, 'release', 19 / 60)
  assert.equal(send(21, 'hold', 0, 'none').code, 'RATE_LIMITED')
  send(22, 'press', 1 / 60)
  loop.advance(1 / 60)
  assert.equal(a.last('delta').ack, 19)
  t.mock.timers.tick(21)
  assert.equal(send(23, 'hold', 2 / 60).code, 'RATE_LIMITED')
  loop.advance(1 / 60)
  const live = a.last('snapshot')
  assert.deepEqual([live.state.phase, live.ack, live.inputSeq], ['live', 20, 22])
  const { x, z } = live.state.ball.vel
  assert.ok(Math.abs(Math.hypot(x, z) - 12.543) < 0.01)
  t.mock.timers.tick(9)
  assert.equal(send(24, 'hold', 3 / 60).code, 'RATE_LIMITED')
  loop.advance(1 / 60)
  t.mock.timers.tick(20)
  send(25, 'release', 3 / 60)
  loop.advance(13 / 60)
  assert.deepEqual(consumed, [[206, 1], [225, 19], [226, 20], [227, 22], [228, 25]])
  assert.equal(a.last('delta').ack, 25)
  for (const peer of [a, b]) assert.deepEqual(peer.received.filter(m => m.event?.type === 'kick')
    .map(m => m.event.tick), [226])
})

test('only validated action edges can borrow, and the next two refills repay the debt', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const { pair, loops, steps } = setup(t, { monotonicNow: Date.now })
  const { a, b, load } = pair()
  const matchId = load()
  const cmd = controls(matchId)
  for (let i = 0; i < 18; i++) a.post('input', cmd('rush'))
  for (const action of ['none', 'rush', 'pass']) {
    assert.equal(a.post('input', cmd(action)).code, 'RATE_LIMITED')
  }
  assert.equal(a.post('input', cmd('none', 'press')).code, 'RATE_LIMITED')
  for (const [invalid, code] of [
    [{ matchId: 'old' }, 'STALE_MATCH'], [{ seq: 18 }, 'STALE_SEQ'], [{ tick: 999 }, 'STALE_TICK'],
    [{ team: 1 }, 'INVALID_INPUT'], [{ score: [1, 0] }, 'INVALID_INPUT'], [{ held: -1 }, 'INVALID_INPUT']
  ]) assert.equal(a.post('input', cmd('pass', 'release', 0, invalid)).code, code)
  const cancel = cmd('cancel', 'press')
  a.post('input', cancel)
  assert.equal(a.post('input', cancel).code, 'STALE_SEQ')
  const tackle = cmd('tackle', 'press')
  a.post('input', tackle)
  for (let i = 0; i < 30; i++) assert.equal(a.post('input', cmd('switch', 'press')).code, 'RATE_LIMITED')
  loops[0].advance(3 / 60)
  assert.deepEqual(steps.map(s => s.inputs[0]?.seq), [18, cancel.command.seq, tackle.command.seq])
  assert.equal(a.last('delta').ack, tackle.command.seq)
  assert.equal(b.last('delta').ack, -1)
  assert.deepEqual(steps.at(-1).state.score, [0, 0])
  t.mock.timers.tick(49)
  assert.equal(a.post('input', cmd()).code, 'RATE_LIMITED')
  t.mock.timers.tick(1)
  const stop = cmd()
  a.post('input', stop)
  loops[0].advance(3 / 60)
  assert.equal(a.last('delta').ack, stop.command.seq)
  assert.equal(a.post('input', cmd('switch', 'press')).code, 'RATE_LIMITED')
})

test('repeated bursts cannot sustain more than 60 samples per second after borrowing', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const { pair, loops } = setup(t, { monotonicNow: Date.now })
  const { a, load } = pair()
  const cmd = controls(load())
  let sent = 0
  for (let burst = 0; burst <= 20; burst++) {
    // Alternate coalesced movement with real edges, offering 100/s after
    // the initial burst. Each interval repays both edges before admitting more.
    const count = burst ? 10 : 20
    for (let i = 0; i < count; i++) {
      const msg = i < count - 2 ? cmd() : cmd('pass', i === count - 2 ? 'press' : 'release')
      msg.command.tick = burst * 6 + 1
      a.post('input', msg)
      sent++
    }
    const rejected = a.received.filter(m => m.type === 'error')
    assert.ok(rejected.every(m => m.code === 'RATE_LIMITED'))
    assert.equal(sent - rejected.length, 20 + 6 * burst)
    loops[0].advance(6 / 60)
    assert.equal(a.last('delta').ack, sent)
    t.mock.timers.tick(100)
  }
})

test('a borrowed edge cannot displace a queued action or overdraw the distinct action limit', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const { pair, steps, loops } = setup(t, { monotonicNow: Date.now })
  const { a, load } = pair()
  const cmd = controls(load())
  for (let i = 0; i < 12; i++) a.post('input', cmd())
  for (let i = 0; i < 6; i++) a.post('input', cmd('switch', 'press'))
  a.post('input', cmd('cancel', 'press'))
  for (let i = 0; i < 2; i++) {
    assert.match(a.post('input', cmd('tackle', 'press')).message, /queued/)
  }
  loops[0].advance(9 / 60)
  assert.deepEqual(steps.map(s => s.inputs[0]?.seq), [12, 13, 14, 15, 16, 17, 18, 19, undefined])
  assert.equal(a.post('input', cmd('tackle', 'press')).code, 'RATE_LIMITED')
  loops[0].advance(3 / 60)
  assert.equal(a.last('delta').ack, 19)
})

test('a fresh socket cannot reset debt or replay queued edges, a rematch starts fresh', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const { pair, connect, steps, loops, simulation } = setup(t, { monotonicNow: Date.now })
  const { a, b, load } = pair()
  const cmd = controls(load())
  for (let i = 0; i < 18; i++) a.post('input', cmd())
  a.post('input', cmd('shot', 'press'))
  const release = cmd('shot', 'release')
  a.post('input', release)
  a.close()
  const fresh = connect()
  fresh.post('resume', { token: a.last('welcome').token })
  const restored = fresh.last('snapshot')
  assert.deepEqual([restored.ack, restored.inputSeq], [-1, 20])
  assert.equal(fresh.post('input', cmd('tackle', 'press')).code, 'RATE_LIMITED')
  const step = simulation.step
  simulation.step = (...args) => { step(...args); args[0].phase = 'fulltime' }
  loops[0].advance(1 / 60)
  assert.deepEqual(steps[0].inputs, [null, null])
  simulation.step = step
  fresh.post('rematch')
  b.post('rematch')
  const { matchId } = fresh.last('load')
  for (const peer of [fresh, b]) peer.post('loaded', { matchId })
  assert.equal(fresh.last('snapshot').inputSeq, -1)
  assert.equal(fresh.post('input', release).code, 'STALE_MATCH')
  fresh.post('input', input(matchId, { seq: 1, action: 'pass', edge: 'press' }))
  loops[1].advance(3 / 60)
  assert.equal(fresh.last('delta').ack, 1)
  assert.equal(steps[1].inputs[0].action, 'pass')
})

test('paced and retransmitted holds after the same observed press yield one identical impulse and consumed ACKs', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const { pair, loops, simulation } = setup(t, { monotonicNow: Date.now })
  Object.assign(simulation, integrated)

  function kickoff(size, paced) {
    const { a, b, load } = pair()
    const command = controls(load())
    const loop = loops.at(-1)
    loop.advance(3)
    const advance = () => {
      t.mock.timers.tick(17)
      loop.advance(1 / 60)
    }
    const burst = []
    // Seven movement updates before the short tap in the 11-frame case.
    const moves = size === 11 ? 7 : 0
    for (let i = 0; i < moves; i++) burst.push(command('none', 'hold', 0, { move: { x: 1, z: 0 } }))
    burst.push(command('pass', 'press', 1 / 60))
    while (burst.length < size - 2) burst.push(command('pass', 'hold', (burst.length - moves + 1) / 60))
    const release = command('pass', 'release', (size - moves - 2) / 60)
    burst.push(release, command())
    for (const msg of burst) {
      msg.command.tick = 181 + Math.floor((msg.command.seq - 1) / 3) * 3
      a.post('input', msg)
      if (paced || msg.command.seq <= moves + 1) advance()
      else if (msg === burst[moves + 1]) {
        // Later holds and release bunch together, after real time on the host.
        for (let i = 0; i < size - moves - 3; i++) advance()
      }
    }
    if (!paced) {
      for (let i = 0; i < 6; i++) advance()
    }
    for (let i = 0; i < 3; i++) advance()
    assert.equal(a.last('error'), undefined)
    const live = a.last('snapshot')
    assert.equal(live.state.phase, 'live')
    assert.equal(live.ack, size - 1)
    assert.equal(a.last('delta').ack, size)
    assert.equal(b.last('delta').ack, -1)
    assert.equal(a.post('input', release).code, 'STALE_SEQ')
    for (let i = 0; i < 6; i++) advance()
    for (const peer of [a, b]) {
      assert.equal(peer.received.filter(m => m.event?.type === 'kick').length, 1)
    }
    return live.state.ball.vel
  }

  for (const size of [10, 11, 18]) assert.deepEqual(kickoff(size, false), kickoff(size, true))
})

test('coalescing keeps the newest values, cancel, neutral and distinct same-action presses in order', t => {
  const { pair, loops, steps } = setup(t, { monotonicNow: () => 0 })
  const { a, load } = pair()
  const cmd = controls(load())
  const press = cmd('shot', 'press')
  const holds = Array.from({ length: 10 }, (_, i) =>
    cmd('shot', 'hold', 0.1, { aim: { x: i / 10, z: 0 } }))
  const cancel = cmd('cancel', 'press')
  const neutral = cmd()
  const again = cmd('shot', 'press')
  const short = cmd('shot', 'hold', 1 / 60)
  const release = cmd('shot', 'release', 1 / 60)
  const next = cmd('pass', 'press')
  for (const msg of [press, ...holds, cancel, neutral, again, short, release, next]) a.post('input', msg)
  assert.equal(a.last('error'), undefined)
  loops[0].advance(3 / 60)
  assert.equal(a.last('delta').ack, cancel.command.seq)
  loops[0].advance(6 / 60)
  const expected = [press, holds.at(-1), cancel, neutral, again, short, release, next]
  assert.deepEqual(steps.map(s => s.inputs[0]), [...expected.map(m => ({ ...m.command, held: 0 })), null])
  assert.equal(a.last('delta').ack, next.command.seq)
  assert.ok(steps.every(s => s.inputs[1] === null))
})

test('seed 42: paired and steady delivery produce the same 120-tick away sprint', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const { pair, loops, simulation } = setup(t, { monotonicNow: Date.now })
  let state
  Object.assign(simulation, integrated)
  simulation.create = config => {
    state = integrated.create({ ...config, seed: 42 })
    return state
  }
  function run(batch) {
    const { a, b, load } = pair()
    const matchId = load()
    const loop = loops.at(-1)
    loop.advance(3)
    a.post('input', input(matchId, { tick: 181, action: 'pass', edge: 'press', held: 0 }))
    loop.advance(45 / 60)
    t.mock.timers.tick(750)
    a.post('input', input(matchId, { tick: 226, seq: 2, action: 'pass', edge: 'release',
      held: 0.75, aim: { x: -1, z: -1 }, move: { x: 0, z: 0 } }))
    loop.advance(1 / 60)
    assert.equal(state.phase, 'live')
    assert.equal(state.selected[1], 'VGR-ves')
    const player = state.players.find(p => p.id === state.selected[1])
    const start = { ...player.pos }
    for (let i = 0; i < 120; i += batch) {
      for (let n = 1; n <= batch; n++) {
        b.post('input', input(matchId, { tick: 226 + i + n, seq: i + n, action: 'none',
          edge: 'hold', held: 0, move: { x: -1, z: 0 }, aim: { x: -1, z: 0 }, sprint: true }))
      }
      loop.advance(batch / 60)
      t.mock.timers.tick(Math.round((i + batch) * 1000 / 60) - Math.round(i * 1000 / 60))
    }
    assert.equal(b.last('error'), undefined)
    assert.equal(state.events.filter(e => e.type === 'kick').length, 1)
    return Math.hypot(player.pos.x - start.x, player.pos.z - start.z)
  }
  const steady = run(1), paired = run(2)
  t.diagnostic(`VGR-ves sprint: steady ${steady.toFixed(4)} m, paired ${paired.toFixed(4)} m`)
  assert.ok(steady > 11)
  assert.equal(paired, steady)
})

test('shield with D and Up gives B03 identical movement and facing at 60, 30 and 20 Hz', t => {
  let elapsed = 0
  const { pair, loops, steps } = setup(t, { monotonicNow: () => elapsed })
  function run(interval) {
    const { a, load } = pair()
    const matchId = load()
    const initial = a.last('snapshot').state
    const p = initial.players.find(player => player.id === initial.selected[0])
    const target = new EventTarget()
    const device = createInput({ target })
    t.after(() => device.dispose())
    for (const code of [device.getBindings().shield.key, 'KeyD', 'ArrowUp']) {
      target.dispatchEvent(Object.assign(new Event('keydown'), { code }))
    }
    for (let tick = 1; tick <= 60; tick++) {
      if ((tick - 1) % interval === 0) {
        a.post('input', { command: device.sample({ matchId, tick, attacking: true }) })
      }
      loops.at(-1).advance(1 / 60)
      const { inputs, carry } = steps.at(-1)
      if (!inputs[0]) assert.equal(carry[0]?.playerId, p.id)
      // Exercise the host's movement data without routing it to action planners.
      movePlayer(p, inputs[0] ?? carry[0], { tick, dt: 1 / 60 })
      elapsed += 1000 / 60
    }
    assert.equal(a.last('error'), undefined)
    assert.equal(a.last('snapshot').ack, 60 / interval)
    t.diagnostic(`${60 / interval} Hz yaw ${(Math.atan2(p.facing.z, p.facing.x) * 180 / Math.PI).toFixed(2)}°`)
    return p
  }
  const steady = run(1)
  assert.deepEqual(steady.facing, { x: 0, z: -1 })
  assert.deepEqual(run(2), steady)
  assert.deepEqual(run(3), steady)
})

test('only a held outfield shield carries aim, including a stationary turn', t => {
  const { pair, loops, steps } = setup(t, { monotonicNow: () => 0 })
  const { a, b, load } = pair()
  const matchId = load()
  const cmd = controls(matchId)
  const aim = { x: 0, z: -1 }, move = { x: 1, z: 0 }
  const game = a.last('snapshot').state
  const playerId = game.selected[0]
  function gap(msg) {
    a.post('input', msg)
    loops[0].advance(2 / 60)
    assert.deepEqual(steps.at(-1).inputs, [null, null])
    return steps.at(-1).carry[0]
  }
  const still = gap(cmd('none', 'hold', 0, { shield: true, aim }))
  assert.deepEqual(still, { playerId, move: { x: 0, z: 0 }, sprint: false, shield: true, aim })
  still.aim.z = 1
  loops[0].advance(1 / 60)
  assert.deepEqual(steps.at(-1).carry[0].aim, aim)
  assert.equal(gap(cmd('none', 'hold', 0, { aim, shield: false })), null)
  assert.equal(gap(cmd('none', 'hold', 0, { aim: { x: 0, z: 0 }, shield: true })), null)
  for (const [action, edge] of [['none', 'release'], ['pass', 'hold'], ['shot', 'release'], ['tackle', 'press']]) {
    assert.deepEqual(gap(cmd(action, edge, 0, { shield: true, move, aim })), { playerId, move, sprint: false })
  }
  const keeper = game.players.find(p => p.team === 0 && p.position === 'GK')
  steps.at(-1).state.selected[0] = keeper.id
  assert.deepEqual(gap(cmd('none', 'hold', 0, { shield: true, aim, move })),
    { playerId: keeper.id, move, sprint: false })
  assert.ok(!a.last('error') && !b.last('error'))
})

for (const team of [0, 1]) {
  test(`a stand-in keeper on team ${team} receives fresh controls but no shield or aim in gaps`, t => {
    let elapsed = 0
    const { pair, loops, steps, simulation } = setup(t, { monotonicNow: () => elapsed })
    simulation.create = config => {
      const s = integrated.create({ ...config, seed: 42 })
      Object.assign(s, { phase: 'live', restart: null, possession: team })
      const keeper = effectiveKeeper(s, team)
      keeper.red = true
      s.personnel[team].dismissed.push(keeper.id)
      const standIn = effectiveKeeper(s, team)
      standIn.pos = { x: -45 * s.attack[team], z: 0 }
      s.selected[team] = s.ball.heldBy = standIn.id
      s.ball.pos = { ...standIn.pos, y: 1.1 }
      return s
    }
    simulation.step = (...args) => {
      const [, inputs, , carry] = args
      steps.push({ inputs, carry })
      hostStep(...args)
    }
    const { a, b, load } = pair()
    const matchId = load()
    const peer = [a, b][team]
    const playerId = team ? 'VGR-blu' : 'CBA-dem'
    const target = new EventTarget()
    const device = createInput({ target })
    t.after(() => device.dispose())
    for (const code of [device.getBindings().shield.key, team ? 'KeyA' : 'KeyD', 'ArrowUp']) {
      target.dispatchEvent(Object.assign(new Event('keydown'), { code }))
    }
    for (let tick = 1; tick <= 6; tick += 2) {
      const command = device.sample({ matchId, tick, attacking: true })
      assert.equal(command.shield, true)
      peer.post('input', { command })
      loops[0].advance(2 / 60)
      elapsed += 2000 / 60
      assert.deepEqual(steps.at(-2).inputs[team], command)
      assert.equal(steps.at(-1).inputs[team], null)
      assert.deepEqual(steps.at(-1).carry[team], { playerId, move: command.move, sprint: false })
    }
    assert.equal(peer.last('delta').ack, 3)
  })
}

test('becoming keeper retires cached stance even if the same player returns to the outfield', t => {
  const { pair, loops, steps } = setup(t, { monotonicNow: () => 0 })
  const { a, b, load } = pair()
  const matchId = load()
  const advance = () => loops[0].advance(1 / 60)
  advance()
  const s = steps[0].state
  const keepers = [effectiveKeeper(s, 0), effectiveKeeper(s, 1)]
  s.selected = [0, 1].map(side => s.players.find(p => p.team === side && p.position === 'DF').id)
  const move = { x: 1, z: 0 }
  const stance = { shield: true, aim: { x: 0, z: -1 } }
  a.post('input', controls(matchId)('none', 'hold', 0, { ...stance, move, sprint: true }))
  b.post('input', controls(matchId)('none', 'hold', 0, stance))
  advance()
  advance()
  assert.ok(steps.at(-1).carry.every(c => c?.shield))
  for (const red of [true, false]) {
    for (const keeper of keepers) keeper.red = red
    advance()
    assert.deepEqual(steps.at(-1).carry, [{ playerId: s.selected[0], move, sprint: true }, null])
  }
})

test('carry expires at six gaps or 100 ms and never acknowledges an action', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const { pair, loops, steps } = setup(t, { monotonicNow: Date.now })
  const { a, b, load } = pair()
  const matchId = load()
  const [home, away] = a.last('snapshot').state.selected
  const move = { x: -0.5, z: 0.25 }
  const shot = input(matchId, { seq: 5, action: 'power', edge: 'release', held: 0.8, move, shield: true, sprint: true })
  const tackle = input(matchId, { seq: 8, action: 'tackle', edge: 'press', move, sprint: false })
  for (const field of [{ heldFor: away }, { carry: { playerId: away, move, sprint: true } }]) {
    assert.equal(a.post('input', input(matchId, field)).code, 'INVALID_INPUT')
  }
  a.post('input', shot)
  b.post('input', tackle)
  const advance = ticks => loops[0].advance(ticks / 60)
  advance(1)
  assert.deepEqual(steps[0].inputs, [{ ...shot.command, held: 0 }, tackle.command])
  assert.deepEqual(steps[0].carry, [null, null])
  advance(6)
  for (const step of steps.slice(1)) {
    assert.deepEqual(step.inputs, [null, null])
    assert.deepEqual(step.carry, [{ playerId: home, move, sprint: true }, { playerId: away, move, sprint: false }])
  }
  assert.deepEqual([a.last('delta').ack, b.last('delta').ack], [5, 8])
  advance(1)
  assert.deepEqual(steps.at(-1).carry, [null, null])

  // A delayed but legal sample starts its window at consumption. Rejected
  // retries and gap ticks cannot extend the window.
  const aim = { x: 0, z: 1 }
  const delayed = input(matchId, { seq: 6, tick: 2, action: 'none', edge: 'hold', held: 0, move, sprint: true, shield: true, aim })
  a.post('input', delayed)
  t.mock.timers.tick(150)
  advance(1)
  t.mock.timers.tick(99)
  assert.equal(a.post('input', delayed).code, 'STALE_SEQ')
  advance(1)
  assert.deepEqual(steps.at(-1).carry[0], { playerId: home, move, sprint: true, shield: true, aim })
  t.mock.timers.tick(1)
  advance(2)
  assert.deepEqual(steps.at(-1).carry, [null, null])
  assert.equal(steps.at(-2).carry[0], null)
  assert.equal(a.last('delta').ack, 6)
  assert.doesNotMatch(JSON.stringify(a.received), /"carry"|"heldFor"/)
})

test('a change of player, possession, holder, last-touch team, restart or period retires carried movement', t => {
  const { pair, loops, steps, simulation } = setup(t)
  const { a, load } = pair()
  const cmd = controls(load())
  const tick = () => loops[0].advance(1 / 60)
  const step = simulation.step
  for (const change of [
    { selected: [clubs[0].xi[1], clubs[1].xi[9]] }, { possession: 1 }, { ball: { heldBy: clubs[0].xi[0] } },
    { lastTouch: { team: 1 } }, { restart: { kind: 'drop' } }, { phase: 'stoppage' }, { period: 2 }
  ]) {
    // The change happens inside the step consuming the real movement.
    let previous
    simulation.step = (s, ...args) => {
      step(s, ...args)
      previous = Object.fromEntries(Object.keys(change).map(key => [key, s[key]]))
      Object.assign(s, change)
    }
    a.post('input', cmd('none', 'hold', 0, { move: { x: 1, z: 0 }, shield: true }))
    tick()
    simulation.step = step
    tick()
    assert.deepEqual(steps.at(-1).carry, [null, null])
    Object.assign(steps.at(-1).state, previous)
    tick()
    assert.deepEqual(steps.at(-1).carry, [null, null])
  }
})

test('neutral, pause and immediate reconnect each retire movement before another step', t => {
  const { pair, loops, steps, connect } = setup(t)
  const { a, b, load } = pair()
  const cmd = controls(load())
  const run = () => a.post('input', cmd('none', 'hold', 0, { move: { x: 1, z: 0 }, sprint: true, shield: true }))
  const tick = () => loops[0].advance(1 / 60)
  run()
  tick()
  a.post('input', cmd())
  tick()
  tick()
  assert.deepEqual(steps.at(-1).carry, [null, null])
  run()
  tick()
  a.post('pause')
  b.post('pause')
  a.post('pause')
  tick()
  assert.deepEqual(steps.at(-1).carry, [null, null])
  run()
  tick()
  a.close()
  const resumed = connect()
  resumed.post('resume', { token: a.last('welcome').token })
  tick()
  assert.deepEqual(steps.at(-1).connected, [true, true])
  assert.deepEqual(steps.at(-1).carry, [null, null])
})

test('a fresh page keeps the restored sequence across a pong and a delta with an unchanged ACK', t => {
  const { pair, connect, steps, loops } = setup(t)
  const { b, load } = pair()
  const matchId = load()
  const loop = loops[0]
  loop.advance(198 / 60)
  b.post('input', input(matchId, { tick: 199, seq: 4, action: 'none', edge: 'hold' }))
  loop.advance(1 / 60)
  const discarded = input(matchId, { tick: 200, seq: 5 })
  b.post('input', discarded)
  b.close()

  const fresh = connect()
  fresh.post('resume', { token: b.last('welcome').token })
  const snapshot = fresh.last('snapshot')
  assert.equal(snapshot.state.tick, 199)
  assert.equal(snapshot.ack, 4)
  assert.equal(fresh.post('ping', { time: 123 }).type, 'pong')
  loop.advance(2 / 60)
  const delta = fresh.last('delta')
  assert.deepEqual([delta.baseTick, delta.tick, delta.ack], [199, 201, 4])
  assert.equal(Object.hasOwn(delta, 'inputSeq'), false)

  const seq = Math.max(snapshot.inputSeq ?? snapshot.ack, delta.ack) + 1
  const legal = input(matchId, { tick: delta.tick + 1, seq })
  fresh.post('input', legal)
  assert.equal(fresh.last('error'), undefined)
  assert.equal(seq, 6)
  assert.equal(fresh.post('input', discarded).code, 'STALE_SEQ')
  loop.advance(3 / 60)
  assert.equal(fresh.last('delta').ack, 6)
  assert.equal(fresh.post('input', legal).code, 'STALE_SEQ')
  loop.advance(1 / 60)
  assert.deepEqual(steps.slice(199).map(s => s.inputs[1]).filter(Boolean), [{ ...legal.command, held: 0 }])
})

test('same-seat reconnect discards queued edges without advancing the consumed ACK', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const { pair, connect, steps, loops } = setup(t, { monotonicNow: Date.now })
  const { a, load } = pair()
  const matchId = load()
  const cmd = controls(matchId)
  a.post('input', cmd('pass', 'press'))
  for (let i = 0; i < 10; i++) a.post('input', cmd('pass', 'hold', i / 60))
  const old = cmd('pass', 'release', 0.15)
  a.post('input', old)
  assert.equal(a.post('input', input(matchId, { seq: 99, tick: 999 })).code, 'STALE_TICK')
  loops[0].advance(1 / 60)
  a.close()
  loops[0].advance(1 / 60)
  const fresh = connect()
  fresh.post('resume', { token: a.last('welcome').token })
  const { ack, inputSeq } = fresh.last('snapshot')
  assert.equal(ack, 1)
  assert.equal(inputSeq, old.command.seq)
  assert.equal(fresh.post('input', old).code, 'STALE_SEQ')
  const neutral = input(matchId, { seq: inputSeq + 1, tick: 3, action: 'none', edge: 'hold' })
  fresh.post('input', neutral)
  loops[0].advance(1 / 60)
  assert.equal(fresh.last('delta').ack, neutral.command.seq)
  assert.equal(fresh.post('input', old).code, 'STALE_SEQ')
  assert.deepEqual(steps.map(s => s.inputs[0]?.seq), [1, undefined, neutral.command.seq])
  assert.deepEqual(steps.map(s => s.connected[0]), [true, false, true])
})

test('coalescing does not bypass validation, distinct action limits or sustained flood protection', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const { pair, steps, loops } = setup(t, { monotonicNow: Date.now })
  const { a, b, load } = pair()
  const id = load()
  const cmd = controls(id)
  const first = cmd('pass', 'hold', 0.1)
  a.post('input', first)
  assert.equal(a.post('input', first).code, 'STALE_SEQ')
  assert.equal(a.post('input', cmd('pass', 'hold', 1, { tick: 0 })).code, 'STALE_TICK')
  assert.equal(a.post('input', cmd('pass', 'hold', 1, { team: 1 })).code, 'INVALID_INPUT')
  assert.equal(a.post('input', cmd('pass', 'hold', 1, { matchId: 'old' })).code, 'STALE_MATCH')
  for (let i = 0; i < 7; i++) a.post('input', cmd('switch', 'press'))
  const excess = cmd('shot', 'release', 1)
  assert.equal(a.post('input', excess).code, 'RATE_LIMITED')
  loops[0].advance(9 / 60)
  assert.equal(steps[0].inputs[0].held, 0)
  assert.equal(steps.filter(s => s.inputs[0]).length, 8)
  a.post('input', cmd('switch', 'press'))
  assert.equal(a.post('input', cmd('switch', 'press')).code, 'RATE_LIMITED')
  t.mock.timers.tick(100)
  const neutral = cmd()
  a.post('input', neutral)
  loops[0].advance(3 / 60)
  assert.equal(a.last('delta').ack, neutral.command.seq)
  assert.equal(a.post('input', excess).code, 'STALE_SEQ')
  assert.ok(steps.every(s => s.inputs[0]?.action !== 'shot'))

  // Even identical continuous commands have a finite per-seat wire budget.
  const flood = controls(id)
  for (let i = 0; i < 100; i++) b.post('input', flood('rush'))
  const limited = () => b.received.filter(m => m.code === 'RATE_LIMITED').length
  assert.ok(limited() >= 80)
  loops[0].advance(3 / 60)
  assert.equal(steps.filter(s => s.inputs[1]).length, 1)
  const previous = limited()
  for (let i = 0; i < 90; i++) {
    t.mock.timers.tick(11)
    b.post('input', flood('rush'))
  }
  assert.ok(limited() - previous >= 30)
  t.mock.timers.tick(100)
  const stop = flood()
  b.post('input', stop)
  loops[0].advance(3 / 60)
  assert.equal(b.last('delta').ack, stop.command.seq)
})
