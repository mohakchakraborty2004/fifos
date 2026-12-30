import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { openClient, until } from './client.mjs'
import { play, kickOff, watchSave } from './play.mjs'
import { cooperativeGoal } from './cooperative.mjs'
export { testLobby } from './lobby.mjs'
export { measureSimulation, playwrightTransport } from './client.mjs'

/**
 * @typedef {object} Options
 * @property {string} url Loopback HTTP origin of the integrated test server
 * @property {number} [rtt] Simulated round trip in ms
 * @property {boolean} [manual] Two active manual-aim drivers, 120-second halves
 * @property {boolean} [power] Try a shielded power shot at kickoff
 * @property {boolean} [skipReplay] Vote to skip the first goal replay
 * @property {Function} [transport] Independent connection factory
 * @property {Function} [createSync] Real C01 prediction and reconciliation
 * @property {Function} [log] Receives measurements, including on failure
 */

async function session(options, run) {
  const url = new URL('/ws', options.url)
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
    url.protocol === 'http:' && !url.username && !url.password, 'Use an HTTP loopback QA origin')
  url.protocol = 'ws:'
  const clients = []
  async function open() {
    const client = await openClient({ ...options, url: url.href }, clients.length)
    clients.push(client)
    return client
  }
  try {
    const result = await run(open)
    clients.forEach(p => p.check())
    return result
  } finally {
    await Promise.all(clients.map(p => p.close()))
  }
}

async function create(open) {
  const home = await open()
  home.send('create', { nickname: 'Ada' })
  await until([home], 'create', () => home.welcomes)
  assert.equal(home.seat, 0)
  assert.match(home.room.code, /^[A-HJ-KM-NP-Z2-9]{6}$/)
  assert.equal(home.room.seats[1], null)
  return home
}

async function reject(open, type, fields, code) {
  const peer = await open()
  peer.send(type, fields)
  await until([peer], `expected ${code}`, () => peer.errors.length || peer.welcomes)
  assert.equal(peer.welcomes, 0)
  assert.equal(peer.errors[0], code)
  await peer.close()
}

async function leave(peers) {
  for (const p of peers) p.send('leave')
  await Promise.all(peers.map(p => until([p], 'confirmed leave', () =>
    p.closed || p.ended !== undefined || !p.room.seats[p.seat])))
}

/** @param {Options} options */
export function testRooms(options) {
  return session(options, async open => {
    await reject(open, 'join', { code: '0O1IL!', nickname: 'Bad' }, 'INVALID_CODE')
    const home = await create(open)
    const { code } = home.room
    const rivals = [await open(), await open()]
    rivals.forEach((p, i) => p.send('join', { code: ' ' + code.toLowerCase() + ' ', nickname: 'Rival' + i }))
    await until(rivals, 'simultaneous join', () => rivals.every(p => p.welcomes || p.errors.length))
    assert.equal(rivals.filter(p => p.welcomes).length, 1)
    const guest = rivals.find(p => p.welcomes)
    assert.equal(guest.seat, 1)
    assert.ok(home.token !== guest.token, 'seats must have separate credentials')
    const third = rivals.find(p => p !== guest)
    assert.equal(third.errors[0], 'ROOM_FULL')
    await third.close()
    await until([home], 'paired lobby', () => home.room.seats[1]?.connected)
    assert.deepEqual(home.room.seats, guest.room.seats)
    assert.equal(home.room.seats.length, 2)
    assert.equal(home.room.seats[1].nickname, 'Rival' + rivals.indexOf(guest))
    await reject(open, 'join', { code, nickname: 'Late' }, 'ROOM_FULL')
    await leave([home, guest])
    await reject(open, 'join', { code, nickname: 'Late' }, 'ROOM_EXPIRED')
    await reject(open, 'resume', { token: guest.token }, 'INVALID_TOKEN')
    return { simultaneousWinners: 1, emptyRoomExpired: true }
  })
}

