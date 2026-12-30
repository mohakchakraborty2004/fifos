import assert from 'node:assert/strict'
import test from 'node:test'
import { effectiveKeeper } from '../contracts/keeper.mjs'
import { planTouches, updatePossession } from '../dribble/index.mjs'
import { pitch } from '../pitch/index.mjs'
import { decide } from '../referee/index.mjs'
import { matchFactory } from '../sim-qa/match.mjs'
import { dt, launch, place, radius, xy, xyz } from '../sim-qa/support.mjs'

const point = (t, x, z = 0, y = 1) => ({ t, pos: { x, y, z } })
const shot = [point(0, 52.5), point(1, 52.72)]
const touch = (team, t, kind = 'shot') => ({
  team, t, tick: 61, kind, playerId: team ? 'away-1' : 'home-9',
  pos: shot[0].pos, deliberate: true, save: kind === 'save'
})

function frame(path = shot, lastTouch = touch(0, 0)) {
  const s = {
    tick: 61, phase: 'live', score: [0, 0], attack: [1, -1], lastTouch,
    possession: null, restart: null, ball: { pos: path.at(-1).pos, heldBy: null },
    advantage: null, offside: null, events: []
  }
  const ctx = {
    path, prevBall: path[0].pos, touches: lastTouch ? [lastTouch] : [],
    emit: () => assert.fail('only lifecycle should record the official ruling')
  }
  return [s, ctx]
}

/** @type {import('../contracts/index.mjs').Decision} */
const offside = {
  type: 'restart', team: 1, playerId: 'home-9', t: 0.3, reason: 'offside',
  restart: { kind: 'indirect', team: 1, pos: { x: 41, z: 2 } }
}
const foul = {
  type: 'restart', team: 0, t: 0.2, reason: 'reckless',
  restart: { kind: 'penalty', team: 0, pos: { x: 41.5, z: 0 } },
  cards: [{ playerId: 'away-4', color: 'yellow', reason: 'reckless' }]
}

test('disputed goal: prior offside wins one indirect restart, late foul cannot change it', () => {
  const [s, ctx] = frame()
  const before = structuredClone(s)
  assert.deepEqual(decide(s, ctx, offside, { ...foul, t: 0.7 }), offside)
  assert.deepEqual(s, before)
})

test('prior foul wins over later offside and goal, including its penalty and card', () => {
  assert.deepEqual(decide(...frame(), offside, foul), foul)
  assert.deepEqual(decide(...frame(), { ...offside, t: foul.t }, foul), foul)
})

test('a recall at t=0 passes the original restart and both C10 cards through once', () => {
  const recall = {
    type: 'restart', team: 0, t: 0, reason: 'advantage recalled', offenceTick: 60,
    restart: { kind: 'direct', team: 0, pos: { x: 1, z: 2 } },
    cards: [
      { playerId: 'VGR-blu', color: 'yellow', reason: 'reckless challenge' },
      { playerId: 'CBA-orl', color: 'red', reason: 'serious foul play' }
    ]
  }
  const before = structuredClone(recall)
  assert.equal(decide(...frame(), offside, recall), recall)
  assert.deepEqual(recall, before)
})

test('a later offside or foul cannot erase a goal and conceding team kicks off', () => {
  const [s, ctx] = frame()
  const result = decide(s, ctx, { ...offside, t: 0.51 }, { ...foul, t: 0.7 })
  assert.equal(result.type, 'goal')
  assert.equal(result.team, 0)
  assert.equal(result.playerId, 'home-9')
  assert.equal(result.t, 0.5)
  assert.deepEqual(result.restart, { kind: 'kickoff', team: 1, pos: { x: 0, z: 0 } })
  assert.equal(result.cards, undefined)
  assert.deepEqual(s.score, [0, 0])
  assert.deepEqual(s.events, [])
})

test('advantage allows a goal, carrying delayed sanctions into the single decision', () => {
  const advantage = { ...foul, type: 'advantage' }
  const result = decide(...frame(), null, advantage)
  assert.equal(result.type, 'goal')
  assert.equal(result.restart.kind, 'kickoff')
  assert.deepEqual(result.cards, foul.cards)
  assert.deepEqual(decide(...frame([point(0, 10), point(1, 11)]), null, advantage), advantage)
})

for (const team of /** @type {const} */ ([0, 1])) {
  for (const [scenario, t, expected, booked] of [
    ['defender', 0.25, 'goal', true],
    ['defender', 0.5, 'goal', true],
    ['defender', 0.75, 'goal', false],
    ['attacker', 0.25, 'reckless challenge', true],
    ['attacker', 0.5, 'reckless challenge', true],
    ['attacker', 0.75, 'goal', false],
    ['offside', 0.25, 'offside', false],
    ['secondTouch', 0.25, 'secondTouch', false]
  ]) {
    test(`team ${team} shot in flight, ${scenario} case, challenge at ${t} gives ${expected}`, async () => {
      const earlier = scenario === 'offside' || scenario === 'secondTouch'
      const { s, teams, tick, context, adjudicate } = (await matchFactory(42))()
      const sign = s.attack[team]
      const shooter = teams[team].find(p => p.position === 'FW')
      const marker = teams[1 - team].find(p => p.position === 'DF')
      if (!shooter || !marker) throw new Error('Missing fixture players')
      const runner = teams[team][6]
      const teammate = teams[team][7]
      s.selected[team] = shooter.id
      s.selected[1 - team] = marker.id
      s.nextSelected = [...s.selected]
      place(shooter, 35 * sign, 0).facing = xy(sign)
      if (scenario === 'offside') place(runner, 48 * sign, 7)
      launch(s, xyz(35.62 * sign, radius))
      const inputs = []
      inputs[team] = { action: 'power', edge: 'release', held: 0.7, aim: xy(sign) }
      tick(...inputs)
      while (s.tick < (team ? 35 : 36)) tick()
      const shot = s.lastTouch
      if (!shot || shot.kind !== 'power' || shot.tick !== 1) throw new Error('Expected the untouched shot')
      assert.equal(s.possession, null)

      // Fix tangency at t=0.5 so both sides of the cutoff and a tie are exact.
      launch(s, xyz(52.5 * sign, 1), xyz(13.2 * sign))
      const ctx = context()
      const touches = []
      if (earlier) {
        if (scenario === 'secondTouch') {
          s.lastRestart = { kind: 'direct', team, takerId: shooter.id, tick: shot.tick,
            t: shot.t, pos: xy(35 * sign), otherTouched: false }
        }
        s.lastTouch = { playerId: scenario === 'offside' ? runner.id : shooter.id, team,
          tick: s.tick, t: 0.125, kind: 'deflection', pos: xyz(52.5275 * sign, 1), save: false, deliberate: false }
        touches.push(s.lastTouch)
      }
      const attacking = scenario === 'attacker'
      const [offender, victim] = attacking ? [teammate, marker] : [marker, teammate]
      const evidence = [{ type: 'challenge', kind: 'slide', playerId: offender.id, victimId: victim.id,
        pos: xy(32 * sign, 5), t, force: 0.35, reckless: true, speed: 3, ballFirst: false }]
      s.ball.pos.x = 52.72 * sign
      const result = adjudicate({ ...ctx, touches, evidence })
      const goal = expected === 'goal'
      assert.equal(result?.reason, expected)
      assert.equal(s.restart?.kind, earlier ? 'indirect' : goal ? 'kickoff' : 'direct')
      assert.equal(s.restart?.team, 1 - team)
      assert.equal(s.score[team], Number(goal))
      assert.equal(s.advantage, null)
      tick()
      assert.equal(offender.yellow, Number(booked))
      assert.deepEqual(s.events.filter(e => e.type === 'card').map(e => e.playerId), booked ? [offender.id] : [])
      assert.equal(s.events.filter(e => e.type === 'goal').length, Number(goal))
      assert.equal(s.events.filter(e => e.type === 'whistle').length, Number(!goal))
    })
  }
}

