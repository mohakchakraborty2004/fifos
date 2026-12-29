import test from 'node:test'
import assert from 'node:assert/strict'
import { createReplay, voteSkip } from '../replay/index.mjs'

function state(tick, phase = 'live', matchId = 'M1') {
  const pos = { x: 0, z: 0 }
  const players = [0, 1].map(team => ({
    id: team ? 'VGR-1' : 'CBA-9', team, position: team ? 'GK' : 'FW',
    role: team ? 'keeper' : 'striker', number: team ? 1 : 9,
    attributes: { pace: 80, acceleration: 85, passing: 72, shooting: 75, control: 85,
      strength: 70, tackling: 50, stamina: 90, handling: 75, composure: 80 },
    pos: { x: team ? 51 : 45, z: 1 }, vel: { ...pos }, facing: { x: team ? -1 : 1, z: 0 },
    home: { ...pos }, stamina: 1, balance: 1, stride: 0, recovery: 0, yellow: 0, red: false
  }))
  return {
    matchId, seed: 42, tick, phase, period: 1, clock: tick / 60, added: 0,
    score: phase === 'goal' ? [1, 0] : [0, 0], attack: [1, -1],
    settings: { halfSeconds: 360, knockout: false, weather: 'dry', stadium: 'Harbour' },
    clubs: ['CBA', 'VGR'], players,
    ball: { pos: { x: 50, y: 1, z: 3 }, vel: { x: 20, y: 0, z: 5 }, spin: { x: 0, y: 6, z: 0 } },
    lastTouch: null, possession: null, selected: players.map(p => p.id),
    nextSelected: players.map(p => p.id), restart: null, advantage: null, offside: null,
    events: [], stats: [{}, {}]
  }
}

function goalSequence() {
  const shot = state(600)
  const save = state(603)
  save.ball.pos = { x: 51, y: 0.96, z: 3.25 }
  save.ball.vel = { x: 16, y: -3, z: 8 }
  save.lastTouch = {
    playerId: 'VGR-1', team: 1, kind: 'parry', tick: 603, t: 0.8125,
    pos: { x: 50.97, y: 0.98, z: 3.24 }, deliberate: false, save: true
  }
  save.events = [{ id: 'M1:1', type: 'save', ...save.lastTouch }]
  const rebound = state(609) // One missed replication frame.
  rebound.lastTouch = save.lastTouch
  rebound.ball = {
    pos: { x: 52.4375, y: 0.6223, z: 3.4432 }, vel: { x: 7.2125, y: -4.01, z: -11.759 },
    spin: { x: -0.812, y: 15.002, z: 4.77 }
  }
  rebound.events = [{ id: 'M1:2', type: 'post', tick: 608, pos: { x: 52.4, y: 0.65, z: 3.55 } }]
  const goal = structuredClone(rebound)
  Object.assign(goal, { tick: 612, clock: 10.2, phase: 'goal', score: [1, 0] })
  goal.ball.pos = { x: 52.8, y: 0.41, z: 2.85 }
  goal.events.push({ id: 'M1:3', type: 'goal', tick: 612, team: 0, playerId: 'CBA-9' })
  return [shot, save, rebound, goal]
}

function restartAfter(goal, tick) {
  const s = structuredClone(goal)
  s.tick = tick
  s.phase = 'restart'
  s.restart = { kind: 'kickoff', team: 1, takerId: 'VGR-1', pos: { x: 0, z: 0 } }
  s.ball = { pos: { x: 0, y: 0.11, z: 0 }, vel: { x: 0, y: 0, z: 0 }, spin: { x: 0, y: 0, z: 0 } }
  s.events.push({ id: 'M1:4', tick, type: 'restart', team: 1 })
  return s
}

test('replays exact save, post rebound and decision across a dropped frame without aliasing', () => {
  const viewer = createReplay({ send: assert.fail, seat: 0 })
  const sequence = goalSequence()
  const original = structuredClone(sequence)
  for (const s of sequence) {
    viewer.record(s)
    if (s.phase === 'live') assert.equal(viewer.sample(0), null)
  }
  assert.deepEqual(sequence, original)
  sequence[2].ball.vel.z = 999
  sequence[1].lastTouch.pos.x = 0
  sequence[3].events.length = 0
  assert.deepEqual(viewer.sample(1000), original[0])
  assert.deepEqual(viewer.sample(1050), original[1])
  assert.deepEqual(viewer.sample(1100), original[1])
  const displayed = viewer.sample(1150)
  assert.deepEqual(displayed, original[2])
  displayed.ball.spin.y = 0
  displayed.players[0].pos.x = -100
  assert.deepEqual(viewer.sample(1160), original[2])
  assert.deepEqual(viewer.sample(1200), original[3])
  assert.equal(viewer.sample(1250), null)
  viewer.record({ ...original[3], tick: 630 })
  assert.equal(viewer.sample(1300), null)
})