async function ready(open, halfSeconds) {
  const home = await create(open)
  const guest = await open()
  const peers = [home, guest]
  guest.send('join', { code: ' ' + home.room.code.toLowerCase() + ' ', nickname: 'Ben' })
  await until(peers, 'join', () => guest.welcomes && home.room.seats[1]?.connected)
  assert.equal(guest.seat, 1)
  assert.ok(home.token !== guest.token, 'shared credential')
  assert.deepEqual(home.room.settings, {
    halfSeconds: 360, knockout: false, weather: 'dry', stadium: 'Harbour'
  })
  const both = (label, condition) => until(peers, label, () => peers.every(condition))
  home.send('choose', { clubId: 'CBA' })
  guest.send('choose', { clubId: 'VGR' })
  await both('choose rivals', p => p.room.seats[0].clubId === 'CBA' && p.room.seats[1].clubId === 'VGR')
  if (halfSeconds !== undefined) {
    guest.send('ready', { ready: true })
    await both('guest ready', p => p.room.seats[1].ready)
    home.send('settings', { settings: { ...home.room.settings, halfSeconds } })
    await both('changed settings clear readiness', p =>
      p.room.settings.halfSeconds === halfSeconds && p.room.seats.every(s => !s.ready))
  }
  peers.forEach(p => p.send('ready', { ready: true }))
  await both('both load', p => p.load)
  return peers
}

/** One client never finishes loading. The other must recover to the lobby
 * without starting a game or accepting a late acknowledgement.
 * @param {Options} options */
export function testLoading(options) {
  return session(options, async open => {
    const peers = await ready(open, 15)
    const [home, guest] = peers
    assert.deepEqual(home.load, guest.load)
    const { matchId } = home.load
    home.send('loaded', { matchId })
    await until(peers, 'only creator loaded', () => peers.every(p =>
      p.room.seats[0].loaded && !p.room.seats[1].loaded))
    home.send('settings', { settings: { halfSeconds: 360 } })
    await until(peers, 'settings locked', () => home.errors.includes('LOCKED'))
    await until(peers, 'loading timeout', () => peers.every(p =>
      p.errors.includes('LOAD_TIMEOUT') && p.room.phase === 'lobby'), 35_000)
    for (const p of peers) {
      assert.equal(p.snapshots, 0)
      assert.equal(p.room.settings.halfSeconds, 15)
      assert.ok(p.room.seats.every(s => s.connected && !s.loaded && !s.ready))
    }
    guest.send('loaded', { matchId })
    await until(peers, 'reject expired load', () => guest.errors.includes('STALE_MATCH'))
    await leave(peers)
    return { loadTimedOut: true, settingsLocked: true, lateLoadRejected: true }
  })
}

/** Exercise a terminal snapshot at the same tick as the initial snapshot.
 * An intentional quit must reach the survivor's actual C01 sample immediately.
 * @param {Options} options */
export function testQuit(options) {
  assert.equal(typeof options.createSync, 'function', 'C01 required to verify the displayed result')
  // Keep the wire envelopes, including revision metadata. The tick-indexed
  // state history alone cannot distinguish these two publications.
  const snapshots = []
  let survivor
  function createSync(args) {
    const sync = options.createSync(args)
    if (args.seat !== 0) return sync
    survivor = sync
    return {
      ...sync,
      receive(msg) {
        if (msg.type === 'snapshot') snapshots.push(structuredClone(msg))
        return sync.receive(msg)
      }
    }
  }
  return session({ ...options, createSync }, async open => {
    const peers = await ready(open)
    const [home, guest] = peers
    const { matchId } = home.load
    home.send('loaded', { matchId })
    await until(peers, 'creator loaded', () => guest.room.seats[0].loaded)
    guest.send('loaded', { matchId })
    guest.send('leave')
    await until([home], 'immediate forfeit on confirmed leave', () => home.state?.phase === 'fulltime')
    const result = home.state.events.find(e => e.type === 'fulltime' && e.reason === 'forfeit')
    assert.equal(result?.team, home.seat)
    assert.equal(home.displayedPhase, 'fulltime',
      `C01 still displays ${home.displayedPhase} after forfeit at tick ${home.state.tick}`)
    const opening = snapshots[0]
    const final = snapshots.find(m => m.state.phase === 'fulltime')
    assert.ok(opening && final && opening !== final, 'expected opening and forfeit snapshots')
    assert.equal(opening.state.tick, final.state.tick, 'missed same-tick quit race')
    const now = performance.now()
    const before = survivor.sample(now)
    assert.equal(before.events.filter(e => e.id === result.id).length, 1)
    for (const [label, msg] of [['duplicate', final], ['stale', opening]]) {
      assert.equal(survivor.receive(structuredClone(msg)), false, `accepted ${label} same-tick snapshot`)
      assert.deepEqual(survivor.sample(now), before, `${label} snapshot changed the result`)
    }
    await leave([home])
    return { winner: result.team, tick: home.state.tick, displayedPhase: home.displayedPhase,
      duplicateRejected: true, staleRejected: true }
  })
}