for (const team of /** @type {const} */ ([0, 1])) {
  for (const [x, timing] of /** @type {const} */ ([
    [32, 'block'], [32, 'glance'], [38, 'block'], [38, 'glance'],
    [38, 'slide first'], [38, 'offside first']
  ])) {
    test(`team ${team} offside at tick 21, ${timing}, challenge at ${x} m`, async () => {
      const { s, teams, tick } = (await matchFactory(42))()
      const sign = s.attack[team]
      const shooter = teams[team].find(p => p.position === 'FW')
      const marker = teams[1 - team].find(p => p.position === 'DF')
      if (!shooter || !marker) throw new Error('Missing fixture players')
      const runner = teams[team][6]
      const sameTick = timing === 'slide first' || timing === 'offside first'
      const late = timing === 'offside first'
      s.selected[team] = shooter.id
      s.selected[1 - team] = marker.id
      s.nextSelected = [...s.selected]
      place(shooter, 35 * sign, 0).facing = xy(sign)
      place(marker, x * sign, 5).facing = xy(sign)
      place(teams[team][7], (x + (late ? 1.31 : 0.65)) * sign, 5).facing = xy(sign)
      if (sameTick) place(runner, 45.7 * sign, -0.3)
      else place(runner, 46 * sign, timing === 'block' ? 0 : 0.34)
      launch(s, xyz(35.62 * sign, radius))

      const power = [], slide = []
      power[team] = { action: 'power', edge: 'release', held: 0.7, aim: xy(sign) }
      slide[1 - team] = { action: 'slide', edge: 'press', aim: xy(sign) }
      tick(...power)
      while (s.tick < (sameTick ? 20 : 18)) tick()
      tick(...slide)
      if (!sameTick) {
        assert.ok(s.advantage)
        assert.equal(marker.yellow, 0)
        tick()
        assert.equal(s.phase, 'live')
        tick()
        assert.equal(s.ball.vel.x * sign > 0, timing === 'glance')
      }

      const tackle = s.events.find(e => e.type === 'tackle')
      const hit = s.lastTouch
      if (!hit || tackle?.t == null) throw new Error('Missing challenge or touch')
      assert.equal(hit.playerId, runner.id)
      assert.equal(hit.tick, 21)
      assert.equal(tackle.tick, sameTick ? 21 : 19)
      if (sameTick) assert.equal(tackle.t > hit.t, late)
      if (late) {
        assert.equal(s.restart?.kind, 'indirect')
        assert.equal(s.restart?.team, 1 - team)
      } else {
        const original = x === 38 ? { kind: 'penalty', team, pos: xy(41.5 * sign) }
          : { kind: 'direct', team, pos: tackle.pos }
        assert.deepEqual(s.restart, original)
      }
      assert.deepEqual(s.score, [0, 0])
      assert.equal(s.advantage, null)
      tick()
      assert.deepEqual(s.events.filter(e => e.type === 'whistle').map(e => [e.tick, e.reason]),
        [[21, late ? 'offside' : 'advantage recalled']])
      assert.deepEqual(s.events.filter(e => e.type === 'card').map(e => [e.tick, e.playerId, e.color]),
        late ? [] : [[21, marker.id, 'yellow']])
      assert.equal(marker.yellow, Number(!late))
      const stats = s.stats[marker.team]
      assert.equal('fouls' in stats && stats.fouls, Number(!late))
      assert.equal('yellowCards' in stats && stats.yellowCards, Number(!late))
    })
  }
}

for (const end of [-1, 1]) for (const outcome of ['own goal', 'corner', 'throw']) {
  test(`an untouched exit (${outcome}, direction ${end}) recalls the slide once`, async () => {
    const { s, runner, marker, tick } = (await matchFactory(42))()
    s.period = end === -1 ? 1 : 2
    s.attack = [-end, end]
    const side = outcome === 'throw'
    const aim = side ? xy(0, end) : xy(end)
    const lane = inset => side ? xy(6, end * (pitch.halfWidth - inset))
      : xy(end * (pitch.halfLength - inset), outcome === 'corner' ? 6 : 0)
    const spot = lane(0.42), defender = lane(1.07), ball = lane(0.02)
    place(runner, spot.x, spot.z).facing = aim
    place(marker, defender.x, defender.z).facing = aim
    launch(s, xyz(ball.x, radius, ball.z), xyz(3 * aim.x, 0, 3 * aim.z))
    s.possession = 0
    s.lastTouch = {
      playerId: runner.id, team: 0, kind: 'dribble', tick: 0, t: 0,
      pos: { ...s.ball.pos }, deliberate: true, save: false
    }

    tick(undefined, { action: 'slide', edge: 'press', aim })
    assert.equal(s.advantage.team, 0)
    assert.equal(s.advantage.shot, false)
    const original = { kind: 'direct', team: 0, pos: spot }
    assert.deepEqual(s.advantage.decision.restart, original)
    const outside = () => side ? Math.abs(s.ball.pos.z) > pitch.halfWidth + radius
      : Math.abs(s.ball.pos.x) > pitch.halfLength + radius
    tick()
    assert.equal(s.phase, 'live')
    assert.equal(outside(), false)
    tick()
    assert.equal(s.lastTouch.tick, 0)
    assert.equal(outside(), true)
    assert.deepEqual(s.score, [0, 0])
    assert.equal(s.phase, 'stoppage')
    assert.deepEqual(s.restart, original)
    assert.equal(s.advantage, null)
    assert.equal(s.events.at(-1).reason, 'advantage recalled')

    for (let i = 0; i < 30; i++) tick()
    assert.equal(s.phase, 'restart')
    assert.equal(s.restart.kind, 'direct')
    assert.equal(s.events.filter(e => e.type === 'goal').length, 0)
    assert.deepEqual(s.events.filter(e => e.type === 'whistle').map(e => [e.tick, e.restart]), [[3, original]])
    assert.deepEqual(s.events.filter(e => e.type === 'card').map(e => [e.tick, e.playerId, e.color]),
      [[3, marker.id, 'yellow']])
    assert.equal(marker.yellow, 1)
    assert.equal(s.personnel[1].cautions.length, 1)
    assert.deepEqual(s.stats.map(p => [p.goals, p.corners, p.fouls, p.yellowCards]), [[0, 0, 0, 0], [0, 0, 1, 1]])
  })
}

test('the foul must precede or coincide with whole-ball tangency to cancel the goal', async () => {
  const make = await matchFactory(42)
  for (const t of [0.25, 0.5, 0.75]) {
    const { s, runner, marker, context, adjudicate } = make()
    s.possession = 0
    launch(s, xyz(-52.5, 1))
    const ctx = context()
    ctx.evidence.push({ type: 'challenge', kind: 'slide', playerId: marker.id, victimId: runner.id,
      pos: xy(-51), t, force: 0.35, reckless: true, speed: 3, ballFirst: false })
    s.ball.pos = xyz(-52.72, 1) // Whole-ball tangency at t = 0.5.
    const result = adjudicate(ctx)
    if (t <= 0.5) {
      assert.deepEqual(result.restart, { kind: 'direct', team: 0, pos: xy(-51) })
      assert.deepEqual(s.score, [0, 0])
      assert.equal(s.stats[1].fouls, 1)
      assert.equal(marker.yellow, 1)
    } else {
      assert.equal(result.type, 'goal')
      assert.deepEqual(s.score, [0, 1])
      assert.equal(s.stats[1].fouls, 0)
      assert.equal(marker.yellow, 0)
    }
  }
})

function pendingSlide(make) {
  const match = make()
  const { s, runner, marker, context, adjudicate } = match
  s.possession = 0
  const first = context()
  first.evidence.push({ type: 'challenge', kind: 'slide', playerId: marker.id, victimId: runner.id,
    pos: xy(-20), t: 0.3, force: 0.35, reckless: true, speed: 3, ballFirst: false })
  assert.equal(adjudicate(first).type, 'advantage')
  return match
}

