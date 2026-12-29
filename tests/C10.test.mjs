import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateFouls } from '../discipline/index.mjs'

const point = (x, z = 0) => ({ x, z })
const ball = (x, z = 0) => ({ x, y: 0.11, z })
const player = (id, team, position, x) => ({
  id, team, position, pos: point(x), vel: point(0), facing: point(team ? -1 : 1),
  yellow: 0, red: false
})

// Only the v1 fields consumed by discipline. Omit the full roster and networking.
function match(changes = {}) {
  return {
    phase: 'live', tick: 0, period: 1, attack: [1, -1], score: [0, 0],
    clock: 0, settings: { halfSeconds: 360 }, possession: null, advantage: null,
    restart: null, lastTouch: null, ball: { pos: ball(0), vel: ball(0), heldBy: null },
    players: [player('A', 0, 'FW', 0), player('B', 1, 'DF', 0),
      player('K', 1, 'GK', 49), player('H', 0, 'GK', -49)], ...changes
  }
}

function tick(s, evidence = [], touches = []) {
  s.tick++
  const prevBall = { ...s.ball.pos }
  for (const t of [...touches].sort((a, b) => a.t - b.t)) {
    t.tick = s.tick
    s.lastTouch = t
    s.ball.pos = t.pos
    s.ball.heldBy = t.kind === 'catch' ? t.playerId : null
  }
  return evaluateFouls(s, { dt: 1 / 60, prevBall, evidence, touches, contacts: [],
    emit: () => assert.fail('referee emits events'), rng: () => assert.fail('unexpected RNG') })
}

function challenge(fields = {}) {
  return { type: 'challenge', playerId: 'B', team: 1, victimId: 'A', pos: point(0),
    ballFirst: false, speed: 3, force: 0.35, reckless: false, dangerous: false, t: 0.4, ...fields }
}

const touch = (playerId, kind, t = 0, pos = ball(44)) => ({
  playerId, kind, t, pos, team: playerId === 'A' || playerId === 'H' ? 0 : 1,
  deliberate: true, save: ['catch', 'parry', 'tip', 'punch'].includes(kind)
})
const colors = d => d.cards.map(c => c.color)

test('clean play, incidental contact, careless direct kick and dangerous follow-through', () => {
  const s = match()
  assert.equal(tick(s, [challenge({ ballFirst: true }), challenge({ force: 0.04 })]), null)
  const d = tick(s, [challenge()])
  assert.equal(d.t, 0.4)
  assert.deepEqual(d.restart, { kind: 'direct', team: 0, pos: point(0) })
  assert.deepEqual(d.cards, [])
  for (const fields of [{ dangerous: true }, { force: 0.95 }, { dangerousFollowThrough: true }]) {
    const red = tick(s, [challenge({ ballFirst: true, ...fields })])
    assert.deepEqual(red.cards, [{ playerId: 'B', color: 'red', reason: 'serious foul play' }])
  }
})

test('direction, speed, opportunity and late contact affect severity', () => {
  const s = match()
  const e = challenge({ ballFirst: true, speed: 6, force: 0.55 })
  assert.equal(tick(s, [e]), null)
  for (const fields of [{ fromBehind: true }, { canPlayBall: false }, { late: true }, { highContact: true }]) {
    assert.deepEqual(colors(tick(s, [{ ...e, ...fields }])), ['yellow'])
  }
  assert.deepEqual(colors(tick(s, [{ ...e, speed: 2, late: true }])), [])
})

test('first offence wins, with a more serious offence breaking a tie', () => {
  const s = match()
  const early = challenge({ t: 0.12 })
  const late = challenge({ t: 0.8, dangerous: true })
  assert.equal(tick(s, [late, early]).t, early.t)
  assert.deepEqual(colors(tick(s, [early, { ...late, t: early.t }])), ['red'])
  assert.deepEqual(s.score, [0, 0])
})

test('second caution returns both cards without editing the roster', () => {
  const s = match({ possession: 0 })
  s.players[1].yellow = 1
  const players = structuredClone(s.players)
  const d = tick(s, [challenge({ reckless: true })])
  assert.equal(d.type, 'restart')
  assert.deepEqual(colors(d), ['yellow', 'red'])
  assert.equal(d.cards[1].reason, 'second caution')
  assert.deepEqual(s.players, players)
})

