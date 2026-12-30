import test from 'node:test'
import assert from 'node:assert/strict'
import { samples } from '../contracts/samples.mjs'
import { predictFlight, stepBall } from '../ball/index.mjs'
import { createInput } from '../input/index.mjs'
import { createDirectory } from '../rooms/index.mjs'
import { createLoop } from '../runtime/index.mjs'
import { movePlayer } from '../movement/index.mjs'
import { prepareRestart } from '../restarts/index.mjs'
import { createReplay } from '../replay/index.mjs'
import { createBuffer } from '../sync/interpolation.mjs'
import { createSync, encodeSnapshot } from '../sync/index.mjs'

const epoch = 1800000000000
const local = (s, seat = 0) => s.players.find(p => p.id === s.selected[seat])
const full = (s, ack = 0) => encodeSnapshot(s, null, ack, epoch)
const advance = (s, ticks = 3) => ({ ...structuredClone(s), tick: s.tick + ticks, clock: s.clock + ticks / 60 })
// B05 adds a per-seat counter to the envelope after C01 encodes the frame.
const published = (packet, revision) => ({ ...packet, revision })
const event = e => ({ v: 1, type: 'event', event: e })

test('codec detaches plain JSON, replaces whole arrays, omits unchanged data and credentials', () => {
  const { live } = samples()
  const before = structuredClone(live)
  const base = full(live)
  const next = advance(live)
  local(next).stamina = 0.9
  next.advantage = { team: 0 }
  next.offside = { playerId: next.selected[1] }
  const expected = structuredClone(next)
  const delta = encodeSnapshot(next, live, 2, epoch + 50)
  assert.deepEqual(next, expected)
  assert.deepEqual(live, before)
  assert.equal(delta.type, 'delta')
  assert.equal(delta.baseTick, live.tick)
  assert.deepEqual(Object.keys(delta.patch).sort(), ['advantage', 'clock', 'offside', 'players', 'tick'])
  local(live).yellow++
  local(next).stamina = 0
  assert.deepEqual(base.state, before)
  assert.deepEqual({ ...base.state, ...delta.patch }, expected)
  next.token = 'private'
  next.players[0].resumeToken = 'private'
  for (const prior of [null, before]) {
    assert.doesNotMatch(JSON.stringify(encodeSnapshot(next, prior, 2, epoch)), /private/)
  }
})

test('discipline flight stays server-only across both diff baselines, keyframes and restores', () => {
  const { live } = samples()
  live.discipline = { cards: [], countdown: { kind: 'keeper', team: 1, seconds: 5 }, released: null }
  live.lifecycle = { pendingPenalty: null }
  live.stats[0].flight = 12 // Unrelated data with the same key remains public.
  const strike = { tick: live.tick, t: .375 }
  for (const seat of [0, 1]) {
    const client = createSync({ seat, send: assert.fail })
    let previous = null, control = null
    for (const [i, flight] of [strike, { tick: live.tick + 2, t: .125 }, null, undefined, strike, strike].entries()) {
      const state = advance(live, i === 5 ? 30 : i * 3)
      if (i >= 4) state.discipline.released = state.selected[1]
      if (flight !== undefined) state.discipline.flight = flight
      const expected = structuredClone(state)
      delete expected.discipline.flight
      delete expected.lifecycle.pendingPenalty
      const before = structuredClone(state)
      if (flight) Object.freeze(flight)
      Object.freeze(state.discipline)
      Object.freeze(state)
      const ack = i + seat, time = epoch + i * 50
      const frame = encodeSnapshot(state, previous, ack, time)
      assert.equal(JSON.stringify(frame), JSON.stringify(encodeSnapshot(expected, control, ack, time)))
      assert.equal(frame.type, i === 0 || i === 5 ? 'snapshot' : 'delta')
      if (frame.type === 'delta') assert.equal(Object.hasOwn(frame.patch, 'discipline'), i === 4)
      assert.ok(client.receive(frame))
      assert.deepEqual(client.sample().discipline, expected.discipline)
      if (i === 1) {
        assert.ok(client.receive({ v: 1, type: 'welcome', seat, room: { matchId: state.matchId } }))
        const restore = encodeSnapshot(state, null, ack, time)
        assert.deepEqual(restore.state, expected)
        assert.ok(client.receive(restore))
        assert.deepEqual(client.sample(), expected)
      }
      assert.deepEqual(state, before)
      // Exercise both B05's private clone and a reconstructed public baseline.
      previous = seat ? expected : state
      control = expected
    }
    client.dispose()
  }
})

test('private shove changes never replace public discipline or leak on reload', () => {
  const live = { ...samples().live, discipline: { cards: [], countdown: { kind: 'keeper', team: 1, seconds: 5 } } }
  Object.assign(live.stats[0], { shove: 2 })
  const first = { tick: live.tick, ids: [live.selected[0]] }
  const next = { tick: live.tick + 3, ids: [...live.selected] }
  for (const seat of /** @type {const} */ ([0, 1])) {
    const client = createSync({ seat, send: assert.fail })
    let previous = null, control = null
    for (const [i, shove] of [first, next, undefined, next, first, next].entries()) {
      const expected = advance(live, i === 5 ? 30 : i * 3)
      if (i >= 4) expected.discipline.countdown.seconds--
      const state = structuredClone(expected)
      if (shove) state.discipline.shove = structuredClone(shove)
      if (seat === 1) state.discipline.flight = { tick: state.tick, t: .375 }
      const before = structuredClone(state)
      const ack = i + 1, time = epoch + i * 50
      const reference = encodeSnapshot(expected, control, ack, time)
      // Compare the host's private baseline and a client-reconstructed one.
      for (const base of [previous, control]) {
        const original = structuredClone(base)
        const frame = encodeSnapshot(state, base, ack, time)
        assert.deepEqual(base, original)
        assert.equal(JSON.stringify(frame), JSON.stringify(reference))
        assert.equal(frame.type, i === 0 || i === 5 ? 'snapshot' : 'delta')
        if (frame.type === 'delta') assert.equal(Object.hasOwn(frame.patch, 'discipline'), i === 4)
      }
      const reload = encodeSnapshot(state, null, ack, time)
      assert.deepEqual(reload, { v: 1, type: 'snapshot', state: expected, ack, serverTime: time })
      assert.ok(client.receive(encodeSnapshot(state, previous, ack, time)))
      assert.deepEqual(client.sample(), expected)
      assert.deepEqual(state, before)
      previous = state
      control = expected
    }
    client.dispose()
  }
})

test('both seats keep pendingPenalty private and preserve control bytes across full and delta frames', () => {
  const { live } = samples()
  live.lifecycle = { lastTick: live.tick, goalIds: [], shotTeam: null }
  live.penaltyExtended = false
  const shot = advance(live)
  shot.lastRestart = { kind: 'penalty', team: 0, pos: { x: 41.5, z: 0 }, tick: shot.tick, t: 0.4,
    otherTouched: false }
  const moving = advance(shot)
  moving.lifecycle.lastTick = moving.tick
  moving.penaltyExtended = true
  const settled = advance(moving)
  const retake = advance(settled)
  retake.phase = 'restart'
  retake.restart = { kind: 'penalty', team: 0, pos: { x: 41.5, z: 0 } }
  const again = advance(retake)
  again.phase = 'live'
  again.restart = null
  again.lastRestart.tick = again.tick
  const goal = advance(again)
  goal.phase = 'goal'
  goal.score[0]++
  goal.lifecycle.goalIds.push('goal-1')

  const pending = { tick: shot.tick }
  const sequence = [[live, null], [shot, pending], [moving, pending], [settled, null],
    [retake, null], [again, { tick: again.tick }], [goal, null]]
  for (const seat of [0, 1]) {
    const client = createSync({ seat, send: assert.fail })
    let prior = null, control = null
    for (const [state, pendingPenalty] of sequence) {
      const authority = structuredClone(state)
      authority.lifecycle.pendingPenalty = pendingPenalty
      const before = JSON.stringify([authority, prior])
      Object.freeze(authority.lifecycle)
      Object.freeze(authority)
      const ack = state.tick + seat
      const now = epoch + state.tick * 1000 / 60
      const expected = encodeSnapshot(state, control, ack, now)
      const frame = encodeSnapshot(authority, prior, ack, now)
      assert.equal(JSON.stringify(frame), JSON.stringify(expected))
      assert.equal(JSON.stringify(encodeSnapshot(authority, null, ack, now)),
        JSON.stringify(encodeSnapshot(state, null, ack, now)))
      assert.equal(JSON.stringify([authority, prior]), before)
      assert.ok(client.receive(frame))
      assert.deepEqual(client.sample(), state)
      // B05 keeps a private clone. A reconstructed wire baseline lacks the tracker.
      prior = seat ? state : authority
      control = state
    }
    client.dispose()
  }
})

// Public movement, keeper decisions and selection are the same in these
// controls. Only the server's pending strike and residual run are mirrored.
for (const phase of /** @type {const} */ (['restart', 'shootout'])) {
  test(`${phase} penalty intent stays private across holds, cancellation, restore and release`, () => {
    for (const team of /** @type {const} */ ([0, 1])) {
      const { live, room } = samples()
      const sign = phase === 'shootout' ? 1 : live.attack[team]
      const takerId = live.selected[team]
      const keeperId = live.players.find(p => p.team !== team && p.position === 'GK')?.id
      const spot = { kind: 'penalty', team, takerId, pos: { x: 41.5 * sign, z: 0 },
        keeperId, keeperZ: 0, preparedTick: 600 }
      const visible = { ...live, phase, restart: spot, lifecycle: { lastTick: 600 } }
      if (phase === 'shootout') visible.shootout = { team, takerId, score: [0, 0], attempt: 1, kicks: [] }
      const changed = advance(visible, 9)
      changed.restart.keeperZ = 0.3
      changed.restart.dive = 1
      changed.players[2].pos.z += 0.2
      changed.nextSelected[team] = changed.players.find(p => p.team === team && p.position === 'MF').id
      const released = advance(changed, 24)
      released.phase = phase === 'shootout' ? phase : 'live'
      released.restart = null
      released.lastRestart = { kind: 'penalty', team, takerId, pos: spot.pos, tick: released.tick, t: 0.4 }
      released.ball.vel.z = 5
      const reset = advance(visible, 36)
      reset.restart.preparedTick = reset.tick
      if (reset.shootout) reset.shootout.attempt++

      for (const seat of /** @type {const} */ ([0, 1])) {
        const client = createSync({ seat, send: assert.fail })
        let revision = 0
        let control = null
        let previous = null
        // Exercise both private B05 baselines and already projected baselines.
        for (const [state, intent] of /** @type {const} */ ([
          [visible, 'press'], [advance(visible), 'hold'], [advance(visible, 6), 'cancel'],
          [changed, 'run'], [advance(changed), 'both'], [advance(changed, 21), 'hold'],
          [released, 'none'], [reset, 'none']
        ])) {
          const ack = state.tick + seat
          const time = epoch + state.tick * 1000 / 60
          const expected = encodeSnapshot(state, control, ack, time)
          for (const z of [-1, 1]) {
            const authority = structuredClone(state)
            authority.lifecycle.pendingPenalty = phase === 'restart' && state === released ? { tick: state.tick } : null
            const aim = { x: 0.96 * sign, z: 0.28 * z }
            if (['press', 'hold', 'both'].includes(intent)) {
              authority.restart.charge = { action: 'shot', aim, held: state.tick / 1000, power: 0.7, curl: 28 * z }
            }
            if (intent === 'run' || intent === 'both') {
              authority.restart.run = { playerId: authority.nextSelected[team], aim, until: state.tick + 90 }
            }
            const original = JSON.stringify([authority, previous])
            Object.freeze(authority.restart)
            Object.freeze(authority.lifecycle)
            Object.freeze(authority)
            const frame = encodeSnapshot(authority, previous, ack, time)
            const restore = encodeSnapshot(authority, null, ack, time)
            assert.equal(JSON.stringify(frame), JSON.stringify(expected))
            assert.equal(JSON.stringify(restore), JSON.stringify(encodeSnapshot(state, null, ack, time)))
            assert.doesNotMatch(JSON.stringify([frame, restore]), /"(?:charge|run|pendingPenalty)":/)
            if (intent === 'cancel' || (intent === 'hold' && state.tick === 603)) {
              assert.ok(frame.type === 'delta' && !Object.hasOwn(frame.patch, 'restart'))
            }
            assert.equal(JSON.stringify([authority, previous]), original)
            if (z < 0) continue
            assert.ok(client.receive({ ...frame, revision: ++revision }))
            assert.deepEqual(client.sample()?.restart, state.restart)
            if (intent === 'both') {
              assert.ok(client.receive({ v: 1, type: 'welcome', token: 'test', seat,
                room: { ...room, matchId: state.matchId } }))
              assert.equal(client.sample(), null)
              assert.ok(client.receive({ ...restore, revision: ++revision }))
              assert.deepEqual(client.sample(), state)
            }
            previous = seat === 0 ? authority : state
          }
          control = state
        }
        const matchId = 'new-penalty-match'
        assert.ok(client.receive({ v: 1, type: 'load', matchId, seed: 42, rosterVersion: '1', room }))
        assert.equal(client.sample(), null)
        assert.ok(client.receive({ ...full({ ...live, matchId, tick: 0 }), revision: 1 }))
        assert.equal(client.sample()?.restart, null)
        client.dispose()
      }
    }
  })
}