test('offside before a crossing recalls an unfulfilled advantage with the original caution', async () => {
  const make = await matchFactory(42)
  for (const z of [0, 6]) {
    const { s, marker, context } = pendingSlide(make)
    const ctx = context()
    ctx.path = [point(0, -52.5, z), point(1, -52.72, z)]
    const ruling = decide(s, ctx, offside)
    if (!ruling || ruling.shootout) throw new Error('Expected a match ruling')
    assert.deepEqual(ruling.restart, { kind: 'direct', team: 0, pos: xy(-20) })
    assert.equal(ruling.t, offside.t)
    assert.deepEqual(ruling.cards?.map(c => [c.playerId, c.color]), [[marker.id, 'yellow']])
    assert.equal(s.advantage, null)
  }
})

test('a legitimate shot realises advantage before the later offside and crossing', async () => {
  const { s, runner, tick, context } = pendingSlide(await matchFactory(42))
  place(runner, 35, 0)
  launch(s, xyz(35.62, radius))
  tick({ action: 'power', edge: 'release', held: 0.7 })
  assert.equal(s.lastTouch.kind, 'power')
  const pending = s.advantage
  assert.ok(pending)
  const ctx = context()
  ctx.path = [point(0, 52.5), point(1, 52.72)]
  assert.equal(decide(s, ctx, offside), offside)
  assert.equal(s.advantage, pending)
})

test('a shot fulfils advantage only at or before the crossing for a goal kick', async () => {
  const make = await matchFactory(42)
  for (const t of [0.25, 0.5, 0.75]) {
    const { s, runner, marker, context, adjudicate } = pendingSlide(make)
    launch(s, xyz(52.5, 1, 6))
    const ctx = context()
    ctx.prevLastTouch = { ...touch(0, 0, 'dribble'), playerId: runner.id, tick: s.tick - 1 }
    s.lastTouch = { ...touch(0, t), playerId: runner.id, tick: s.tick, pos: xyz(52.5 + 0.22 * t, 1, 6) }
    ctx.touches.push(s.lastTouch)
    s.ball.pos = xyz(52.72, 1, 6)
    const result = adjudicate(ctx)
    if (t <= 0.5) {
      assert.equal(result.restart.kind, 'goalKick')
      assert.equal(result.restart.team, 1)
    } else {
      assert.deepEqual(result.restart, { kind: 'direct', team: 0, pos: xy(-20) })
    }
    assert.equal(s.stats[0].shots, t <= 0.5 ? 1 : 0)
    assert.equal(s.stats[1].fouls, 1)
    assert.equal(marker.yellow, 1)
  }
})

test('a corner for the beneficiary stands and carries the delayed caution', async () => {
  const { s, marker, context, adjudicate } = pendingSlide(await matchFactory(42))
  launch(s, xyz(52.5, 1, 6))
  const ctx = context()
  s.lastTouch = { ...touch(1, 0.1, 'block'), playerId: marker.id, tick: s.tick, pos: { ...s.ball.pos } }
  ctx.touches.push(s.lastTouch)
  s.ball.pos = xyz(52.72, 1, 6)
  const result = adjudicate(ctx)
  assert.equal(result.restart.kind, 'corner')
  assert.equal(result.restart.team, 0)
  assert.equal(s.stats[0].corners, 1)
  assert.equal(marker.yellow, 1)
})

test('the same last touch can give a legal goal to the beneficiary or trigger recall', async () => {
  const make = await matchFactory(42)
  for (const end of [-1, 1]) {
    const { s, marker, context, adjudicate } = pendingSlide(make)
    launch(s, xyz(end * 52.5, 1))
    const ctx = context()
    s.lastTouch = { ...touch(1, 0.1, 'block'), playerId: marker.id, tick: s.tick, pos: { ...s.ball.pos } }
    ctx.touches.push(s.lastTouch)
    s.ball.pos = xyz(end * 52.72, 1)
    const result = adjudicate(ctx)
    if (end === 1) {
      assert.equal(result.type, 'goal')
      assert.deepEqual(s.score, [1, 0])
    } else {
      assert.deepEqual(result.restart, { kind: 'direct', team: 0, pos: xy(-20) })
      assert.deepEqual(s.score, [0, 0])
    }
    assert.equal(s.stats[1].fouls, 1)
    assert.equal(marker.yellow, 1)
  }
})

test('overlapping-line save and exact tangency both stay live without a restart', () => {
  for (const x of [52.59, 52.61]) {
    const [s, ctx] = frame([point(0, 52.4), point(0.6, x), point(1, 52.5)], touch(1, 0.6, 'save'))
    s.ball.heldBy = s.lastTouch.playerId
    assert.equal(decide(s, ctx), null)
    assert.equal(s.restart, null)
    assert.deepEqual(s.score, [0, 0])
  }
})

test('full crossing survives a same-tick rebound, even with a later keeper touch', () => {
  const [s, ctx] = frame([point(0, 52.4), point(0.2, 52.5), point(0.6, 52.72), point(1, 52.55)])
  s.lastTouch = touch(1, 0.7, 'save')
  ctx.touches.push(s.lastTouch)
  const result = decide(s, ctx)
  assert.equal(result.type, 'goal')
  assert.equal(result.playerId, 'home-9')
  assert.equal(result.t, 0.4)
  assert.equal(result.pos.x, 52.61)
  assert.equal(result.restart.team, 1)
  s.phase = 'goal'
  assert.equal(decide(s, ctx), null)
})

test('goal opening uses the swept crossing, excluding posts, bar and outside side net', () => {
  for (const [z, y] of [[3.66, 1], [-3.66, 1], [0, 2.44], [4, 1], [1, 3]]) {
    const result = decide(...frame([point(0, 52.5, z, y), point(1, 52.72, z, y)]))
    assert.deepEqual(result.restart, { kind: 'goalKick', team: 1, pos: pitch.restartAnchors.goalKick[z < 0 ? 2 : 3] })
  }
  const path = [point(0, 52.5, 4), point(0.5, 52.72, 4), point(1, 52.9, 3)]
  assert.equal(decide(...frame(path)).restart.kind, 'goalKick')
  assert.equal(decide(...frame([point(0, 52.8, 4), point(1, 52.9, 3)])), null)
})

test('the first line crossed on a diagonal determines throw or corner', () => {
  const a = point(0, 52.4, -33.9)
  const defender = touch(1, 0.1, 'block')
  const result = decide(...frame([a, point(1, 52.72, -34.4)], defender))
  assert.deepEqual(result.restart, { kind: 'throw', team: 0, pos: { x: 52.5, z: -34 } })
  const corner = decide(...frame([a, point(1, 52.9, -34.22)], defender))
  assert.equal(corner.restart.kind, 'corner')
  assert.equal(corner.team, 0)
  assert.deepEqual(corner.restart.pos, pitch.restartAnchors.corner[2])
})

test('boundary and disciplinary corners preserve all four B01 anchors', () => {
  for (const pos of pitch.restartAnchors.corner) {
    const sign = Math.sign(pos.x)
    const team = sign === 1 ? 0 : 1
    const path = [point(0, sign * 52.4, pos.z), point(1, sign * 52.8, pos.z)]
    const [s, ctx] = frame(path, touch(1 - team, 0, 'block'))
    const restart = { kind: 'corner', team, pos }
    assert.deepEqual(decide(s, ctx).restart, restart)
    const delay = { type: 'restart', team, restart, t: 0, reason: 'keeper delay', cards: [] }
    assert.deepEqual(decide(s, ctx, null, delay), delay)
  }
})

test('throw uses the last eligible touch and crossing location, even after a return', () => {
  const path = [point(0, -2, 34), point(0.5, -1, 34.22), point(1, -1, 34)]
  const [s, ctx] = frame(path, touch(0, 0.1))
  s.lastTouch = touch(1, 0.4)
  ctx.touches.push(s.lastTouch)
  assert.deepEqual(decide(s, ctx).restart, { kind: 'throw', team: 1, pos: { x: -1.5, z: 34 } })
  assert.equal(decide(...frame([point(0, 0, 34), point(1, 0, 34.11)])), null)
})