test('penalty area line and continued holding follow changes of ends', () => {
  for (const sign of [1, -1]) {
    const s = match({ attack: [sign, -sign], possession: 0 })
    const spot = point(41.5 * sign)
    for (const fields of [
      { pos: point(36 * sign, 20.16) },
      { type: 'holding', pos: point(34 * sign), endPos: point(38 * sign) }
    ]) {
      assert.deepEqual(tick(s, [challenge(fields)]).restart, { kind: 'penalty', team: 0, pos: spot })
    }
    s.possession = null
    assert.equal(tick(s, [challenge({ pos: point(36 * sign, 20.17) })]).restart.kind, 'direct')
    assert.equal(tick(s, [challenge({ pos: point(-40 * sign) })]).restart.kind, 'direct')
  }
})

test('obstruction, pushing and non-contact danger distinguish indirect kicks', () => {
  const s = match()
  const foul = fields => tick(s, [challenge(fields)])
  assert.equal(foul({ type: 'obstruction', withinPlayingDistance: true }), null)
  assert.equal(foul({ kind: 'obstruction', contact: false }).restart.kind, 'indirect')
  assert.equal(foul({ dangerous: true, contact: false }).restart.kind, 'indirect')
  assert.equal(foul({ type: 'obstruction', contact: true }).restart.kind, 'direct')
  assert.equal(foul({ pushing: true, ballFirst: true }).reason, 'pushing')
})

test('handball criteria include unnatural size, deliberate action and immediate scoring', () => {
  const s = match()
  const hand = fields => tick(s, [challenge({ type: 'handball', pos: point(40), ...fields })])
  assert.equal(hand({ deliberate: false }), null)
  assert.equal(hand({ immediateGoal: true }).restart.kind, 'penalty')
  assert.equal(hand({ playerId: 'K', deliberate: true }), null)
  assert.deepEqual(colors(hand({ deliberate: true, dogso: true })), ['red'])
  assert.deepEqual(colors(hand({ unnatural: true, dogso: true })), ['yellow'])
  assert.deepEqual(colors(hand({ unnatural: true, spa: true })), [])
  assert.deepEqual(colors(hand({ deliberate: true, spa: true })), ['yellow'])
})

test('DOGSO and stopping a promising attack, with penalty mitigation only for a real challenge', () => {
  const s = match()
  const sanction = fields => colors(tick(s, [challenge(fields)]))
  assert.deepEqual(sanction({ promisingAttack: true }), ['yellow'])
  assert.deepEqual(sanction({ dogso: true }), ['red'])
  const pos = point(39)
  assert.deepEqual(sanction({ dogso: true, pos }), ['red'])
  s.ball.pos = ball(39)
  assert.deepEqual(sanction({ dogso: true, pos }), ['yellow'])
  assert.deepEqual(sanction({ spa: true, pos }), [])
  for (const fields of [{ holding: true }, { pushing: true }, { canPlayBall: false }]) {
    assert.deepEqual(sanction({ dogso: true, pos, ...fields }), ['red'])
  }
})

test('goal direction, control and covering defenders inform tactical sanctions', () => {
  const s = match()
  s.players[0].vel = point(4)
  s.ball.pos = ball(26)
  const e = challenge({ pos: point(26) })
  assert.deepEqual(colors(tick(s, [e])), ['red'])
  s.players.push(player('cover', 1, 'DF', 34))
  assert.deepEqual(colors(tick(s, [e])), ['yellow'])
  s.players[0].vel = point(-2)
  assert.deepEqual(colors(tick(s, [e])), [])
})