test('ordinary restart charge, run and unrelated action data survive full and delta frames', () => {
  const { live } = samples()
  const aim = { x: 0.8, z: 0.6 }
  const charge = { action: 'pass', aim, held: 0.35, power: 0.4, curl: 12 }
  const run = { playerId: live.nextSelected[0], aim, until: 690 }
  const before = advance(live)
  before.phase = 'restart'
  before.restart = { kind: 'direct', team: 0, pos: { x: 30, z: 0 } }
  const after = advance(before)
  Object.assign(after.restart, { charge, run })
  after.players[1].pendingStrike = { aim }
  const snapshot = full(after)
  const delta = encodeSnapshot(after, before, 1, epoch + 50)
  if (snapshot.type !== 'snapshot' || delta.type !== 'delta') throw new Error('unexpected frame type')
  assert.deepEqual(snapshot.state, after)
  assert.deepEqual({ ...before, ...delta.patch }, after)
})

test('player impacts survive JSON snapshots, deltas and unchanged frames until authoritative deletion', () => {
  const { live } = samples()
  const wire = msg => JSON.parse(JSON.stringify(msg))
  for (const kind of ['pressure', 'stumble', 'fall', 'slide']) {
    const client = createSync({ seat: 0, send() {} })
    const onset = advance(live)
    const impact = { tick: onset.tick, dx: 0.6, dz: -0.8, strength: 0.75, kind, durationTicks: 6 }
    for (const seat of [0, 1]) local(onset, seat).impact = { ...impact }
    assert.deepEqual(wire(full(onset)).state, onset)
    client.receive(wire(full(live)))
    const hit = wire(encodeSnapshot(onset, live, 0, epoch + 50))
    assert.equal(hit.type, 'delta')
    assert.ok(client.receive(hit))
    const shown = client.sample()
    for (const seat of [0, 1]) {
      assert.deepEqual(local(shown, seat).impact, impact)
      local(shown, seat).impact.strength = 0
    }
    const held = advance(onset)
    const unchanged = wire(encodeSnapshot(held, onset, 0, epoch + 100))
    assert.ok(!Object.hasOwn(unchanged.patch, 'players'))
    assert.ok(client.receive(unchanged))
    assert.deepEqual(client.sample(), held)
    const ended = advance(held)
    for (const seat of [0, 1]) delete local(ended, seat).impact
    const cleared = wire(encodeSnapshot(ended, held, 0, epoch + 150))
    assert.equal(cleared.type, 'delta')
    assert.deepEqual(cleared.patch.players, ended.players)
    assert.ok(client.receive(cleared))
    assert.equal(client.receive(hit), false)
    assert.deepEqual(client.sample(), ended)
    client.dispose()
  }
})

test('both seats and replay keep world-space impact direction and authoritative onset across interpolation', () => {
  const { live } = samples()
  live.period = 2
  live.attack = [-1, 1]
  const hit = advance(live)
  const impact = { tick: hit.tick, dx: -0.6, dz: 0.8, strength: 1, kind: 'fall', durationTicks: 6 }
  const away = local(hit, 1)
  away.impact = { ...impact }
  away.pos.x -= 0.3
  away.pos.z += 0.4
  const held = advance(hit)
  const goal = advance(held)
  goal.phase = 'goal'
  goal.score = [1, 0]
  delete local(goal, 1).impact

  for (const seat of [0, 1]) {
    let time = 0
    const client = createSync({ seat, send() {}, now: () => time })
    const replay = createReplay({ seat, send() {} })
    let previous = null
    for (const state of [live, hit, held, goal]) {
      time = (state.tick - live.tick) * 1000 / 60
      const frame = encodeSnapshot(state, previous, 0, epoch + time)
      assert.ok(client.receive(frame))
      previous = frame.type === 'snapshot' ? frame.state : { ...previous, ...frame.patch }
      replay.record(previous)
      const shown = client.sample(time + 25)
      assert.equal(shown.tick, state.tick)
      assert.deepEqual(local(shown, 1).impact, local(state, 1).impact)
      if (state === hit && seat === 0) {
        const { x, z } = local(shown, 1).pos
        assert.ok(x > away.pos.x && x < local(live, 1).pos.x)
        assert.ok(z < away.pos.z && z > local(live, 1).pos.z)
      }
    }
    assert.deepEqual(replay.sample(0), live)
    assert.deepEqual(replay.sample(50), hit)
    assert.deepEqual(replay.sample(100), held)
    assert.deepEqual(replay.sample(150), goal)
    replay.dispose()
    client.dispose()
  }
})

test('B03 predicts from post-impact velocity and rebases pending steps on the new server tick', () => {
  const { live, command } = samples()
  const player = local(live)
  player.impact = { tick: live.tick, dx: 0, dz: 1, strength: 0.9, kind: 'stumble', durationTicks: 5 }
  player.vel = { x: 0.4, z: 2.8 } // C05 already applied the impulse at onset.
  player.recovery = 2 / 60
  const initial = structuredClone(live)
  const sent = []
  let time = 0
  const client = createSync({ seat: 0, send: msg => sent.push(msg.command), now: () => time })
  const baseline = published(full(live, 3), 1)
  client.receive(baseline)
  // Inputs between frames can share a wire tick. Sequence gaps are not elapsed steps.
  const inputs = [command, ...[6, 8, 9].map(seq => ({ ...command, seq, action: 'none', edge: 'hold' }))]
  const step = (p, c, tick) => movePlayer(p, c && { ...c, tick }, { dt: 1 / 60, tick })
  function check(state, commands) {
    const expected = structuredClone(local(state))
    let tick = state.tick
    for (const c of commands) step(expected, c, ++tick)
    const shown = client.sample(time + 100)
    assert.equal(shown.tick, state.tick)
    assert.deepEqual(local(shown).impact, local(state).impact)
    assert.equal(local(shown).predictedKick, undefined)
    for (const key of ['vel', 'pos', 'facing', 'stride']) {
      assert.deepEqual(local(shown)[key], expected[key], key)
    }
  }
  assert.ok(client.input(command))
  const locked = local(client.sample())
  assert.equal(locked.predictedKick, undefined)
  assert.deepEqual(locked.facing, player.facing)
  assert.ok(Math.hypot(locked.vel.x, locked.vel.z) < Math.hypot(player.vel.x, player.vel.z))
  for (const c of inputs.slice(1)) assert.ok(client.input(c))
  check(live, inputs)
  const next = advance(live)
  for (let i = 1; i <= 3; i++) step(local(next), i === 1 ? inputs[0] : null, live.tick + i)
  const frame = published(encodeSnapshot(next, live, 4, epoch + 50), 2)
  time = 50
  assert.ok(client.receive(frame))
  check(next, inputs.slice(1))
  assert.equal(client.receive(frame), false)
  const extra = { ...inputs[1], tick: next.tick + 1, seq: 10 }
  assert.ok(client.input(extra))
  check(next, [...inputs.slice(1), extra])
  assert.deepEqual(sent, [...inputs, extra])
  assert.deepEqual(baseline.state, initial)
  assert.deepEqual(live, initial)
  assert.deepEqual(frame.patch.players, next.players)
})

test('independent baselines for match, phase, score, bookings, lineup, period and periodic recovery', () => {
  const { live } = samples()
  for (const change of [
    s => { s.matchId = 'new' }, s => { s.phase = 'goal' }, s => { s.score[1]++ },
    s => { local(s).yellow++ }, s => { local(s).id = 'sub' }, s => { s.period++ },
    s => { s.tick += 30 }, s => { delete s.offside }
  ]) {
    const next = advance(live)
    change(next)
    assert.equal(encodeSnapshot(next, live, 10, epoch).type, 'snapshot')
  }
})

test('B05 leave before first step displays unversioned forfeit at tick zero exactly once', () => {
  const { live, load } = samples()
  const client = createSync({ seat: 0, send() {} })
  const kickoff = { ...live, tick: 0, clock: 0, phase: 'kickoff' }
  const result = { id: live.matchId + ':forfeit', tick: 0, type: 'fulltime', team: 0, reason: 'forfeit' }
  const ended = { ...kickoff, phase: 'fulltime', events: [result] }
  const initial = full(kickoff, -1)
  const final = encodeSnapshot(ended, kickoff, -1, epoch)
  assert.equal(final.type, 'snapshot')
  assert.ok(!Object.hasOwn(final, 'revision'))
  client.receive(load)
  assert.ok(client.receive(initial))
  assert.ok(client.receive(event(result)))
  assert.ok(client.receive(final))
  assert.deepEqual(client.sample(), ended)
  for (const msg of [event(result), final, initial, { ...initial, revision: 10, serverTime: epoch + 10 },
    { ...final, revision: 11 }, full(advance(kickoff)), encodeSnapshot(advance(kickoff), kickoff, 0, epoch)]) {
    assert.equal(client.receive(msg), false)
  }
  client.receive({ v: 1, type: 'welcome', room: load.room, seat: 0 })
  assert.equal(client.receive(initial), false)
  assert.deepEqual(client.sample(), ended)
  const matchId = 'next'
  assert.ok(client.receive({ ...load, matchId }))
  assert.ok(client.receive(published(full({ ...kickoff, matchId }, -1), 1)))
  assert.equal(client.sample().phase, 'kickoff')
  assert.equal(client.receive(final), false)
})

test('same-tick countdown and score require newer full revisions, never wall time or deltas', () => {
  const { live, goal } = samples()
  const client = createSync({ seat: 0, send() {} })
  const countdown = { ...live, phase: 'countdown', countdown: 3 }
  const revised = (s, n) => published(full(s, 2), n)
  const start = revised(countdown, 1)
  assert.equal(client.receive(revised(countdown, 0)), false)
  assert.ok(client.receive(start))
  assert.equal(client.receive({ ...start, serverTime: epoch + 500 }), false)
  assert.equal(client.receive(full({ ...countdown, countdown: 2 }, 2)), false)
  const two = { ...countdown, countdown: 2 }
  assert.ok(client.receive(revised(two, 2)))
  assert.deepEqual(client.sample(), two)
  assert.ok(client.receive(revised(live, 3)))
  const scored = { ...goal, tick: live.tick, events: [{ ...goal.events[0], tick: live.tick }] }
  const delta = published(encodeSnapshot(advance(live), live, 2, epoch), 4)
  assert.equal(client.receive({ ...delta, tick: live.tick, patch: { score: [1, 0] } }), false)
  assert.equal(client.receive(revised(scored, 2)), false)
  assert.ok(client.receive(revised(scored, 4)))
  for (const stale of [start, revised(scored, 4), revised(live, 5), revised({ ...scored, phase: 'countdown' }, 5),
    revised({ ...scored, tick: live.tick - 1 }, 5), revised(scored, NaN), revised(scored, 5.5)]) {
    assert.equal(client.receive(stale), false)
  }
  assert.deepEqual(client.sample(), scored)
  assert.ok(client.receive(revised({ ...scored, phase: 'restart' }, 5)))
})

test('revision order belongs to a seat, survives reconnect and resets on rematch', () => {
  const { live, load } = samples()
  const home = createSync({ seat: 0, send() {} })
  const away = createSync({ seat: 1, send() {} })
  assert.ok(home.receive(published(full(live), 8)))
  assert.ok(away.receive(published(full(live), 1)))
  const next = advance(live)
  const packet = encodeSnapshot(next, live, 0, epoch + 50)
  assert.ok(away.receive(published(packet, 2)))
  assert.equal(home.receive(published(packet, 2)), false)
  assert.equal(home.receive(packet), false)
  assert.deepEqual(home.sample(), live)
  assert.ok(home.receive({ v: 1, type: 'welcome', room: load.room, seat: 0 }))
  assert.equal(home.receive(published(full(live), 8)), false)
  assert.ok(home.receive(published(full(next), 9)))
  const ended = { ...next, phase: 'fulltime' }
  assert.ok(home.receive(published(full(ended), 10)))
  assert.equal(home.receive(published(full(next), 11)), false)
  assert.deepEqual(home.sample(), ended)
  const matchId = 'rematch'
  assert.ok(home.receive({ ...load, matchId }))
  assert.ok(home.receive(published(full({ ...live, matchId }), 1)))
  assert.equal(home.receive(published(full(ended), 10)), false)
})

test('shared pause drops pending input and same-tick resume cannot interpolate over zero time', () => {
  const { live, command, load } = samples()
  const client = createSync({ seat: 0, send() {}, now: () => 0 })
  const lobby = phase => ({ v: 1, type: 'lobby', room: { ...load.room, phase } })
  const initial = published(full(live, 3), 1)
  client.receive(initial)
  client.input(command)
  assert.ok(client.receive(lobby('paused')))
  assert.equal(client.receive(lobby('paused')), false)
  assert.deepEqual(client.sample(), live)
  assert.equal(client.input({ ...command, seq: 5 }), false)
  assert.equal(client.receive(initial), false)
  const resume = published(encodeSnapshot(live, null, 3, epoch + 3000), 2)
  assert.ok(client.receive(resume))
  assert.equal(client.receive(resume), false)
  assert.ok(client.receive(lobby('live')))
  assert.deepEqual(client.sample(), live)
  assert.ok(client.input({ ...command, seq: 5 }))
  assert.equal(local(client.sample()).predictedKick.seq, 5)
})

test('fulltime overrides pending local motion, kick and remote interpolation immediately', () => {
  const { live, command } = samples()
  const client = createSync({ seat: 0, send() {}, now: () => 0 })
  client.receive(full(live, 3))
  const next = advance(live)
  local(next, 1).pos.x++
  client.receive(published(encodeSnapshot(next, live, 3, epoch + 50), 8))
  client.input(command)
  assert.ok(local(client.sample()).predictedKick)
  const ended = { ...next, phase: 'fulltime' }
  for (const stale of [published(full(ended, 2), 9), published(full(ended, 3), 7),
    published(full(ended, 3), 8)]) assert.equal(client.receive(stale), false)
  assert.ok(client.receive(published(encodeSnapshot(ended, next, 3, epoch + 50), 9)))
  assert.deepEqual(client.sample(), ended)
  assert.equal(client.input({ ...command, seq: 5 }), false)
  assert.equal(client.receive(published(full(next, 3), 10)), false)
  assert.deepEqual(client.sample(1000), ended)
})