test('a reception outside either touchline cannot reverse the throw-in', async () => {
  const make = await matchFactory(20260011)
  for (const sign of [1, -1]) {
    const { s, runner, marker, context, stepBall, adjudicate } = make()
    const [passer, receiver] = sign === 1 ? [runner, marker] : [marker, runner]
    place(receiver, 0, sign * 34.90).facing = xy(0, -sign)
    launch(s, xyz(0, radius, sign * 34.04), xyz(0, 0, sign * 16))
    s.lastTouch = { ...touch(passer.team, 0.9, 'pass'), tick: s.tick,
      playerId: passer.id, pos: xyz(0, radius, sign * 32) }
    const ctx = context()
    ctx.prevLastTouch = structuredClone(s.lastTouch)
    planTouches(s, ctx)
    stepBall(s, ctx)
    updatePossession(s, ctx)
    const reception = s.lastTouch
    assert.equal(reception.playerId, receiver.id)
    assert.ok(Math.abs(reception.pos.z - sign * 34.15) < 0.001)
    assert.equal(s.possession, receiver.team)
    const ruling = adjudicate(ctx)
    assert.ok(ruling.t < reception.t)
    assert.deepEqual(s.restart, { kind: 'throw', team: receiver.team, pos: xy(0, sign * 34) })
    assert.equal(s.lastTouch, reception)
  }
})

test('the last touch at or before tangency supersedes the previous pass', () => {
  const path = [point(0, 5, 34), point(1, 5, 34.22)]
  for (const t of [0.3, 0.5, 0.50001]) {
    const [s, ctx] = frame(path, touch(0, 0.8))
    ctx.prevLastTouch = { ...touch(0, 0.9, 'pass'), tick: s.tick - 1 }
    ctx.touches.unshift(touch(1, t, 'block'))
    const ruling = decide(s, ctx)
    assert.equal(ruling.t, 0.5)
    assert.equal(ruling.restart.team, t <= 0.5 ? 0 : 1)
  }
})

test('late touches cannot swap corners and goal kicks at either end', () => {
  for (const sign of [-1, 1]) {
    const attacker = sign === 1 ? 0 : 1
    const path = [point(0, sign * 52.5, 7), point(1, sign * 52.72, 7)]
    for (const team of [0, 1]) {
      const [s, ctx] = frame(path, touch(1 - team, 0.8))
      s.possession = 1 - team
      ctx.prevLastTouch = { ...touch(team, 0.9), tick: s.tick - 1 }
      const kind = team === attacker ? 'goalKick' : 'corner'
      assert.deepEqual(decide(s, ctx).restart, {
        kind, team: 1 - team, pos: pitch.restartAnchors[kind][sign === 1 ? 3 : 1]
      })
    }
  }
})

test('a late save preserves the scorer and the direct keeper throw restriction', () => {
  const [s, ctx] = frame(shot, touch(1, 0.8, 'save'))
  ctx.prevLastTouch = { ...touch(0, 0.9), tick: s.tick - 1 }
  const goal = decide(s, ctx)
  assert.equal(goal.type, 'goal')
  assert.equal(goal.playerId, ctx.prevLastTouch.playerId)
  ctx.prevLastTouch.kind = 'throw'
  assert.equal(decide(s, ctx).restart.kind, 'goalKick')
})

test('an explicit null snapshot clears attribution while an absent field uses eligible state', () => {
  const [s, ctx] = frame(shot, null)
  s.lastTouch = { ...touch(0, 0.9), tick: s.tick - 1 }
  assert.equal(decide(s, ctx).playerId, 'home-9')
  ctx.prevLastTouch = null
  assert.equal(decide(s, ctx).playerId, undefined)
  ctx.touches.push(touch(0, 0.2))
  assert.equal(decide(s, ctx).playerId, 'home-9')
})

test('with no previous touch, possession gained beyond the line cannot decide the restart', () => {
  const path = [point(0, 52.5, 6), point(1, 52.72, 6)]
  const [s, ctx] = frame(path, null)
  ctx.prevLastTouch = null
  const original = decide(s, ctx)
  s.lastTouch = touch(1, 0.8, 'dribble')
  ctx.touches.push(s.lastTouch)
  s.possession = 1
  assert.deepEqual(decide(s, ctx), original)
})

for (const scoring of [0, 1]) {
  test(`team ${scoring} gets the goal but no scorer credit for an opponent's own goal`, async () => {
    const make = await matchFactory(42)
    for (const own of [true, false]) {
      const { s, teams, tick } = make()
      const side = own ? 1 - scoring : scoring
      const player = teams[side].find(p => p.position === (own ? 'DF' : 'FW'))
      if (!player) throw new Error('Missing fixture player')
      const end = s.attack[scoring]
      launch(s, xyz(end * 52.4, 1), xyz(end * 24))
      const last = { kind: own ? 'pass' : 'shot', team: player.team, playerId: player.id,
        tick: 0, t: 0.7, pos: { ...s.ball.pos }, deliberate: true, save: false }
      s.lastTouch = structuredClone(last)
      tick()
      assert.deepEqual(s.lastTouch, last)
      assert.deepEqual(s.score, scoring === 0 ? [1, 0] : [0, 1])
      assert.deepEqual(s.restart, { kind: 'kickoff', team: 1 - scoring, pos: xy() })
      const goals = s.events.filter(e => e.type === 'goal')
      assert.equal(goals.length, 1)
      assert.equal(goals[0].team, scoring)
      if (own) assert.equal(Object.hasOwn(goals[0], 'playerId'), false)
      else assert.equal(goals[0].playerId, player.id)
    }
  })

  test(`team ${scoring} scorer credit uses only touches through whole-ball tangency`, async () => {
    const make = await matchFactory(42)
    for (const t of [0.25, 0.5, 0.75]) {
      const { s, context, adjudicate } = make()
      const end = s.attack[scoring]
      launch(s, xyz(end * 52.5, 1))
      const prevLastTouch = { ...touch(scoring, 0.9), playerId: s.selected[scoring],
        tick: s.tick, pos: { ...s.ball.pos } }
      const ctx = context()
      const deflection = { ...touch(1 - scoring, t, 'deflection'), playerId: s.selected[1 - scoring], deliberate: false,
        tick: s.tick, pos: xyz(end * (52.5 + 0.22 * t), 1) }
      s.lastTouch = structuredClone(deflection)
      s.ball.pos = xyz(end * 52.72, 1)
      const result = adjudicate({ ...ctx, prevLastTouch, touches: [deflection] })
      if (!result || result.shootout) throw new Error('Expected a match ruling')
      assert.equal(result.type, 'goal')
      assert.equal(result.team, scoring)
      assert.equal(result.t, 0.5)
      if (t <= 0.5) assert.equal(Object.hasOwn(result, 'playerId'), false)
      else assert.equal(result.playerId, prevLastTouch.playerId)
      assert.deepEqual(s.lastTouch, deflection)
    }
  })
}

test('switched ends determine scoring team, including own goals from a previous tick', () => {
  const [s, ctx] = frame([point(0, -52.5), point(1, -52.72)], null)
  s.lastTouch = { ...touch(1, 0.8, 'deflection'), tick: 60 }
  s.attack = [-1, 1]
  assert.equal(decide(s, ctx).team, 0)
  assert.equal(decide(s, ctx).restart.team, 1)
  s.attack = [1, -1]
  assert.equal(decide(s, ctx).team, 1)
  assert.equal(decide(s, ctx).restart.team, 0)
})

test('an offence at exact tangency is in play despite fractional rounding', () => {
  const path = [point(0, 52.49), point(1, 52.79)]
  const atLine = { ...offside, t: 0.4 }
  assert.deepEqual(decide(...frame(path), atLine), atLine)
})