async function start(open, halfSeconds) {
  const peers = await ready(open, halfSeconds)
  await load(peers)
  return peers
}

async function load(peers) {
  const [a, b] = peers
  const { matchId, seed, rosterVersion, room } = a.load
  assert.ok(matchId && rosterVersion && Number.isInteger(seed))
  assert.deepEqual(a.load, b.load, 'different load instructions')
  // A tick-zero kickoff may already exist before glue starts countdown.
  a.send('loaded', { matchId })
  await sleep(500)
  for (const p of peers) {
    assert.equal(p.state?.tick ?? 0, 0, 'tick advanced before both clients loaded')
    assert.ok(!p.phases.has('live') && !p.phases.has('countdown'), 'started with only one loaded')
  }
  const started = performance.now()
  b.send('loaded', { matchId })
  await until(peers, 'countdown and kickoff', () =>
    peers.every(p => p.state?.tick >= 180), 12_000)
  const elapsed = performance.now() - started
  assert.ok(elapsed >= 2850 && elapsed <= 4500, `countdown plus transport took ${elapsed}ms`)
  const s = verifyCountdown(peers)
  assert.equal(s.seed, seed)
  assert.equal(s.matchId, matchId)
  assert.deepEqual(s.settings, room.settings)
  assert.deepEqual(s.clubs, room.seats.map(p => p.clubId))
  assert.equal(new Set(s.players.map(p => p.id)).size, 22)
  for (const team of [0, 1]) assert.equal(s.players.filter(p => p.team === team).length, 11)
  assert.deepEqual(s.score, [0, 0])
  assert.ok(s.players.every(p => !p.yellow && !p.red))
}

// B05 replicates every third tick at 20 Hz. Check every shared sample,
// including the transition, before gameplay can evict the opening frames.
function verifyCountdown([home, away]) {
  const opening = home.frames.get(3)
  assert.equal(opening?.restart?.kind, 'kickoff', 'missing initial kickoff restart')
  const positions = state => state.players.map(p => [p.id, p.pos.x, p.pos.z])
  const lineup = positions(opening)
  for (let tick = 3; tick <= 180; tick += 3) {
    const s = home.frames.get(tick)
    assert.ok(s, `missing countdown frame at tick ${tick}`)
    assert.deepEqual(s, away.frames.get(tick), `countdown divergence at tick ${tick}`)
    assert.equal(s.phase, tick === 180 ? 'kickoff' : 'countdown', `wrong phase at tick ${tick}`)
    assert.equal(s.clock, 0, `clock advanced at tick ${tick}`)
    assert.deepEqual(positions(s), lineup, `player moved at tick ${tick}`)
    assert.deepEqual(s.restart, opening.restart, `restart changed at tick ${tick}`)
  }
  return home.frames.get(180)
}

