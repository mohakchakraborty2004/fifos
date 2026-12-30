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
  // The goal is the last confirmed state while the next packet is delayed.
  assert.deepEqual(viewer.sample(1250), original[3])
  const tail = { ...original[3], tick: 630 }
  viewer.record(tail)
  assert.deepEqual(viewer.sample(1500), tail)
  assert.equal(viewer.sample(2650), null)
  viewer.record({ ...tail, tick: 720 })
  assert.equal(viewer.sample(2700), null)
})

function netHit(id, tick, t = 0.75) {
  return { id: 'M1:net-' + id, tick, t, type: 'net', part: 'back',
    pos: { x: 54.44, y: 0.11, z: -0.2 }, normal: { x: -1, y: 0, z: 0 }, speed: 4.32 }
}

test('streams the confirmed goal tail for both seats and fits it inside the scheduled hold', () => {
  const viewers = [0, 1].map(seat => createReplay({ seat, send: assert.fail }))
  const feed = frame => viewers.forEach(viewer => viewer.record(frame))
  const hits = [netHit(1, 626), netHit(2, 634, 0.24), netHit(3, 634, 0.32)]
  for (let tick = 450; tick < 600; tick += 3) feed(state(tick))
  const goal = state(600, 'goal')
  goal.events.push({ id: 'M1:goal', type: 'goal', tick: 600, team: 0 })
  feed(goal)
  for (const viewer of viewers) assert.equal(viewer.sample(0).tick, 450)
  const tail = new Map()
  for (let tick = 603; tick < 780; tick += 3) {
    const frame = structuredClone(goal)
    frame.tick = tick
    frame.ball.pos.x = tick < 626 ? 52.8 + (tick - 600) / 18 : 54.3
    frame.events.push(...hits.filter(e => e.tick <= tick))
    tail.set(tick, structuredClone(frame))
    feed(frame)
    // Sample one seat at only 4 Hz. Skip straight over the hit on the other.
    if (tick % 15 === 0 && tick <= 750) {
      const sample = viewers[0].sample((tick - 600) * 1000 / 60)
      if (tick === 660) assert.equal(sample.tick, 570)
      if (tick === 675) assert.equal(sample.tick, 585)
      if (tick === 690) assert.deepEqual(sample, goal)
      if (tick === 720) assert.deepEqual(sample, tail.get(630))
      if (tick === 750) assert.deepEqual(sample, tail.get(660))
    }
  }
  for (const viewer of viewers) {
    assert.deepEqual(viewer.sample(2200), tail.get(642))
    assert.deepEqual(viewer.sample(1900), tail.get(624))
    assert.deepEqual(viewer.sample(1950), tail.get(627))
    assert.deepEqual(viewer.sample(2200), tail.get(642))
    assert.deepEqual(viewer.sample(2900), tail.get(684))
    assert.equal(viewer.sample(2950), null)
  }
  feed(restartAfter(goal, 780))
  for (const viewer of viewers) assert.equal(viewer.sample(3000), null)
})

test('a direct seek restores only the last 90 ticks of net hits after event eviction', () => {
  const viewer = createReplay({ seat: 1, send: assert.fail })
  const old = netHit(0, 540)
  const recent = netHit(1, 541)
  const lead = state(543)
  lead.events.push(old, recent)
  viewer.record(lead)
  viewer.record(state(600, 'goal'))
  assert.deepEqual(viewer.sample(0), lead)
  // More than the 64-event snapshot window arrives during one replication
  // interval. The wire also repeats some of the same IDs in snapshots.
  const hits = Array.from({ length: 72 }, (_, i) =>
    netHit(i + 2, 628 + Math.floor(i / 24), (i % 24) / 24))
  for (const e of hits) {
    viewer.recordEvent(e)
    viewer.recordEvent(structuredClone(e))
  }
  viewer.recordEvent(netHit('later', 631))
  viewer.recordEvent({ id: 'M1:kick', type: 'kick', tick: 630 })
  viewer.record(state(627, 'goal'))
  const active = state(630, 'goal')
  active.events = hits.slice(-64)
  const original = structuredClone(active)
  viewer.record(active)
  // 27 ticks at double speed, then the 30-tick approach at normal speed.
  const at = tick => viewer.sample((tick - 600 + 43.5) * 1000 / 60)
  const direct = at(630)
  assert.deepEqual(direct.events, [recent, ...hits])
  direct.events[1].pos.z = 100
  assert.deepEqual(at(627).events, [old, recent])
  assert.deepEqual(at(630).events, [recent, ...hits])
  assert.deepEqual(active, original)
  viewer.record(state(630, 'fulltime'))
  assert.equal(at(630), null)
  viewer.skip()
})