test('predict with B03 immediately, replay only unacked input, ease small errors and respect selection', () => {
  const { live, command } = samples()
  const sent = []
  let time = 0
  const client = createSync({ send: m => sent.push(m), seat: 0, now: () => time })
  assert.equal(client.sample(), null)
  assert.equal(client.input(command), false)
  const snap = full(live, 3)
  client.receive(snap)
  assert.equal(client.input(command), true)
  assert.equal(client.input(command), false)
  assert.equal(client.input({ ...command, seq: 5, matchId: 'stale' }), false)
  assert.deepEqual(sent, [{ v: 1, type: 'input', command }])
  const first = client.sample()
  assert.ok(local(first).pos.x > local(live).pos.x)
  assert.equal(local(first).predictedKick.action, 'through')
  assert.deepEqual(first.ball, live.ball)
  assert.deepEqual(first.events, [])
  const c2 = { ...command, action: 'none', tick: 602, seq: 5 }
  client.input(c2)
  const old = local(client.sample()).pos
  c2.move.x = -1
  const next = advance(live)
  local(next).pos.x += 0.2
  time = 50
  client.receive(encodeSnapshot(next, live, 4, epoch + time))
  assert.deepEqual(local(client.sample()).pos, old)
  assert.ok(!local(client.sample()).predictedKick)
  const expected = structuredClone(local(next))
  movePlayer(expected, { ...c2, move: { x: 1, z: 0 } }, { dt: 1 / 60 })
  assert.deepEqual(local(client.sample(150)).pos, expected.pos)
  const switched = advance(next)
  switched.selected[0] = next.nextSelected[0]
  time = 160
  client.receive(full(switched, 4))
  assert.deepEqual(local(client.sample()), local(switched))
  assert.deepEqual(snap.state, live)
  client.dispose()
  assert.equal(client.input({ ...command, seq: 6 }), false)
  assert.equal(client.receive(snap), false)
  assert.equal(client.sample(), null)
})

test('a rejected pass burst settles on fresh stationary frames without a new ACK or retry', () => {
  const { live, command } = samples()
  const sent = []
  let time = 0
  const client = createSync({ seat: 0, send: msg => sent.push(msg), now: () => time })
  client.receive(published(full(live, -1), 1))
  for (let seq = 1; seq <= 18; seq++) {
    time = (seq - 1) * 1000 / 60
    const neutral = seq === 18
    assert.ok(client.input({ ...command, seq, action: neutral ? 'none' : 'pass',
      edge: seq === 1 ? 'press' : seq === 17 ? 'release' : 'hold',
      held: neutral ? 0 : time / 1000, move: neutral ? { x: 0, z: 0 } : command.move }))
  }
  const speculative = client.sample()
  for (let i = 0; i < 10; i++) {
    const message = i < 2 ? 'Too many queued actions.' : 'Slow down and retry.'
    assert.equal(client.receive({ v: 1, type: 'error', code: 'RATE_LIMITED', message }), false)
  }
  assert.deepEqual(client.sample(), speculative)
  // B05 consumed 1..8, then the selected player braked to a stop. Neither
  // the rejected release nor the rejected neutral will advance the ACK.
  time = 500
  const stopped = advance(live, 30)
  const first = published(full(stopped, 8), 2)
  assert.ok(client.receive(first))
  assert.ok(local(client.sample()).vel.x > 0)
  time = 1000
  assert.equal(client.receive(first), false)
  assert.equal(client.receive(published(full(advance(stopped), 7), 3)), false)
  assert.ok(local(client.sample()).vel.x > 0)
  const idle = advance(stopped, 30)
  assert.ok(client.receive(published(full(idle, 8), 3)))
  assert.deepEqual(local(client.sample()).vel, local(idle).vel)
  assert.deepEqual(client.sample(time + 100), idle)
  assert.equal(sent.length, 18)
  assert.equal(client.input({ ...command, seq: 17 }), false)
  assert.ok(client.input({ ...command, seq: 19, tick: idle.tick + 1, action: 'none' }))
  assert.equal(sent.length, 19)
  assert.ok(local(client.sample(time + 100)).vel.x > 0)
})

test('a lost release ages out independently of newer ordered inputs and a late real ACK', () => {
  const { live, command } = samples()
  let time = 0
  const client = createSync({ seat: 0, send() {}, now: () => time })
  client.receive(full(live, 3))
  assert.ok(client.input(command))
  time = 400
  const newer = [{ x: 0, z: 1 }, { x: 0, z: -1 }, { x: -1, z: 0 }].map((move, i) =>
    ({ ...command, move, seq: 5 + i, tick: live.tick + 25 + i, action: 'none', edge: 'hold' }))
  for (const c of newer) assert.ok(client.input(c))
  time = 550
  const state = advance(live, 33)
  assert.ok(client.receive(full(state, 3)))
  const expected = structuredClone(local(state))
  for (const c of newer) movePlayer(expected, c, { dt: 1 / 60 })
  const shown = local(client.sample(time + 100))
  assert.deepEqual(shown.pos, expected.pos)
  assert.deepEqual(shown.vel, expected.vel)
  assert.deepEqual(shown.facing, expected.facing)
  assert.equal(shown.predictedKick, undefined)
  time = 700
  const late = advance(state, 9)
  movePlayer(local(late), command, { dt: 1 / 60 })
  assert.ok(client.receive(full(late, 4)))
  const replay = structuredClone(local(late))
  for (const c of newer) movePlayer(replay, c, { dt: 1 / 60 })
  assert.deepEqual(local(client.sample(time + 100)).pos, replay.pos)
  assert.deepEqual(client.sample().events, [])
})

for (const team of [0, 1]) {
  test(`prepared penalty for team ${team} replaces the stand-in keeper in one draw on both seats`, () => {
    const { live } = samples()
    const defense = 1 - team
    const sign = live.attack[team]
    const before = { ...live, tick: 3, phase: 'restart',
      restart: { kind: 'penalty', team, pos: { x: 41.5 * sign, z: 0 } } }
    const ctx = { dt: 1 / 60, commands: {}, emit() {} }
    before.players.find(p => p.team === defense && p.position === 'GK').red = true
    prepareRestart(before, ctx)
    const standIn = before.restart.keeperId
    before.restart.charge = { action: 'shot', aim: { x: sign, z: 0 }, held: 0.3, power: 0.6, curl: 0 }

    // Model C12's reassignment at t4, keeping the taker and original whistle.
    const changed = advance(before, 1)
    const sub = changed.players.find(p => p.team === defense && p.position === 'MF')
    sub.id = defense ? 'VGR-cor' : 'CBA-nor'
    sub.position = 'GK'
    changed.restart.keeperId = sub.id
    prepareRestart(changed, ctx)
    const after = advance(changed, 2)
    const onLine = s => s.players.filter(p => p.pos.x === sign * 52.5).map(p => p.id)
    assert.deepEqual(onLine(before), [standIn])
    assert.deepEqual(onLine(after), [sub.id])
    assert.equal(after.restart.preparedTick, 3)
    assert.deepEqual(after.restart.charge, before.restart.charge)
    const publicRestart = structuredClone(after.restart)
    delete publicRestart.charge

    for (const seat of [0, 1]) {
      let now = 0
      const client = createSync({ seat, send: assert.fail, now: () => now })
      assert.ok(client.receive(full(before)))
      assert.deepEqual(onLine(client.sample(49)), [standIn])
      now = 50
      const frame = encodeSnapshot(after, before, 0, epoch + now)
      assert.ok(client.receive(frame))
      assert.equal(client.receive(frame), false)
      for (const ms of [50, 50, 66, 75, 99]) {
        const shown = client.sample(ms)
        assert.deepEqual(onLine(shown), [sub.id])
        assert.deepEqual(shown.players, after.players)
        assert.deepEqual(shown.restart, publicRestart)
      }

      // An unchanged assignment with normal movement still interpolates.
      const next = advance(after)
      next.restart.keeperZ = 0.3
      prepareRestart(next, ctx)
      const runner = next.players.find(p => p.position === 'DF' && p.id !== standIn)
      runner.pos.z += 0.25
      now = 100
      assert.ok(client.receive(encodeSnapshot(next, after, 0, epoch + now)))
      const middle = client.sample(125)
      assert.deepEqual(onLine(middle), [sub.id])
      assert.ok(Math.abs(middle.players.find(p => p.id === runner.id).pos.z - runner.pos.z + 0.125) < 1e-8)
      if (seat === team) assert.ok(Math.abs(local(middle, defense).pos.z - 0.15) < 1e-8)
      client.dispose()
    }
  })
}

// C12 keeps the original preparation tick when a reserve keeper takes
// over. The stand-in moves to the substituted outfielder's spot.
function freeKickSubstitution(kind, team, inWall) {
  const { live } = samples()
  const sign = live.attack[team]
  const before = { ...live, tick: 6, phase: 'restart', restart: {
    kind, team, preparedTick: 1, takerId: live.selected[team], pos: { x: 35 * sign, z: 0 },
    charge: { action: 'shot', held: 0.3 }, wall: []
  } }
  before.ball.pos = { ...before.restart.pos, y: 0.11 }
  const defenders = s => s.players.filter(p => p.team !== team)
  const [keeper, standIn, second, first, outside, third] = defenders(before)
  keeper.red = true
  standIn.pos = { x: 51 * sign, z: 0 }
  outside.pos = { x: 32 * sign, z: 20 * sign }
  const offsets = [-0.82 * sign, 0, 0.82 * sign]
  before.restart.wall = [first, second, third].map((p, i) => {
    p.pos = { x: 44.25 * sign, z: offsets[i] }
    return { id: p.id, pos: { ...p.pos } }
  })

  const after = advance(before)
  const players = defenders(after)
  const reserve = players[inWall ? 3 : 4]
  reserve.id = team === 0 ? 'VGR-cor' : 'CBA-nor'
  reserve.position = 'GK'
  players[1].pos = reserve.pos
  reserve.pos = { ...standIn.pos }
  if (inWall) after.restart.wall[0].id = standIn.id
  return { before, after, standIn: standIn.id, reserve: reserve.id }
}

for (const kind of ['direct', 'indirect']) for (const team of [0, 1]) {
  for (const inWall of [true, false]) {
    test(`prepared ${kind} for team ${team} replaces a keeper via a ${inWall ? 'wall' : 'non-wall'} sub`, () => {
      const { before, after, standIn, reserve } = freeKickSubstitution(kind, team, inWall)
      const pos = (s, id) => s.players.find(p => p.id === id).pos
      const packet = encodeSnapshot(after, before, 4, epoch + 150)
      assert.equal(packet.type, 'snapshot')
      for (const seat of [0, 1]) {
        let now = 100
        const client = createSync({ seat, send: assert.fail, now: () => now })
        assert.ok(client.receive(encodeSnapshot(before, null, 3, epoch + now)))
        now = 150
        assert.ok(client.receive(packet))
        assert.equal(client.receive(packet), false)
        for (const ms of [150, 175, 199]) {
          const timing = {}
          const shown = client.sample(ms, timing)
          assert.deepEqual(pos(shown, standIn), pos(after, standIn))
          assert.deepEqual(pos(shown, reserve), pos(before, standIn))
          assert.deepEqual(shown.restart, after.restart)
          assert.equal(timing.ballTick, after.tick)
          if (timing.playerTicks) assert.ok(shown.players.every(p => timing.playerTicks[p.id] === after.tick))
        }

        // Ordinary movement resumes even with the new keeper and a charged kick.
        const next = advance(after)
        const member = next.restart.wall[1]
        member.pos.z += 0.2
        pos(next, member.id).z = member.pos.z
        now = 200
        assert.equal(client.receive(encodeSnapshot(next, after, 3, epoch + now)), false)
        assert.ok(client.receive(encodeSnapshot(next, after, 4, epoch + now)))
        assert.ok(Math.abs(pos(client.sample(225), member.id).z - 0.1) < 1e-8)
        client.dispose()
      }
    })
  }
}

// Model the two placements in a single C12 substitution snapshot. Include
// a 1.5 m swap that cannot be detected by the per-player distance cut.
function restartSwap(kind, team, { short = false, pending = false, own = false } = {}) {
  const { live } = samples()
  const sign = live.attack[team]
  const side = own ? team : 1 - team
  const end = -live.attack[side]
  const mark = { corner: [52.5, 34], throw: [38, 34], goalKick: [-47, 0], kickoff: [0, 0],
    drop: [20, 0], direct: [35, 0], indirect: [35, 0], penalty: [41.5, 0] }
  const [x, z] = mark[kind]
  const before = { ...live, tick: 1, phase: kind === 'kickoff' ? 'kickoff' : 'restart',
    restart: { kind, team, pos: { x: x * sign, z } } }
  const [dismissed, standIn] = before.players.filter(p => p.team === side)
  dismissed.red = true
  standIn.pos = { x: 51 * end, z: short ? 3 * end : 0 }
  const outgoing = own ? before.players.find(p => p.id === before.nextSelected[side]) : local(before, side)
  outgoing.pos = short ? { x: 51 * end, z: 4.5 * end } :
    own ? { x: 39 * sign, z: 7 } : { x: 4 * sign, z: -9 * sign }
  if (own && !pending) before.restart.takerId = before.selected[side]
  if (pending) before.phase = 'stoppage'
  else prepareRestart(before, { dt: 1 / 60, commands: {}, emit() {} })
  before.tick = 6
  const after = advance(before)
  const reserve = after.players.find(p => p.id === outgoing.id)
  reserve.id = side ? 'VGR-cor' : 'CBA-nor'
  reserve.position = 'GK'
  reserve.pos = { ...standIn.pos }
  after.players.find(p => p.id === standIn.id).pos = { ...outgoing.pos }
  if (!own) after.selected[side] = after.nextSelected[side]
  after.nextSelected[side] = standIn.id
  return { before, after, standIn, reserve }
}