function restarted(kind, team = 0, path = shot) {
  const first = touch(team, 0.1, 'kick')
  const [s, ctx] = frame(path, first)
  s.lastRestart = {
    kind, team, takerId: first.playerId, t: first.t, tick: first.tick,
    pos: { x: 41.5, z: 0 }, otherTouched: false
  }
  return [s, ctx]
}

test('direct restart restrictions use the originating restart, even for generic kick touches', () => {
  for (const kind of ['indirect', 'throw', 'drop']) {
    assert.equal(decide(...restarted(kind)).restart.kind, 'goalKick')
  }
  for (const kind of ['kickoff', 'direct', 'corner', 'goalKick']) {
    assert.equal(decide(...restarted(kind)).type, 'goal')
  }
  for (const kind of ['kickoff', 'direct', 'corner', 'goalKick', 'indirect', 'throw', 'drop']) {
    assert.equal(decide(...restarted(kind, 1)).restart.kind, 'corner')
  }
  assert.equal(decide(...frame(shot, touch(0, 0, 'keeperThrow'))).restart.kind, 'goalKick')
})

test('a throw from open play can score an own goal, a direct throw-in cannot', () => {
  const [s, ctx] = restarted('throw', 1)
  s.lastTouch.kind = 'throw'
  assert.equal(decide(s, ctx).restart.kind, 'corner')
  s.lastRestart.otherTouched = true
  assert.equal(decide(s, ctx).type, 'goal')
  const [keeper, flight] = frame(shot, touch(0, 0, 'throw'))
  assert.equal(decide(keeper, flight).restart.kind, 'goalKick')
  flight.touches.push(touch(1, 0.3, 'save'))
  assert.equal(decide(keeper, flight).type, 'goal')
})

test('restart delays change the award without adjudicating an inactive ball path', () => {
  for (const kind of ['throw', 'goalKick']) {
    const [s, ctx] = frame()
    s.phase = 'restart'
    s.restart = { kind, team: 0, pos: { x: 0, z: 34 } }
    const delay = {
      type: 'restart', team: 1, t: 1, reason: 'restart delay', cards: foul.cards,
      restart: { kind: kind === 'throw' ? 'throw' : 'corner', team: 1, pos: { x: 0, z: 34 } }
    }
    assert.equal(decide(s, ctx), null)
    assert.deepEqual(decide(s, ctx, null, delay), delay)
    assert.equal(s.restart.team, 0)
  }
})

test('pass on a standalone delayed sanction during a stoppage, ignoring a dead crossing', () => {
  const [s, ctx] = frame()
  const card = { type: 'card', team: 1, t: 0, cards: foul.cards, reason: 'delayed sanction' }
  for (const phase of ['stoppage', 'goal', 'restart', 'kickoff']) {
    s.phase = phase
    assert.equal(decide(s, ctx, null, card), card)
    assert.equal(decide(s, ctx, null, foul), foul)
    assert.equal(decide(s, ctx), null)
  }
  s.phase = 'extra' // B12 interval before period three
  assert.equal(decide(s, ctx), null)
})

test('same-tick second touch awards indirect before the goal, ignoring the original contact', () => {
  const [s, ctx] = restarted('direct')
  const repeat = { ...touch(0, 0.2), pos: { x: 45, y: 1, z: -5 } }
  ctx.touches.push(repeat, touch(1, 0.3))
  const result = decide(s, ctx)
  assert.equal(result.reason, 'secondTouch')
  assert.equal(result.t, 0.2)
  assert.deepEqual(result.restart, { kind: 'indirect', team: 1, pos: { x: 45, z: -5 } })
  assert.equal(s.lastRestart.otherTouched, false)
})

test('contact ID distinguishes two touches at a single time, with goal area placement', () => {
  const [s, ctx] = restarted('goalKick', 1)
  s.lastRestart.touchId = 'a'
  ctx.touches[0].id = 'a'
  ctx.touches.push({ ...ctx.touches[0], id: 'b' })
  assert.deepEqual(decide(s, ctx).restart, { kind: 'indirect', team: 0, pos: { x: 47, z: 0 } })
})

test('another player ends the restriction, before a second kick or deflected goal', () => {
  const [s, ctx] = restarted('indirect')
  const metadata = structuredClone(s.lastRestart)
  ctx.touches.push(touch(1, 0.2, 'save'), touch(0, 0.3))
  assert.equal(decide(s, ctx).type, 'goal')
  assert.deepEqual(s.lastRestart, { ...metadata, otherTouched: true })
  s.tick++
  ctx.touches = [{ ...touch(0, 0.2), tick: s.tick }]
  assert.equal(decide(s, ctx).type, 'goal')
})

test('post-crossing touches do not release an indirect kick restriction', () => {
  const [s, ctx] = restarted('indirect')
  ctx.touches.push(touch(1, 0.6, 'save'))
  assert.equal(decide(s, ctx).restart.kind, 'goalKick')
  assert.equal(s.lastRestart.otherTouched, false)
})

test('later tick second touch is illegal except for a dropped ball', () => {
  for (const kind of ['throw', 'drop']) {
    const [s, ctx] = restarted(kind)
    s.lastRestart.tick--
    const result = decide(s, ctx)
    assert.equal(result.restart.kind, kind === 'throw' ? 'indirect' : 'goalKick')
  }
})

for (const graze of [null, 'CBA-yul', 'CBA-ban']) {
  test(`drop for Ban, Yul shoots, later contact by ${graze ?? 'nobody'}`, async () => {
    const { s, tick, context, stepBall, adjudicate } = (await matchFactory(42))()
    s.tick = 250
    s.phase = 'restart'
    s.restart = { kind: 'drop', team: 0, pos: xy(32), takerId: 'CBA-ban' }
    while (s.restart && s.tick < 280) tick()
    assert.equal(s.lastRestart?.tick, 278)
    assert.equal(s.lastRestart?.takerId, 'CBA-ban')
    assert.equal(s.lastTouch, null)

    // Controlled boot contacts, with the entire flight integrated by B02.
    while (s.tick < 328 && !s.restart) {
      const ctx = context()
      const playerId = s.tick === 279 ? 'CBA-yul' : s.tick === 304 ? graze : null
      const strike = s.tick === 279
      /** @type {import('../contracts/index.mjs').Contact[]} */
      const contacts = playerId ? [{
        id: 'boot-' + s.tick, playerId, team: 0, kind: strike ? 'shot' : 'deflection',
        t: 0, pos: { ...s.ball.pos }, radius: 0.1, vel: xyz(), deliberate: strike,
        impulse: strike ? xyz(29.5 * pitch.ballMass) : xyz(0, 0, 0.01), spin: xyz()
      }] : []
      const frame = { ...ctx, tick: s.tick, contacts }
      stepBall(s, frame)
      adjudicate(frame)
    }
    const twoPlayers = graze === 'CBA-ban'
    assert.equal(s.tick, 328)
    assert.equal(s.lastTouch?.playerId, graze ?? 'CBA-yul')
    assert.equal(s.lastTouch?.tick, graze ? 304 : 279)
    assert.equal(s.lastRestart?.takerId, 'CBA-ban')
    assert.equal(s.lastRestart?.otherTouched, twoPlayers)
    assert.equal(s.restart?.kind, twoPlayers ? 'kickoff' : 'goalKick')
    assert.equal(s.restart?.team, 1)
    assert.deepEqual(s.score, [twoPlayers ? 1 : 0, 0])
    assert.equal(s.events.filter(e => e.type === 'goal').length, twoPlayers ? 1 : 0)
  })
}