test('recall restores original location and caution after a JSON round trip', () => {
  const s = match({ possession: 0 })
  const e = challenge({ reckless: true, pos: point(7, 3) })
  const d = tick(s, [e])
  assert.equal(d.type, 'advantage')
  assert.deepEqual(d.cards, [])
  e.pos.x = 100
  const copy = JSON.parse(JSON.stringify(s))
  copy.possession = 1
  const recall = tick(copy)
  assert.equal(recall.reason, 'advantage recalled')
  assert.equal(recall.t, 0)
  assert.deepEqual(recall.restart, { team: 0, kind: 'direct', pos: point(7, 3) })
  assert.deepEqual(colors(recall), ['yellow'])
  assert.equal(copy.advantage, null)
  assert.equal(tick(copy), null)
})

test('successful advantage defers reckless caution to stoppage and cancels tactical caution', () => {
  for (const reckless of [true, false]) {
    const s = match({ possession: 0 })
    tick(s, [challenge({ reckless, spa: true })])
    s.clock = 2000
    for (let i = 0; i < 120; i++) assert.equal(tick(s), null)
    assert.equal(s.advantage, null)
    s.possession = 1
    assert.equal(tick(s), null)
    s.phase = 'stoppage'
    const d = tick(s)
    if (reckless) {
      assert.equal(d.type, 'card')
      assert.deepEqual(colors(d), ['yellow'])
    } else assert.equal(d, null)
    assert.equal(tick(s), null)
  }
})

test('a later caution includes an outstanding caution and dismissal', () => {
  const s = match({ possession: 0 })
  const foul = challenge({ reckless: true })
  tick(s, [foul])
  const d = tick(s, [foul])
  assert.deepEqual(colors(d), ['yellow', 'yellow', 'red'])
})

test('2026/27 DOGSO advantage requires a clear chance and waives caution for resulting goal', () => {
  for (const phase of ['goal', 'stoppage']) {
    const s = match({ possession: 0 })
    const d = tick(s, [challenge({ dogso: true, clearChance: true })])
    assert.equal(d.type, 'advantage')
    s.phase = phase
    const result = tick(s)
    if (phase === 'goal') assert.equal(result, null)
    else assert.deepEqual(colors(result), ['yellow'])
  }
})

test('back-pass survives a trap, but a header, deflection, intervention or clearance lifts it', () => {
  for (const [incoming, next, expected] of [
    [touch('B', 'pass'), [], true],
    [touch('B', 'kick'), [touch('K', 'control')], true],
    [touch('B', 'pass'), [touch('K', 'kick')], false],
    [touch('B', 'pass'), [touch('A', 'block')], false],
    [touch('B', 'header'), [], false],
    [{ ...touch('B', 'pass'), deliberate: false }, [], false],
    [{ ...touch('B', 'pass'), targetId: 'other' }, [], false]
  ]) {
    const s = match()
    tick(s, [], [incoming])
    tick(s, [], next)
    const d = tick(s, [], [touch('K', 'catch', 0.6, ball(50, -3))])
    if (expected) {
      assert.equal(d.reason, 'back-pass')
      assert.equal(d.t, 0.6)
      assert.deepEqual(d.restart, { kind: 'indirect', team: 0, pos: point(47, -3) })
      assert.deepEqual(d.cards, [])
    } else assert.equal(d, null)
  }
})

test('chronological catches, parries, punches and tips can all be illegal handling', () => {
  for (const kind of ['catch', 'parry', 'punch', 'tip']) {
    const s = match()
    const touches = [touch('K', kind, 0.7), touch('B', 'pass', 0.1)]
    const d = tick(s, [], touches)
    assert.equal(d.reason, 'back-pass')
    assert.equal(d.t, 0.7)
    assert.equal(touches[0].kind, kind)
  }
  const s = match()
  const d = tick(s, [challenge({ t: 0.1 })], [touch('K', 'catch', 0.5, ball(28))])
  assert.equal(d.t, 0.1)
})

test('throw at a throw-in is restricted, keeper distribution uses the same touch kind', () => {
  const s = match({ phase: 'restart', restart: { kind: 'throw', team: 1, pos: point(40, 34) } })
  tick(s)
  s.phase = 'live'
  s.restart = null
  tick(s, [], [touch('B', 'throw')])
  assert.equal(tick(s, [], [touch('K', 'catch')]).reason, 'teammate throw-in')

  const live = match()
  tick(live, [], [touch('K', 'catch')])
  tick(live, [], [touch('K', 'throw')])
  tick(live, [], [touch('K', 'control')])
  assert.equal(tick(live, [], [touch('K', 'catch')]).reason, 'keeper rehandling')
  const legal = match()
  tick(legal, [], [touch('K', 'catch')])
  tick(legal, [], [touch('K', 'throw')])
  tick(legal, [], [touch('B', 'header')])
  assert.equal(tick(legal, [], [touch('K', 'catch')]), null)
})