for (const kind of ['corner', 'throw', 'goalKick', 'kickoff', 'drop']) {
  test(`prepared ${kind} swaps a defending keeper and stand-in together at either end`, () => {
    for (const team of [0, 1]) for (const short of [true, false]) {
      const { before, after, standIn, reserve } = restartSwap(kind, team, { short })
      for (const seat of [0, 1]) {
        let now = 100
        const client = createSync({ seat, send: assert.fail, now: () => now })
        const initial = published(encodeSnapshot(before, null, 3, epoch + now), 1)
        assert.ok(client.receive(initial))
        now = 150
        const swap = published(encodeSnapshot(after, before, 4, epoch + now), 2)
        assert.equal(swap.type, 'snapshot')
        assert.ok(client.receive(swap))
        assert.equal(client.receive(initial), false)
        for (const ms of [150, 175, 199]) {
          const timing = {}
          const shown = client.sample(ms, timing)
          const onSpot = shown.players.filter(p => !p.red &&
            p.pos.x === standIn.pos.x && p.pos.z === standIn.pos.z)
          assert.deepEqual(onSpot.map(p => p.id), [reserve.id])
          assert.deepEqual(shown.players, swap.state.players)
          assert.deepEqual(shown.selected, after.selected)
          assert.deepEqual(shown.nextSelected, after.nextSelected)
          assert.equal(timing.playerTicks[standIn.id], after.tick)
          assert.equal(timing.playerTicks[reserve.id], after.tick)
          assert.equal(timing.ballTick, after.tick)
        }
        client.dispose()
      }
    }
  })
}

for (const kind of ['corner', 'throw', 'goalKick', 'kickoff', 'drop', 'direct', 'indirect', 'penalty']) {
  test(`keeper changes during a ${kind} stoppage precede preparation on both seats`, () => {
    for (const team of [0, 1]) for (const waiting of [false, true]) {
      const { before, after, standIn, reserve } = restartSwap(kind, team, { short: true, pending: true })
      if (waiting) {
        // A delayed entrant is outside the roster until admitted.
        const defence = 1 - team
        const outgoing = local(before, defence)
        const index = before.players.indexOf(outgoing)
        before.players.splice(index, 1)
        before.selected[defence] = before.nextSelected[defence]
        before.personnel = [{ waiting: [], injuries: [] }, { waiting: [], injuries: [] }]
        after.personnel = structuredClone(before.personnel)
        before.personnel[defence].waiting.push({ index, player: { ...reserve, pos: outgoing.pos },
          outId: outgoing.id, attack: before.attack[defence], elapsed: 60 })
      }
      const stable = advance(after)
      const runner = stable.players.find(p => p.team === team && p.position === 'MF')
      runner.pos.x += 0.4
      const prepared = advance(stable)
      prepared.phase = kind === 'kickoff' ? 'kickoff' : 'restart'
      prepareRestart(prepared, { dt: 1 / 60, commands: {}, emit() {} })
      for (const seat of [0, 1]) {
        let now = 100
        const client = createSync({ seat, send: assert.fail, now: () => now })
        const receive = (s, prev) => assert.ok(client.receive(encodeSnapshot(s, prev, 0, epoch + now)))
        receive(before, null)
        now = 150
        receive(after, before)
        for (const ms of [150, 175]) {
          const timing = {}
          const shown = client.sample(ms, timing)
          assert.deepEqual(shown.players, after.players)
          assert.equal(timing.playerTicks[standIn.id], after.tick)
          assert.equal(timing.playerTicks[reserve.id], after.tick)
          assert.equal(shown.restart.preparedTick, undefined)
        }
        now = 200
        receive(stable, after)
        const x = client.sample(225).players.find(p => p.id === runner.id).pos.x
        assert.ok(Math.abs(x - runner.pos.x + 0.2) < 1e-8)
        now = 250
        receive(prepared, stable)
        const shown = client.sample(now)
        assert.equal(shown.restart.preparedTick, prepared.tick)
        assert.deepEqual(shown.players, JSON.parse(JSON.stringify(prepared.players)))
        client.dispose()
      }
    }
  })
}

for (const phase of ['goal', 'kickoff']) {
  test(`${phase} presents either or both short keeper swaps before kickoff on both seats`, () => {
    for (const team of [0, 1]) for (const sides of [[], [0], [1], [0, 1]]) {
      const { live } = samples()
      const before = { ...live, tick: 6, phase, restart: { kind: 'kickoff', team, pos: { x: 0, z: 0 } } }
      before.score[1 - team]++
      before.events = [{ id: before.matchId + ':goal', type: 'goal', tick: 1, team: 1 - team }]
      if (phase === 'kickoff') {
        Object.assign(before.restart, { preparedTick: 1, charge: { action: 'pass', held: 0.25 } })
      } else before.ball.pos = { x: -54 * before.attack[team], y: 1, z: 2 }
      const find = (s, id) => s.players.find(p => p.id === id)
      const swaps = sides.map(side => {
        const [keeper, standIn, pick, preview] = before.players.filter(p => p.team === side)
        const outgoing = side ? 'VGR-ves' : 'CBA-orl'
        const sign = -before.attack[side]
        keeper.red = true
        standIn.pos = { x: 51 * sign, z: 3 * sign }
        find(before, outgoing).pos = { x: 51 * sign, z: 4.5 * sign }
        before.selected[side] = pick.id
        before.nextSelected[side] = preview.id
        return { old: standIn.id, outgoing, reserve: side ? 'VGR-cor' : 'CBA-nor' }
      })
      const after = advance(before)
      for (const { old, outgoing, reserve } of swaps) {
        find(after, old).pos = { ...find(before, outgoing).pos }
        Object.assign(find(after, outgoing), { id: reserve, position: 'GK', pos: { ...find(before, old).pos } })
      }
      if (phase === 'goal') after.ball.pos.y = 0.8
      find(after, 'CBA-rim').pos.x += 0.3
      for (const seat of [0, 1]) {
        let now = 100
        const client = createSync({ seat, send: assert.fail, now: () => now })
        assert.ok(client.receive(encodeSnapshot(before, null, 3, epoch + now)))
        now = 150
        const packet = encodeSnapshot(after, before, 4, epoch + now)
        assert.ok(client.receive(packet))
        assert.equal(client.receive(packet), false)
        for (const ms of [150, 175, 199]) {
          const timing = {}
          const shown = client.sample(ms, timing)
          for (const { old, reserve } of swaps) {
            assert.deepEqual(find(shown, old).pos, find(after, old).pos)
            assert.deepEqual(find(shown, reserve).pos, find(before, old).pos)
            assert.equal(timing.playerTicks[old], 9)
            assert.equal(timing.playerTicks[reserve], 9)
          }
          assert.deepEqual(shown.restart, before.restart)
          assert.deepEqual(shown.events, before.events)
          if (ms === 175 && (phase === 'goal' || !sides.length)) {
            assert.equal(timing.ballTick, 7.5)
            assert.equal(timing.playerTicks['CBA-rim'], 7.5)
            if (phase === 'goal') assert.equal(shown.ball.pos.y, 0.9)
          }
        }
        const release = advance(after)
        release.phase = 'live'
        release.restart = null
        release.ball.pos = { x: 0.2, y: 0.11, z: 0 }
        now = 200
        assert.ok(client.receive(encodeSnapshot(release, after, 5, epoch + now)))
        assert.deepEqual(client.sample().ball, release.ball)
        client.dispose()
      }
    }
  })
}

function checkReassignment(before, after, ids) {
  const find = (s, id) => s.players.find(p => p.id === id)
  const publicRestart = structuredClone(after.restart)
  if (publicRestart.kind === 'penalty') delete publicRestart.charge
  const runner = after.players.find(p => p.team === after.restart.team && p.position === 'MF' &&
    !ids.includes(p.id) && !after.selected.includes(p.id))
  runner.pos.x += 0.4
  const swap = published(encodeSnapshot(after, before, 4, epoch + 150), 2)
  for (const seat of [0, 1]) {
    let now = 100
    const client = createSync({ seat, send: assert.fail, now: () => now })
    assert.ok(client.receive(published(encodeSnapshot(before, null, 3, epoch + now), 1)))
    now = 150
    assert.ok(client.receive(swap))
    assert.equal(client.receive(swap), false)
    for (const ms of [150, 175, 199]) {
      const timing = {}
      const shown = client.sample(ms, timing)
      assert.deepEqual(shown.restart, publicRestart)
      assert.deepEqual(shown.selected, after.selected)
      assert.deepEqual(shown.nextSelected, after.nextSelected)
      const taker = after.restart.takerId
      if (taker && taker !== before.restart.takerId) {
        const { x, z } = find(after, taker).pos
        const atBall = shown.players.filter(p => !p.red && p.pos.x === x && p.pos.z === z)
        assert.deepEqual(atBall.map(p => p.id), [taker])
        assert.equal(find(shown, before.restart.takerId), undefined)
      }
      for (const id of ids) {
        assert.deepEqual(find(shown, id), find(after, id))
        assert.equal(timing.playerTicks[id], after.tick)
      }
      if (ms === 175) {
        assert.equal(timing.ballTick, 7.5)
        assert.equal(timing.playerTicks[runner.id], 7.5)
        assert.ok(Math.abs(find(shown, runner.id).pos.x - runner.pos.x + 0.2) < 1e-8)
      }
    }
    assert.ok(client.receive({ v: 1, type: 'welcome', seat, room: { matchId: after.matchId } }))
    assert.equal(client.sample(), null)
    assert.ok(client.receive(published(encodeSnapshot(after, null, 4, epoch + now), 3)))
    assert.equal(client.receive(swap), false)
    assert.deepEqual(client.sample().players, JSON.parse(JSON.stringify(after.players)))
    client.dispose()
  }
}

for (const kind of ['corner', 'throw', 'goalKick', 'drop', 'direct', 'indirect', 'penalty']) {
  test(`own ${kind} keeper placement leaves the taker, wall and unrelated tracks intact`, () => {
    for (const team of [0, 1]) for (const pending of [true, false]) for (const short of [true, false]) {
      const { before, after, standIn, reserve } = restartSwap(kind, team, { own: true, pending, short })
      if (pending && short) {
        // Waiting reserve enters between publications, before first preparation.
        const index = before.players.findIndex(p => p.id === before.nextSelected[team])
        const [out] = before.players.splice(index, 1)
        before.nextSelected[team] = standIn.id
        before.personnel = [{ waiting: [], injuries: [] }, { waiting: [], injuries: [] }]
        after.personnel = structuredClone(before.personnel)
        before.personnel[team].waiting.push({ index, player: { ...reserve, pos: out.pos },
          outId: out.id, attack: before.attack[team], elapsed: 60 })
      } else if (!pending && kind !== 'drop') {
        before.restart.charge = after.restart.charge = { action: 'pass', held: 0.25 }
      }
      checkReassignment(before, after, [standIn.id, reserve.id])
    }
  })
}

test('a departed charged taker hands off a prepared corner to a nearby or distant teammate', () => {
  for (const team of [0, 1]) for (const distance of [1, 12]) {
    const { live } = samples()
    const sign = live.attack[team]
    const before = { ...live, tick: 6, phase: 'restart', restart: { kind: 'corner', team,
      takerId: live.selected[team], pos: { x: 52.5 * sign, z: 34 } } }
    const ctx = { dt: 1 / 60, commands: {}, emit() {} }
    prepareRestart(before, ctx)
    before.restart.charge = { action: 'pass', held: 0.25 }
    const next = before.players.find(p => p.id === before.nextSelected[team])
    next.pos = { x: (52 - distance) * sign, z: 33 }
    const after = advance(before)
    after.players = after.players.filter(p => p.id !== before.restart.takerId)
    delete after.restart.takerId
    prepareRestart(after, ctx)
    after.nextSelected[team] = after.players.find(p => p.team === team && p.position === 'MF').id
    assert.equal(after.restart.takerId, next.id)
    assert.equal(after.restart.preparedTick, before.restart.preparedTick)
    assert.equal(after.restart.charge, undefined)
    checkReassignment(before, after, [next.id])
  }
})

test('a quick release between publications shows the new lineup and one confirmed delivery', () => {
  for (const team of [0, 1]) for (const seat of [0, 1]) {
    const { before, after, standIn, reserve } = restartSwap('corner', team, { own: true, short: true })
    const playerId = before.restart.takerId
    const kick = { id: before.matchId + ':kick', type: 'kick', tick: 7, playerId, team }
    after.phase = 'live'
    after.restart = null
    after.ball.pos.z -= 0.6
    after.ball.vel.z = -12
    after.events.push(kick)
    after.lastTouch = { playerId, team, tick: 7, kind: 'pass', t: 0.5,
      pos: { ...before.ball.pos }, deliberate: true, save: false }
    let now = 100
    const client = createSync({ seat, send: assert.fail, now: () => now })
    assert.ok(client.receive(encodeSnapshot(before, null, 3, epoch + now)))
    assert.ok(client.receive(event(kick)))
    now = 150
    assert.ok(client.receive(encodeSnapshot(after, before, 4, epoch + now)))
    assert.equal(client.receive(event(kick)), false)
    const timing = {}
    const shown = client.sample(now, timing)
    assert.deepEqual(shown.ball, after.ball)
    assert.deepEqual(shown.events, [kick])
    assert.equal(timing.ballTick, after.tick)
    for (const id of [standIn.id, reserve.id]) {
      assert.deepEqual(shown.players.find(p => p.id === id).pos, after.players.find(p => p.id === id).pos)
    }
    client.dispose()
  }
})