/** Compare reconstructed authoritative states at the same tick, never two
 * interpolated samples from different render times. Includes all bookings,
 * player IDs, restarts, ball, stats, clocks, events and score. */
function compare([a, b]) {
  const tick = [...a.frames.keys()].reverse().find(t => b.frames.has(t))
  assert.ok(tick !== undefined, 'no common tick')
  const s = a.frames.get(tick)
  assert.deepEqual(s, b.frames.get(tick), `divergence at tick ${tick}`)
  return s
}

async function drop([home, guest]) {
  const at = Date.now()
  await guest.close()
  await until([home], 'disconnect notice', () => home.disconnect?.seat === 1)
  const grace = home.disconnect.until - at
  assert.ok(Math.abs(grace - 45_000) < 1500, `expected 45s grace, got ${grace}ms`)
  return home.disconnect.until
}

async function recover(open, peers) {
  const [home, guest] = peers
  const before = home.state.tick
  await drop(peers)
  await until([home], 'match advances during absence', () => home.state.tick >= before + 30)
  const resumed = await open()
  resumed.send('resume', { token: guest.token })
  await until([resumed], 'resume with full snapshot', () => resumed.welcomes && resumed.snapshots)
  assert.ok(resumed.token !== guest.token, 'resume did not rotate token')
  assert.equal(resumed.seat, guest.seat)
  assert.equal(resumed.state.matchId, home.state.matchId)
  assert.ok(resumed.state.tick > before)
  if (guest.revision !== undefined) {
    assert.ok(resumed.revision > guest.revision, 'resume lost the seat revision')
  }
  // A reloaded tab has only the snapshot. Its ack can lag behind inputs
  // accepted into the old socket's queue and cleared on disconnect.
  const { inputSeq, ack } = resumed
  assert.ok(Number.isSafeInteger(inputSeq) && inputSeq >= ack, 'missing resume sequence')
  resumed.seq = inputSeq
  peers[1] = resumed
  await until(peers, 'resume shared tick', () => [...resumed.frames.keys()].some(t => home.frames.has(t)))
  compare(peers)
  await reject(open, 'resume', { token: guest.token }, 'INVALID_TOKEN')
  const input = resumed.command({ move: { x: -1, z: 0 } })
  await until(peers, 'control after recovery', () => resumed.ack >= input.seq)
  assert.deepEqual(resumed.errors, [], 'first input after recovery rejected')
  return { inputSeq, ack, first: input.seq, accepted: resumed.ack }
}

/** Drop a queued input sequence and resume on a fresh socket.
 * @param {Options} options */
export function testReload(options) {
  return session(options, async open => {
    const peers = await start(open, 15)
    await kickOff(peers)
    const guest = peers[1]
    for (const edge of ['press', 'hold', 'release']) {
      guest.command({ action: 'tackle', edge, held: edge === 'press' ? 0 : 1 / 60 })
    }
    await Promise.resolve() // dispatch the three messages before the close frame
    const result = await recover(open, peers)
    assert.equal(result.inputSeq, guest.seq, 'lost the last accepted sequence')
    await leave(peers)
    return result
  })
}

/** Verify the real wall clock deadline and exercise the survivor's forfeit.
 * @param {Options} options */
export function testTimeout(options) {
  return session(options, async open => {
    const peers = await start(open)
    const [home, guest] = peers
    await kickOff(peers)
    const untilMs = await drop(peers)
    await until([home], 'forfeit offered after 45s grace', () => home.room.phase === 'forfeit', 49_000)
    assert.ok(Date.now() >= untilMs - 100, 'early forfeit offer')
    await reject(open, 'resume', { token: guest.token }, 'INVALID_TOKEN')
    home.send('forfeit')
    await until([home], 'survivor wins by forfeit', () => home.state.phase === 'fulltime')
    const result = home.state.events.find(e => e.type === 'fulltime' && e.reason === 'forfeit')
    assert.equal(result?.team, home.seat, 'forfeit must award the connected seat')
    return { graceMs: 45_000, winner: result.team, score: home.state.score }
  })
}