test('only confirmed control starts countdown, outside handling gives a direct kick', () => {
  const s = match()
  tick(s, [], [touch('K', 'parry')])
  s.tick += 600
  assert.equal(tick(s), null)
  assert.equal(s.discipline.countdown, null)
  const d = tick(s, [], [touch('K', 'catch', 0.63, ball(35))])
  assert.equal(d.t, 0.63)
  assert.deepEqual(d.restart, { kind: 'direct', team: 0, pos: point(35) })
})

test('the final five seconds of keeper control count down, with no expiry at exactly eight', () => {
  for (const sign of [1, -1]) {
    const s = match({ attack: [sign, -sign] })
    s.players[2].pos = point(45 * sign, -2)
    assert.equal(tick(s, [], [touch('K', 'catch', 0, ball(45 * sign, -2))]), null)
    for (let i = 2; i <= 480; i++) {
      s.clock += 15
      assert.equal(tick(s), null)
      if (i < 180) assert.equal(s.discipline.countdown, null)
      else assert.deepEqual(s.discipline.countdown, { kind: 'keeper', team: 1, seconds: Math.ceil((480 - i) / 60) })
    }
    const d = tick(s)
    assert.deepEqual(d.restart, { team: 0, kind: 'corner', pos: point(52.5 * sign, -34) })
    assert.deepEqual(d.cards, [])
    assert.equal(s.ball.heldBy, 'K')
  }
})

test('fractional release exactly at deadline is legal, later in the tick is too late', () => {
  for (const t of [0.25, 0.5]) {
    const s = match()
    tick(s, [], [touch('K', 'catch', 0.25)])
    s.tick = 480
    const d = tick(s, [], [touch('K', 'throw', t)])
    if (t === 0.25) assert.equal(d, null)
    else {
      assert.equal(d.reason, 'keeper delay')
      assert.ok(Math.abs(d.t - 0.25) < 1e-10)
    }
    assert.equal(s.discipline.countdown, null)
  }
})

test('only a signalled restart delay starts five seconds, yielding a throw or nearest corner', () => {
  for (const kind of ['throw', 'goalKick']) {
    const pos = kind === 'throw' ? point(13, 34) : point(-49, -4)
    const s = match({ phase: 'restart', restart: { kind, team: 0, pos } })
    for (let i = 0; i < 400; i++) assert.equal(tick(s), null)
    assert.equal(s.discipline.countdown, null)
    assert.equal(tick(s, [{ type: 'delay' }]), null)
    assert.deepEqual(s.discipline.countdown, { kind, team: 0, seconds: 5 })
    for (let i = 1; i < 299; i++) assert.equal(tick(s), null)
    assert.equal(s.discipline.countdown.seconds, 1)
    const d = tick(s)
    const expected = kind === 'throw' ? { kind, team: 1, pos } :
      { kind: 'corner', team: 1, pos: point(-52.5, -34) }
    assert.deepEqual(d.restart, expected)
    assert.deepEqual(d.cards, [])
  }
})

test('a restart in progress at expiry is protected, live play clears its timer', () => {
  const s = match({ phase: 'restart',
    restart: { kind: 'throw', team: 0, pos: point(0, 34), delaySignalled: true } })
  tick(s)
  s.tick = 299
  s.restart.taking = true
  assert.equal(tick(s), null)
  s.phase = 'live'
  s.restart = null
  assert.equal(tick(s, [], [touch('A', 'throw')]), null)
  assert.equal(s.discipline.countdown, null)
})