test('a released throw, drop or live ball stays in flight through a keeper change', () => {
  for (const kind of ['throw', 'drop', 'live']) {
    const { before, after } = restartSwap(kind === 'live' ? 'throw' : kind, 0)
    if (kind === 'live') {
      before.phase = after.phase = 'live'
      before.restart = after.restart = null
    } else before.restart.released = after.restart.released = true
    before.ball.pos.y = 1.5
    after.ball.pos.y = 1.2
    let now = 100
    const client = createSync({ seat: 0, now: () => now, send: assert.fail })
    assert.ok(client.receive(encodeSnapshot(before, null, 0, epoch + now)))
    now = 150
    assert.ok(client.receive(encodeSnapshot(after, before, 0, epoch + now)))
    const timing = {}
    assert.ok(Math.abs(client.sample(175, timing).ball.pos.y - 1.35) < 1e-8)
    assert.equal(timing.ballTick, 7.5)
    client.dispose()
  }
})

test('attacking keeper changes, unprepared kicks and ordinary corner substitutions keep interpolation', () => {
  for (const change of ['attack', 'unprepared', 'corner']) {
    const { before, after } = change === 'corner'
      ? restartSwap('corner', 0) : freeKickSubstitution('direct', 0, false)
    if (change === 'unprepared') {
      delete before.restart.preparedTick
      delete after.restart.preparedTick
    } else {
      after.players = structuredClone(before.players)
      if (change === 'attack') after.players[0].id = 'CBA-nor'
      else after.players.find(p => p.id === 'VGR-hal').id = 'VGR-dun'
    }
    const runner = after.players[2]
    const start = runner.pos.x
    runner.pos.x += 0.4
    let now = 100
    const client = createSync({ seat: 0, now: () => now, send: assert.fail })
    assert.ok(client.receive(encodeSnapshot(before, null, 0, epoch + now)))
    now = 150
    assert.ok(client.receive(encodeSnapshot(after, before, 0, epoch + now)))
    assert.ok(Math.abs(client.sample(175).players[2].pos.x - start - 0.2) < 1e-8, change)
    client.dispose()
  }
})

// The restart is awarded before C12 moves the taker, wall and ball. The
// placement at 151 first reaches a 20 Hz client in the delta at 153.
function freeKickFrames() {
  const { live } = samples()
  const award = { ...live, tick: 150, phase: 'restart',
    restart: { kind: 'direct', team: 0, pos: { x: 30.46, z: 18.1 } } }
  award.ball.heldBy = null
  const placed = advance(award, 1)
  prepareRestart(placed, { dt: 1 / 60, commands: {}, emit(type, data) {
    const e = { id: live.matchId + ':1', tick: placed.tick, type, ...data }
    placed.events.push(e)
    return e
  } })
  assert.equal(placed.restart.preparedTick, 151)
  assert.equal(placed.restart.wall.length, 3)
  return { award, prepared: advance(placed, 2) }
}

for (const seat of [0, 1]) {
  test(`seat ${seat} presents a prepared free kick atomically, then interpolates normal motion`, () => {
    const { award, prepared } = freeKickFrames()
    const { command } = samples()
    let now = 0
    const sent = []
    const client = createSync({ seat, send: m => sent.push(m.command.seq), now: () => now })
    assert.ok(client.receive(full(award, 3)))
    const ready = event(prepared.events[0])
    assert.ok(client.receive(ready))
    assert.ok(client.input({ ...command, tick: 151 }))
    now = 50
    const delta = encodeSnapshot(prepared, award, 4, epoch + now)
    assert.equal(delta.type, 'delta')
    assert.ok(client.receive(delta))
    assert.equal(client.receive(ready), false)
    assert.equal(client.receive(delta), false)
    const timing = {}
    for (let frame = 0; frame < 3; frame++) {
      const shown = client.sample(now + frame * 1000 / 60, timing)
      assert.equal(timing.ballTick, prepared.tick)
      assert.ok(shown.players.every(p => timing.playerTicks[p.id] === prepared.tick))
      assert.deepEqual(shown.ball, prepared.ball)
      assert.deepEqual(shown.players, prepared.players)
      assert.deepEqual(shown.events, prepared.events)
    }

    const next = advance(prepared)
    const runner = next.players.find(p => !next.selected.includes(p.id) && p.position === 'MF')
    const x = runner.pos.x
    runner.pos.x += 0.25
    next.restart.executedTick = next.tick
    now += 50
    assert.equal(client.receive(encodeSnapshot(next, prepared, 3, epoch + now)), false)
    assert.ok(client.receive(encodeSnapshot(next, prepared, 4, epoch + now)))
    const middle = client.sample(now + 25)
    assert.ok(Math.abs(middle.players.find(p => p.id === runner.id).pos.x - x - 0.125) < 1e-8)
    assert.deepEqual(middle.events, prepared.events)
    assert.deepEqual(sent, [4])
    client.dispose()
  })

  test(`seat ${seat} recovers missed placement and replays only unacknowledged live input`, () => {
    const { award, prepared } = freeKickFrames()
    const { command } = samples()
    let now = 0
    const requests = [], sent = []
    const client = createSync({ seat, now: () => now, send: m => sent.push(m.command.seq),
      onResync: id => requests.push(id) })
    assert.ok(client.receive(full(award, 3)))
    const recovered = advance(prepared)
    now = 100
    // Losing the 153 frame breaks this delta. Its ACK is not yet usable.
    assert.equal(client.receive(encodeSnapshot(recovered, prepared, 5, epoch + now)), false)
    assert.deepEqual(requests, [award.matchId])
    assert.deepEqual(client.sample(), award)
    assert.ok(client.receive(encodeSnapshot(recovered, null, 4, epoch + now)))
    assert.deepEqual(client.sample(), recovered)
    assert.equal(client.receive(event(prepared.events[0])), false)
    assert.equal(client.receive(encodeSnapshot(prepared, award, 4, epoch + 50)), false)

    const live = { ...advance(recovered), phase: 'live', restart: null }
    now += 50
    assert.ok(client.receive(encodeSnapshot(live, recovered, 4, epoch + now)))
    assert.equal(client.input(command), false)
    const pending = { ...command, tick: live.tick + 1, seq: 6, action: 'none' }
    assert.ok(client.input({ ...pending, seq: 5 }))
    assert.ok(client.input(pending))
    const next = advance(live)
    now += 50
    assert.ok(client.receive(encodeSnapshot(next, live, 5, epoch + now)))
    const expected = structuredClone(local(next, seat))
    movePlayer(expected, pending, { dt: 1 / 60, tick: next.tick + 1 })
    assert.deepEqual(local(client.sample(now + 100), seat).pos, expected.pos)
    assert.deepEqual(sent, [5, 6])
    assert.deepEqual(client.sample().events, prepared.events)
    client.dispose()
  })
}

test('remote heading and stride cross their seams on the same timeline as translation', () => {
  for (const seat of [0, 1]) for (const fps of [30, 60, 120]) for (const paired of [false, true]) {
    const { live } = samples()
    let now = 0, prior = null
    const client = createSync({ seat, now: () => now, send: assert.fail })
    const packets = []
    const angle = t => (seat ? -1 : 1) * (170 + t * 3) * Math.PI / 180
    for (let t = 0; t <= 30; t += 3) {
      const state = advance(live, t)
      const p = local(state, 1 - seat)
      p.pos.x = t / 10
      p.facing = { x: Math.sin(angle(t)), z: Math.cos(angle(t)) }
      p.stride = (0.94 + t / 30) % 1
      const delay = t && paired ? (t % 6 ? 4.5 : 1.5) : 0
      packets.push({ at: t + delay, msg: encodeSnapshot(state, prior, 0, epoch + t * 1000 / 60) })
      prior = state
    }
    const timing = {}
    let last = 0
    for (let half = 0; half <= 90; half++) {
      now = half * 1000 / 120
      while (packets[0]?.at <= half / 2) assert.ok(client.receive(packets.shift().msg))
      if (half % (120 / fps)) continue
      const shown = client.sample(now, timing)
      const p = local(shown, 1 - seat)
      const t = timing.playerTicks[p.id] - live.tick
      assert.ok(t >= last && t <= 30)
      last = t
      assert.ok(Math.abs(p.pos.x - t / 10) < 1e-8)
      assert.ok(Math.hypot(p.facing.x - Math.sin(angle(t)), p.facing.z - Math.cos(angle(t))) < 1e-8)
      assert.ok(Math.abs(p.stride - (0.94 + t / 30) % 1) < 1e-8)
      assert.equal(timing.playerTicks[shown.selected[seat]], shown.tick)
      assert.deepEqual(client.sample(now), shown)
    }
    assert.equal(last, 30)
    client.dispose()
  }
})

test('one draw distinguishes prediction, held cuts, fresh roles and delayed opponents', () => {
  const { live, command, load } = samples()
  let now = 0
  const client = createSync({ seat: 0, send() {}, now: () => now })
  const timing = {}
  assert.ok(client.receive(full(live, 3)))
  const former = live.selected[0], remote = live.selected[1]
  const swap = advance(live)
  swap.selected[0] = live.nextSelected[0]
  const selected = swap.selected[0]
  const player = s => s.players.find(p => p.id === former)
  player(swap).pos.x += 0.3
  now = 50
  assert.ok(client.receive(encodeSnapshot(swap, live, 3, epoch + now)))
  assert.ok(client.input(command))
  assert.ok(client.input({ ...command, seq: 5 }))
  assert.ok(!client.input(command))
  assert.deepEqual(player(client.sample(now, timing)), player(swap))
  const first = timing.playerTicks
  assert.deepEqual([first[selected], first[former], first[remote]], [605, 603, 600])
  const next = advance(swap)
  player(next).pos.x += 0.3
  next.players[0].role = 'changed'
  next.players[0].pos.x += 0.2
  next.players[1].id = 'replacement'
  now = 60 // arrive early enough to keep the pre-switch interval in view
  assert.ok(client.receive(encodeSnapshot(next, swap, 4, epoch + 100)))
  const shown = client.sample(now, timing)
  assert.deepEqual(player(shown), player(swap))
  assert.deepEqual(shown.players[0], next.players[0])
  assert.equal(first[selected], 605)
  const ticks = timing.playerTicks
  assert.equal(ticks[selected], 607)
  assert.equal(ticks[former], 603)
  assert.ok(ticks[remote] < 603)
  assert.equal(ticks[next.players[0].id], 606)
  assert.equal(ticks.replacement, 606)
  assert.equal(ticks[live.players[1].id], undefined)
  assert.equal(Object.keys(ticks).length, shown.players.length)
  assert.deepEqual(client.sample(now, timing), shown)
  assert.deepEqual(timing.playerTicks, ticks)
  client.sample(now + 500, timing)
  assert.equal(timing.playerTicks[former], 606)
  assert.ok(client.receive({ ...load, matchId: 'again' }))
  assert.equal(client.sample(now, timing), null)
  assert.equal(timing.playerTicks, undefined)
  client.dispose()
})

// Feed actual B02 tick results through the same full and delta paths as B05.
function flightPair(ticks = 3, weather = 'dry', rolling = false) {
  const { live } = samples()
  live.settings.weather = weather
  live.ball = {
    pos: { x: 0, y: rolling ? 0.11 : ticks === 6 ? 0.39 : 0.21, z: 0 },
    vel: { x: 17, y: rolling ? 0 : -4, z: 0 },
    spin: { x: 0, y: 0, z: 40 }, heldBy: null
  }
  const end = advance(live, 0)
  for (let i = 0; i < ticks; i++) {
    end.tick++
    stepBall(end, { dt: 1 / 60, contacts: [], touches: [], emit: assert.fail })
  }
  return [live, end]
}

function flightClient(a, b, seat) {
  let now = 0
  const client = createSync({ seat, now: () => now, send: assert.fail })
  assert.ok(client.receive(published(full(a), 1)))
  now = (b.tick - a.tick) * 1000 / 60
  const envelope = encodeSnapshot(b, now > 50 ? null : a, 0, epoch + now)
  assert.ok(client.receive(published(envelope, 2)))
  return client
}

function assertMotion(ball, expected) {
  for (const key of ['pos', 'vel', 'spin']) {
    for (const axis of ['x', 'y', 'z']) {
      assert.ok(Math.abs(ball[key][axis] - expected[key][axis]) < 1e-8, key + '.' + axis)
    }
  }
}