for (const end of [-1, 1]) {
  test(`drop at end ${end} counts distinct players from ground contact through the crossing`, async () => {
    const make = await matchFactory(42)
    const attacking = end === 1 ? 0 : 1
    for (const team of [0, 1]) for (const t of [0.4, 0.5, 0.6]) {
      const { s, context, adjudicate } = make()
      launch(s, xyz(end * 52.5, 1))
      const ctx = context()
      const first = { ...touch(team, 0.1, 'control'), tick: s.tick, playerId: s.selected[team] }
      const next = { ...touch(1 - team, t, 'block'), tick: s.tick, playerId: s.selected[1 - team] }
      // Include a nominee touching exactly as the drop becomes live.
      s.lastRestart = { kind: 'drop', team: 0, takerId: s.selected[0], tick: s.tick,
        t: first.t, pos: xy(), otherTouched: false }
      s.lastTouch = next
      s.ball.pos = xyz(end * 52.72, 1)
      const result = adjudicate({ ...ctx, touches: [first, { ...first, t: 0.2 }, next] })
      assert.equal(s.lastRestart.otherTouched, t <= 0.5)
      if (t <= 0.5) {
        assert.equal(result?.type, 'goal')
        assert.equal(result?.team, attacking)
      } else {
        assert.equal(s.restart?.kind, team === attacking ? 'goalKick' : 'corner')
        assert.equal(s.restart?.team, 1 - team)
        assert.deepEqual(s.score, [0, 0])
      }
    }
  })
}

function shootout(path = shot) {
  const [s, ctx] = restarted('penalty', 1, path)
  s.phase = 'shootout'
  s.shootout = { team: 1, score: [1, 0], attempt: 2, takerId: 'away-1', kicks: [] }
  s.ball.vel = { x: 4, y: 0, z: 0 }
  return [s, ctx]
}

test('shootout crossing awards the attempt to the kicker with no score or kickoff mutation', () => {
  const [s, ctx] = shootout()
  const before = structuredClone(s)
  assert.deepEqual(decide(s, ctx), { type: 'goal', team: 1, shootout: true, attempt: 2, reason: 'goal' })
  assert.deepEqual(s, before)
})

test('shootout out, settled and caught are misses, including a save overlapping the line', () => {
  const miss = { type: 'miss', team: 1, shootout: true, attempt: 2 }
  assert.deepEqual(decide(...shootout([point(0, 52.5, 5), point(1, 52.8, 5)])), { ...miss, reason: 'out' })
  const [s, ctx] = shootout([point(0, 52.5), point(1, 52.59)])
  s.ball.heldBy = 'home-1'
  assert.deepEqual(decide(s, ctx), { ...miss, reason: 'caught' })
  s.ball.heldBy = null
  s.ball.vel.x = 0
  assert.equal(decide(s, ctx), null) // airborne
  s.ball.pos.y = 0.11
  assert.deepEqual(decide(s, ctx), { ...miss, reason: 'settled' })
  s.restart = { kind: 'penalty', team: 1, pos: { x: 41.5, z: 0 } }
  assert.equal(decide(s, ctx), null)
})

test('shootout keeps rebounds live but prohibits another play by the kicker after a save', () => {
  const [s, ctx] = shootout([point(0, 52.5), point(1, 51.9)])
  ctx.touches.push(touch(0, 0.2, 'save'))
  assert.equal(decide(s, ctx), null)
  assert.equal(s.lastRestart.otherTouched, true)
  s.tick++
  ctx.path = shot
  ctx.touches = []
  assert.equal(decide(s, ctx).type, 'goal')
  ctx.touches = [{ ...touch(1, 0.2), tick: s.tick }]
  assert.deepEqual(decide(s, ctx), { type: 'miss', team: 1, shootout: true, attempt: 2, reason: 'secondTouch' })
})

test('shootout penalty retake passes through without consuming the attempt', () => {
  const [s, ctx] = shootout()
  const retake = { type: 'restart', team: 1, t: 0.1, reason: 'encroachment',
    restart: { kind: 'penalty', team: 1, takerId: 'away-1', pos: { x: 41.5, z: 0 } } }
  assert.deepEqual(decide(s, ctx, null, retake), retake)
  assert.equal(s.shootout.attempt, 2)
})

test('a pending penalty retake keeps the current taker over the previous opposing penalty', () => {
  const [s, ctx] = shootout()
  const retake = { type: 'restart', team: 1, t: 0, reason: 'encroachment', attempt: 2,
    restart: { kind: 'penalty', team: 1, takerId: 'away-1', pos: { x: 41.5, z: 0 } } }
  s.restart = structuredClone(retake.restart)
  s.lastRestart = { ...s.lastRestart, tick: 60, team: 0, takerId: 'home-9' }
  const before = structuredClone(s)
  assert.equal(decide(s, ctx), null)
  assert.deepEqual(decide(s, ctx, null, retake), retake)
  assert.deepEqual(s, before)
  s.phase = 'restart'
  s.shootout = null
  delete retake.attempt
  assert.deepEqual(decide(s, ctx, null, retake), retake)
})

test('shootout always uses +X, even if the kicking team normally attacks the other end', () => {
  const [s, ctx] = shootout([point(0, -52.5), point(1, -52.72)])
  assert.equal(decide(s, ctx).type, 'miss')
  ctx.path = shot
  assert.equal(decide(s, ctx).type, 'goal')
})

function extendedPenalty(path) {
  const [s, ctx] = restarted('penalty', 0, path)
  s.penaltyExtended = true
  s.players = [{ id: 'away-1', team: 1, position: 'GK' }]
  s.ball.vel = { x: 2, y: 0, z: 0 }
  return [s, ctx]
}

function trackedPenalty(path = [point(0, 51), point(1, 51.3)]) {
  const [s, ctx] = extendedPenalty(path)
  s.penaltyExtended = false
  ctx.pendingPenalty = { tick: s.lastRestart.tick }
  return [s, ctx]
}

// Route both seats through C12, C08 and B02 so the referee sees the real
// save after the penalty restart (and its keeperId) has been cleared.
function takePenalty({ s, tick }, team, dive) {
  for (let i = 1; i <= 16; i++) {
    const inputs = []
    if (i === 11) inputs[1 - team] = { action: 'rush', edge: 'press', aim: xy(0, dive) }
    if (i === 16) inputs[team] = { action: 'shot', edge: 'release', held: 0.5, aim: xy(0.6 * s.attack[team], 0.45) }
    tick(...inputs)
  }
  assert.equal(s.restart, null)
  assert.equal(s.lastTouch.kind, 'shot')
}

async function penaltyFlight(team, { standIn = true, extended = true } = {}) {
  const match = (await matchFactory(42))()
  const { s, tick } = match
  const defending = 1 - team
  if (standIn) {
    const starter = effectiveKeeper(s, defending)
    starter.red = true
    s.personnel[defending].dismissed.push(starter.id)
    s.personnel[defending].used = s.competition.subs
  }
  s.clock = extended ? 2699 : 0
  s.lifecycle.started = true
  s.phase = 'restart'
  s.restart = { kind: 'penalty', team, pos: xy(41.5 * s.attack[team]) }
  takePenalty(match, team, 1)
  while (s.tick < 40) tick()
  const keeper = effectiveKeeper(s, defending)
  assert.equal(keeper.position, standIn ? 'DF' : 'GK')
  assert.equal(s.penaltyExtended, extended)
  return match
}

async function movingParry(team, options) {
  const match = await penaltyFlight(team, options)
  const { s, tick } = match
  const defending = 1 - team
  tick()
  assert.equal(s.lastTouch.playerId, effectiveKeeper(s, defending).id)
  assert.equal(s.lastTouch.kind, 'parry')
  assert.equal(s.lastTouch.tick, 41)
  assert.equal(s.ball.heldBy, null)
  assert.ok(s.ball.vel.x * s.attack[team] < 0)
  assert.equal(s.phase, 'live')
  assert.equal(s.penaltyExtended, options?.extended ?? true)
  assert.deepEqual(s.lifecycle.pendingPenalty, { tick: s.lastRestart.tick })
  assert.equal(s.lastRestart.otherTouched, true)
  assert.equal(s.stats[defending].saves, 1)
  return match
}