async function rematch(peers, oldCommand) {
  const [a, b] = peers
  const { matchId, score, stats } = a.state
  const oldEvents = new Set(a.events.keys())
  const code = a.room.code
  const tokens = peers.map(p => p.token)
  a.send('rematch')
  await sleep(600)
  assert.ok(peers.every(p => p.state?.matchId === matchId && p.state.phase === 'fulltime'),
    'one rematch vote started another game')
  b.send('rematch')
  await until(peers, 'new match on two votes', () => peers.every(p => p.load && p.load.matchId !== matchId))
  for (const [i, p] of peers.entries()) {
    assert.equal(p.room.code, code)
    assert.ok(!tokens.includes(p.token), 'rematch reused a seat credential')
    assert.equal(p.seat, i)
  }
  assert.ok(a.token !== b.token)
  await load(peers)
  const restarted = compare(peers)
  assert.equal(restarted.period, 1)
  const cleared = stats.map(team => Object.fromEntries(Object.keys(team).map(key => [key, 0])))
  assert.deepEqual(restarted.stats, cleared, 'rematch must reset every statistic')
  assert.ok(!restarted.events.some(e => oldEvents.has(e.id)), 'old event replayed')
  const stale = { ...oldCommand, seq: 10000, tick: a.state.tick }
  a.send('input', { command: stale })
  await until(peers, 'reject prior match input', () => a.errors.includes('STALE_MATCH'))
  // Keep sampling through loss of a disposable movement frame.
  const valid = a.command({ move: { x: 1, z: 0 } })
  for (let i = 0; i < 4 && a.ack < valid.seq; i++) {
    await sleep(34)
    a.command({ move: { x: 1, z: 0 } })
  }
  await until(peers, 'fresh command after old match', () => a.ack >= valid.seq)
  assert.ok(a.ack < stale.seq, 'acknowledged input from prior match')
  compare(peers)
  return { score, stats, rematch: a.state.matchId, codeRetained: true, statsReset: true }
}

/** Real server only. No local simulation or score injection.
 * @param {Options} options */
export function testJourney(options) {
  return session(options, async open => {
    const peers = await start(open, options.manual ? 120 : 15)
    const evidence = { rttMs: options.rtt ?? 0, matchId: peers[0].load.matchId, seed: peers[0].load.seed }
    try {
      const reconnect = options.rtt ? null : () => recover(open, peers)
      const { oldCommand, verify } = await play(peers, compare, evidence, reconnect, options.skipReplay, options.power, options.manual)
      evidence.clients = peers.map(p => p.report())
      Object.assign(evidence, await rematch(peers, oldCommand))
      await leave(peers)
      verify()
      return evidence
    } finally {
      evidence.clients ??= peers.map(p => p.report())
      options.log?.(evidence)
    }
  })
}

/** @param {Options} options */
export function testOpenPlay(options) {
  return testJourney({ ...options, manual: true })
}

/** @param {Options} options */
export function testSave(options) {
  return session(options, async open => {
    const peers = await start(open, 15)
    const { matchId, seed } = peers[0].load
    const evidence = { matchId, seed }
    try {
      await watchSave(peers, compare, evidence)
      await leave(peers)
      return evidence
    } finally {
      options.log?.(evidence)
    }
  })
}

/** One scripted home shot, away catch and deliberate keeper own goal.
 * @param {Options} options */
export function testCooperativeGoal(options) {
  return session({ ...options, rtt: 180 }, async open => {
    const peers = await start(open, 30)
    const { matchId, seed } = peers[0].load
    const evidence = { scenario: 'cooperative keeper own goal', rttMs: 180, matchId, seed, controls: {} }
    try {
      await cooperativeGoal(peers, compare, evidence)
      evidence.clients = peers.map(p => p.report())
      await leave(peers)
      return evidence
    } finally {
      evidence.clients ??= peers.map(p => p.report())
      options.log?.(evidence)
    }
  })
}