for (const seat of [0, 1]) {
  test(`seat ${seat} follows confirmed turf impacts at the displayed tick without changing replay`, () => {
    for (const weather of ['dry', 'rain']) for (const ticks of [3, 6]) {
      const [a, b] = flightPair(ticks, weather)
      const before = structuredClone([a, b])
      const replay = createReplay({ seat, send: assert.fail })
      replay.record(a)
      replay.record(b)
      for (const fps of [30, 60, 120]) {
        const client = flightClient(a, b, seat)
        const timing = {}
        const signs = new Set()
        for (let i = 0; i <= fps / 20 + 1; i++) {
          const ms = ticks * 1000 / 60 + i * 1000 / fps
          const shown = client.sample(ms, timing)
          assert.equal(shown.tick, b.tick)
          assert.deepEqual(shown.events, [])
          assert.equal(shown.lastTouch, null)
          const t = Math.min(ticks, ticks - 3 + i * 60 / fps)
          assert.ok(Math.abs(timing.ballTick - a.tick - t) < 1e-8)
          const expected = predictFlight(a.ball, t / 60, weather)
          assertMotion(shown.ball, expected)
          signs.add(Math.sign(shown.ball.vel.y))
          shown.ball.spin.z = 999
          assertMotion(client.sample(ms).ball, expected)
        }
        assert.deepEqual([...signs], [-1, 1])
        client.dispose()
      }
      replay.record({ ...advance(b), phase: 'goal', score: [1, 0] })
      for (const ms of [0, ticks * 1000 / 60, 25]) {
        assert.deepEqual(replay.sample(ms).ball, ms < ticks * 1000 / 60 ? a.ball : b.ball)
      }
      replay.dispose()
      assert.deepEqual([a, b], before)
    }
  })

  test(`seat ${seat} rejects conflicting flight evidence and retains contact and cut timing`, () => {
    function fallback(a, b) {
      const client = flightClient(a, b, seat)
      const timing = {}
      const shown = client.sample((b.tick - a.tick) * 1000 / 60 + 25, timing)
      const weight = (timing.ballTick - a.tick) / (b.tick - a.tick)
      assert.ok(weight > 0 && weight < 1)
      for (const key of ['pos', 'vel']) {
        const expected = a.ball[key].y + weight * (b.ball[key].y - a.ball[key].y)
        assert.ok(Math.abs(shown.ball[key].y - expected) < 1e-8)
      }
      assert.deepEqual(shown.ball.spin, b.ball.spin)
      client.dispose()
    }
    fallback(...flightPair(7))
    fallback(...flightPair(3, 'dry', true))
    fallback(...flightPair(3, 'unknown'))
    for (const change of [
      (a, b) => { b.ball.pos.z += 1e-6 },
      (a, b) => { b.ball.vel.y += 1e-6 },
      (a, b) => { b.ball.spin.x += 1e-6 },
      (a, b) => { b.settings.weather = 'rain' },
      (a, b) => { a.ball.heldBy = b.ball.heldBy = a.players[0].id },
      (a, b) => { a.restart = b.restart = { kind: 'direct', team: 0, pos: { x: 0, z: 0 } } },
      (a, b) => { b.events.push({ id: b.matchId + ':post', tick: a.tick + 1, type: 'post' }) }
    ]) {
      const [a, b] = flightPair()
      change(a, b)
      fallback(a, b)
    }
    for (const kind of ['body', 'save', 'held', 'restart']) {
      const [a, b] = flightPair()
      if (kind === 'held') b.ball.heldBy = a.players[0].id
      else if (kind === 'restart') b.phase = 'restart'
      else b.lastTouch = { playerId: a.players[0].id, tick: a.tick + 1, kind, save: kind === 'save' }
      const client = flightClient(a, b, seat)
      const timing = {}
      assert.deepEqual(client.sample(75, timing).ball, b.ball)
      assert.equal(timing.ballTick, b.tick)
      client.dispose()
    }
  })
}

test('retries preserve flight, late evidence cancels it, replacements and new sessions start fresh', () => {
  const [a, b] = flightPair()
  const client = flightClient(a, b, 0)
  const expected = predictFlight(a.ball, 1.5 / 60, 'dry')
  assertMotion(client.sample(75).ball, expected)
  assert.equal(client.receive(published(full(a), 3)), false)
  assert.equal(client.receive(published(full(b), 2)), false)
  assertMotion(client.sample(75).ball, expected)
  const net = event({ id: a.matchId + ':net', tick: a.tick + 2, type: 'net' })
  assert.ok(client.receive(net))
  assert.equal(client.receive(net), false)
  const shown = client.sample(75)
  assert.deepEqual(shown.events, [net.event])
  assert.ok(Math.abs(shown.ball.pos.y - (a.ball.pos.y + b.ball.pos.y) / 2) < 1e-8)

  const replacement = structuredClone(b)
  replacement.ball.pos.x += 0.2
  assert.ok(client.receive(published(full(replacement), 3)))
  assert.deepEqual(client.sample(75).ball, replacement.ball)
  const matchId = 'another-match'
  assert.ok(client.receive({ v: 1, type: 'load', matchId }))
  assert.equal(client.sample(75), null)
  for (const [i, frame] of [a, b].entries()) {
    assert.ok(client.receive(published(full({ ...frame, matchId }), i + 1)))
  }
  assertMotion(client.sample(75).ball, expected)
  assert.deepEqual(client.sample(75).events, [])
  client.dispose()
})

test('ballTick tracks the displayed ball at 60 Hz across 20 Hz updates, early arrival and contact holds', () => {
  const { live } = samples()
  let now = 0
  const options = { seat: 0, send: assert.fail, now: () => now }
  const client = createSync(options)
  const plain = createSync(options)
  const timing = { ballTick: -1 }
  assert.equal(client.sample(now, timing), null)
  assert.equal(timing.ballTick, undefined)
  let base = null
  for (let frame = 0; frame < 27; frame++) {
    now = frame * 1000 / 60
    // Deliver 612 one render early. The adaptive cursor still precedes 609,
    // so the official contact frame must remain visible for another sample.
    const step = frame === 11 ? 12 : frame
    if (frame !== 12 && step % 3 === 0) {
      live.tick = 600 + step
      live.ball.pos.x = step / 4
      if (step === 9) live.lastTouch = { tick: 608, playerId: live.selected[0], kind: 'kick' }
      if (step === 18) live.ball.heldBy = live.selected[1]
      if (step === 21) live.ball.heldBy = null
      if (step === 24) live.phase = 'stoppage'
      const packet = encodeSnapshot(live, base, 0, epoch + step * 1000 / 60)
      assert.ok(client.receive(packet))
      assert.ok(plain.receive(packet))
      base = structuredClone(live)
    }
    const shown = client.sample(now, timing)
    assert.deepEqual(shown, plain.sample(now))
    const observed = 600 + shown.ball.pos.x * 4
    assert.ok(Math.abs(timing.ballTick - observed) < 1e-9)
    if (frame === 4) assert.equal(timing.ballTick, 601)
    if (frame >= 9 && frame <= 11) assert.equal(timing.ballTick, 609)
    if (frame === 11) assert.equal(shown.tick, 612)
    if (frame === 12) assert.ok(Math.abs(timing.ballTick - 609.75) < 1e-9)
    if ([18, 21, 24].includes(frame)) assert.equal(timing.ballTick, shown.tick)
    const repeat = {}
    assert.deepEqual(client.sample(now, repeat), shown)
    assert.equal(repeat.ballTick, timing.ballTick)
  }
  client.dispose()
  assert.equal(client.sample(now, timing), null)
  assert.equal(timing.ballTick, undefined)
  plain.dispose()
})

test('ballTick uses the actual frame on a pause, long gap, resync and rematch', () => {
  const { live, load } = samples()
  let now = 0
  const client = createSync({ seat: 1, send: assert.fail, now: () => now })
  const timing = {}
  function check(state) {
    assert.deepEqual(client.sample(now, timing), state)
    assert.equal(timing.ballTick, state?.tick)
  }
  assert.ok(client.receive(full(live)))
  const next = advance(live)
  next.ball.pos.x++
  now = 50
  assert.ok(client.receive(encodeSnapshot(next, live, 0, epoch + now)))
  const half = {}
  assert.equal(client.sample(now + 25, half).ball.pos.x, live.ball.pos.x + 0.5)
  assert.equal(half.ballTick, live.tick + 1.5)
  assert.ok(client.receive({ v: 1, type: 'lobby', room: { ...load.room, phase: 'paused' } }))
  check(next)
  assert.ok(client.receive({ v: 1, type: 'lobby', room: { ...load.room, phase: 'live' } }))
  now += 1000
  const resume = advance(next)
  resume.ball.pos.x++
  assert.ok(client.receive(encodeSnapshot(resume, next, 0, epoch + now)))
  check(resume)
  const gap = advance(resume, 30)
  gap.ball.pos.x++
  now += 50
  assert.ok(client.receive(encodeSnapshot(gap, null, 0, epoch + now)))
  check(gap)
  assert.equal(half.ballTick, live.tick + 1.5)
  assert.ok(client.receive({ ...load, matchId: 'again' }))
  check(null)
  const fresh = { ...live, matchId: 'again', tick: 0 }
  assert.ok(client.receive(full(fresh)))
  check(fresh)
  client.dispose()
})

test('remote playout uses monotonic ms, adapts to jitter and never delays contact or score', () => {
  const { live, goal } = samples()
  let time = 100
  const client = createSync({ send() {}, seat: 0, now: () => time })
  client.receive(full(live))
  const next = advance(live)
  const remoteX = local(live, 1).pos.x
  local(next, 1).pos.x += 0.4
  next.ball.pos.x += 1
  time += 50
  client.receive(encodeSnapshot(next, live, 0, epoch + 50))
  const middle = client.sample(175)
  assert.equal(local(middle, 1).pos.x, remoteX + 0.2)
  assert.equal(middle.ball.pos.x, live.ball.pos.x + 0.5)
  middle.ball.pos.x = 200
  assert.deepEqual(client.sample(200), next)
  let prev = next
  for (let i = 2; i < 10; i++) {
    const state = advance(prev)
    local(state, 1).pos.x += 0.4
    time = 100 + i * 50 + (i % 2 ? 0 : 35)
    client.receive(encodeSnapshot(state, prev, 0, epoch + i * 50))
    prev = state
  }
  assert.ok(local(client.sample(time + 50), 1).pos.x < local(prev, 1).pos.x)
  const contact = advance(prev)
  contact.lastTouch = { playerId: live.selected[1], tick: contact.tick, kind: 'tackle' }
  contact.ball.vel.x = -8
  time += 50
  client.receive(full(contact))
  assert.deepEqual(client.sample().ball, contact.ball)
  client.receive(full(goal))
  assert.deepEqual(client.sample(), goal)
})

test('playout re-anchors after a pause and holds the last known position during starvation', () => {
  const { live } = samples()
  let now = 0
  const client = createSync({ send() {}, seat: 0, now: () => now })
  client.receive(full(live))
  now = 30_000
  assert.deepEqual(client.sample(), live)
  const resume = advance(live)
  local(resume, 1).pos.x = 2
  client.receive(encodeSnapshot(resume, live, 0, epoch + now))
  const next = advance(resume)
  local(next, 1).pos.x = 2.4
  now += 50
  client.receive(encodeSnapshot(next, resume, 0, epoch + now))
  assert.equal(local(client.sample(now + 25), 1).pos.x, 2.2)
  assert.deepEqual(client.sample(now + 5000), next)
})

test('missing delta requests one resync, recovers on keyframe, ignores stale tick/ack and rematch traffic', () => {
  const { live, command, load, goal } = samples()
  const resyncs = []
  const client = createSync({ seat: 0, send() {}, onResync: id => resyncs.push(id) })
  client.receive(load)
  client.receive(full(live, 3))
  const missed = advance(live)
  const gap = encodeSnapshot(advance(missed), missed, 4, epoch + 100)
  assert.equal(client.receive(gap), false)
  assert.equal(client.receive(gap), false)
  assert.deepEqual(resyncs, [live.matchId])
  assert.deepEqual(client.sample(), live)
  client.input(command)
  const key = advance(live, 30)
  assert.equal(client.receive(full(key, 3)), true)
  assert.ok(local(client.sample()).pos.x > local(key).pos.x)
  assert.equal(client.receive(full(missed, 5)), false)
  assert.equal(client.receive(full(advance(key), 2)), false)
  const oldGoal = event(goal.events[0])
  assert.equal(client.receive(oldGoal), true)
  assert.equal(client.receive(oldGoal), false)
  assert.deepEqual(client.sample().score, [0, 0])
  client.receive(full(goal, 4))
  assert.deepEqual(client.sample(), goal)
  const newId = 'sample'
  client.receive({ ...load, matchId: newId })
  assert.equal(client.sample(), null)
  client.receive(full({ ...live, matchId: newId }))
  for (const m of [load, full(goal, 4), oldGoal, gap]) assert.equal(client.receive(m), false)
  assert.deepEqual(client.sample().events, [])
  assert.equal(client.input({ ...command, matchId: newId, seq: 1 }), true)
})

test('A04 seat recovery discards speculative input and resumes at a fresh authoritative frame', () => {
  const { live, command } = samples()
  const directory = createDirectory()
  const home = directory.create('Ada')
  const away = directory.join(home.room.code, 'Paz')
  const client = createSync({ send() {}, seat: away.seat })
  client.receive(full(live, 3))
  client.input(command)
  assert.ok(local(client.sample(), 1).predictedKick)
  directory.disconnect(away.token)
  const session = directory.resume(away.token)
  client.receive({ v: 1, type: 'welcome', ...session, room: { ...session.room, matchId: live.matchId } })
  assert.equal(client.sample(), null)
  assert.equal(client.receive(full({ ...live, tick: live.tick - 1 }, 3)), false)
  client.receive(full(live, 3))
  assert.deepEqual(client.sample(), live)
  assert.equal(client.input(command), false)
})

// Exercise long streams of delivery without relying on wall-clock timing.
// Arrival times, server times and simulation ticks intentionally differ.
for (const mode of ['steady', 'sparse', 'burst']) {
  test(`long ${mode} stream bounds presentation history and keeps playout time`, () => {
    const { live } = samples()
    live.players = [local(live), local(live, 1)]
    let now = 0
    const client = createSync({ seat: 0, send: assert.fail, now: () => now })
    const buffer = createBuffer()
    let lastX = -Infinity
    let first
    for (let i = 0; i < 1200; i++) {
      const dt = mode === 'sparse' ? 36 : 3
      live.tick += dt
      const elapsed = i * dt * 1000 / 60
      now = mode === 'burst' ? Math.floor(i / 10) * 500 : elapsed
      local(live, 1).pos.x = i / 100
      const e = { id: live.matchId + ':' + i, tick: live.tick, type: 'touch' }
      first ??= e
      live.events.push(e)
      if (live.events.length > 64) live.events.shift()
      const frame = { v: 1, type: 'snapshot', ack: i, serverTime: epoch + elapsed, state: live }
      assert.ok(client.receive(frame))
      buffer.push(live, frame.serverTime, now)
      assert.equal(buffer.size, mode === 'sparse' ? 1 : Math.min(i + 1, 12))
      if (i % 20 !== 19) continue
      const shown = client.sample(now + 25)
      assert.equal(shown.tick, live.tick)
      // A 324-tick inclusive window at 20 Hz, or sparse official survivors.
      assert.equal(shown.events.length, Math.min(i + 1, mode === 'sparse' ? 64 : 109))
      assert.deepEqual(shown.events.slice(-64), live.events)
      const x = local(shown, 1).pos.x
      assert.ok(x > lastX && x <= i / 100)
      if (mode === 'steady') assert.ok(Math.abs(x - (i - 0.5) / 100) < 1e-8)
      if (mode === 'sparse') assert.equal(x, i / 100)
      lastX = x
    }
    assert.equal(client.receive(event(first)), false)
    assert.equal(local(client.sample(now - 500), 1).pos.x, lastX)
    assert.equal(local(client.sample(now + 500), 1).pos.x, local(live, 1).pos.x)
    client.dispose()
  })
}