test('late net envelopes affect only eligible frames, including after a rewind', () => {
  const viewer = createReplay({ seat: 0, send: assert.fail })
  viewer.record(state(597))
  viewer.record(state(600, 'goal'))
  viewer.record(state(603, 'goal'))
  const tail = state(606, 'goal')
  const second = netHit(2, 605, 0.6)
  tail.events.push(second)
  viewer.record(tail)
  const repeated = state(609, 'goal')
  repeated.events.push(second, structuredClone(second), netHit(3, 611))
  viewer.record(repeated)
  viewer.sample(0)
  const prior = viewer.sample(150)
  const first = netHit(1, 605, 0.25)
  const late = structuredClone(first)
  viewer.recordEvent(late)
  late.normal.x = 1
  viewer.recordEvent(second)
  assert.deepEqual(prior, tail)
  assert.deepEqual(viewer.sample(100).events, [])
  assert.deepEqual(viewer.sample(150).events, [first, second])
  assert.deepEqual(viewer.sample(200).events, [first, second])
  assert.equal(repeated.events.length, 3)
  viewer.record(state(597, 'live', 'M2'))
  viewer.recordEvent(first)
  viewer.record(state(606, 'goal', 'M2'))
  viewer.sample(200)
  assert.deepEqual(viewer.sample(350).events, [])
})

test('no hit is invented during a sparse hold, and a forfeit cancels a visible tail', () => {
  const viewer = createReplay({ seat: 1, send: assert.fail })
  viewer.record(state(597))
  const goal = state(600, 'goal')
  viewer.record(goal)
  viewer.sample(0)
  assert.deepEqual(viewer.sample(500), goal)
  const tail = state(639, 'goal')
  viewer.record(tail)
  assert.deepEqual(viewer.sample(1000), tail)
  viewer.record({ ...tail, phase: 'fulltime', endReason: 'forfeit' })
  assert.equal(viewer.sample(1001), null)
  viewer.skip()
})