for (const team of [0, 1]) {
  test(`team ${team} extended penalty stays live after a stand-in parry until outfield play`, async () => {
    const { s, tick } = await movingParry(team)
    while (s.phase === 'live' && s.tick < 400) tick()
    assert.equal(s.phase, 'halftime')
    assert.equal(s.lastTouch.tick, s.tick)
    assert.equal(s.lastTouch.kind, 'dribble')
    assert.notEqual(s.lastTouch.playerId, effectiveKeeper(s, 1 - team).id)
    assert.equal(s.lifecycle.pendingPenalty, null)
    assert.deepEqual(s.score, [0, 0])
    assert.equal(s.events.filter(e => e.type === 'half').length, 1)
  })

  test(`team ${team} ordinary penalty remains pending on either keeper's moving parry`, async () => {
    await movingParry(team, { extended: false, standIn: false })
    await movingParry(team, { extended: false })
  })

  test(`team ${team} extended penalty ends on a stand-in catch or a later crossing after a deflection`, async () => {
    for (const kind of ['catch', 'parry']) {
      const { s, context, stepBall, adjudicate } = await penaltyFlight(team)
      const keeper = effectiveKeeper(s, 1 - team)
      // Isolate the final glove contact. A glancing impact can still take
      // the ball over the line several physics ticks after the save.
      const ctx = context()
      ctx.contacts.push({ id: 'glove', playerId: keeper.id, team: keeper.team, kind, t: 0,
        pos: xyz(51.92 * s.attack[team], 0.82, 1.98), vel: xyz(), radius: 0.1 })
      stepBall(s, ctx)
      assert.equal(s.lastTouch.kind, kind)
      let decision = adjudicate(ctx)
      if (kind === 'catch') {
        assert.equal(decision.reason, 'caught')
        assert.equal(decision.t, s.lastTouch.t)
        assert.equal(s.phase, 'halftime')
        assert.deepEqual(s.score, [0, 0])
      } else {
        assert.equal(decision, null)
        while (!decision && s.tick < 50) {
          const next = context()
          stepBall(s, next)
          decision = adjudicate(next)
        }
        assert.equal(decision.type, 'goal')
        assert.equal(s.score[team], 1)
        assert.equal(s.restart, null)
      }
      assert.equal(decision.penaltyComplete, true)
      assert.equal(s.lifecycle.pendingPenalty, null)
    }
  })

  test(`team ${team} can retake and score once after the stand-in parries in extended time`, async () => {
    const match = await movingParry(team)
    const { s, tick, context, stepBall, adjudicate } = match
    const original = s.lastRestart
    const ctx = context()
    stepBall(s, ctx)
    ctx.evidence.push({ type: 'penaltyRetake', reason: 'encroachment', t: 0 })
    const retake = adjudicate(ctx)
    assert.equal(retake.penaltyComplete, undefined)
    assert.deepEqual(s.restart, { kind: 'penalty', team, takerId: original.takerId, pos: original.pos })
    assert.equal(s.penaltyExtended, true)
    while (s.phase === 'stoppage' && s.tick < 80) tick()
    takePenalty(match, team, -1)
    while (s.phase === 'live' && s.tick < 150) tick()
    assert.equal(s.phase, 'goal')
    assert.equal(s.restart, null)
    assert.equal(s.lifecycle.pendingPenalty, null)
    assert.deepEqual(s.score, team === 0 ? [1, 0] : [0, 1])
    assert.equal(s.events.filter(e => e.type === 'goal').length, 1)
  })
}

test('a pending penalty survives moving saves and frame rebounds across ticks', () => {
  const [s, ctx] = trackedPenalty([point(0, 52.3), point(0.5, 52.4), point(1, 52.2)])
  assert.equal(decide(s, ctx), null)
  s.tick++
  ctx.touches = [{ ...touch(1, 0.3, 'save'), tick: s.tick }]
  assert.equal(decide(s, ctx), null)
  assert.equal(s.lastRestart.otherTouched, true)
  s.tick++
  ctx.penaltyExtended = true
  ctx.touches = []
  assert.equal(decide(s, ctx), null)
  ctx.path = shot
  const goal = decide(s, ctx)
  assert.equal(goal.type, 'goal')
  assert.equal(goal.penaltyComplete, true)
  assert.deepEqual(s.score, [0, 0])
})

test('after a save a legal follow-up can score only before the extension', () => {
  for (const playerId of ['home-9', 'home-8', 'away-4']) {
    for (const extended of [false, true]) {
      const [s, ctx] = trackedPenalty(shot)
      ctx.penaltyExtended = extended
      ctx.touches.push(touch(1, 0.2, 'save'), { ...touch(playerId === 'away-4' ? 1 : 0, 0.3), playerId })
      const result = decide(s, ctx)
      assert.equal(result.penaltyComplete, true)
      assert.equal(result.type, extended ? 'play' : 'goal')
      assert.equal(result.t, extended ? 0.3 : 0.5)
    }
  }
})

test('the first legal crossing beats later contact on the projected expiry tick', () => {
  const [s, ctx] = trackedPenalty(shot)
  ctx.penaltyExtended = true
  ctx.touches.push({ ...touch(1, 0.7), playerId: 'away-2' })
  const result = decide(s, ctx, null, { ...foul, t: 0.8 })
  assert.equal(result.type, 'goal')
  assert.equal(result.penaltyComplete, true)
  assert.equal(result.cards, undefined)
  assert.equal(s.lastRestart.otherTouched, false)
})

test('retake, illegal second touch and outfield play are ordered against each other', () => {
  const [s, ctx] = trackedPenalty(shot)
  ctx.penaltyExtended = true
  ctx.touches.push(touch(0, 0.3))
  assert.equal(decide(s, ctx, null, foul), foul)
  const result = decide(s, ctx, null, { ...foul, t: 0.4 })
  assert.equal(result.restart.kind, 'indirect')
  assert.equal(result.penaltyComplete, true)
  assert.equal(result.cards, undefined)
  ctx.touches[1].playerId = 'home-8'
  const played = decide(s, ctx, null, { ...foul, t: 0.4 })
  assert.equal(played.reason, 'penaltyPlayed')
  assert.equal(played.penaltyComplete, true)
  assert.equal(played.cards, undefined)
})

test('a defensive foul stopping an extended kick orders a retake with the same sanctions', () => {
  const [s, ctx] = trackedPenalty()
  const stop = { ...foul, restart: { kind: 'direct', team: 0, pos: { x: 34, z: 2 } } }
  assert.deepEqual(decide(s, ctx, null, stop), { ...stop, penaltyComplete: true })
  ctx.penaltyExtended = true
  assert.deepEqual(decide(s, ctx, null, stop), {
    ...stop, restart: { kind: 'penalty', team: 0, pos: { x: 41.5, z: 0 }, takerId: 'home-9' }
  })
  const attackingFoul = { ...stop, team: 1, restart: { ...stop.restart, team: 1 } }
  assert.deepEqual(decide(s, ctx, null, attackingFoul), { ...attackingFoul, penaltyComplete: true })
})

test('only an extended catch cuts off later goal and foul evidence at contact time', () => {
  const [s, ctx] = trackedPenalty(shot)
  s.lastTouch = touch(1, 0.3, 'save')
  s.ball.heldBy = s.lastTouch.playerId
  ctx.touches.push(s.lastTouch)
  assert.equal(decide(s, ctx).type, 'goal')
  ctx.penaltyExtended = true
  assert.deepEqual(decide(s, ctx, null, { ...foul, t: 0.4 }), {
    type: 'play', team: 0, reason: 'caught', t: 0.3, penaltyComplete: true
  })
})

test('a tracked catch or rest completes once without reviving stale penalty metadata', () => {
  const [s, ctx] = trackedPenalty()
  s.ball.heldBy = 'away-1'
  assert.deepEqual(decide(s, ctx), { type: 'play', team: 0, reason: 'caught', penaltyComplete: true })
  s.ball.heldBy = null
  s.ball.vel.x = 0
  assert.equal(decide(s, ctx), null) // airborne apex
  s.ball.pos.y = radius
  s.lifecycle = { pendingPenalty: ctx.pendingPenalty }
  delete ctx.pendingPenalty
  assert.deepEqual(decide(s, ctx), { type: 'play', team: 0, reason: 'settled', penaltyComplete: true })
  ctx.pendingPenalty = null
  assert.equal(decide(s, ctx), null)
  ctx.pendingPenalty = { tick: s.tick - 1 }
  assert.equal(decide(s, ctx), null)
  ctx.pendingPenalty.tick = s.tick
  s.lastRestart.kind = 'direct'
  assert.equal(decide(s, ctx), null)
})