test('overflow pins official decisions, deduplicates late arrivals and respects recovery and rematch', () => {
  const { live, load } = samples()
  const make = (n, tick) => ({ id: live.matchId + ':' + n, tick, type: 'touch' })
  live.events = Array.from({ length: 64 }, (_, n) => make(n, live.tick - 400))
  const client = createSync({ seat: 0, send: assert.fail })
  assert.ok(client.receive(full(live)))
  // Run past both payload and ID capacity without sampling. Keep the 64
  // official entries even when the envelope stream runs ahead of the frame.
  const burst = Array.from({ length: 12000 }, (_, i) => make(i + 64, live.tick + Math.floor(i / 40)))
  for (const e of burst) assert.ok(client.receive(event(e)))
  const shown = client.sample()
  assert.deepEqual(shown.events, [...live.events, ...burst.slice(-128)])
  for (const index of [0, 6000, 11750, 11999]) assert.equal(client.receive(event(burst[index])), false)
  const late = make(12064, live.tick + 180)
  assert.ok(client.receive(event(late)))
  assert.equal(client.receive(event(late)), false)
  assert.deepEqual(client.sample(), shown)

  const next = advance(live, 300)
  const a = make(12065, next.tick)
  const b = make(12066, next.tick)
  assert.ok(client.receive(event(b)))
  assert.ok(client.receive(event(a)))
  next.events = [{ ...a, type: 'save' }, b]
  assert.ok(client.receive(full(next)))
  const confirmed = client.sample()
  assert.deepEqual(confirmed.events.slice(-2), next.events)
  assert.deepEqual(confirmed.events, [...burst.slice(-126), ...next.events])
  confirmed.events.at(-1).type = 'goal'
  assert.deepEqual(client.sample().events.slice(-2), next.events)
  assert.ok(client.receive({ v: 1, type: 'welcome', room: { matchId: live.matchId } }))
  assert.equal(client.sample(), null)
  assert.ok(client.receive(full(next)))
  assert.deepEqual(client.sample().events.slice(-2), next.events)
  assert.equal(client.receive(event(late)), false)
  // Even deltas with no events field must expire transient effects.
  const tick = next.tick + 325
  assert.ok(client.receive({ v: 1, type: 'delta', matchId: live.matchId,
    baseTick: next.tick, tick, patch: {}, ack: 0, serverTime: epoch + 5000 }))
  assert.deepEqual(client.sample().events, next.events)
  assert.equal(client.receive(event(burst.at(-1))), false)
  const matchId = 'another'
  assert.ok(client.receive({ ...load, matchId }))
  assert.ok(client.receive(full({ ...live, tick: 0, matchId, events: [] })))
  assert.equal(client.receive(event(b)), false)
  assert.ok(client.receive(event({ ...a, tick: 0, id: matchId + ':1' })))
  assert.equal(client.sample().events.length, 1)
})

test('long stream keeps between-frame net hits seekable after live eviction, without duplicate playback', () => {
  const { live } = samples()
  const replay = createReplay({ seat: 1, send: assert.fail })
  const client = createSync({ seat: 1, send: assert.fail })
  const start = live.tick
  const goal = start + 3000
  const hit = { id: live.matchId + ':net', type: 'net', tick: goal - 149, t: 0.3 }
  for (let tick = start; tick <= goal; tick += 3) {
    live.tick = tick
    if (tick === goal) {
      live.phase = 'goal'
      live.score = [1, 0]
      live.events = [{ id: live.matchId + ':goal', tick, type: 'goal' }]
    }
    if (tick > start) {
      for (let i = 0; i < 3; i++) {
        const e = { id: live.matchId + ':' + (tick - i), tick: tick - i, type: 'touch' }
        assert.ok(client.receive(event(e)))
      }
      if (tick === goal - 147 && client.receive(event(hit))) replay.recordEvent(hit)
    }
    assert.ok(client.receive({ v: 1, type: 'snapshot', ack: 0, serverTime: epoch + tick * 1000 / 60, state: live }))
    replay.record(live)
    if (tick === goal - 147) assert.deepEqual(client.sample().events.filter(e => e.type === 'net'), [hit])
  }
  assert.equal(client.receive(event(hit)), false)
  assert.equal(client.sample().events.some(e => e.type === 'net'), false)
  const nets = ms => replay.sample(ms).events.filter(e => e.type === 'net')
  assert.deepEqual(nets(0), [])
  assert.equal(replay.sample(1500).tick, goal)
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(nets(24.999), [])
    assert.deepEqual(nets(25), [hit])
    assert.deepEqual(nets(800), [])
  }
  assert.deepEqual(client.sample().score, [1, 0])
  replay.dispose()
  client.dispose()
})

// Optional full-length integration reproduction. Run in the assembled tree
// with FIFOS_C01_MATCH=1 node --test --test-name-pattern=seed-42 tests/C01.test.mjs
// Measure sampling separately from simulation. Wall times are diagnostics only.
if (process.env.FIFOS_C01_MATCH === '1') {
  test('seed-42 default AI match keeps presentation cost bounded through full time', async t => {
    const { create, step } = await import('../integration/simulation.mjs')
    const s = create({ matchId: 'history', seed: 42, clubs: ['CBA', 'VGR'] })
    const now = () => s.tick * 1000 / 60
    const client = createSync({ seat: 0, send: assert.fail, now })
    const frame = () => assert.ok(client.receive({
      v: 1, type: 'snapshot', state: s, ack: -1, serverTime: epoch + now()
    }))
    frame()
    let peak = 0
    while (s.phase !== 'fulltime' && s.tick < 100000) {
      const phase = s.phase
      step(s, [null, null], [false, false])
      for (const e of s.events) if (e.tick === s.tick) client.receive(event(e))
      const checkpoint = s.tick % 10000 === 0 || s.phase === 'fulltime'
      if (s.tick % 3 && phase === s.phase && !checkpoint) continue
      frame()
      if (!checkpoint) continue
      for (let i = 0; i < 15; i++) client.sample()
      global.gc?.()
      const times = Array.from({ length: 151 }, () => {
        const before = performance.now()
        client.sample()
        return performance.now() - before
      }).sort((a, b) => a - b)
      const shown = client.sample().events
      peak = Math.max(peak, shown.length)
      t.diagnostic(JSON.stringify({ tick: s.tick, generated: s.eventSeq, official: s.events.length,
        shown: shown.length, eventBytes: Buffer.byteLength(JSON.stringify(shown)),
        medianMs: +times[75].toFixed(3), p95Ms: +times[143].toFixed(3) }))
      const ids = new Set(shown.map(e => e.id))
      assert.equal(ids.size, shown.length)
      assert.ok(s.events.every(e => ids.has(e.id)))
    }
    assert.equal(s.phase, 'fulltime')
    assert.ok(peak <= 192)
    assert.deepEqual(client.sample().score, s.score)
    client.dispose()
  })
}

// Isolated §8 harness. Real B04, B03 and A02, scripted B05/rules fixture.
// Seeded uniform [-12,12) ms one-way jitter. In the loss runs, drop one in
// each complete block of 50 ordinary inputs per seat, and one of the first
// 50 replication frames per seat. Discard these at the application boundary
// to force missing commands and broken delta chains. Action edges travel
// reliably. Delay the away goal event by an extra RTT to model retransmit.
// Also deliver every event twice and replay old release packets out of order.
function latency(rtt, loss) {
  let seed = 0xc01
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 2 ** 32
  }
  const { live: state } = samples()
  const originTick = state.tick
  const queue = []
  const corrections = []
  const tickTimes = []
  const bytes = [0, 0]
  const ack = [0, 0]
  const seats = [0, 1]
  const inbox = [new Map(), new Map()]
  const frameDrop = seats.map(() => 1 + Math.floor(50 * random()))
  const inputDrop = seats.map(() => [0, 50, 100].map(n => n + 1 + Math.floor(50 * random())))
  let time = 0
  const response = []
  let resyncs = 0
  let dismissed = 0
  let previous = null
  let goalDue = Infinity
  let contests = 0

  function transmit(msg, direction, deliver, drop = false, extra = 0) {
    const json = JSON.stringify(msg)
    bytes[direction] += Buffer.byteLength(json)
    if (!drop) queue.push({ at: time + rtt / 2 + 24 * random() - 12 + extra,
      run: () => deliver(JSON.parse(json)) })
  }
  function deliverDue() {
    queue.sort((a, b) => a.at - b.at)
    while (queue.length && queue[0].at <= time) queue.shift().run()
  }

  const clients = seats.map(seat => createSync({
    seat, now: () => time, onCorrection: metres => corrections.push(metres),
    onResync: () => resyncs++,
    send(msg) {
      function process({ command: c }) {
        if (c.seq <= ack[seat] || inbox[seat].has(c.tick)) {
          dismissed++
          return
        }
        inbox[seat].set(c.tick, c)
      }
      transmit(msg, 0, process, loss && inputDrop[seat].includes(msg.command.seq))
      if (msg.command.edge === 'release') transmit(msg, 0, process, false, 500)
    }
  }))
  const controls = seats.map(() => {
    const target = new EventTarget()
    const input = createInput({ target })
    function key(code, down) {
      target.dispatchEvent(Object.assign(new Event(down ? 'keydown' : 'keyup'), { code }))
    }
    key('KeyW', true)
    return { input, key }
  })
  for (const client of clients) client.receive(full(state))

  function emit(type, team) {
    const e = { id: state.matchId + ':' + state.events.length, type, team,
      tick: state.tick, playerId: state.selected[team] }
    state.events.push(e)
    for (const seat of seats) {
      const retry = loss && seat === 1 && type === 'goal'
      transmit(event(e), 1, clients[seat].receive, false, retry ? rtt : 0)
      transmit(event(e), 1, clients[seat].receive, false, rtt + 200)
    }
  }

  // The host fixture bins the two commands by their authored tick with a
  // fixed delivery allowance. One server decision gives the shot priority.
  const allowance = Math.ceil((rtt / 2 + 12) * 60 / 1000)
  function step(dt, tick) {
    const start = performance.now()
    state.tick++
    state.clock += dt
    const requested = state.tick - allowance
    const commands = seats.map(seat => {
      const c = inbox[seat].get(requested)
      if (c) ack[seat] = c.seq
      inbox[seat].delete(requested)
      return c
    })
    for (const p of state.players) {
      if (p.id === state.selected[p.team]) movePlayer(p, commands[p.team], { dt })
    }
    if (commands[0]?.action === 'shot' && commands[0].edge === 'release' &&
        commands[1]?.action === 'tackle' && commands[1].edge === 'press') {
      contests++
      emit('tackle', 1)
      emit('kick', 0)
      state.lastTouch = { playerId: state.selected[0], tick: state.tick,
        kind: 'shot', team: 0, t: 0.4, pos: { ...state.ball.pos }, deliberate: true, save: false }
      state.ball.vel.x = 24
      goalDue = tick + 12
    }
    if (tick === goalDue) {
      state.phase = 'goal'
      state.score[0]++
      state.stats[0].goals = state.score[0]
      emit('goal', 0)
    }
    if (tick === 240) state.phase = 'fulltime'
    if (tick % 3 === 0) {
      for (const seat of seats) {
        const msg = encodeSnapshot(state, previous, ack[seat], epoch + time)
        transmit(msg, 1, clients[seat].receive, loss && tick / 3 === frameDrop[seat])
      }
      previous = structuredClone(state)
    }
    tickTimes.push(performance.now() - start)
  }

  const loop = createLoop({ step })
  for (let tick = 1; tick <= 240; tick++) {
    time = tick * 1000 / 60
    deliverDue()
    if (tick <= 181) {
      for (const seat of seats) {
        const { input, key } = controls[seat]
        if (tick === 179 + seat) key('KeyK', true)
        if (tick === 180 + seat) key('KeyK', false)
        const command = input.sample({ tick: originTick + tick, matchId: state.matchId,
          dt: 1 / 60, attacking: !seat, forward: { x: seat ? -1 : 1, z: 0 } })
        const client = clients[seat]
        const start = performance.now()
        assert.ok(client.input(command))
        const shown = client.sample()
        const elapsed = performance.now() - start
        if (tick === 1) {
          assert.notEqual(local(shown, seat).pos.x, local(state, seat).pos.x)
          response.push(elapsed)
        }
        if (!seat && tick === 180) {
          assert.equal(local(shown).predictedKick.action, 'shot')
          assert.equal(shown.lastTouch, null)
        }
      }
    }
    loop.advance(1 / 60)
  }
  time += 1000
  deliverDue()
  assert.equal(queue.length, 0)
  assert.equal(response.length, 2)
  assert.equal(dismissed, 2)
  assert.equal(contests, 1)
  assert.ok(corrections.length)
  if (loss) assert.ok(resyncs >= 2)
  for (const seat of seats) {
    const final = clients[seat].sample()
    assert.deepEqual(final.score, [1, 0])
    assert.deepEqual(final.events.map(e => e.type), ['tackle', 'kick', 'goal'])
    assert.deepEqual(final, state)
    controls[seat].input.dispose()
    clients[seat].dispose()
  }
  const p95 = values => values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1]
  return { responseFrames: 0, maxInputToSampleMs: +Math.max(...response).toFixed(3),
    correctionP95m: +p95(corrections).toFixed(4),
    correctionMaxM: +Math.max(...corrections).toFixed(4), resyncs,
    // Mean JSON payload per client over four simulated seconds, no WS overhead.
    upKBps: +(bytes[0] / 8000).toFixed(1), downKBps: +(bytes[1] / 8000).toFixed(1),
    fixtureTickP95ms: +p95(tickTimes).toFixed(3) }
}