test('shot during advantage prevents recall and a resulting goal removes the DOGSO caution', () => {
  for (const sameTick of [true, false]) {
    const s = match({ possession: sameTick ? null : 0 })
    const shot = touch('A', 'shot', 0.8)
    const d = tick(s, [challenge({ dogso: true, clearChance: !sameTick })], sameTick ? [shot] : [])
    assert.equal(d.type, 'advantage')
    if (!sameTick) assert.equal(tick(s, [], [shot]), null)
    s.possession = null
    assert.equal(tick(s), null)
    s.phase = 'goal'
    assert.equal(tick(s), null)
    assert.equal(s.advantage, null)
  }
})

test('throw-in restriction survives a phase change after the release tick', () => {
  const s = match({ phase: 'restart', restart: { kind: 'throw', team: 1, pos: point(42, 34) } })
  tick(s, [], [touch('B', 'throw')])
  s.phase = 'live'
  s.restart = null
  assert.equal(tick(s, [], [touch('K', 'catch')]).reason, 'teammate throw-in')
})

test('passive blocks and body collisions require additional evidence of culpability', () => {
  const s = match()
  for (const kind of ['body', 'block']) {
    assert.equal(tick(s, [challenge({ kind })]), null)
    assert.equal(tick(s, [challenge({ kind, careless: true })]).restart.kind, 'direct')
    assert.deepEqual(colors(tick(s, [challenge({ kind, dangerous: true })])), ['red'])
  }
})

test('an unresolved loose ball recalls the offence after two seconds, even with no clock advance', () => {
  const s = match({ possession: 0 })
  tick(s, [challenge({ spa: true })])
  s.possession = null
  s.tick = 119
  assert.equal(tick(s), null)
  const d = tick(s)
  assert.equal(d.reason, 'advantage recalled')
  assert.deepEqual(colors(d), ['yellow'])
})

// Replay planner reports from C05 e8c62cb. The touch itself is a B02 fixture.
test('C05 clean win and dangerous follow-through use the player impact time', () => {
  const s = match({ possession: 1 })
  const win = challenge({ playerId: 'A', team: 0, victimId: null, kind: 'tackle', outcome: 'win',
    t: 0.3169532735903539, ballT: 0.3169532735903539, playerT: null, ballFirst: true,
    pos: point(0.710871215252208), force: 0, speed: 0, behind: false })
  assert.equal(tick(s, [win], [touch('A', 'tackle', win.ballT, ball(0.94))]), null)
  const slide = challenge({ playerId: 'A', team: 0, victimId: 'B', kind: 'slide', outcome: 'followThrough',
    pos: point(1.2349999999999999), t: 0.7602666666666672, playerT: 0.7602666666666672,
    ballFirst: true, ballT: 0.22983738417402716, speed: 8, force: 1, behind: true,
    reckless: true, dangerous: true })
  const d = tick(s, [slide], [touch('A', 'slide', slide.ballT, ball(1.14))])
  assert.equal(d.t, slide.playerT)
  assert.deepEqual(d.cards, [{ playerId: 'A', color: 'red', reason: 'serious foul play' }])
})

test('C05 shoulder within playing distance is fair and an off-ball charge is not', () => {
  const s = match({ possession: 1 })
  const shoulder = challenge({ playerId: 'A', team: 0, victimId: 'B', kind: 'shoulder', outcome: 'shoulder',
    pos: point(-0.06666666666666667, 0.24333333333333335), t: 0, ballT: null, playerT: 0,
    speed: 2, force: 0.30666666666666664, behind: false })
  assert.equal(tick(s, [shoulder]), null)
  s.ball.pos = ball(10)
  assert.equal(tick(s, [shoulder]).type, 'advantage')
})

test('a predicted ball-first contact needs a matching touch before the opponent impact', () => {
  const s = match()
  const e = challenge({ kind: 'tackle', ballFirst: true, ballT: 0.2, playerT: 0.4 })
  assert.equal(tick(s, [e], [touch('B', 'tackle', 0.2, ball(0))]), null)
  assert.equal(tick(s, [e], [touch('A', 'pass', 0.1, ball(0))]).reason, 'careless challenge')
  assert.equal(tick(s, [e], [touch('B', 'tackle', 0.6, ball(0))]).reason, 'careless challenge')
  assert.equal(e.ballFirst, true)
})