test('ordinary play resolves tracking without replacing advantage, cards or a later foul', () => {
  const [s, ctx] = trackedPenalty()
  ctx.touches.push({ ...touch(1, 0.3), playerId: 'away-2' })
  assert.deepEqual(decide(s, ctx), {
    type: 'play', team: 0, reason: 'penaltyPlayed', t: 0.3, penaltyComplete: true
  })
  for (const type of ['advantage', 'card']) {
    const ongoing = { type, team: 0, t: 0.4, reason: 'reckless', cards: foul.cards }
    assert.deepEqual(decide(s, ctx, null, ongoing), { ...ongoing, penaltyComplete: true })
  }
  const later = { ...offside, t: 0.4 }
  assert.deepEqual(decide(s, ctx, later), { ...later, penaltyComplete: true })
})

test('period extension signals completion on goal or out, but keeps retakes open', () => {
  const goal = decide(...extendedPenalty(shot))
  assert.equal(goal.type, 'goal')
  assert.equal(goal.penaltyComplete, true)
  const out = decide(...extendedPenalty([point(0, 52.5, 6), point(1, 52.8, 6)]))
  assert.equal(out.type, 'restart')
  assert.equal(out.penaltyComplete, true)
  assert.deepEqual(decide(...extendedPenalty(shot), null, foul), foul)
})

test('period extension permits a moving keeper rebound and ends on catch or rest', () => {
  const [s, ctx] = extendedPenalty([point(0, 52.5), point(1, 52.59)])
  ctx.touches.push(touch(1, 0.3, 'save'))
  assert.equal(decide(s, ctx), null)
  s.ball.heldBy = 'away-1'
  assert.deepEqual(decide(s, ctx), { type: 'play', team: 0, reason: 'caught', penaltyComplete: true })
  s.ball.heldBy = null
  s.ball.pos.y = 0.11
  s.ball.vel.x = 0
  assert.deepEqual(decide(s, ctx), { type: 'play', team: 0, reason: 'settled', penaltyComplete: true })
})

test('outfield play after a keeper save ends an extended penalty before a later goal', () => {
  const [s, ctx] = extendedPenalty(shot)
  ctx.touches.push(touch(1, 0.2, 'save'), { ...touch(0, 0.3), playerId: 'home-8' })
  const result = decide(s, ctx)
  assert.equal(result.type, 'play')
  assert.equal(result.penaltyComplete, true)
  assert.equal(result.t, 0.3)
})

test('secure penalty catch is ordered against a crossing, normal play continues while held', () => {
  for (const [s, ctx] of [shootout(), extendedPenalty(shot), frame()]) {
    const keeper = touch(s.phase === 'shootout' ? 0 : 1, 0.3, 'save')
    s.lastTouch = keeper
    ctx.touches.push(keeper)
    s.ball.heldBy = keeper.playerId
    const result = decide(s, ctx)
    assert.equal(result.reason, s.phase === 'shootout' || s.penaltyExtended ? 'caught' : 'goal')
    keeper.t = 0.7
    assert.equal(decide(s, ctx).type, 'goal')
  }
})

test('shootout never inherits the period extension signal', () => {
  const [s, ctx] = shootout()
  s.penaltyExtended = true
  ctx.touches.push(touch(0, 0.2, 'save'))
  const result = decide(s, ctx)
  assert.equal(result.type, 'goal')
  assert.equal(result.penaltyComplete, undefined)
})

// Use real controls so C05 supplies the challenge and B02 confirms the shot.
// From the attacking team's own half the ball stays live through the whistle.
async function closingSlide(period, remaining, booked = false) {
  const make = await matchFactory(20260011)
  const { s, runner, marker, tick } = make()
  const sign = period === 1 ? 1 : -1
  s.attack = [sign, -sign]
  s.period = period
  s.added = 7
  s.clock = 2700 + s.added - remaining * dt * 2700 / s.settings.halfSeconds
  if (booked) {
    marker.yellow = 1
    s.personnel[1].cautions.push({ playerId: marker.id, tick: 0, shootout: false })
  }
  place(runner, -24 * sign, 0).facing = xy(sign)
  place(marker, -25 * sign, 0).facing = xy(sign)
  launch(s, xyz(-23.4 * sign, radius))
  tick({ action: 'power', held: 0.7, edge: 'release', aim: xy(sign) },
    { action: 'slide', edge: 'press', aim: xy(sign) })
  return { s, marker, tick }
}

for (const period of [1, 2]) {
  for (const remaining of [1, 180]) {
    test(`reckless slide and shot in period ${period}, ticks to whistle = ${remaining}`, async () => {
      const { s, marker, tick } = await closingSlide(period, remaining)
      if (remaining > 1) {
        assert.equal(s.advantage.delayed.playerId, marker.id)
        assert.equal(s.advantage.shot, true)
        for (let i = 1; i < remaining - 1; i++) tick()
        assert.equal(s.phase, 'live')
        assert.equal(s.advantage, null)
        assert.equal(s.discipline.cards[0].playerId, marker.id)
        assert.equal(marker.yellow, 0)
        tick()
      }
      assert.equal(s.phase, period === 1 ? 'halftime' : 'fulltime')
      assert.equal(s.restart, null)
      assert.equal(s.advantage, null)
      assert.deepEqual(s.discipline.cards, [])
      assert.deepEqual(s.events.slice(-2).map(e => e.type), ['card', period === 1 ? 'half' : 'fulltime'])
      assert.equal(s.events.at(-2).tick, remaining)
      assert.equal(marker.yellow, 1)
      assert.equal(s.stats[1].yellowCards, 1)
      assert.equal(s.stats[1].fouls, 1)
    })
  }
}

test('a booked defender sliding on the final tick is dismissed once before full time', async () => {
  const { step } = await import('../integration/simulation.mjs')
  const { s, marker } = await closingSlide(2, 1, true)
  assert.equal(s.phase, 'fulltime')
  assert.equal(marker.red, true)
  assert.deepEqual(s.personnel[1].dismissed, [marker.id])
  assert.deepEqual(s.events.filter(e => e.type === 'card').map(e => e.color), ['yellow', 'red'])
  assert.equal(s.stats[1].yellowCards, 2)
  assert.equal(s.stats[1].redCards, 1)
  const ended = structuredClone(s)
  step(s)
  assert.deepEqual(s, ended)
})

test('a final-tick crossing after advantage keeps one goal and one booking through the hold', async () => {
  const { s, marker, tick } = await closingSlide(1, 2)
  assert.equal(s.advantage.delayed.playerId, marker.id)
  launch(s, xyz(52.4, 1), xyz(24))
  tick()
  assert.equal(s.phase, 'goal')
  for (let i = 0; i < 180; i++) tick()
  assert.equal(s.phase, 'halftime')
  assert.deepEqual(s.score, [1, 0])
  assert.equal(s.events.filter(e => e.type === 'goal').length, 1)
  assert.equal(s.events.filter(e => e.type === 'card').length, 1)
  assert.equal(s.stats[1].yellowCards, 1)
})

test('a confirmed shot has already realised advantage before a later opposing goal', async () => {
  const { s, marker, tick } = await closingSlide(1, 180)
  assert.equal(s.advantage.shot, true)
  launch(s, xyz(-52.4, 1), xyz(-24))
  tick()
  assert.deepEqual(s.score, [0, 1])
  assert.equal(s.stats[1].goals, 1)
  assert.equal(marker.yellow, 1)
  assert.equal(s.events.filter(e => e.type === 'goal').length, 1)
  assert.equal(s.events.filter(e => e.type === 'whistle').length, 0)
})