for (const rtt of [50, 100, 180]) {
  for (const loss of [false, true]) {
    test(`simulated ${rtt} ms RTT, jitter, ${loss ? 'up to 2%' : 'zero'} loss: one tackle, shot and goal`, t => {
      t.diagnostic(JSON.stringify(latency(rtt, loss)))
    })
  }
}

// A rolling ball turns 90 degrees at the confirmed centre, 3/4 tick
// before publication. Keep the fixture independent of gameplay tuning.
function passing() {
  const { live } = samples()
  const passer = live.players.find(p => p.team === 0 && p.id !== live.selected[0] && p.position === 'MF')
  passer.pos = { x: .75, z: 5.2 }
  const id = { playerId: passer.id, tick: live.tick + 36, t: .25 }
  const hit = id.tick - 1 + id.t
  const touch = { ...id, kind: 'pass', team: 0, foot: 'R', deliberate: true, save: false,
    pos: { x: 0, y: .11, z: 5 }, contactPoint: { x: .11, y: .11, z: 5 } }
  const kick = { ...touch, id: live.matchId + ':pass', type: 'kick' }
  const pos = tick => ({ x: Math.min(0, tick - hit) * .1, y: .11, z: 5 + Math.max(0, tick - hit) * .15 })
  function state(i) {
    const s = advance(live, i)
    const after = s.tick >= id.tick
    s.lastTouch = after ? structuredClone(touch) : null
    s.events = after ? [structuredClone(kick)] : []
    s.ball = { pos: pos(s.tick), vel: { x: after ? 0 : 6, y: 0, z: after ? 9 : 0 },
      spin: { x: after ? 4 : 0, y: 0, z: after ? 0 : 3 } }
    return s
  }
  return { state, id, pos, hit, kick }
}

test('unselected rolling pass follows its player clock through first crossing, clean and paired 30/60/120', () => {
  const { state, id, pos, hit, kick } = passing()
  for (const seat of [0, 1]) for (const paired of [false, true]) for (const stride of [.5, 1, 2]) {
    const timing = {}
    let now = 0, previous, priorTick, seen = false, crossed = false
    const client = createSync({ seat, send: assert.fail, now: () => now })
    const queue = []
    for (let i = 0; i <= 54; i += 3) {
      const s = state(i)
      const msg = encodeSnapshot(s, previous, i, epoch + i * 1000 / 60)
      queue.push({ i, msg, due: i && paired ? i + (i % 6 ? 4.5 : 1.5) : i })
      previous = s
    }
    for (let i = 0; i <= 54; i += .5) {
      now = i * 1000 / 60
      while (queue.length && queue[0].due <= i) {
        const packet = queue.shift()
        if (packet.i === 36) {
          assert.ok(client.receive(event(kick)))
          assert.ok(!client.receive(event(kick)))
        }
        const wire = JSON.stringify(packet.msg)
        assert.ok(client.receive(packet.msg))
        assert.equal(JSON.stringify(packet.msg), wire)
      }
      if (i % stride) continue
      const s = client.sample(now, timing)
      const tick = timing.ballTick
      if (s.tick < id.tick) {
        assert.ok(!('splitTouch' in timing))
        priorTick = tick
        continue
      }
      assert.equal(s.events.filter(e => e.id === kick.id).length, 1)
      assert.deepEqual(s.lastTouch, state(36).lastTouch)
      assert.ok(!('splitTouch' in s))
      assert.equal(tick, timing.playerTicks[id.playerId])
      assert.ok(tick > priorTick && tick - priorTick < stride + .1)
      priorTick = tick
      const expected = pos(tick)
      assert.ok(Math.hypot(s.ball.pos.x - expected.x, s.ball.pos.z - expected.z) < 1e-8)
      if (!crossed) {
        assert.deepEqual(timing.splitTouch, id)
        timing.splitTouch.tick = -1
        assert.deepEqual(client.sample(now, timing), s)
        assert.deepEqual(timing.splitTouch, id)
        seen = true
        if (tick >= hit) crossed = true
        else assert.equal(s.ball.spin.z, 3)
      } else assert.ok(!('splitTouch' in timing))
    }
    assert.ok(seen && crossed)
    client.dispose()
  }
})

test('rolling approach distinguishes corner clearance from a real obstruction at a cursor tie', () => {
  const { state, id } = passing()
  for (const seat of [0, 1]) for (const offset of [-.001, 0, .001]) {
    for (const blocked of [false, true]) {
      let now = 0
      const timing = {}
      const client = createSync({ seat, send: assert.fail, now: () => now })
      // Like the 948–951 approach to Osk. The clear root is 392 mm from
      // the start, 505 mm from the end, but only 373 mm from a box corner.
      // The blocker clears both endpoints and intersects the segment inside.
      const root = blocked ? { x: -.375, z: 4.635 } : { x: -.637, z: 4.644 }
      for (const i of [30, 33, 36]) {
        const s = state(i)
        if (i === 30) s.ball.pos.z += .02
        local(s, seat).pos = root
        now = i === 36 ? 95 : (i - 30) * 1000 / 60
        assert.ok(client.receive(encodeSnapshot(s, null, i, epoch + (i - 30) * 1000 / 60)))
      }
      // Last arrival was 5 ms early, adding 2 * 5/8 ms of jitter delay.
      const at = now + 1.25 + offset * 1000 / 60
      for (const time of [at, at, at + 1000 / 120]) {
        const sample = client.sample(time, timing)
        const pose = timing.playerTicks[id.playerId]
        if (time === at) assert.ok(Math.abs(pose - (id.tick - 3 + offset)) < 1e-9)
        const conflict = blocked && offset <= 0
        assert.equal(timing.ballTick, conflict ? id.tick : pose)
        assert.deepEqual(timing.splitTouch, conflict ? undefined : id)
        if (!conflict) assert.ok(Math.hypot(sample.ball.pos.x - root.x, sample.ball.pos.z - root.z) > .39)
      }
      client.dispose()
    }
  }
})

test('pass marker spans a skipped crossing, clears on advance, and never modifies a confirmed endpoint', () => {
  const { state, id, hit } = passing()
  for (const seat of [0, 1]) for (const skip of [false, true]) {
    let now = 0
    const timing = {}, client = createSync({ seat, send: assert.fail, now: () => now })
    const frames = [33, 36, 39, 42].map(state)
    const copy = structuredClone(frames)
    for (const [i, s] of frames.entries()) {
      now = i * 50
      assert.ok(client.receive(encodeSnapshot(s, null, i, epoch + now)))
      if (i === 1 && !skip) {
        const before = client.sample(now, timing)
        assert.deepEqual(before.ball, frames[0].ball)
        assert.deepEqual(timing.splitTouch, id)
        const at = client.sample(now + 37.5, timing)
        assert.equal(timing.ballTick, hit)
        assert.deepEqual(at.ball.pos, s.lastTouch.pos)
        assert.deepEqual(at.ball.vel, s.ball.vel)
        assert.deepEqual(timing.splitTouch, id)
      }
      if (i === 2 && !skip) {
        assert.deepEqual(client.sample(now, timing).ball, frames[1].ball)
        assert.ok(!('splitTouch' in timing))
      }
    }
    for (let i = 0; i < 2; i++) {
      const sample = client.sample(now, timing)
      assert.deepEqual(sample.ball, frames[2].ball)
      assert.equal(timing.splitTouch?.tick, skip ? id.tick : undefined)
    }
    client.sample(now + 10, timing)
    assert.ok(!('splitTouch' in timing))
    assert.deepEqual(frames, copy)
    client.dispose()
    timing.splitTouch = id
    assert.equal(client.sample(now, timing), null)
    assert.deepEqual(timing, {})
  }
})

test('selected, contested, interrupted and unsupported passes keep immediate contact on both seats', () => {
  const { state, id, kick } = passing()
  for (const seat of [0, 1]) for (const change of [
    (a, b) => { a.selected[0] = b.selected[0] = id.playerId },
    a => { a.selected[0] = id.playerId },
    (a, b) => { b.selected[0] = id.playerId },
    a => { a.tick -= 3 }, // skipped packet
    (a, b) => { b.events = [] },
    (a, b) => { b.events[0].t = .9 },
    (a, b) => { b.ball.vel.y = .3 },
    (a, b) => { b.ball.pos.x += 1 },
    (a, b) => { b.ball.heldBy = id.playerId },
    (a, b) => { b.lastTouch.kind = 'block' },
    (a, b) => { b.events.push({ ...kick, id: kick.id + '2', type: 'touch', kind: 'deflection' }) },
    (a, b) => { // Defender crosses the path even though both endpoints are clear.
      local(a, 1).pos = { x: -.1, z: 4.4 }
      local(b, 1).pos = { x: -.1, z: 5.6 }
    }
  ]) {
    const a = state(33), b = state(36)
    change(a, b)
    let now = 0
    const client = createSync({ seat, send: assert.fail, now: () => now })
    assert.ok(client.receive(full(a)))
    now = 50
    assert.ok(client.receive(encodeSnapshot(b, null, 0, epoch + now)))
    const timing = { splitTouch: id }
    assert.deepEqual(client.sample(now, timing).ball, b.ball)
    assert.equal(timing.ballTick, b.tick)
    assert.ok(!('splitTouch' in timing))
    client.dispose()
  }
})

test('pending pass cannot resurface after conflict, interception, control switch, correction or restore', () => {
  const { state, id, kick } = passing()
  for (const seat of [0, 1]) for (const reason of [
    'event', 'intercept', 'second pass', 'control', 'missing', 'changed', 'gap', 'correction', 'restore', 'pause'
  ]) {
    let now = 0
    const client = createSync({ seat, send: assert.fail, now: () => now })
    const timing = {}, a = state(33), b = state(36)
    assert.ok(client.receive(published(full(a), 1)))
    now = 50
    assert.ok(client.receive(published(encodeSnapshot(b, null, 0, epoch + now), 2)))
    client.sample(now, timing)
    assert.deepEqual(timing.splitTouch, id)
    assert.ok(!client.receive(published(full(a), 1)))
    client.sample(now, timing)
    assert.deepEqual(timing.splitTouch, id)
    const next = state(reason === 'gap' ? 42 : 39)
    if (reason === 'event') {
      assert.ok(client.receive(event({ ...kick, type: 'touch', id: kick.id + '2', kind: 'block' })))
    } else if (reason === 'pause') {
      assert.ok(client.receive({ v: 1, type: 'lobby', room: { matchId: b.matchId, phase: 'paused' } }))
    } else {
      if (reason === 'control') next.selected[0] = id.playerId
      if (reason === 'missing') next.lastTouch = null
      if (reason === 'changed') next.lastTouch.t = .5
      if (reason === 'intercept' || reason === 'second pass') {
        next.lastTouch = { ...next.lastTouch, tick: next.tick, kind: reason === 'intercept' ? 'block' : 'pass',
          playerId: next.players.find(p => p.team === 1 && p.id !== next.selected[1]).id, team: 1 }
        next.events.push({ ...next.lastTouch, id: kick.id + '2', type: reason === 'intercept' ? 'touch' : 'kick' })
      }
      if (reason === 'restore') {
        assert.ok(client.receive({ v: 1, type: 'welcome', seat, room: { matchId: b.matchId } }))
        assert.equal(client.sample(now, timing), null)
        assert.deepEqual(timing, {})
      }
      const frame = reason === 'correction' || reason === 'restore' ? b : next
      assert.ok(client.receive(published(encodeSnapshot(frame, null, 0, epoch + now), 3)))
    }
    for (const offset of [0, 40, 100, 200]) {
      const shown = client.sample(now + offset, timing)
      assert.ok(!('splitTouch' in timing), reason)
      assert.equal(timing.ballTick, shown.tick, reason)
      assert.equal(shown.events.filter(e => e.id === kick.id).length, 1)
    }
    client.dispose()
  }
})

test('a predicted local moving into the bracket cancels the split without dropping input or its ACK', () => {
  for (const seat of [0, 1]) {
    const { state, id } = passing()
    const { command } = samples()
    let now = 0
    const sent = [], timing = {}
    const client = createSync({ seat, send: m => sent.push(m), now: () => now })
    const a = state(33), b = state(36)
    for (const s of [a, b]) {
      local(s, seat).pos = { x: -.1, z: 4.55 }
      local(s, seat).vel = { x: 0, z: 6 }
    }
    assert.ok(client.receive(full(a)))
    now = 50
    assert.ok(client.receive(encodeSnapshot(b, null, 0, epoch + now)))
    client.sample(now, timing)
    assert.deepEqual(timing.splitTouch, id)
    const input = { ...command, move: { x: 0, z: 1 }, action: 'pass', edge: 'release', tick: b.tick + 1, seq: 1 }
    assert.ok(client.input(input))
    const result = client.sample(now, timing)
    assert.ok(!('splitTouch' in timing))
    assert.equal(timing.ballTick, b.tick)
    assert.equal(timing.playerTicks[b.selected[seat]], b.tick + 1)
    assert.equal(local(result, seat).predictedKick.seq, 1)
    assert.deepEqual(sent, [{ v: 1, type: 'input', command: input }])
    now += 50
    const c = advance(b)
    assert.ok(client.receive(encodeSnapshot(c, b, 1, epoch + now)))
    assert.equal(local(client.sample(now, timing), seat).predictedKick, undefined)
    assert.equal(timing.playerTicks[c.selected[seat]], c.tick)
    assert.ok(!('splitTouch' in timing))
    client.dispose()
  }
})