test('a local skip during the tail cannot reopen the clip or end the other seat’s playback', () => {
  const votes = []
  const viewers = [0, 1].map(seat => createReplay({ seat, send: msg => votes.push({ seat, msg }) }))
  for (const viewer of viewers) {
    for (const frame of goalSequence()) viewer.record(frame)
    viewer.sample(0)
    viewer.record(state(615, 'goal'))
    assert.equal(viewer.sample(250).tick, 615)
  }
  viewers[0].skip()
  const hit = state(618, 'goal')
  hit.events.push(netHit(1, 617))
  for (const viewer of viewers) viewer.record(hit)
  viewers[0].skip()
  assert.equal(viewers[0].sample(300), null)
  assert.deepEqual(viewers[1].sample(300), hit)
  assert.deepEqual(votes, [{ seat: 0, msg: { v: 1, type: 'skip' } }])
  for (const viewer of viewers) {
    viewer.record(restartAfter(hit, 620))
    assert.equal(viewer.sample(301), null)
  }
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

test('a stalled renderer advances only retained poses before the visible target', () => {
  const viewer = createReplay({ seat: 0, send: assert.fail })
  const frames = goalSequence()
  for (const frame of frames) viewer.record(frame)
  const steps = []
  function advance(frame, dt) {
    steps.push([structuredClone(frame), dt])
    frame.players[0].pos.x = 999
    frame.ball.vel.x = 999
    frame.events.length = 0
  }
  assert.deepEqual(viewer.sample(0, advance), frames[0])
  assert.deepEqual(viewer.sample(200, advance), frames[3])
  // Tick 606 was never confirmed. The rebound follows the actual six-tick gap.
  assert.deepEqual(steps, [[frames[1], 3 / 60], [frames[2], 6 / 60]])
  for (const time of [200, 50, 150, 200]) {
    const expected = frames.find(f => f.tick === 600 + time * .06)
    assert.deepEqual(viewer.sample(time, advance), expected)
  }
  assert.equal(steps.length, 2)
  // Replacing a scene loses its pose caches. Only the new scene needs the prefix.
  const fresh = []
  assert.deepEqual(viewer.sample(200, frame => fresh.push(frame)), frames[3])
  assert.deepEqual(fresh, frames.slice(0, 3))
  assert.deepEqual(viewer.sample(200, advance), frames[3])
  assert.equal(steps.length, 2)
})

test('the 204 to 264 stall solves 19 missing samples once and leaves the deadline unchanged', () => {
  for (const seat of [0, 1]) {
    const viewer = createReplay({ seat, send: assert.fail })
    const missed = []
    const advance = s => missed.push(s.tick)
    const ticks = []
    for (let tick = 33; tick <= 180; tick += 3) ticks.push(tick)
    ticks.push(181)
    for (const tick of ticks) viewer.record(state(tick, tick === 181 ? 'goal' : 'live'))
    const time = tick => (tick - 33 - Math.min(118, tick - 33) / 2) * 1000 / 60
    for (const tick of ticks) assert.equal(viewer.sample(time(tick), advance).tick, tick)
    for (let tick = 183; tick <= 204; tick += 3) {
      viewer.record(state(tick, 'goal'))
      assert.equal(viewer.sample(time(tick), advance).tick, tick)
    }
    assert.deepEqual(missed, [])
    for (let tick = 207; tick <= 354; tick += 3) viewer.record(state(tick, 'goal'))
    assert.equal(viewer.sample(2867, advance).tick, 264)
    for (const tick of [180, 165, 168, 171, 264]) assert.equal(viewer.sample(time(tick), advance).tick, tick)
    assert.equal(viewer.sample(time(268), advance), null)
    assert.equal(viewer.sample(0, advance), null)
    assert.deepEqual(missed, Array.from({ length: 19 }, (_, i) => 207 + 3 * i))
  }
})

test('a full 60 Hz clip bounds pose work and never advances after skip, restart or expiry', () => {
  const messages = []
  const viewer = createReplay({ seat: 1, send: m => messages.push(m) })
  const missed = []
  const advance = s => missed.push(s.tick)
  for (const match of ['skip', 'restart', 'expired', 'dense']) {
    for (let t = 0; t <= 330; t++) viewer.record(state(t, t < 150 ? 'live' : 'goal', match))
    assert.equal(viewer.sample(0, advance).tick, 0)
    if (match === 'skip') viewer.skip()
    if (match === 'restart') viewer.record(state(331, 'kickoff', match))
    if (match === 'expired') assert.equal(viewer.sample(2950, advance), null)
    const frame = viewer.sample(2900, advance)
    if (match !== 'dense') {
      assert.equal(frame, null)
      assert.deepEqual(missed, [])
    } else {
      assert.equal(frame.tick, 234)
      assert.deepEqual(missed, Array.from({ length: 233 }, (_, i) => i + 1))
    }
  }
  assert.deepEqual(messages, [{v:1, type:'skip'}])
})

test('30 and 60 fps preserve the visible cadence and solve the same confirmed timeline', () => {
  for (const fps of [30, 60]) {
    const viewer = createReplay({ seat: 0, send: assert.fail })
    const retained = []
    for (let tick = 33; tick <= 264; tick += 3) {
      if (tick === 183) retained.push(state(181, 'goal'))
      retained.push(state(tick, tick < 181 ? 'live' : 'goal'))
    }
    for (const s of retained) viewer.record(s)
    const solved = []
    const advance = s => solved.push(s.tick)
    let visible = 0
    for (let i = 0; i < fps * 176 / 60; i++) {
      const ms = i * 1000 / fps
      const frame = viewer.sample(ms, advance)
      const elapsed = ms * 60 / 1000
      const due = 33 + elapsed + Math.min(elapsed, 59)
      assert.equal(frame.tick, retained.findLast(s => s.tick <= due + 1e-9).tick)
      if (solved.at(-1) !== frame.tick) solved.push(frame.tick)
      visible++
    }
    assert.equal(visible, fps === 30 ? 88 : 176)
    assert.deepEqual(solved, retained.map(s => s.tick))
  }
})

// Controlled predictor for the standalone module. The reversal makes a
// straight chord, a held frame or a projection from the wrong end observable.
function flightFixture(gap = 3) {
  function predictFlight(ball, seconds, weather) {
    const t = seconds * 60
    return {
      pos: { x: ball.pos.x + t / 3, y: 0.11 + Math.abs(1 - t) / 20, z: 1 },
      vel: { x: 20, y: t < 1 ? -3 : 3, z: 0 },
      spin: { x: t, y: weather === 'dry' ? 5 : 6, z: 1 }
    }
  }
  const a = state(171), b = state(171 + gap), goal = state(183, 'goal')
  a.ball = predictFlight(a.ball, 0, 'dry')
  b.ball = predictFlight(a.ball, gap / 60, 'dry')
  return {a, b, goal, predictFlight}
}

test('verified flight is a detached view over the earlier confirmed pose at every cadence', () => {
  const {a, b, goal, predictFlight} = flightFixture()
  // As in the shot's t168–171 approach, a selection switch can happen
  // without any ball contact. Keep the earlier selection through the gap.
  b.selected[1] = 'VGR-2'
  for (const seat of [0, 1]) for (const fps of [30, 60, 120]) for (const speed of [1, 0.5]) {
    const viewer = createReplay({send:assert.fail, seat, predictFlight})
    for (const frame of [a, b, goal]) viewer.record(frame)
    const timing = {}
    const advance = assert.fail
    for (let n = 0; n * speed * 60 / fps < 3; n++) {
      const t = n * speed * 60 / fps
      const frame = viewer.sample(n * speed * 1000 / fps, advance, timing)
      assert.deepEqual(frame, a)
      assert.equal(timing.ballTick, a.tick + t)
      if (!t) assert.ok(!('ballView' in timing))
      else {
        assert.deepEqual(timing.ballView, predictFlight(a.ball, t / 60, 'dry'))
        timing.ballView.pos.y = -10
        frame.ball.spin.x = 100
      }
    }
    assert.deepEqual(viewer.sample(50, advance, timing), b)
    assert.deepEqual(timing, {ballTick:b.tick})
    for (const t of [2, 1, 1, 2.5, 0.25]) {
      assert.deepEqual(viewer.sample(t * 1000 / 60, advance, timing), a)
      assert.deepEqual(timing, {ballTick:a.tick+t, ballView:predictFlight(a.ball, t / 60, 'dry')})
    }
    assert.deepEqual(viewer.sample(200, advance, timing), goal)
    assert.deepEqual(timing, {ballTick:goal.tick})
    viewer.record(restartAfter(goal, 363))
    assert.equal(viewer.sample(25, advance, timing), null)
    assert.deepEqual(timing, {})
  }
})

test('the flight sidecar is optional and clears on skip, invalid time and disposal', () => {
  const {a, b, goal, predictFlight} = flightFixture()
  for (const predictor of [undefined, assert.fail, predictFlight]) {
    const viewer = createReplay({seat:0, send:()=>{}, predictFlight:predictor})
    for (const s of [a,b,goal]) viewer.record(s)
    const timing = {ballView:b.ball, ballTick:900}
    viewer.sample(0)
    assert.deepEqual(viewer.sample(25), a)
    if (predictor === assert.fail) continue
    assert.deepEqual(viewer.sample(25, undefined, timing), a)
    if (predictor) assert.equal(timing.ballTick, 172.5)
    else assert.deepEqual(timing, {ballTick:171})
    assert.equal(viewer.sample(NaN, undefined, timing), null)
    assert.deepEqual(timing, {})
    viewer.sample(25, undefined, timing)
    viewer.skip()
    assert.equal(viewer.sample(25, undefined, timing), null)
    assert.deepEqual(timing, {})
    viewer.dispose()
    assert.equal(viewer.sample(25, undefined, timing), null)
    assert.deepEqual(timing, {})
  }
})

test('rejects obstructions, touches, holds, cuts, rolling balls and any endpoint mismatch', () => {
  function fallback(change, gap = 3) {
    const {a, b, goal, predictFlight} = flightFixture(gap)
    change(a,b)
    const viewer = createReplay({seat:1, send:assert.fail, predictFlight})
    for (const s of [a,b,goal]) viewer.record(s)
    viewer.sample(0)
    const timing = {}
    assert.deepEqual(viewer.sample(25, undefined, timing), a)
    assert.deepEqual(timing, {ballTick:a.tick})
  }
  fallback(()=>{}, 7)
  for (const field of ['pos','vel','spin']) for (const axis of ['x','y','z']) {
    fallback((a,b)=>{b.ball[field][axis] += 1e-6})
  }
  for (const change of [
    (a,b)=>{b.ball.spin.x = NaN},
    (a,b)=>{a.ball.heldBy = a.players[0].id},
    (a,b)=>{b.ball.heldBy = b.players[1].id},
    (a,b)=>{a.ball.pos.y = 0.11},
    (a,b)=>{b.settings.weather = 'wet'},
    (a,b)=>{a.settings.weather = b.settings.weather = 'unknown'},
    (a,b)=>{b.restart = {kind:'direct', team:0, pos:{x:1,z:1}}},
    (a,b)=>{b.lastTouch = {tick:172, playerId:b.players[1].id, kind:'save'}},
    (a,b)=>{b.events.push({id:'M1:4', tick:174, type:'post'})},
    (a,b)=>{b.score[0]++},
    (a,b)=>{b.attack = [-1,1]},
    (a,b)=>{b.possession = 1},
    (a,b)=>{b.eventSeq = 10}
  ]) fallback(change)
})

test('late evidence disables a bracket even on repeat and rewind without leaking future events', () => {
  const {a, b, goal, predictFlight} = flightFixture(6)
  const viewer = createReplay({seat:0, send:assert.fail, predictFlight})
  for (const s of [a,b,goal]) viewer.record(s)
  const timing = {}
  viewer.sample(0)
  const before = viewer.sample(25, undefined, timing)
  assert.equal(timing.ballTick, 172.5)
  viewer.recordEvent({id:'M1:42', type:'touch', tick:175})
  for (const ms of [25,100,25]) {
    const shown = viewer.sample(ms, undefined, timing)
    assert.deepEqual(shown, ms===100 ? b : a)
    assert.deepEqual(timing, {ballTick:shown.tick})
  }
  assert.deepEqual(before, a)
})

test('a dropped packet across the speed change keeps hidden advances and decision timing confirmed', () => {
  const {a,b,predictFlight} = flightFixture(6)
  const goal = state(204,'goal') // Switch to 1x at 174, inside the gap.
  const viewer = createReplay({seat:0, send:assert.fail, predictFlight})
  const frames = [state(165),state(168),a,b,goal]
  for (const frame of frames) viewer.record(frame)
  const missed = [], advance = s=>missed.push(s), timing = {}
  viewer.sample(0, advance, timing)
  for (const [elapsed,tick] of [[5.5,175],[4,173],[4.5,174]]) {
    assert.deepEqual(viewer.sample(elapsed*1000/60, advance, timing), a)
    assert.equal(timing.ballTick,tick)
    assert.deepEqual(timing.ballView,predictFlight(a.ball,(tick-a.tick)/60,'dry'))
  }
  assert.deepEqual(missed,[frames[1]])
  assert.deepEqual(viewer.sample(575, advance, timing), goal)
  assert.deepEqual(missed,[frames[1],b])
  assert.deepEqual(timing,{ballTick:204})
})

test('never projects across a goal decision, into an unconfirmed tail or beyond expiry', () => {
  const {a,b} = flightFixture()
  // Even a numerically matching endpoint is ineligible after a phase cut.
  b.phase = 'goal'
  const viewer = createReplay({seat:0, send:assert.fail, predictFlight:assert.fail})
  viewer.record(a)
  viewer.record(b)
  const timing = {}
  viewer.sample(0)
  assert.deepEqual(viewer.sample(25, undefined, timing), a)
  assert.deepEqual(timing,{ballTick:a.tick})
  assert.deepEqual(viewer.sample(500, undefined, timing), b)
  assert.deepEqual(timing,{ballTick:b.tick})
  assert.equal(viewer.sample(1500, undefined, timing), null)
  assert.deepEqual(timing,{})
})