test('preserves individual 60 Hz ticks at fractional presentation times', () => {
  const viewer = createReplay({ seat: 0, send: assert.fail })
  viewer.record(state(0))
  viewer.record(state(1))
  viewer.record(state(2, 'goal'))
  assert.equal(viewer.sample(1024).tick, 0)
  assert.equal(viewer.sample(1024 + 1000 / 60).tick, 1)
  assert.equal(viewer.sample(1024 + 2000 / 60).tick, 2)
})

test('never shows the next impact before its recorded frame boundary', () => {
  const viewer = createReplay({ seat: 0, send: assert.fail })
  const contact = state(603)
  contact.players[0].impact = {
    tick: 603, dx: 1, dz: 0, strength: 0.75, kind: 'fall', durationTicks: 15
  }
  viewer.record(state(600))
  viewer.record(contact)
  viewer.record(state(618, 'goal'))
  viewer.sample(1000)
  assert.deepEqual(viewer.sample(1049.9995), state(600))
  assert.deepEqual(viewer.sample(1050), contact)
})

test('both seats seek through mirrored impacts, keeper motion and expiry without borrowing live data', () => {
  for (const kind of ['pressure', 'stumble', 'fall', 'slide']) {
    for (const sign of [1, -1]) {
      const viewers = [0, 1].map(seat => createReplay({ seat, send: assert.fail }))
      const s = state(600)
      const [runner, keeper] = s.players
      s.attack = [sign, -sign]
      keeper.keeper = { mode: 'set', hand: { x: -0.42 * sign, y: 1.04, z: 0 }, touched: -1 }
      const frames = new Map()
      // Reuse the mutable simulation state, including the keeper's hand.
      function record(tick) {
        s.tick = tick
        s.clock = tick / 60
        frames.set(tick, structuredClone(s))
        for (const viewer of viewers) viewer.record(s)
        assert.deepEqual(s, frames.get(tick))
      }
      record(600)
      runner.impact = { tick: 602, dx: 0.6 * sign, dz: -0.8 * sign, strength: 0.875,
        kind, durationTicks: 7 }
      Object.assign(runner, { stride: 0.72, balance: 0.3, recovery: 0.4 })
      keeper.keeper.mode = 'dive'
      keeper.keeper.hand.z = 0.95 * sign
      s.lastTouch = { playerId: keeper.id, team: 1, tick: 603, t: 0.8125, kind: 'parry',
        pos: { x: 51 * sign, y: 1, z: 2 * sign }, deliberate: false, save: true }
      s.events.push({ id: 'M1:1', type: 'save', ...s.lastTouch })
      record(603)
      keeper.keeper.touched = 603
      keeper.keeper.mode = 'recover'
      keeper.keeper.hand.z = 0.4 * sign
      Object.assign(runner, { stride: 0.8, balance: 0.5, recovery: 0.35 })
      record(606)
      delete runner.impact
      record(609)
      s.phase = 'goal'
      s.score[0]++
      s.events.push({ id: 'M1:2', type: 'goal', tick: 612, team: 0 })
      record(612)

      for (const viewer of viewers) assert.deepEqual(viewer.sample(1000), frames.get(600))
      keeper.keeper.hand.z = 0
      record(615)
      for (const viewer of viewers) {
        // The impact starts between packets. Keep its original tick on the first
        // confirmed frame, and seek back across expiry while playback is active.
        for (const tick of [603, 606, 609, 612, 606, 600, 603, 609]) {
          const sample = viewer.sample(1000 + (tick - 600) * 1000 / 60)
          assert.deepEqual(sample, frames.get(tick), kind + ' at tick ' + tick)
          if (sample.players[0].impact) sample.players[0].impact.dx = 0
          sample.players[1].keeper.hand.z = 99
        }
      }
      assert.deepEqual(s, frames.get(615))
      s.phase = 'live'
      record(621)
      for (const viewer of viewers) assert.equal(viewer.sample(1200), null)
    }
  }
})

test('two authenticated votes release one hold and both clients render the same restart', () => {
  const sequence = goalSequence()
  const server = sequence.at(-1)
  const before = structuredClone(server)
  const messages = []
  const viewers = [0, 1].map(seat => createReplay({
    seat, send: message => messages.push({ seat, message })
  }))
  for (const viewer of viewers) {
    for (const s of sequence) viewer.record(s)
    assert.deepEqual(viewer.sample(0), sequence[0])
  }
  viewers[0].skip()
  viewers[0].skip()
  assert.equal(viewers[0].sample(150), null)
  assert.deepEqual(viewers[1].sample(150), sequence[2])
  assert.equal(voteSkip(server, messages[0].seat), false)
  assert.equal(voteSkip(server, 0), false)
  viewers[1].skip()
  assert.deepEqual(messages, [0, 1].map(seat => ({ seat, message: { v: 1, type: 'skip' } })))
  assert.equal(voteSkip(server, messages[1].seat), true)
  assert.equal(voteSkip(server, 1), false)
  assert.deepEqual(server, before)

  const restart = restartAfter(server, 624)
  const resumed = viewers.map(viewer => {
    const snapshot = JSON.parse(JSON.stringify(restart))
    viewer.record(snapshot)
    viewer.record(server) // Delayed goal snapshot must not reopen the replay.
    const displayed = viewer.sample(200) ?? snapshot
    viewer.skip()
    return displayed
  })
  assert.deepEqual(resumed, [restart, restart])
  assert.equal(messages.length, 2)
})

test('scheduled restart interrupts late playback even with only one voter', () => {
  const sequence = goalSequence()
  const goal = sequence.at(-1)
  const early = createReplay({ seat: 0, send: () => assert.equal(voteSkip(goal, 0), false) })
  const late = createReplay({ seat: 1, send: assert.fail })
  for (const s of sequence) {
    early.record(s)
    late.record(s)
  }
  early.skip()
  for (let tick = goal.tick + 3; tick < goal.tick + 180; tick += 3) {
    late.record({ ...goal, tick })
  }
  assert.deepEqual(late.sample(2900), sequence[0])
  const restart = restartAfter(goal, goal.tick + 180)
  for (const viewer of [early, late]) {
    viewer.record(structuredClone(restart))
    assert.equal(viewer.sample(3000), null)
  }
  assert.equal(voteSkip(restart, 1), false)
})

test('ballots reject invalid seats, duplicate seats, other matches and past goals', () => {
  const s = state(90, 'goal')
  assert.equal(voteSkip(s, '0'), false)
  assert.equal(voteSkip(s, 2), false)
  assert.equal(voteSkip(s, 1), false)
  assert.equal(voteSkip(structuredClone(s), 0), false)
  s.score[1]++
  assert.equal(voteSkip(s, 0), false)
  s.matchId = 'M2'
  assert.equal(voteSkip(s, 1), false)
  s.tick += 3
  assert.equal(voteSkip(s, 0), true)
})

test('close calls wait for dead play, skip locally and never block live play', () => {
  for (const type of ['save', 'post']) {
    const viewer = createReplay({ seat: 1, send: assert.fail })
    viewer.record(state(0))
    const close = state(3)
    close.events.push({ id: 'M1:1', type, tick: 2 })
    viewer.record(close)
    assert.equal(viewer.sample(10), null)
    viewer.record(state(6, 'stoppage'))
    assert.deepEqual(viewer.sample(20), state(0))
    assert.deepEqual(viewer.sample(70), close)
    if (type === 'post') viewer.skip()
    else viewer.record(state(9))
    assert.equal(viewer.sample(71), null)
  }
})

test('a half-second stoppage shows the latest impact even with a full replay buffer', () => {
  for (const impact of [383, 430]) {
    const viewer = createReplay({ seat: 0, send: assert.fail })
    const events = [{ id: 'M1:1', type: 'post', tick: 310 },
      { id: 'M1:2', type: 'save', tick: impact }]
    let contact
    for (let tick = 246; tick <= 432; tick += 3) {
      const frame = state(tick, tick === 432 ? 'stoppage' : 'live')
      frame.events = events.filter(event => event.tick <= tick)
      if (tick >= impact) contact ??= frame
      viewer.record(frame)
    }
    const start = viewer.sample(0)
    assert.ok(start.tick < impact)
    assert.deepEqual(viewer.sample(200), contact)
    assert.equal(viewer.sample(450), null)
    viewer.record(state(462, 'restart'))
    assert.equal(viewer.sample(500), null)
  }
})

test('an accepted same-tick forfeit ends playback and disables skip', () => {
  const viewer = createReplay({ seat: 0, send: assert.fail })
  const frames = goalSequence()
  for (const s of frames) viewer.record(s)
  assert.deepEqual(viewer.sample(0), frames[0])
  viewer.record({ ...frames.at(-1), phase: 'fulltime', endReason: 'forfeit' })
  assert.equal(viewer.sample(10), null)
  viewer.skip()
})

test('bounds history by simulation time and isolates rematches and disposal', () => {
  const viewer = createReplay({ send: assert.fail, seat: 0 })
  for (let tick = 0; tick < 600; tick += 3) viewer.record(state(tick))
  viewer.record(state(600, 'goal'))
  assert.equal(viewer.sample(0).tick, 450)
  viewer.record(state(0, 'live', 'M2'))
  viewer.record(state(603, 'goal'))
  assert.equal(viewer.sample(50), null)
  viewer.record(state(3, 'goal', 'M2'))
  assert.deepEqual(viewer.sample(100), state(0, 'live', 'M2'))
  viewer.dispose()
  viewer.dispose()
  for (const s of goalSequence()) viewer.record(s)
  viewer.skip()
  assert.equal(viewer.sample(150), null)
})
