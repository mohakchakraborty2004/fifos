import test from 'node:test'
import { existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import { restartPosition } from '../pitch/index.mjs'
import { advantageExpiry, evaluateFouls, finalizeSanctions, recallForBoundary, recallForGoal, recallForOffside, settlePeriodSanctions } from '../discipline/index.mjs'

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
  return evaluateFouls(s, { dt: 1 / 60, disciplineEnabled: true, prevBall, evidence, touches, contacts: [],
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

test('recall keeps the original restart and sanctions independent misconduct at the whistle once', () => {
  const yellow = { playerId: 'A', color: 'yellow', reason: 'reckless challenge' }
  for (const [fields, booked, additional] of [
    [{ force: 1 }, false, [{ playerId: 'A', color: 'red', reason: 'serious foul play' }]],
    [{ reckless: true }, true, [yellow, { playerId: 'A', color: 'red', reason: 'second caution' }]],
    [{ reckless: true, dogso: true }, false, [yellow]],
    [{ dogso: true }, false, []],
    [{ spa: true }, false, []],
    [{ force: 1, t: 0.01 }, false, []]
  ]) {
    const s = match({ possession: 0 })
    if (booked) s.players[0].yellow = 1
    const original = challenge({ kind: 'slide', reckless: true, pos: point(1, 2) })
    assert.equal(tick(s, [original]).type, 'advantage')
    const offenceTick = s.tick
    s.possession = 1
    const slide = challenge({ kind: 'slide', playerId: 'A', team: 0, victimId: 'B',
      t: 0, pos: point(-3, 1), ...fields })
    const recall = tick(s, [slide, { ...slide }])
    assert.equal(recall.type, 'restart')
    assert.equal(recall.reason, 'advantage recalled')
    assert.equal(recall.offenceTick, offenceTick)
    assert.equal(recall.t, 0)
    assert.deepEqual(recall.restart, { kind: 'direct', team: 0, pos: point(1, 2) })
    assert.deepEqual(recall.cards, [{ ...yellow, playerId: 'B' }, ...additional])
    assert.equal(finalizeSanctions(s, recall, {}), recall)
    assert.equal(settlePeriodSanctions(s, null, {}), null)
    assert.equal(tick(s), null)
  }
})

test('a second foul at the loss instant still stands, and retained possession can earn fresh advantage', () => {
  for (const lost of [true, false]) {
    const s = match({ possession: 0 })
    tick(s, [challenge({ reckless: true })])
    if (lost) s.possession = 1
    const next = challenge({ pos: point(12), t: 0.25, force: lost ? 1 : 0.35 })
    const d = tick(s, [next], lost ? [touch('K', 'catch', 0.25)] : [])
    if (lost) {
      assert.equal(d.reason, 'serious foul play')
      assert.deepEqual(d.restart.pos, next.pos)
      assert.deepEqual(colors(d), ['yellow', 'red'])
    } else {
      assert.equal(d.type, 'advantage')
      assert.deepEqual(s.advantage.decision.restart.pos, next.pos)
      assert.deepEqual(colors(s.discipline), ['yellow'])
    }
  }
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

test('a stand-in has the same handling restrictions as the natural keeper', () => {
  for (const id of ['K', 'B']) {
    for (const [incoming, reason] of [
      [[touch('D', 'pass'), touch(id, 'control')], 'back-pass'],
      [[touch('D', 'throw')], 'teammate throw-in'],
      [[touch(id, 'catch'), touch(id, 'throw')], 'keeper rehandling']
    ]) {
      const s = match()
      s.players[2].red = id === 'B'
      s.players.push(player('D', 1, 'DF', 40))
      if (reason === 'teammate throw-in') s.lastRestart = { kind: 'throw', team: 1, takerId: 'D', tick: 1 }
      for (const hit of incoming) assert.equal(tick(s, [], [hit]), null)
      const d = tick(s, [], [touch(id, 'catch', 0.6)])
      assert.equal(d.reason, reason)
      assert.deepEqual(d.restart, { kind: 'indirect', team: 0, pos: point(44) })
    }
  }
})

test('stand-in control uses the catch fraction, eight-second limit and own area', () => {
  for (const restored of [false, true]) {
    const s = match()
    s.players[2].red = true
    s.players[1].pos = point(44, -3)
    if (restored) {
      s.ball.heldBy = 'B'
      s.ball.pos = ball(44, -3)
    }
    const t = restored ? 0 : 0.25
    assert.equal(tick(s, [], restored ? [] : [touch('B', 'catch', t, ball(44, -3))]), null)
    assert.deepEqual(s.discipline.control, { id: 'B', start: t })
    s.tick = 180
    assert.equal(tick(s), null)
    assert.equal(s.discipline.countdown.seconds, 5)
    s.tick = 479
    assert.equal(tick(s), null)
    const d = tick(s)
    assert.equal(d.reason, 'keeper delay')
    assert.ok(Math.abs(d.t - t) < 1e-10)
    assert.deepEqual(d.restart, { kind: 'corner', team: 0, pos: point(52, -33.5) })
  }
  const s = match()
  s.players[2].red = true
  assert.equal(tick(s, [], [touch('B', 'parry', 0.3, ball(35.91))]), null)
  const outside = tick(s, [], [touch('B', 'parry', 0.3, ball(35.8))])
  assert.equal(outside.reason, 'handball')
  assert.equal(outside.restart.kind, 'direct')
})

test('only the current keeper gets the handball exemption, including after injury or replacement', () => {
  const s = match()
  const hand = id => tick(s, [{ type: 'handball', playerId: id, pos: point(44), deliberate: true, t: 0.4 }])
  s.players.push(player('D', 1, 'DF', 41))
  s.personnel = [{ injuries: [] }, { injuries: [{ playerId: 'K', clearedTick: null }] }]
  assert.equal(hand('B'), null)
  assert.equal(hand('D').restart.kind, 'penalty')
  s.players.push(player('reserve', 1, 'GK', 49))
  assert.equal(hand('B').restart.kind, 'penalty')
  assert.equal(hand('reserve'), null)
  s.players = s.players.filter(p => p.position !== 'GK')
  assert.equal(hand('B').restart.kind, 'penalty')
  s.personnel[1].waiting = [{ player: player('incoming', 1, 'GK', 49) }]
  assert.equal(hand('B'), null)
  assert.equal(hand('D').restart.kind, 'penalty')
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
    assert.deepEqual(d.restart, { team: 0, kind: 'corner', pos: point(52 * sign, -33.5) })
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
      { kind: 'corner', team: 1, pos: point(-52, -33.5) }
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

function penalty(phase = 'live') {
  return match({ phase, attack: [1, -1],
    lastRestart: { kind: 'penalty', team: 1, takerId: 'B', pos: point(-41.5),
      otherTouched: false, tick: 1, t: 0.1 },
    shootout: phase === 'shootout' ? { team: 1, takerId: 'B', attempt: 2 } : null })
}

test('retakes preserve the taker and direction, including extended penalties and shootouts', () => {
  for (const phase of ['live', 'shootout']) {
    const s = penalty(phase)
    s.penaltyExtended = phase === 'live'
    const before = structuredClone(s)
    const d = tick(s, [{ type: 'penaltyRetake', reason: 'encroachment', playerId: 'H' }])
    assert.deepEqual(d, { type: 'restart', team: 1, t: 0.1, playerId: 'H', reason: 'encroachment',
      cards: [], restart: { kind: 'penalty', team: 1, takerId: 'B',
        pos: point(phase === 'shootout' ? 41.5 : -41.5) } })
    assert.deepEqual(s.lastRestart, before.lastRestart)
    assert.deepEqual(s.shootout, before.shootout)
    assert.equal(s.penaltyExtended, before.penaltyExtended)
  }
})

test('retakes require a penalty, resolved evidence and the current attempt', () => {
  const report = { type: 'penaltyRetake', reason: 'encroachment', t: 0.2 }
  assert.equal(tick(match(), [report]), null)
  assert.equal(tick(penalty(), [{ type: 'encroachment', t: 0.2 }]), null)
  assert.equal(tick(penalty(), [{ ...report, t: -0.05 }]), null)
  assert.equal(tick(penalty('shootout'), [{ ...report, attempt: 1 }]), null)
  const preparing = penalty('shootout')
  preparing.restart = preparing.lastRestart
  assert.equal(tick(preparing, [report]).restart.takerId, 'B')
  const d = tick(penalty('shootout'), [{ ...report, attempt: 2 }])
  assert.equal(d.t, 0.2)
  assert.equal(d.restart.kind, 'penalty')
})

test('extra time accepts fouls, shootouts only accept penalty rulings', () => {
  const dangerous = challenge({ dangerous: true })
  assert.equal(tick(match({ phase: 'extra' }), [dangerous]), null)
  assert.deepEqual(colors(tick(match({ period: 3 }), [dangerous])), ['red'])
  assert.equal(tick(penalty('shootout'), [dangerous]), null)
  const s = match({ possession: 0 })
  tick(s, [challenge()])
  const ctx = {}
  finalizeSanctions(s, { type: 'goal', team: 0, shootout: true, t: 0.5 }, ctx)
  assert.equal(ctx.advantageFoulTeam, undefined)
})

test('finalizeSanctions adds a delayed caution once to a goal, respecting the crossing time', () => {
  const goal = { type: 'goal', team: 0, t: 0.5, reason: 'goal' }
  for (const t of [0.2, 0.7]) {
    const s = match({ possession: 0 })
    const advantage = tick(s, [challenge({ reckless: true, t })])
    assert.equal(finalizeSanctions(s, advantage, {}), advantage)
    assert.equal(finalizeSanctions(s, null, {}), null)
    assert.ok(s.advantage)
    const ruling = finalizeSanctions(s, goal, {})
    if (t < goal.t) assert.deepEqual(colors(ruling), ['yellow'])
    else assert.equal(ruling, goal)
    assert.equal(s.advantage, null)
    assert.equal(finalizeSanctions(s, ruling, {}), ruling)
    s.phase = 'goal'
    assert.equal(tick(s), null)
  }
})

test('settlement waives DOGSO for a resulting goal and flushes prior cautions on a line restart', () => {
  const s = match({ possession: 0 })
  tick(s, [challenge({ dogso: true, clearChance: true })])
  const goal = { type: 'goal', team: 0, reason: 'goal', t: 0.8 }
  const ctx = {}
  assert.equal(finalizeSanctions(s, goal, ctx), goal)
  assert.equal(ctx.advantageFoulTeam, 1)
  tick(s, [challenge({ reckless: true })])
  s.tick += 120
  assert.equal(tick(s), null)
  const out = { type: 'restart', team: 1, reason: 'goalLine', t: 0.1,
    restart: { kind: 'goalKick', team: 1, pos: point(47.06, 3.66) } }
  assert.deepEqual(colors(finalizeSanctions(s, out, {})), ['yellow'])
  assert.equal(finalizeSanctions(s, out, {}), out)
})

test('C12 end-of-tick signal expires once at +300 and a fresh award resets the timer', () => {
  for (const kind of ['throw', 'goalKick']) {
    const s = match({ phase: 'restart', restart: { kind, team: 0, pos: point(-49, -34), preparedTick: 1 } })
    const signal = [{ type: 'delay', t: 1 }]
    assert.equal(tick(s, signal), null)
    for (let elapsed = 1; elapsed < 300; elapsed++) {
      assert.equal(tick(s, elapsed === 100 ? signal : []), null)
      assert.equal(s.discipline.countdown.seconds, 5 - Math.floor(elapsed / 60))
    }
    const d = tick(s)
    assert.equal(d.t, 1)
    assert.equal(d.restart.team, 1)
    assert.equal(d.restart.kind, kind === 'throw' ? 'throw' : 'corner')
    assert.equal(s.discipline.delay, null)
    s.restart = { ...d.restart, preparedTick: s.tick + 1 }
    assert.equal(tick(s), null)
    assert.equal(s.discipline.countdown, null)
  }
  const s = match({ phase: 'restart', restart: { kind: 'throw', team: 0, pos: point(12, -34), preparedTick: 1 } })
  tick(s, [{ type: 'delay', t: 1 }])
  s.tick = 300
  s.restart = { ...s.restart, preparedTick: 301 }
  assert.equal(tick(s), null)
  assert.equal(s.discipline.delay, null)
})

test('finalization preserves restart, score and existing cards, and ignores unresolved play', () => {
  const s = match({ possession: 0 })
  tick(s, [challenge({ reckless: true })])
  const pending = structuredClone(s.advantage)
  const play = { type: 'play', team: 0, reason: 'continue' }
  assert.equal(finalizeSanctions(s, play, {}), play)
  assert.deepEqual(s.advantage, pending)
  const decision = { type: 'restart', team: 1, reason: 'touchline', t: 0.7,
    restart: { kind: 'throw', team: 1, pos: point(9, 34) }, cards: [pending.delayed] }
  const before = structuredClone(decision)
  assert.deepEqual(finalizeSanctions(s, decision, {}), before)
  assert.deepEqual(decision, before)
  assert.deepEqual(s.score, [0, 0])
  assert.equal(s.restart, null)
})

test('earlier offside retains a prior caution but excludes a later losing foul', () => {
  const s = match({ possession: 0 })
  tick(s, [challenge({ reckless: true })])
  const later = tick(s, [challenge({ dangerous: true, t: 0.7 })])
  assert.deepEqual(colors(later), ['yellow', 'red'])
  const offside = { type: 'restart', team: 1, t: 0.2, reason: 'offside',
    restart: { kind: 'indirect', team: 1, pos: point(30) } }
  const d = finalizeSanctions(s, offside, {})
  assert.deepEqual(colors(d), ['yellow'])
  assert.deepEqual(d.restart, offside.restart)
  assert.equal(finalizeSanctions(s, d, {}), d)
})

test('lastRestart identifies a throw-in on first live tick, ignoring stale metadata for distribution', () => {
  const s = match({ lastRestart: { kind: 'throw', tick: 1, t: 0, team: 1, takerId: 'B' } })
  tick(s, [], [touch('B', 'throw')])
  assert.equal(tick(s, [], [touch('K', 'catch')]).reason, 'teammate throw-in')
  const live = match({ lastRestart: s.lastRestart, tick: 10 })
  tick(live, [], [touch('K', 'throw')])
  assert.equal(live.discipline.delivery, null)
})

test('C12 throw-in travelling outside the field keeps its provenance until entry', () => {
  const s = match({ phase: 'restart', restart: { kind: 'throw', team: 1, pos: point(43, 34),
    takerId: 'B', released: true } })
  tick(s, [], [touch('B', 'throw')])
  tick(s)
  s.lastRestart = { ...s.restart, tick: 1, t: 0 }
  s.restart = null
  s.phase = 'live'
  assert.equal(tick(s, [], [touch('K', 'catch')]).reason, 'teammate throw-in')
})

test('the pending penalty takes precedence over a stale award to the opposite team', () => {
  for (const phase of ['restart', 'shootout']) {
    const s = penalty(phase)
    s.restart = { kind: 'penalty', team: 0, pos: point(41.5), takerId: 'A', preparedTick: 1 }
    if (s.shootout) Object.assign(s.shootout, { team: 0, takerId: 'A' })
    const before = structuredClone(s)
    const d = tick(s, [{ type: 'penaltyRetake', reason: 'encroachment', t: 0.3, playerId: 'B' }])
    assert.deepEqual(d.restart, { kind: 'penalty', team: 0, pos: point(41.5), takerId: 'A' })
    assert.equal(d.team, 0)
    assert.equal(d.t, 0.3)
    assert.deepEqual(s.shootout, before.shootout)
    assert.deepEqual(s.restart, before.restart)
    assert.deepEqual(s.lastRestart, before.lastRestart)
    assert.deepEqual(s.score, [0, 0])
  }
})

test('seed 20260025 and mirrored delays use the pitch anchor closest to the keeper or goal kick', () => {
  for (const x of [48, -48]) for (const z of [6, -6]) {
    const s = match({ seed: 20260025 })
    const team = x > 0 ? 1 : 0
    const keeper = s.players.find(p => p.team === team && p.position === 'GK')
    keeper.pos = point(x, z)
    s.ball.pos = ball(x, z)
    s.ball.heldBy = keeper.id
    for (let i = 0; i < 480; i++) assert.equal(tick(s), null)
    const d = tick(s)
    assert.equal(s.tick, 481)
    const pos = restartPosition('corner', keeper.pos)
    assert.deepEqual(pos, point(Math.sign(x) * 52, Math.sign(z) * 33.5))
    assert.deepEqual(d.restart, { kind: 'corner', team: 1 - team, pos })
    assert.deepEqual(s.score, [0, 0])

    const restart = { kind: 'goalKick', team, pos: restartPosition('goalKick', keeper.pos) }
    const waiting = match({ phase: 'restart', restart })
    tick(waiting, [{ type: 'delay', t: 1 }])
    waiting.tick = 300
    assert.deepEqual(tick(waiting).restart, d.restart)
  }
})

test('keeper handling uses ball overlap, player foul locations remain points', () => {
  for (const sign of [-1, 1]) {
    const s = match({ attack: [sign, -sign] })
    for (const [x, z] of [[52.61, 0], [35.9, 0], [42, 20.26], [35.94, 20.22]]) {
      assert.equal(tick(s, [], [touch('K', 'catch', 0.3, ball(x * sign, z))]), null)
      assert.equal(tick(s), null)
    }
    s.ball.pos = ball(35.91 * sign, 20.25)
    assert.equal(tick(s).restart.kind, 'direct') // diagonal distance exceeds the radius
    s.ball.pos = ball(52.62 * sign)
    assert.equal(tick(s), null) // wholly out, for C11
    const ordinary = tick(match({ attack: [sign, -sign] }), [challenge({ pos: point(35.94 * sign) })])
    assert.equal(ordinary.restart.kind, 'direct')
  }
})

// Cross-module checks run when the corresponding FIFOS components are present.
const requires = (...paths) => ({
  skip: paths.every(path => existsSync(new URL('../' + path, import.meta.url))) ? false : 'requires the combined tree'
})

test('B02 and C11 distinguish overlapping saves, outside handling and a whole-ball goal',
  requires('ball/index.mjs', 'referee/index.mjs'), async () => {
    const { stepBall } = await import('../ball/index.mjs')
    const { decide } = await import('../referee/index.mjs')
    for (const kind of ['catch', 'parry']) for (const x of [52.4, 52.45, 35.6, 35.75]) {
      const s = match({ tick: 1 })
      s.players[2].id = 'VGR-ave'
      s.ball.pos = { x, y: 1, z: 0 }
      s.ball.vel = { x: 24, y: 0, z: 0 }
      s.ball.spin = { x: 0, y: 0, z: 0 }
      const glove = { id: 'glove', team: 1, playerId: 'VGR-ave', kind, t: 0, radius: 0.1,
        pos: { x: x + 0.4, y: 1, z: 0 }, vel: { x: 0, y: 0, z: 0 }, save: true }
      const ctx = { dt: 1/60, disciplineEnabled: true, contacts: [glove], touches: [],
        evidence: [], prevBall: { ...s.ball.pos }, emit() {} }
      stepBall(s, ctx)
      const foul = evaluateFouls(s, ctx)
      const d = finalizeSanctions(s, decide(s, ctx, null, foul), ctx)
      if (x === 52.45) {
        assert.equal(foul, null)
        assert.equal(d.type, 'goal')
      } else if (x === 35.6 && kind === 'parry') {
        assert.equal(d.reason, 'handball')
        assert.equal(d.restart.kind, 'direct')
      } else {
        assert.equal(d, null)
        if (x === 35.6) assert.equal(ctx.touches.length, 0) // B02 rejects the catch
        else assert.equal(ctx.touches[0].kind, kind)
        if (x === 52.4) {
          assert.ok(Math.abs(ctx.touches[0].pos.x - 52.59) < 0.00001)
          assert.ok(Math.abs(ctx.touches[0].t - 0.475613) < 0.00001)
        }
      }
    }
  })

test('C11 goal carries a single prior reckless caution into B12 before the phase change',
  requires('match/index.mjs', 'contracts/samples.mjs', 'referee/index.mjs'), async () => {
    const { samples } = await import('../contracts/samples.mjs')
    const { createMatch, stepMatch } = await import('../match/index.mjs')
    const { decide } = await import('../referee/index.mjs')
    const { live } = samples()
    const s = Object.assign(createMatch(live), live)
    const offender = s.players.find(p => p.team === 1 && p.position === 'DF')
    const e = challenge({ playerId: offender.id, victimId: s.selected[0], reckless: true })
    const ctx = { dt: 1/60, disciplineEnabled: true, touches: [], evidence: [e], path: [],
      prevBall: s.ball.pos, emit(type, data) { s.events.push({ type, tick: s.tick, ...data }) } }
    function run() {
      const candidate = evaluateFouls(s, ctx)
      const ruling = decide(s, ctx, null, candidate)
      const decision = finalizeSanctions(s, ruling, ctx)
      stepMatch(s, decision, ctx)
      s.tick++
      return decision
    }
    assert.equal(run().type, 'advantage')
    assert.equal(offender.yellow, 0)
    assert.ok(s.advantage)
    ctx.evidence = []
    ctx.path = [{ t: 0, pos: ball(52.5) }, { t: 1, pos: ball(52.72) }]
    const goal = run()
    assert.equal(goal.type, 'goal')
    assert.deepEqual(colors(goal), ['yellow'])
    assert.equal(s.advantage, null)
    assert.equal(s.phase, 'goal')
    assert.deepEqual(s.score, [1, 0])
    assert.equal(run(), null)
    assert.equal(offender.yellow, 1)
    assert.equal(s.events.filter(e => e.type === 'card').length, 1)
  })

test('period expiry drains pending and queued sanctions once, including a second caution', () => {
  const s = match({ possession: 0 })
  const ctx = {}
  tick(s, [challenge({ reckless: true })])
  s.tick += 120
  assert.equal(tick(s), null)
  assert.equal(s.advantage, null)
  assert.equal(s.discipline.cards.length, 1)
  const advantage = tick(s, [challenge({ playerId: 'K', reckless: true, t: 0.9 })])
  assert.equal(advantage.type, 'advantage')
  // An existing caution must count when the queued sanction is administered.
  s.players[1].yellow = 1
  const ruling = { type: 'play', team: 0, reason: 'continue', t: 0.2 }
  assert.equal(finalizeSanctions(s, ruling, ctx), ruling)
  const settled = settlePeriodSanctions(s, ruling, ctx)
  assert.deepEqual(settled.cards.map(c => [c.playerId, c.color]), [
    ['B', 'yellow'], ['B', 'red'], ['K', 'yellow']
  ])
  assert.equal(settled.cards[1].reason, 'second caution')
  assert.deepEqual(settled, { ...ruling, cards: settled.cards })
  assert.equal(s.players[1].red, false)
  assert.equal(s.advantage, null)
  assert.deepEqual(s.discipline.cards, [])
  assert.equal(settlePeriodSanctions(s, settled, ctx), settled)
  assert.equal(settlePeriodSanctions(s, null, ctx), null)
})

test('penalty completion keeps live sanctions pending until a stoppage or actual expiry', () => {
  for (const phase of ['live', 'expiry', 'extended']) {
    const s = match({ possession: 0, penaltyExtended: phase === 'extended' })
    tick(s, [challenge({ reckless: true })])
    s.tick += 120
    tick(s)
    tick(s, [challenge({ playerId: 'K', reckless: true })])
    const play = { type: 'play', team: 0, reason: 'caught', penaltyComplete: true }
    // On the exact expiry tick B12 can project the extension before updating state.
    const ctx = { penaltyExtended: phase !== 'live' }
    const ruling = finalizeSanctions(s, play, ctx)
    if (!s.penaltyExtended) {
      assert.equal(ruling, play)
      assert.ok(s.advantage)
      assert.equal(s.discipline.cards.length, 1)
    }
    if (phase === 'live') continue
    const settled = settlePeriodSanctions(s, ruling, ctx)
    assert.deepEqual(settled.cards.map(c => [c.playerId, c.color]), [['B', 'yellow'], ['K', 'yellow']])
    assert.deepEqual(settled, { ...play, cards: settled.cards })
    assert.equal(s.advantage, null)
    assert.deepEqual(s.discipline.cards, [])
    assert.equal(settlePeriodSanctions(s, settled, ctx), settled)
    assert.equal(settlePeriodSanctions(s, null, ctx), null)
  }
})

test('expiry respects a prior goal or penalty cutoff and never restores an already settled card', () => {
  for (const decision of [
    { type: 'goal', team: 0, reason: 'goal', t: 0.5 },
    { type: 'restart', team: 0, reason: 'encroachment', t: 0.5,
      restart: { kind: 'penalty', team: 0, pos: point(41.5), takerId: 'A' } }
  ]) {
    const s = match({ possession: 0, penaltyExtended: true })
    tick(s, [challenge({ reckless: true, t: 0.7 })])
    assert.equal(settlePeriodSanctions(s, decision, {}), decision)
    assert.equal(s.penaltyExtended, true)
    assert.equal(s.advantage, null)
    tick(s, [challenge({ reckless: true, t: 0.3 })])
    const resolved = finalizeSanctions(s, decision, {})
    assert.deepEqual(colors(resolved), ['yellow'])
    assert.equal(settlePeriodSanctions(s, resolved, {}), resolved)
    assert.equal(settlePeriodSanctions(s, null, {}), null)
  }
})

test('one and 180 ticks before half or full time, B12 records the deferred booking before transition',
  requires('match/index.mjs', 'contracts/samples.mjs', 'referee/index.mjs'), async () => {
    const { samples } = await import('../contracts/samples.mjs')
    const { createMatch, stepMatch } = await import('../match/index.mjs')
    const { decide } = await import('../referee/index.mjs')
    for (const period of [1, 2]) for (const ticks of [1, 180]) {
      const { live } = samples()
      const s = createMatch(live)
      const dt = 1 / 60
      Object.assign(s, { players: live.players, phase: 'live', period, restart: null,
        possession: 0, clock: 2700 - ticks * dt * 2700 / s.settings.halfSeconds })
      const offender = s.players.find(p => p.team === 1 && p.position === 'DF')
      const e = challenge({ playerId: offender.id, victimId: live.selected[0], reckless: true })
      const ctx = { dt, touches: [], evidence: [e], path: [], prevBall: s.ball.pos,
        emit(type, data) { s.events.push({ type, tick: s.tick, ...data }) } }
      while (s.tick < ticks) {
        s.tick++
        const foul = evaluateFouls(s, ctx)
        const ruling = finalizeSanctions(s, decide(s, ctx, null, foul), ctx)
        ctx.evidence = []
        if (s.tick !== ticks) {
          stepMatch(s, ruling, ctx)
          continue
        }
        assert.equal(!!s.advantage, ticks === 1)
        assert.equal(s.discipline.cards.length, ticks === 180 ? 1 : 0)
        const decision = settlePeriodSanctions(s, ruling, ctx)
        assert.equal(decision.type, ticks === 1 ? 'advantage' : 'card')
        assert.deepEqual(colors(decision), ['yellow'])
        assert.equal(settlePeriodSanctions(s, decision, ctx), decision)
        stepMatch(s, decision, ctx)
      }
      assert.equal(s.phase, period === 1 ? 'halftime' : 'fulltime')
      assert.equal(offender.yellow, 1)
      assert.equal(s.stats[1].yellowCards, 1)
      assert.equal(s.stats[1].fouls, 1)
      assert.deepEqual(s.events.map(e => e.type), ['card', period === 1 ? 'half' : 'fulltime'])
      assert.equal(settlePeriodSanctions(s, null, ctx), null)
    }
  })

test('only a beneficiary header at or after the foul can realize same-tick advantage', () => {
  const foul = challenge({ reckless: true, t: 0.4 })
  for (const header of [touch('A', 'header', 0.39), touch('B', 'header', 0.7)]) {
    const s = match({ possession: 1 })
    assert.equal(tick(s, [foul], [header]).type, 'restart')
    assert.equal(s.advantage, null)
  }
  for (const t of [foul.t, 0.6]) {
    const s = match({ possession: 1 })
    const d = tick(s, [foul], [touch('A', 'header', t), touch('K', 'catch', 0.8)])
    assert.equal(d.type, 'advantage')
    assert.equal(s.advantage.shot, true)
    assert.equal(tick(s), null)
  }
})

test('pending advantage still recalls for an opponent header, a miss or a header after another foul', () => {
  const laterFoul = challenge({ team: 0, playerId: 'A', victimId: 'B', t: 0.5 })
  for (const [evidence, touches] of [
    [[], [touch('B', 'header', 0.2)]],
    [[], []],
    [[laterFoul], [touch('A', 'header', 0.6)]]
  ]) {
    const s = match({ possession: 0 })
    assert.equal(tick(s, [challenge({ reckless: true })]).type, 'advantage')
    s.possession = 1
    const recall = tick(s, evidence, touches)
    assert.equal(recall.reason, 'advantage recalled')
    assert.deepEqual(colors(recall), ['yellow'])
    assert.equal(settlePeriodSanctions(s, null, {}), null)
  }
})

for (const pending of [false, true]) {
  test(`C11 honors a confirmed header during ${pending ? 'pending' : 'same-tick'} advantage and books once`,
    requires('sim-qa/match.mjs', 'integration/simulation.mjs'), async () => {
      const { matchFactory } = await import('../sim-qa/match.mjs')
      const { place, launch, xy, xyz } = await import('../sim-qa/support.mjs')
      const { updatePossession } = await import('../dribble/index.mjs')
      const { s, runner, marker, tick, context, adjudicate, stepBall } = (await matchFactory(20260011))()
      place(runner, -24, 0).facing = xy(1)
      place(marker, -25, 0).facing = xy(1)
      if (pending) {
        s.possession = runner.team
        const ctx = context()
        ctx.evidence.push(challenge({ playerId: marker.id, victimId: runner.id, pos: runner.pos, reckless: true }))
        assert.equal(adjudicate(ctx).type, 'advantage')
      }
      launch(s, xyz(-23.7, 1.96))
      tick({ action: 'header', edge: 'release', held: 0.4, aim: xy(1) },
        pending ? null : { action: 'slide', edge: 'press', aim: xy(1) })
      assert.equal(s.lastTouch.kind, 'header')
      assert.equal(s.lastTouch.playerId, runner.id)
      assert.ok(s.events.some(e => e.type === 'kick' && e.kind === 'header'))
      assert.equal(s.phase, 'live')
      assert.equal(s.stats[0].shots, 1)

      // A save after the attempt must not recall the original free kick.
      const keeper = s.players.find(p => p.team === 1 && p.position === 'GK')
      place(keeper, 48, 0)
      launch(s, xyz(47.8, 1), xyz(12))
      const save = context()
      save.contacts.push({ id: 'save', playerId: keeper.id, team: keeper.team, kind: 'catch',
        t: 0, pos: xyz(48, 1), vel: xyz(), radius: 0.12 })
      stepBall(s, save)
      updatePossession(s, save)
      assert.equal(s.possession, 1)
      assert.equal(adjudicate(save), null)
      assert.equal(marker.yellow, 0)
      assert.equal(s.advantage.shot, true)

      s.clock = 2700 - save.dt * 2700 / s.settings.halfSeconds
      tick()
      assert.equal(s.phase, 'halftime')
      assert.equal(marker.yellow, 1)
      assert.equal(s.stats[1].yellowCards, 1)
      assert.equal(s.events.filter(e => e.type === 'card').length, 1)
      assert.equal(settlePeriodSanctions(s, null, save), null)
    })
}

test('a same-tick own goal reports the in-play advantage foul without naming the defender as scorer',
  requires('referee/index.mjs', 'match/index.mjs', 'contracts/samples.mjs'), async () => {
    const { samples } = await import('../contracts/samples.mjs')
    const { createMatch, stepMatch } = await import('../match/index.mjs')
    const { decide } = await import('../referee/index.mjs')
    for (const team of [0, 1]) for (const t of [0.49, 0.5, 0.51]) {
      const { live } = samples()
      const s = Object.assign(createMatch(live), { players: live.players, phase: 'live',
        restart: null, possession: team, tick: 1, clock: 2700 })
      const sign = s.attack[team]
      const defender = s.players.find(p => p.team === 1 - team && p.position === 'DF')
      s.lastTouch = { ...touch(defender.id, 'dribble', 0, ball(52.5 * sign)), team: defender.team, tick: 0 }
      const foul = challenge({ playerId: defender.id, victimId: live.selected[team], team: defender.team,
        reckless: true, t })
      const ctx = { dt: 1 / 60, touches: [], evidence: [foul], prevBall: ball(52.5 * sign),
        path: [{ t: 0, pos: ball(52.5 * sign) }, { t: 1, pos: ball(52.72 * sign) }],
        emit(type, data) { s.events.push({ type, tick: s.tick, ...data }) } }
      const candidate = evaluateFouls(s, ctx)
      assert.equal(candidate.type, 'advantage')
      assert.equal(candidate.playerId, defender.id)
      assert.equal(ctx.advantageFoulTeam, undefined)
      const goal = finalizeSanctions(s, decide(s, ctx, null, candidate), ctx)
      assert.equal(goal.type, 'goal')
      assert.equal(goal.team, team)
      assert.equal(goal.t, 0.5)
      assert.equal(Object.hasOwn(goal, 'playerId'), false)
      assert.deepEqual(s.score, [0, 0])
      assert.equal(ctx.advantageFoulTeam, t <= goal.t ? 1 - team : undefined)
      assert.equal(s.advantage, null)
      assert.equal(settlePeriodSanctions(s, goal, ctx), goal)
      assert.equal(ctx.advantageFoulTeam, t <= goal.t ? 1 - team : undefined)
      assert.deepEqual(goal.cards ?? [], t <= goal.t
        ? [{ playerId: defender.id, color: 'yellow', reason: 'reckless challenge' }] : [])
      stepMatch(s, goal, ctx)
      assert.equal(s.phase, 'goal')
      assert.equal(s.lastTouch.playerId, defender.id)
      assert.equal(s.lastTouch.team, 1 - team)
      assert.deepEqual(s.score, team === 0 ? [1, 0] : [0, 1])
      assert.equal(defender.yellow, Number(t <= goal.t))
      assert.equal(s.stats[defender.team].fouls, Number(t <= goal.t))
      const goals = s.events.filter(e => e.type === 'goal')
      assert.deepEqual(goals.map(e => e.team), [team])
      assert.deepEqual(goals[0].score, s.score)
      assert.equal(Object.hasOwn(goals[0], 'playerId'), false)
      s.tick++
      ctx.evidence = []
      assert.equal(evaluateFouls(s, ctx), null)
      assert.equal(ctx.advantageFoulTeam, undefined)
    }
  })

for (const kind of ['corner', 'throw', 'goalKick']) {
  test(`a standing ${kind} reports the same-tick advantage foul through the crossing only`,
    requires('referee/index.mjs'), async () => {
      const { decide } = await import('../referee/index.mjs')
      for (const team of [0, 1]) for (const t of [0.2, 0.5, 0.6]) {
        const s = match({ possession: team, tick: 1 })
        const sign = s.attack[team]
        const playerId = team === 0 ? 'B' : 'A'
        const victimId = team === 0 ? 'A' : 'B'
        const foul = challenge({ playerId, victimId, team: 1 - team, reckless: true, t })
        const start = kind === 'throw' ? ball(6, sign * 34) : ball(sign * 52.5, 6)
        const end = kind === 'throw' ? ball(6, sign * 34.22) : ball(sign * 52.72, 6)
        // The fouled team wins a corner or throw. Its shot wide also
        // fulfils advantage even though the opponents get the goal kick.
        s.lastTouch = { ...touch(playerId, 'dribble'), tick: 0 }
        const touches = kind === 'goalKick' ? [touch(victimId, 'power', 0.5, ball(sign * 52.61, 6))] : []
        const ctx = { dt: 1 / 60, touches, evidence: [foul], prevBall: start,
          path: [{ t: 0, pos: start }, { t: 1, pos: end }] }
        const candidate = evaluateFouls(s, ctx)
        assert.equal(candidate.type, 'advantage')
        const ruling = decide(s, ctx, null, candidate)
        assert.equal(ruling.restart.kind, kind)
        assert.equal(ruling.team, kind === 'goalKick' ? 1 - team : team)
        assert.equal(ruling.t, 0.5)
        const settled = finalizeSanctions(s, ruling, ctx)
        const expected = t <= ruling.t ? 1 - team : undefined
        assert.equal(ctx.advantageFoulTeam, expected)
        assert.equal(settlePeriodSanctions(s, settled, ctx), settled)
        assert.equal(ctx.advantageFoulTeam, expected)
        assert.deepEqual((settled.cards ?? []).map(c => c.playerId), t <= ruling.t ? [playerId] : [])
        assert.equal(s.advantage, null)
      }
    })
}

test('only an unfulfilled advantage at the crossing can cancel an opposing goal', () => {
  const goal = { type: 'goal', team: 1, reason: 'goal', t: 0.5 }
  const foul = challenge({ reckless: true, pos: point(-23, 8) })
  for (const [t, touches, expected] of [
    [0.6, [], 'goal'], // foul after the crossing
    [0.5, [], 'restart'],
    [0.4, [touch('A', 'shot', 0.3)], 'restart'],
    [0.4, [touch('B', 'shot', 0.45)], 'restart'],
    [0.4, [touch('A', 'header', 0.5)], 'goal'],
    [0.4, [touch('A', 'shot', 0.6)], 'restart']
  ]) {
    const s = match({ possession: 0 })
    const ctx = { dt: 1 / 60, evidence: [{ ...foul, t }], touches }
    assert.equal(evaluateFouls(s, ctx).type, 'advantage')
    const ruling = recallForGoal(s, goal, ctx) ?? goal
    assert.equal(ruling.type, expected)
    if (expected === 'restart') {
      assert.equal(ruling.t, goal.t)
      assert.deepEqual(ruling.restart, { kind: 'direct', team: 0, pos: foul.pos })
      assert.ok(!('offenceTick' in ruling))
      assert.equal(recallForGoal(s, goal, ctx), null)
    }
    const settled = finalizeSanctions(s, ruling, ctx)
    assert.deepEqual((settled.cards ?? []).map(c => c.color), t > goal.t ? [] : ['yellow'])
    assert.equal(ctx.advantageFoulTeam, expected === 'goal' && t <= goal.t ? 1 : undefined)
    assert.equal(settlePeriodSanctions(s, null, ctx), null)
  }
})

test('only an opposing line restart recalls an unfulfilled advantage at the crossing', () => {
  for (const [kind, pos] of [['corner', point(-52, 33.5)], ['throw', point(6, -34)], ['goalKick', point(47, 6)]]) {
    for (const team of [0, 1]) {
      const s = match({ possession: 0 })
      const foul = challenge({ reckless: true, pos: point(-52.08, 6) })
      assert.equal(tick(s, [foul]).type, 'advantage')
      s.tick++
      const ctx = { dt: 1 / 60, touches: [], evidence: [] }
      assert.equal(evaluateFouls(s, ctx), null)
      const line = { type: 'restart', team, t: 0.7, restart: { kind, team, pos } }
      assert.equal(recallForGoal(s, line, ctx), null)
      const recall = recallForBoundary(s, line, ctx)
      if (team === 0) assert.equal(recall, null)
      else {
        assert.equal(recall.t, line.t)
        assert.equal(recall.offenceTick, 1)
        assert.deepEqual(recall.restart, { kind: 'direct', team: 0, pos: foul.pos })
      }
      const settled = finalizeSanctions(s, recall ?? line, ctx)
      assert.equal(ctx.advantageFoulTeam, undefined)
      assert.deepEqual(settled.cards, [{ playerId: 'B', color: 'yellow', reason: 'reckless challenge' }])
      assert.equal(s.advantage, null)
      assert.equal(settlePeriodSanctions(s, null, ctx), null)
    }
  }
})

test('line recall uses only the foul, shots and expiry through the crossing', () => {
  const line = { type: 'restart', team: 1, t: 0.5, restart: { kind: 'throw', team: 1, pos: point(6, -34) } }
  for (const [elapsed, foulT, touches, expected] of [
    [0, 0.6, [], false],
    [0, 0.5, [], true],
    [0, 0.3, [touch('A', 'shot', 0.2)], true],
    [1, 0.3, [touch('A', 'header', 0.5)], false],
    [1, 0.3, [touch('A', 'shot', 0.6)], true],
    [120, 0.6, [], true],
    [120, 0.5, [], false]
  ]) {
    const s = match({ possession: 0 })
    const foul = challenge({ t: foulT, spa: true })
    if (elapsed) tick(s, [foul])
    s.tick += elapsed
    const ctx = { dt: 1 / 60, touches, evidence: elapsed ? [] : [foul] }
    evaluateFouls(s, ctx)
    const recall = recallForBoundary(s, line, ctx)
    assert.equal(!!recall, expected)
    if (recall) assert.equal(recall.offenceTick, elapsed ? 1 : undefined)
    const settled = finalizeSanctions(s, recall ?? line, ctx)
    assert.equal(ctx.advantageFoulTeam, undefined)
    assert.deepEqual((settled.cards ?? []).map(c => c.reason), expected ? ['stopping a promising attack'] : [])
    assert.equal(settlePeriodSanctions(s, null, ctx), null)
  }
})

test('a later shot, new foul or expiry cannot displace an earlier crossing during advantage', () => {
  for (const [elapsed, t, touches, evidence, expected] of [
    [1, 0.5, [touch('A', 'shot', 0.6)], [], 'restart'],
    [1, 0.5, [touch('A', 'shot', 0.4)], [], 'goal'],
    [1, 0.5, [], [challenge({ dangerous: true, t: 0.8 })], 'restart'],
    [120, 0.39, [], [], 'restart'],
    [120, 0.4, [], [], 'goal'],
    [121, 0, [], [], 'goal']
  ]) {
    const s = match({ possession: 0 })
    tick(s, [challenge({ spa: true, pos: point(-8, 2), t: 0.4 })])
    s.tick += elapsed
    const ctx = { dt: 1 / 60, touches, evidence }
    evaluateFouls(s, ctx)
    const goal = { type: 'goal', team: 1, reason: 'goal', t }
    const ruling = recallForGoal(s, goal, ctx) ?? goal
    assert.equal(ruling.type, expected)
    const settled = finalizeSanctions(s, ruling, ctx)
    if (expected === 'restart') {
      assert.equal(settled.offenceTick, 1)
      assert.deepEqual(settled.restart.pos, point(-8, 2))
      assert.deepEqual(settled.cards, [{ playerId: 'B', color: 'yellow', reason: 'stopping a promising attack' }])
    } else assert.equal(settled, goal)
    assert.equal(settlePeriodSanctions(s, null, ctx), null)
  }
})

test('a later dismissal candidate cannot duplicate or replace cards at the crossing', () => {
  const s = match({ possession: 0 })
  tick(s, [challenge({ playerId: 'K', reckless: true })])
  s.tick += 120
  tick(s)
  tick(s, [challenge({ reckless: true })])
  s.tick++
  const ctx = { dt: 1 / 60, touches: [], evidence: [challenge({ dangerous: true, t: 0.9 })] }
  assert.deepEqual(colors(evaluateFouls(s, ctx)), ['yellow', 'yellow', 'red'])
  const goal = { type: 'goal', team: 1, reason: 'goal', t: 0.5 }
  const ruling = recallForGoal(s, goal, ctx)
  const settled = finalizeSanctions(s, ruling, ctx)
  assert.deepEqual(settled.cards.map(c => [c.playerId, c.color]), [['K', 'yellow'], ['B', 'yellow']])
  assert.equal(settlePeriodSanctions(s, null, ctx), null)
})

test('beneficiary goals and an earlier confirmed header preserve the goal and one delayed card', () => {
  for (const team of [0, 1]) {
    const s = match({ possession: 0 })
    tick(s, [challenge({ reckless: true })], team === 1 ? [touch('A', 'header', 0.8)] : [])
    s.tick++
    const ctx = { dt: 1 / 60, evidence: [], touches: [] }
    evaluateFouls(s, ctx)
    const goal = { type: 'goal', team, reason: 'goal', t: 0.5 }
    assert.equal(recallForGoal(s, goal, ctx), null)
    assert.deepEqual(colors(finalizeSanctions(s, goal, ctx)), ['yellow'])
    assert.equal(ctx.advantageFoulTeam, undefined)
    assert.equal(settlePeriodSanctions(s, null, ctx), null)
  }
})

test('the sample request is confined to live expiry and includes both tick endpoints', () => {
  const ctx = { dt: 1 / 60 }
  for (const t of [0, 0.4, 1]) {
    const s = match({ possession: 0 })
    assert.equal(advantageExpiry(s, ctx), undefined)
    tick(s, [challenge({ t })])
    assert.equal(advantageExpiry(s, ctx), undefined)
    s.tick = 121
    assert.equal(advantageExpiry(s, ctx), t)
    assert.equal(advantageExpiry({ ...s, phase: 'stoppage' }, ctx), undefined)
    assert.equal(advantageExpiry({ ...s, restart: s.advantage.decision.restart }, ctx), undefined)
    s.tick += 2
    assert.equal(advantageExpiry(s, ctx), undefined)
  }
})

test('expiry distinguishes loose, controlled and legacy possession before a late contact', () => {
  for (const team of [0, 1]) for (const by of [0, 1]) {
    for (const [snapshot, recall] of [
      [{}, false], [{ prevPossession: undefined }, false],
      [{ prevPossession: null }, true], [{ prevPossession: team }, false]
    ]) {
      const s = match({ possession: team })
      tick(s, [challenge({ playerId: team ? 'A' : 'B', victimId: team ? 'B' : 'A', team: 1 - team })])
      s.tick = 121
      s.possession = by
      const ctx = { ...snapshot, dt: 1 / 60, touches: [touch(by ? 'B' : 'A', 'dribble', 0.6)], evidence: [] }
      const d = evaluateFouls(s, ctx)
      assert.equal(d?.t, recall ? 0.4 : undefined)
      assert.equal(s.advantage, null)
    }
  }
})

test('expiry uses only the matching ball sample and the last confirmed touch through the cutoff', () => {
  for (const team of [0, 1]) for (const by of [team, 1 - team]) {
    for (const [speed, controlled] of [[3.49994, true], [3.501583, false]]) {
      const s = match({ possession: team })
      tick(s, [challenge({ playerId: team ? 'A' : 'B', victimId: team ? 'B' : 'A', team: 1 - team })])
      s.tick = 121
      s.possession = 1 - by
      Object.assign(s.players[by], { stride: 0, balance: 1, recovery: 0 })
      const first = touch(by ? 'A' : 'B', 'dribble', 0.1, ball(0))
      const early = { ...touch(by ? 'B' : 'A', 'block', 0.2, ball(0)), deliberate: false }
      const late = touch(by ? 'H' : 'K', 'catch', 0.6, ball(by ? -49 : 49))
      s.ball.heldBy = late.playerId
      s.ball.pos = late.pos
      s.lastTouch = late
      const ctx = { dt: 1 / 60, touches: [first, early, late], evidence: [], prevPossession: null,
        ballSampleAt: 0.4, ballSample: { t: 0.4, pos: ball(0), vel: { x: speed, y: 0, z: 0 }, heldBy: null } }
      const before = structuredClone([s.players, s.ball, s.lastTouch, ctx.touches, ctx.ballSample])
      const d = evaluateFouls(s, ctx)
      assert.equal(d?.t, !controlled ? 0.4 : by === team ? undefined : 0.2)
      assert.deepEqual([s.players, s.ball, s.lastTouch, ctx.touches, ctx.ballSample], before)
    }
  }
})

test('expiry at tick end uses final possession even when the last touch precedes the deadline', () => {
  for (const possession of [null, 0, 1]) {
    const s = match({ possession: 0 })
    tick(s, [challenge({ t: 1 })])
    s.tick = 121
    s.possession = possession
    const hit = touch(possession === 0 ? 'A' : 'B', 'block', 0.8, ball(0))
    const ctx = { dt: 1 / 60, prevPossession: 0, evidence: [], touches: [hit],
      ballSampleAt: 1, ballSample: { t: 1, pos: ball(0), vel: ball(0), heldBy: null } }
    assert.equal(evaluateFouls(s, ctx)?.t, possession === null ? 1 : possession === 1 ? 0.8 : undefined)
  }
})

test('expiry at zero uses the contact at zero and ignores stale or missing samples', () => {
  for (const t of [0, 0.1, undefined]) {
    const s = match({ possession: 0 })
    tick(s, [challenge({ t: 0 })])
    s.tick = 121
    Object.assign(s.players[0], { stride: 0, balance: 1, recovery: 0 })
    const ctx = { dt: 1 / 60, prevPossession: null, evidence: [], touches: [touch('A', 'dribble', 0)],
      ballSampleAt: 0, ballSample: t === undefined ? undefined : { t, pos: ball(0), vel: ball(0), heldBy: null } }
    assert.equal(evaluateFouls(s, ctx)?.t, t === 0 ? undefined : 0)
  }
})

test('expiry distinguishes missing history, no previous touch and a sampled keeper hold', () => {
  for (const [history, entering, heldBy, expected] of [
    [{}, 0, null, undefined],
    [{ prevLastTouch: undefined }, 0, null, undefined],
    [{ prevLastTouch: null }, 0, null, 0.4],
    [{ prevLastTouch: null }, null, 'H', undefined],
    [{ prevLastTouch: null }, 1, 'K', 0],
    [{ prevLastTouch: null }, null, 'K', 0.4]
  ]) {
    const s = match({ possession: 0 })
    tick(s, [challenge()])
    s.tick = 121
    // The later dribble cannot supply a missing last touch or override a hold.
    const late = touch('A', 'dribble', 0.6, ball(0))
    Object.assign(s.players[0], { stride: 0, balance: 1, recovery: 0 })
    s.lastTouch = late
    const pos = ball(heldBy === 'H' ? -49 : heldBy === 'K' ? 49 : 0)
    const ctx = { ...history, dt: 1 / 60, prevPossession: entering, evidence: [], touches: [late],
      ballSampleAt: 0.4, ballSample: { t: 0.4, pos, vel: { x: 0, y: 0, z: 0 }, heldBy } }
    assert.equal(evaluateFouls(s, ctx)?.t, expected)
  }
})

test('a prior opponent touch identifies control but never times a takeover in the expiry tick', () => {
  for (const t of [0, 0.4, 1]) for (const entering of [null, 1]) {
    const s = match({ possession: 0 })
    tick(s, [challenge({ t })])
    s.tick = 121
    s.possession = 1
    Object.assign(s.players[1], { stride: 0, balance: 1, recovery: 0 })
    const prevLastTouch = { ...touch('B', 'block', 0.12, ball(0)), tick: 119 }
    const ctx = { dt: 1 / 60, prevPossession: entering, prevLastTouch, evidence: [], touches: [],
      ballSampleAt: t, ballSample: { t, pos: ball(0), vel: { x: 0, y: 0, z: 0 }, heldBy: null } }
    assert.equal(evaluateFouls(s, ctx)?.t, entering === null ? t : 0)
  }
})

test('expiry resamples a prior block as the ball rolls into or out of reach, even before a late trap',
  requires('sim-qa/match.mjs', 'integration/simulation.mjs'), async () => {
    const { matchFactory } = await import('../sim-qa/match.mjs')
    const { launch, place, xyz } = await import('../sim-qa/support.mjs')
    const { updatePossession } = await import('../dribble/index.mjs')
    const make = await matchFactory(42)
    for (const team of [0, 1]) for (const late of [false, true]) {
      for (const [x, entering, controls] of [
        [-0.895, team, false], [-0.87, team, true], [1.01, null, true], [1.03, null, false]
      ]) for (const by of entering === null ? [team, 1 - team] : [team]) {
        const { s, runner, marker, context, adjudicate, stepBall } = make()
        const players = [runner, marker]
        const offender = players[1 - team]
        s.possession = team
        const first = context()
        first.evidence.push(challenge({ playerId: offender.id, team: offender.team,
          victimId: players[team].id, pos: point(-20), reckless: true }))
        assert.equal(adjudicate(first).type, 'advantage')
        s.tick = 119
        s.possession = null
        const p = place(players[by], x, 0)
        p.stride = 0
        p.balance = 1
        launch(s, xyz(0, 0.11), xyz(3))
        s.lastTouch = { playerId: p.id, team: by, tick: 119, t: 0.12, kind: 'block',
          deliberate: false, save: false, pos: ball(0) }
        const before = context()
        stepBall(s, before)
        updatePossession(s, before)
        assert.equal(s.possession, entering)
        assert.equal(adjudicate(before), null)

        const ctx = context()
        ctx.prevLastTouch = structuredClone(s.lastTouch)
        if (late) ctx.contacts.push({ id: 'trap', team: 1 - by, playerId: players[1 - by].id,
          kind: 'dribble', t: 0.6, radius: 0.1, pos: ball(0.08), vel: xyz(), impulse: xyz(-1) })
        stepBall(s, ctx)
        updatePossession(s, ctx)
        assert.deepEqual(ctx.touches.map(t => t.t), late ? [0.6] : [])
        assert.equal(ctx.ballSample.t, 0.4)
        assert.equal(Math.abs(ctx.ballSample.pos.x - x) <= 0.95, controls)
        const d = adjudicate(ctx)
        const recall = !controls || by !== team
        assert.equal(d?.t, recall ? 0.4 : undefined, JSON.stringify({ team, by, x, late }))
        assert.equal(s.phase, recall ? 'stoppage' : 'live')
        assert.equal(s.stats[offender.team].fouls, 1)
        assert.equal(offender.yellow, Number(recall))
        if (recall) assert.deepEqual(s.restart, { kind: 'direct', team, pos: point(-20) })
      }
    }
  })

test('confirmed dribbles before, at and after expiry respect loose and retained possession',
  requires('sim-qa/match.mjs', 'integration/simulation.mjs'), async () => {
    const { matchFactory } = await import('../sim-qa/match.mjs')
    const { launch, place, xy, xyz } = await import('../sim-qa/support.mjs')
    const { planTouches, updatePossession } = await import('../dribble/index.mjs')
    const make = await matchFactory(42)
    for (const team of [0, 1]) for (const entering of [null, team]) {
      for (const by of [team, 1 - team]) for (const [x, time] of [
        [0.7695, 0.39], [0.77, 0.4], [0.7705, 0.41], [0.78, 0.6], [0.81, null]
      ]) {
        const { s, runner, marker, teams, context, adjudicate, stepBall } = make()
        const players = [runner, marker]
        const offender = players[1 - team]
        s.possession = team
        const first = context()
        first.evidence.push(challenge({ playerId: offender.id, team: offender.team,
          victimId: players[team].id, t: 0.4, pos: point(11, 3), reckless: true }))
        assert.equal(adjudicate(first).type, 'advantage')
        s.possession = entering
        while (s.tick < 120) assert.equal(adjudicate(context()), null)

        if (entering !== null) {
          const prior = place(teams[team][7], -0.8, 0)
          prior.nextDribbleTick = 122
          s.lastTouch = { playerId: prior.id, team, tick: 120, t: 0.2, kind: 'block',
            deliberate: false, save: false, pos: ball(0) }
        }
        place(players[by], x, 0).facing = xy(-1)
        launch(s, xyz(0, 0.11), xyz(3))
        const ctx = context()
        ctx.prevPossession = s.possession
        ctx.prevLastTouch = structuredClone(s.lastTouch)
        ctx.ballSampleAt = advantageExpiry(s, ctx)
        planTouches(s, ctx)
        stepBall(s, ctx)
        updatePossession(s, ctx)
        if (time === null) assert.equal(ctx.touches.length, 0)
        else {
          assert.equal(ctx.touches[0].kind, 'dribble')
          assert.ok(Math.abs(ctx.touches[0].t - time) < 1e-12)
          assert.equal(s.possession, by)
        }
        const d = adjudicate(ctx)
        const recall = time !== null && time <= 0.4 ? by !== team : entering === null
        if (recall) {
          assert.equal(d?.reason, 'advantage recalled', JSON.stringify({ team, entering, by, time }))
          assert.ok(Math.abs(d.t - (time === 0.39 ? time : 0.4)) < 1e-12)
          assert.equal(d.offenceTick, 1)
          assert.deepEqual(s.restart, { kind: 'direct', team, pos: point(11, 3) })
        } else {
          assert.equal(d, null)
          assert.equal(s.phase, 'live')
        }
        assert.equal(s.advantage, null)
        assert.equal(s.stats[offender.team].fouls, 1)
        assert.equal(offender.yellow, Number(recall))
        assert.equal(s.events.filter(e => e.type === 'whistle').length, Number(recall))
        assert.deepEqual(s.score, [0, 0])
      }
    }
  })

test('confirmed control at expiry survives adding or removing a later opposing contact',
  requires('sim-qa/match.mjs', 'integration/simulation.mjs'), async () => {
    const { matchFactory } = await import('../sim-qa/match.mjs')
    const { command, launch, place, xy, xyz } = await import('../sim-qa/support.mjs')
    const { movePlayer } = await import('../movement/index.mjs')
    const { planTouches, updatePossession } = await import('../dribble/index.mjs')
    const make = await matchFactory(42)
    // Both kinds of early contact can leave the ball loose. The second row
    // separates a dribble at the cutoff from a block just outside tolerance.
    for (const [x, bx, bz, kind, controlled, speed = 3, vz = -8] of [
      [0.76, 0, 0.43, 'dribble', true],
      [0.77, 0, 0.4069583333890461, 'dribble', true],
      [0.78, -0.20, 0.29, 'block', false],
      [0.78, -0.08, 0.36, 'block', true],
      // Instantaneous speeds straddle 3.5 m/s. Segment averages reverse these calls.
      [0.78, -0.090, 0.338, 'block', true],
      [0.78, -0.084, 0.360, 'block', false],
      [0.78, -0.080, 0.370, 'block', true],
      [0.75 + 25 / 300, 0.22, 0.411, 'dribble', false, 25, -6]
    ]) for (const by of [0, 1]) for (const entering of [null, 0]) for (const late of [false, true]) {
      const { s, teams, runner, marker, context, adjudicate, planDuels, stepBall } = make()
      s.possession = 0
      const first = context()
      first.evidence.push(challenge({ playerId: marker.id, victimId: runner.id, pos: point(11, 3), reckless: true }))
      assert.equal(adjudicate(first).type, 'advantage')
      s.tick = 120
      s.possession = entering
      const players = [teams[0][1], marker]
      const trap = place(players[by], x, 0)
      const blocker = place(players[1 - by], bx, bz)
      trap.facing = xy(-1)
      blocker.facing = xy(0, -1)
      blocker.vel = xy(0, vz)
      launch(s, xyz(0, 0.11), xyz(speed))
      const ctx = context()
      ctx.prevPossession = s.possession
      ctx.ballSampleAt = advantageExpiry(s, ctx)
      for (const p of [trap, blocker]) {
        ctx.commands[p.id] = command(s, p.team)
        movePlayer(p, ctx.commands[p.id], ctx)
      }
      planDuels(s, ctx)
      planTouches(s, ctx)
      const early = kind === 'dribble' ? trap : blocker
      if (!late) ctx.contacts = ctx.contacts.filter(c => c.playerId === early.id)
      stepBall(s, ctx)
      updatePossession(s, ctx)
      assert.equal(ctx.ballSample?.t, 0.4)
      assert.equal(ctx.touches.length, late ? 2 : 1)
      const [hit, after] = ctx.touches
      assert.equal(hit.kind, kind)
      assert.equal(hit.playerId, early.id)
      assert.ok(hit.t <= 0.4 + 1e-12)
      if (late) assert.ok(after.t > 0.4 + 1e-12 && after.team !== hit.team)
      const result = evaluateFouls(s, ctx)
      const expected = controlled ? (early.team ? Math.min(hit.t, 0.4) : undefined) : 0.4
      assert.equal(result?.t, expected, JSON.stringify({ x, bx, bz, by, entering, late }))
      if (expected !== undefined) {
        assert.deepEqual(result.restart, { kind: 'direct', team: 0, pos: point(11, 3) })
        assert.deepEqual(colors(result), ['yellow'])
      }
    }
  })

test('a late takeover cannot move the expiry whistle past a crossing or another foul',
  requires('referee/index.mjs'), async () => {
    const { decide } = await import('../referee/index.mjs')
    for (const z of [0, 6]) for (const deadline of [0.4, 0.55]) {
      const s = match({ possession: 0 })
      tick(s, [challenge({ reckless: true, t: deadline, pos: point(11, 3) })])
      s.tick += 120
      s.possession = 1
      s.lastTouch = { ...touch('B', 'dribble', 0.6), tick: s.tick }
      const ctx = { dt: 1 / 60, prevPossession: null, touches: [s.lastTouch],
        prevLastTouch: touch('B', 'block'), prevBall: ball(52.5, z),
        path: [{ t: 0, pos: ball(52.5, z) }, { t: 1, pos: ball(52.72, z) }],
        evidence: [challenge({ t: 0.8, dangerous: true })] }
      const foul = evaluateFouls(s, ctx)
      const d = finalizeSanctions(s, decide(s, ctx, null, foul), ctx)
      if (deadline < 0.5) {
        assert.equal(d.reason, 'advantage recalled')
        assert.equal(d.t, deadline)
        assert.deepEqual(d.restart, { kind: 'direct', team: 0, pos: point(11, 3) })
      } else {
        assert.equal(d.t, 0.5)
        assert.equal(d.team, 0)
        assert.equal(d.restart.kind, z ? 'corner' : 'kickoff')
      }
      assert.deepEqual(d.cards, [{ playerId: 'B', color: 'yellow', reason: 'reckless challenge' }])
      assert.equal(settlePeriodSanctions(s, null, ctx), null)
    }
  })

test('only a shot at or before loose-ball expiry can prevent recall on tick 121',
  requires('sim-qa/match.mjs', 'integration/simulation.mjs'), async () => {
    const { matchFactory } = await import('../sim-qa/match.mjs')
    const { xyz } = await import('../sim-qa/support.mjs')
    const { updatePossession } = await import('../dribble/index.mjs')
    const make = await matchFactory(42)
    for (const t of [null, 0.39, 0.4, 0.41, 0.9]) {
      const { s, runner, marker, context, adjudicate, stepBall } = make()
      s.possession = 0
      const first = context()
      first.evidence.push(challenge({ playerId: marker.id, victimId: runner.id,
        pos: point(11, 3), t: 0.4, reckless: true }))
      assert.equal(adjudicate(first).type, 'advantage')
      s.possession = null
      for (let i = 2; i <= 120; i++) assert.equal(adjudicate(context()), null)

      // Each confirmed shot would cross the line after the 0.4 deadline.
      s.ball.pos = ball(52.59)
      const ctx = context()
      ctx.prevPossession = s.possession
      ctx.ballSampleAt = advantageExpiry(s, ctx)
      if (t !== null) ctx.contacts.push({ id: 'shot', playerId: runner.id, team: 0, kind: 'shot',
        t, pos: ball(52.4), radius: 0.1, vel: xyz(), impulse: xyz(10) })
      stepBall(s, ctx)
      updatePossession(s, ctx)
      assert.equal(ctx.touches[0]?.t ?? null, t)
      assert.equal(s.possession, null)
      const d = adjudicate(ctx)
      const onTime = t !== null && t <= 0.4
      assert.equal(d.type, onTime ? 'goal' : 'restart', String(t))
      if (!onTime) {
        assert.equal(d.reason, 'advantage recalled')
        assert.equal(d.t, 0.4)
        assert.equal(d.offenceTick, 1)
        assert.deepEqual(s.restart, { kind: 'direct', team: 0, pos: point(11, 3) })
      }
      assert.deepEqual(s.score, [Number(onTime), 0])
      assert.equal(s.stats[0].shots, Number(onTime))
      assert.equal(s.advantage, null)
      assert.equal(adjudicate(context()), null)
      assert.equal(s.stats[1].fouls, 1)
      assert.equal(s.stats[1].yellowCards, 1)
      assert.deepEqual(s.events.filter(e => e.type === 'card').map(e => [e.tick, e.playerId, e.color]),
        [[121, marker.id, 'yellow']])
    }
  })

test('C11 keeps a beneficiary goal ahead of a catch, a later foul or loose-ball expiry',
  requires('referee/index.mjs'), async () => {
    const { decide } = await import('../referee/index.mjs')
    for (const [later, elapsed, t] of [
      ['catch', 1, 0.8],
      ['foul', 1, 0.8],
      ['expiry', 120, 0.8],
      ['catch', 120, 0.3] // Advantage already expired when the keeper catches the ball.
    ]) {
      const s = match({ possession: 0 })
      const dogso = later === 'foul'
      tick(s, [challenge({ dogso, clearChance: true, reckless: !dogso, t })])
      s.tick += elapsed
      const ctx = { dt: 1 / 60, touches: [], evidence: [], prevBall: ball(52.5),
        path: [{ t: 0, pos: ball(52.5) }, { t: 1, pos: ball(52.72) }] }
      s.ball.pos = ball(52.72)
      if (later === 'catch') {
        s.lastTouch = { ...touch('K', 'catch', 0.75, ball(52.665)), tick: s.tick }
        ctx.touches.push(s.lastTouch)
        s.ball.heldBy = 'K'
        s.possession = 1
      } else if (later === 'foul') {
        ctx.evidence.push(challenge({ dangerous: true, t: 0.75 }))
      } else s.possession = null
      const candidate = evaluateFouls(s, ctx)
      assert.equal(s.advantage, null)
      const ruling = decide(s, ctx, null, candidate)
      const settled = finalizeSanctions(s, ruling, ctx)
      assert.equal(settled.type, 'goal', later)
      assert.equal(settled.team, 0)
      assert.equal(settled.t, 0.5)
      assert.deepEqual((settled.cards ?? []).map(c => c.reason), dogso ? [] : ['reckless challenge'], later)
      assert.equal(settlePeriodSanctions(s, null, ctx), null)
    }
  })

test('a projected foul after a crossing cannot undo an earlier loss of advantage',
  requires('sim-qa/match.mjs', 'integration/simulation.mjs'), async () => {
    const { matchFactory } = await import('../sim-qa/match.mjs')
    const make = await matchFactory(42)
    for (const loss of [0, 0.25]) for (const late of [false, true]) {
      const { s, runner, marker, context, adjudicate } = make()
      s.possession = 0
      const first = context()
      const slide = challenge({ kind: 'slide', playerId: marker.id, victimId: runner.id,
        t: 0.8, pos: point(-20), reckless: true })
      first.evidence.push(slide)
      assert.equal(adjudicate(first).type, 'advantage')
      s.possession = 1
      s.ball.pos = ball(52.5)
      const ctx = context()
      s.ball.pos = ball(52.72) // Whole-ball crossing at t=0.5.
      if (loss) {
        const keeper = s.players.find(p => p.team === 1 && p.position === 'GK')
        s.ball.heldBy = keeper.id
        s.lastTouch = { ...touch(keeper.id, 'catch', loss, ball(52.555)), tick: s.tick, deliberate: false }
        ctx.touches.push(s.lastTouch)
      }
      if (late) ctx.evidence.push({ ...slide, t: 0.85, pos: point(12), force: 1, reckless: false })
      const d = adjudicate(ctx)
      assert.equal(d.reason, 'advantage recalled')
      assert.equal(d.t, loss)
      assert.equal(d.offenceTick, 1)
      assert.deepEqual(d.restart, { kind: 'direct', team: 0, pos: slide.pos })
      assert.deepEqual(s.score, [0, 0])
      assert.deepEqual(d.cards, [{ playerId: marker.id, color: 'yellow', reason: 'reckless challenge' }])
      assert.equal(s.stats[1].fouls, 1)
      assert.equal(settlePeriodSanctions(s, null, ctx), null)
    }
  })

test('a real keeper catch and a second slide are decided in contact order',
  requires('sim-qa/match.mjs', 'integration/simulation.mjs'), async () => {
    const { matchFactory } = await import('../sim-qa/match.mjs')
    const { launch, place, radius, xy, xyz } = await import('../sim-qa/support.mjs')
    const make = await matchFactory(42)
    const slide = { action: 'slide', edge: 'press', aim: xy(1) }
    for (const later of [false, true]) {
      const { s, runner, marker, tick } = make()
      const slider = s.players.find(p => p.team === 1 && p.position === 'DF' && p !== marker)
      place(s.players.find(p => p.team === 1 && p.position === 'GK'), 37.4, 0)
      place(runner, 35.6, 0)
      place(marker, 34.95, 0).facing = xy(1)
      place(slider, 26, 5).facing = xy(1)
      slider.vel = xy(7)
      // Move the second victim 25 cm to put the slide on either side of the catch.
      place(s.players.find(p => p.team === 0 && p.position === 'MF'), later ? 29.45 : 29.2, 5)
      launch(s, xyz(36, radius), xyz(3))
      s.possession = 0
      s.lastTouch = { ...touch(runner.id, 'dribble', 0, { ...s.ball.pos }), team: 0, tick: 0 }
      tick({}, slide)
      const original = s.advantage.decision.restart
      const run = { move: xy(1), aim: xy(1), sprint: true }
      tick({}, { ...run, action: 'switch', edge: 'press', aim: xy(-9, 5) })
      for (let i = 3; i < 17; i++) tick({}, run)
      tick({}, { ...run, ...slide })
      const hit = s.events.find(e => e.type === 'tackle' && e.playerId === slider.id)
      assert.equal(hit.outcome, 'playerFirst')
      assert.equal(s.lastTouch.kind, 'catch')
      assert.equal(hit.tick, s.lastTouch.tick)
      assert.ok(later ? hit.t > s.lastTouch.t : hit.t < s.lastTouch.t)
      assert.deepEqual(s.restart.pos, later ? original.pos : hit.pos)
      assert.equal(slider.red, !later)
      tick()
      assert.equal(s.events.filter(e => e.type === 'whistle').length, 1)
      assert.deepEqual(s.events.filter(e => e.type === 'card').map(e => e.color),
        later ? ['yellow'] : ['yellow', 'red'])
      assert.equal(s.stats[1].fouls, later ? 1 : 2)
      assert.equal(s.stats[1].yellowCards, 1)
      assert.equal(s.stats[1].redCards, later ? 0 : 1)
    }
  })

test('a slide leaves the untouched ball rolling into the beneficiary’s own goal (seed 42)',
  requires('sim-qa/match.mjs', 'integration/simulation.mjs'), async () => {
    const { matchFactory } = await import('../sim-qa/match.mjs')
    const { launch, place, radius, xy, xyz } = await import('../sim-qa/support.mjs')
    const { s, runner, marker, tick } = (await matchFactory(42))()
    place(runner, -52.08, 0).facing = xy(-1)
    place(marker, -51.43, 0).facing = xy(-1)
    launch(s, xyz(-52.48, radius), xyz(-3))
    s.possession = 0
    s.lastTouch = { playerId: runner.id, team: 0, tick: 0, t: 0, kind: 'dribble',
      pos: { ...s.ball.pos }, deliberate: true, save: false }
    tick({}, { action: 'slide', edge: 'press', aim: xy(-1) })
    assert.equal(s.advantage.team, 0)
    const restart = { kind: 'direct', team: 0, pos: point(-52.08) }
    assert.deepEqual(s.advantage.decision.restart, restart)
    tick()
    assert.equal(s.phase, 'live')
    tick()
    assert.equal(s.lastTouch.tick, 0)
    assert.deepEqual(s.score, [0, 0])
    assert.equal(s.phase, 'stoppage')
    assert.deepEqual(s.restart, restart)
    assert.equal(s.advantage, null)
    tick()
    assert.equal(marker.yellow, 1)
    assert.equal(s.stats[1].fouls, 1)
    assert.equal(s.stats[1].yellowCards, 1)
    assert.deepEqual(s.events.filter(e => ['card', 'whistle', 'goal'].includes(e.type))
      .map(e => [e.type, e.tick, e.reason]), [
      ['card', 3, 'reckless challenge'], ['whistle', 3, 'advantage recalled']
    ])
  })

test('a defending challenge while power is in flight preserves the goal and only the applicable sanction',
  requires('sim-qa/match.mjs', 'integration/simulation.mjs'), async () => {
    const { matchFactory } = await import('../sim-qa/match.mjs')
    const { place, launch, xy, xyz } = await import('../sim-qa/support.mjs')
    const make = await matchFactory(42)
    for (const team of [0, 1]) for (const action of ['tackle', 'slide']) {
      const goalTick = team ? 36 : 37
      for (const x of [32, 38]) for (const at of [19, goalTick - 1, goalTick]) {
        const { s, teams, tick } = make()
        const sign = s.attack[team]
        const shooter = teams[team].find(p => p.position === 'FW')
        const marker = teams[1 - team].find(p => p.position === 'DF')
        const play = (a, b) => team ? tick(b, a) : tick(a, b)
        s.selected[team] = shooter.id
        s.selected[1 - team] = marker.id
        s.nextSelected = [...s.selected]
        place(shooter, 35 * sign, 0).facing = xy(sign)
        launch(s, xyz(35.6 * sign, 0.11))
        play({ action: 'power', held: 0.7, edge: 'release', aim: xy(sign) })
        while (s.tick < at - 1) tick()
        assert.equal(s.lastTouch.kind, 'power')
        assert.equal(s.lastTouch.tick, 1)
        assert.equal(s.possession, null)
        place(marker, x * sign, 5).facing = xy(sign)
        place(teams[team][7], (x + 0.65) * sign, 5).facing = xy(sign)
        play(null, { action, edge: 'press', aim: xy(sign) })
        if (at < goalTick) {
          assert.equal(s.advantage?.team, team)
          assert.equal(s.advantage.decision.restart.kind, x === 38 ? 'penalty' : 'direct')
          assert.equal(s.advantage.shot, false)
          assert.equal(marker.yellow, 0)
        }
        while (s.tick < goalTick + 2) tick()
        assert.deepEqual(s.score, team ? [0, 1] : [1, 0])
        assert.equal(s.advantage, null)
        assert.equal(s.stats[1 - team].fouls, 1)
        assert.equal(s.stats[1 - team].yellowCards, Number(action === 'slide'))
        assert.deepEqual(s.events.filter(e => e.type === 'card').map(e => [e.tick, e.playerId]),
          action === 'slide' ? [[goalTick, marker.id]] : [])
        assert.deepEqual(s.events.filter(e => e.type === 'goal').map(e => [e.tick, e.playerId]),
          [[goalTick, shooter.id]])
        assert.ok(!s.events.some(e => e.type === 'whistle'))
      }
    }
  })

test('the direction of an in-flight own goal identifies the beneficiary despite the shooter’s team',
  requires('sim-qa/match.mjs', 'integration/simulation.mjs'), async () => {
    const { matchFactory } = await import('../sim-qa/match.mjs')
    const { place, launch, xy, xyz } = await import('../sim-qa/support.mjs')
    const make = await matchFactory(42)
    for (const team of [0, 1]) {
      const { s, teams, tick } = make()
      const sign = s.attack[team]
      const shooter = teams[1 - team].find(p => p.position === 'FW')
      const victim = teams[team][7]
      const play = (a, b) => team ? tick(b, a) : tick(a, b)
      s.selected[team] = victim.id
      s.selected[1 - team] = shooter.id
      s.nextSelected = [...s.selected]
      place(shooter, 35 * sign, 0).facing = xy(sign)
      place(victim, 35.9 * sign, 1.2).facing = xy(sign)
      launch(s, xyz(35.62 * sign, 0.11))
      play(null, { action: 'power', held: 0.7, edge: 'release', aim: xy(sign), assist: 0 })
      while (s.tick < 38) play({ move: xy(0, -1) },
        s.tick === 37 ? { action: 'slide', edge: 'press', aim: xy(sign) } : null)
      assert.equal(s.lastTouch.playerId, shooter.id)
      assert.deepEqual(s.score, team ? [0, 1] : [1, 0])
      assert.equal(s.stats[1 - team].fouls, 1)
      assert.deepEqual(s.events.filter(e => e.type === 'goal').map(e => [e.tick, e.team, e.playerId]),
        [[38, team, undefined]])
      assert.ok(!s.events.some(e => e.type === 'whistle' || e.type === 'card'))
    }
  })

test('stale or interrupted strikes cannot defer a whistle, and a new save recalls the original foul', () => {
  for (const mode of ['stale', 'controlled', 'held', 'pass', 'block', 'high', 'wide', 'explicit stop',
    'dismissal', 'second yellow', 'save']) {
    const s = match({ tick: 20 })
    s.ball = { pos: ball(44), vel: { x: 25, y: 0, z: 0 }, spin: { x: 0, y: 0, z: 0 } }
    s.lastTouch = { ...touch('A', mode === 'pass' ? 'pass' : 'power', 0.1), tick: mode === 'stale' ? -120 : 19 }
    if (mode === 'controlled') s.possession = 1
    if (mode === 'held') s.ball.heldBy = 'K'
    if (mode === 'high') s.ball.vel.y = 20
    if (mode === 'wide') s.ball.vel.z = 20
    if (mode === 'second yellow') s.players[1].yellow = 1
    const foul = challenge({ pos: point(32, 5), reckless: true, dangerous: mode === 'dismissal',
      advantage: mode === 'explicit stop' ? false : undefined })
    const d = tick(s, [foul], mode === 'block' ? [touch('B', 'block', 0.2)] : [])
    if (mode === 'save') {
      assert.equal(d.type, 'advantage')
      assert.equal(s.advantage.shot, false)
      s.possession = 1
      const recalled = tick(s, [], [touch('K', 'catch', 0.35, ball(48))])
      assert.equal(recalled.reason, 'advantage recalled')
      assert.equal(recalled.t, 0.35)
      assert.deepEqual(recalled.restart, { kind: 'direct', team: 0, pos: foul.pos })
      assert.deepEqual(colors(recalled), ['yellow'])
      assert.equal(settlePeriodSanctions(s, null, {}), null)
    } else {
      assert.equal(d.type, 'restart', mode)
      assert.deepEqual(colors(d), mode === 'dismissal' ? ['red']
        : mode === 'second yellow' ? ['yellow', 'red'] : ['yellow'])
    }
  }
})

test('in-flight advantage respects actual frame rebounds, saves, misses and the direction of attack',
  requires('sim-qa/match.mjs', 'integration/simulation.mjs'), async () => {
    const { matchFactory } = await import('../sim-qa/match.mjs')
    const { launch, xyz } = await import('../sim-qa/support.mjs')
    const { updatePossession } = await import('../dribble/index.mjs')
    const make = await matchFactory(42)
    for (const x of [32, 38]) for (const mode of ['wide', 'wrong end', 'catch', 'block', 'post out', 'post in', 'indirect']) {
      const { s, teams, runner, marker, context, adjudicate, stepBall } = make()
      const sign = mode === 'wrong end' ? -1 : 1
      const z = mode === 'wide' ? 6 : mode === 'post out' ? 3.72 : mode === 'post in' ? 3.57 : 0
      launch(s, xyz(52.2 * sign, 1, z), xyz(30 * sign))
      s.tick = 10
      s.lastTouch = { ...touch(runner.id, 'power', 0.15), tick: 1, team: 0 }
      if (mode === 'indirect') s.lastRestart = { kind: 'indirect', team: 0, tick: 1,
        takerId: runner.id, t: 0.15, otherTouched: false }
      const ctx = context()
      ctx.evidence.push(challenge({ playerId: marker.id, victimId: runner.id,
        reckless: true, t: 0.1, pos: point(x, 5) }))
      if (mode === 'catch' || mode === 'block') {
        const playerId = mode === 'catch' ? teams[1].find(p => p.position === 'GK').id : marker.id
        ctx.contacts.push({ id: 'stop', kind: mode, playerId, team: 1, t: 0.3,
          pos: xyz(52.5, 1), vel: xyz(), radius: 0.1 })
      }
      stepBall(s, ctx)
      updatePossession(s, ctx)
      const d = adjudicate(ctx)
      if (mode.startsWith('post')) assert.ok(s.events.some(e => e.type === 'post'))
      if (mode === 'catch' || mode === 'block') assert.equal(ctx.touches[0].kind, mode)
      if (mode === 'post in') {
        assert.equal(d.type, 'advantage')
        const next = context()
        stepBall(s, next)
        updatePossession(s, next)
        assert.equal(adjudicate(next).type, 'goal')
      } else {
        assert.equal(d.restart.kind, x === 38 ? 'penalty' : 'direct', mode)
        assert.equal(s.score[0] + s.score[1], 0)
      }
      assert.equal(s.stats[1].fouls, 1)
      assert.equal(marker.yellow, 1)
    }
  })

function penaltyFlight() {
  const s = match({ tick: 18 })
  s.lastTouch = { ...touch('A', 'power', 0.15), tick: 1 }
  s.ball = { pos: ball(44), vel: { x: 25, y: 0, z: 0 }, spin: { x: 0, y: 0, z: 0 } }
  const offence = challenge({ pos: point(38, 5), reckless: true, t: 0.1 })
  const award = tick(s, [offence])
  assert.equal(award.type, 'advantage')
  assert.equal(s.advantage.decision.restart.kind, 'penalty')
  return { s, award }
}

test('only an existing strike may delay a penalty, and period settlement restores it exactly once', () => {
  for (const prior of [false, true]) {
    const { s, award } = penaltyFlight()
    const ctx = { dt: 1 / 60, evidence: [], touches: [] }
    const ruling = prior ? tick(s) : award
    assert.equal(finalizeSanctions(s, ruling, ctx), ruling)
    assert.ok(s.advantage)
    const result = settlePeriodSanctions(s, ruling, ctx)
    assert.equal(result.t, 1)
    assert.equal(result.offenceTick, prior ? 19 : undefined)
    assert.deepEqual(result.restart, { kind: 'penalty', team: 0, pos: point(41.5) })
    assert.deepEqual(colors(result), ['yellow'])
    assert.equal(ctx.advantageFoulTeam, undefined)
    assert.equal(settlePeriodSanctions(s, null, ctx), null)
  }
  for (const possession of [null, 0]) {
    const s = match({ possession })
    const d = tick(s, [challenge({ pos: point(38), clearChance: true })], [touch('A', 'power', 0.8)])
    assert.equal(d.restart.kind, 'penalty')
    assert.equal(s.advantage, null)
  }
})

test('a corner, miss, save, block or retained possession cannot replace a pending penalty',
  requires('referee/index.mjs'), async () => {
    const { decide } = await import('../referee/index.mjs')
    for (const mode of ['corner', 'throw', 'miss', 'catch', 'block', 'retained', 'new shot',
      'deflected goal', 'earlier offside', 'deadline']) {
      const { s } = penaltyFlight()
      const goal = mode === 'deflected goal' || mode === 'earlier offside'
      const out = mode === 'corner' || mode === 'miss'
      const start = mode === 'throw' ? ball(40, 34) : ball(52.5, out ? 6 : 0)
      const end = mode === 'throw' ? ball(40, 34.22) : goal || out ? ball(52.72, start.z) : start
      s.tick += mode === 'deadline' ? 120 : 1
      s.ball.pos = end
      const ctx = { dt: 1 / 60, evidence: [], prevBall: start, prevLastTouch: s.lastTouch,
        touches: [], path: [{ t: 0, pos: start }, { t: 1, pos: end }] }
      if (mode === 'corner' || mode === 'throw' || mode === 'block' || mode === 'deflected goal') {
        ctx.touches.push({ ...touch('B', 'block', 0.2, start), tick: s.tick, deliberate: false })
        s.ball.vel.x = -5
      } else if (mode === 'catch') {
        ctx.touches.push({ ...touch('K', 'catch', 0.2, start), tick: s.tick })
        s.ball.heldBy = 'K'
        s.possession = 1
      } else if (mode === 'retained') s.possession = 0
      else if (mode === 'new shot') ctx.touches.push({ ...touch('A', 'shot', 0.2, start), tick: s.tick })
      if (ctx.touches.length) s.lastTouch = ctx.touches[0]
      const offside = mode === 'earlier offside' ? { type: 'restart', team: 1, t: 0.05, reason: 'offside',
        restart: { kind: 'indirect', team: 1, pos: point(44) } } : null
      const candidate = evaluateFouls(s, ctx)
      const d = finalizeSanctions(s, decide(s, ctx, offside, candidate), ctx)
      if (mode === 'deflected goal') assert.equal(d.type, 'goal')
      else {
        assert.equal(d.reason, 'advantage recalled', mode)
        assert.equal(d.offenceTick, 19)
        assert.deepEqual(d.restart, { kind: 'penalty', team: 0, pos: point(41.5) })
        if (mode === 'deadline') assert.equal(d.t, 0.1)
        if (offside) assert.equal(d.t, offside.t)
      }
      assert.deepEqual(colors(d), ['yellow'])
      assert.equal(s.advantage, null)
      assert.equal(settlePeriodSanctions(s, null, ctx), null)
    }
  })

test('offside recalls the prior penalty at involvement and excludes later misconduct',
  requires('sim-qa/match.mjs', 'integration/simulation.mjs'), async () => {
    const { matchFactory } = await import('../sim-qa/match.mjs')
    const { place, launch, xy, xyz } = await import('../sim-qa/support.mjs')
    const make = await matchFactory(42)
    for (const team of [0, 1]) for (const [offset, later, expiry] of [
      [0, false, false], [0.205, false, false], [0.125, true, false], [0, true, true]
    ]) {
      const { s, teams, tick, context, stepBall, adjudicate } = make()
      const sign = s.attack[team]
      const shooter = teams[team].find(p => p.position === 'FW')
      const marker = teams[1 - team].find(p => p.position === 'DF')
      const runner = teams[team][6]
      const play = (a, b) => team ? tick(b, a) : tick(a, b)
      s.selected[team] = shooter.id
      s.selected[1 - team] = marker.id
      s.nextSelected = [...s.selected]
      place(shooter, 35 * sign, 0).facing = xy(sign)
      place(runner, 46 * sign, 5)
      launch(s, xyz(35.62 * sign, 0.11))
      play({ action: 'power', held: 0.7, edge: 'release', aim: xy(sign) })
      while (s.tick < 18) tick()
      place(marker, 38 * sign, 5).facing = xy(sign)
      place(teams[team][7], 38.65 * sign, 5).facing = xy(sign)
      play(null, { action: 'slide', edge: 'press', aim: xy(sign) })
      while (s.tick < 21) tick()
      const earned = { playerId: marker.id, color: 'yellow', reason: 'reckless challenge' }
      assert.equal(s.advantage.tick, 19)
      assert.deepEqual(s.advantage.delayed, earned)
      if (expiry) s.clock = 2700
      const ctx = context()
      const { x, y, z } = s.ball.pos
      ctx.contacts.push({ id: 'block', playerId: runner.id, team, kind: 'block', t: 0,
        pos: xyz(x + sign * 0.32, y, z + offset), radius: 0.1, vel: xyz() })
      if (later) ctx.evidence.push(challenge({ playerId: teams[1 - team][4].id, team: 1 - team,
        victimId: shooter.id, t: 0.85, force: 1 }))
      stepBall(s, ctx)
      const d = adjudicate(ctx)
      assert.equal(d.reason, 'advantage recalled')
      assert.equal(d.offenceTick, 19)
      assert.equal(d.t, ctx.touches[0].t)
      assert.ok(d.t < 0.85)
      assert.deepEqual(d.restart, { kind: 'penalty', team, pos: point(41.5 * sign) })
      assert.deepEqual(d.cards, [earned])
      assert.equal(s.phase, 'stoppage')
      assert.equal(s.penaltyExtended, expiry)
      assert.equal(s.stats[1 - team].fouls, 1)
      assert.equal(s.stats[1 - team].yellowCards, 1)
      assert.deepEqual(s.events.filter(e => e.type === 'card').map(e => [e.tick, e.playerId]), [[22, marker.id]])
      assert.equal(s.advantage, null)
      assert.equal(settlePeriodSanctions(s, null, ctx), null)
    }
  })

test('a same-tick offside cuts off fresh misconduct but preserves previously queued sanctions',
  requires('referee/index.mjs'), async () => {
    const { decide } = await import('../referee/index.mjs')
    for (const t of [0.05, 0.25]) {
      const { s, award } = penaltyFlight()
      const queued = { playerId: 'A', color: 'yellow', reason: 'reckless challenge' }
      s.discipline.cards.push(queued)
      const ctx = { dt: 1 / 60, touches: [], path: [] }
      const offside = { type: 'restart', team: 1, t, reason: 'offside',
        restart: { kind: 'indirect', team: 1, pos: point(44) } }
      const d = finalizeSanctions(s, decide(s, ctx, offside, award), ctx)
      assert.equal(d.reason, t < award.t ? 'offside' : 'advantage recalled')
      assert.equal(d.restart.kind, t < award.t ? 'indirect' : 'penalty')
      assert.equal(d.offenceTick, undefined)
      assert.deepEqual(d.cards.map(c => c.playerId), t < award.t ? ['A'] : ['A', 'B'])
      assert.equal(settlePeriodSanctions(s, null, ctx), null)
    }
  })

test('offside recalls only a preceding unfulfilled foul against the attacking side', () => {
  for (const team of [0, 1]) for (const prior of [true, false]) {
    for (const shotAt of [null, 0.4, 0.5, 0.6]) {
      const s = match({ possession: team })
      const ctx = { dt: 1 / 60, touches: [], evidence: [] }
      const event = challenge({ playerId: team ? 'A' : 'B', team: 1 - team, victimId: team ? 'B' : 'A',
        pos: point(12, 4), t: 0.2, reckless: true })
      if (prior) tick(s, [event])
      else ctx.evidence.push(event)
      s.tick++
      if (shotAt !== null) ctx.touches.push(touch(event.victimId, 'header', shotAt))
      evaluateFouls(s, ctx)
      const offside = { type: 'restart', team: 1 - team, t: 0.5, reason: 'offside',
        restart: { kind: 'indirect', team: 1 - team, pos: point(35) } }
      const recall = recallForOffside(s, offside, ctx)
      // A header at the involvement instant is itself offside.
      if (shotAt === 0.4) assert.equal(recall, null)
      else {
        assert.equal(recall.t, offside.t)
        assert.equal(recall.offenceTick, prior ? 1 : undefined)
        assert.deepEqual(recall.restart, { kind: 'direct', team, pos: event.pos })
      }
      const d = finalizeSanctions(s, recall ?? offside, ctx)
      assert.deepEqual(colors(d), ['yellow'])
      assert.equal(settlePeriodSanctions(s, null, ctx), null)
    }
  }
  for (const mode of ['realised', 'expired', 'other team']) {
    const s = match({ possession: 0 })
    tick(s, [challenge({ reckless: true })], mode === 'realised' ? [touch('A', 'power', 0.7)] : [])
    s.tick += mode === 'expired' ? 120 : 1
    const team = mode === 'other team' ? 0 : 1
    const offside = { type: 'restart', team, t: 0.5, reason: 'offside',
      restart: { kind: 'indirect', team, pos: point(30) } }
    assert.equal(recallForOffside(s, offside, { dt: 1 / 60, touches: [] }), null)
  }
})

test('an earlier second touch keeps earned misconduct even when a later penalty recall loses',
  requires('referee/index.mjs'), async () => {
    const { decide } = await import('../referee/index.mjs')
    const { s } = penaltyFlight()
    s.tick++
    s.lastRestart = { kind: 'direct', team: 0, tick: 1, t: 0.15, takerId: 'A', otherTouched: false }
    const hit = { ...touch('A', 'block', 0.2), tick: s.tick, deliberate: false }
    const ctx = { dt: 1 / 60, path: [], touches: [hit], evidence: [challenge({ t: 0.85, force: 1 })] }
    const candidate = evaluateFouls(s, ctx)
    assert.deepEqual(colors(candidate), ['yellow', 'red'])
    const d = finalizeSanctions(s, decide(s, ctx, null, candidate), ctx)
    assert.equal(d.reason, 'secondTouch')
    assert.deepEqual(colors(d), ['yellow'])
    assert.equal(settlePeriodSanctions(s, null, ctx), null)
  })

test('a prior block keeps the original strike live through an off-ball slide at either end',
  requires('sim-qa/match.mjs', 'integration/simulation.mjs'), async () => {
    const { matchFactory } = await import('../sim-qa/match.mjs')
    const { place, launch, xy, xyz } = await import('../sim-qa/support.mjs')
    const make = await matchFactory(42)
    for (const team of [0, 1]) for (const saved of [false, true]) {
      const goalTick = saved ? [85, 86][team] : [42, 39][team]
      const blockTick = saved ? [35, 37][team] : 33
      let baseline
      const cases = [[null], ['penalty'], ['direct']]
      if (!saved) cases.push(['penalty', 34], ['direct', 34], ['penalty', goalTick, 1.38], ['penalty', goalTick, 1.42])
      for (const [kind, at = goalTick, gap = 0.65] of cases) {
        const { s, teams, tick } = make()
        const sign = s.attack[team]
        const runner = teams[team].find(p => p.position === 'FW')
        const marker = teams[1 - team].find(p => p.position === 'DF')
        const play = (a, b) => team ? tick(b, a) : tick(a, b)
        s.selected[team] = runner.id
        s.selected[1 - team] = marker.id
        s.nextSelected = [...s.selected]
        place(runner, 35 * sign, 0)
        if (saved) {
          place(teams[1 - team][0], 52 * sign, 0)
          place(marker, team ? -50.7 : 51, team ? -0.5 : -0.35)
        } else place(marker, 51.5 * sign, 0.3)
        launch(s, xyz(35.62 * sign, 0.11))
        play({ action: 'power', held: 0.7, edge: 'release', aim: xy(sign) })
        while (s.tick < at - 1) tick()
        if (saved) {
          assert.deepEqual(s.events.filter(e => e.type === 'save').map(e => [e.kind, e.tick]),
            [['parry', team ? 33 : 34]])
        }
        const block = structuredClone(s.lastTouch)
        assert.deepEqual([block.kind, block.tick, block.playerId, block.deliberate], ['block', blockTick, marker.id, false])
        if (kind) {
          if (kind === 'direct') place(marker, 32 * sign, 5)
          marker.facing = xy(0, 1)
          place(teams[team][7], marker.pos.x, marker.pos.z + gap).facing = xy(0, 1)
          play(null, { action: 'slide', edge: 'press', aim: xy(0, 1) })
          if (at < goalTick) {
            assert.equal(s.advantage?.decision.restart.kind, kind)
            assert.equal(s.advantage.shot, false)
          }
        }
        while (s.tick < goalTick) tick()
        baseline ??= { ...s.ball.pos }
        assert.deepEqual(s.ball.pos, baseline)
        assert.deepEqual(s.lastTouch, block)
        assert.deepEqual(s.score, team ? [0, 1] : [1, 0])
        assert.equal(s.restart.kind, 'kickoff')
        assert.deepEqual(s.events.filter(e => e.type === 'goal').map(e => [e.team, e.playerId]), [[team, undefined]])
        assert.equal(s.discipline.flight, undefined)
        tick()
        // At 1.42 m the slide arrives after the whole ball has crossed.
        const penalised = kind !== null && gap !== 1.42
        assert.deepEqual(s.events.filter(e => e.type === 'card').map(e => e.playerId), penalised ? [marker.id] : [])
        assert.equal(s.stats[1 - team].fouls, Number(penalised))
        assert.equal(s.stats[1 - team].yellowCards, Number(penalised))
      }
    }
  })

// The shooter can be heading for their own goal. The live path decides the beneficiary.
function deflectedStrike(shooter = 'B') {
  const s = match({ tick: 2 })
  s.lastTouch = { ...touch(shooter, 'power', 0.4), tick: 1 }
  s.ball = { pos: ball(44), vel: { x: 25, y: 0, z: 0 }, spin: { x: 0, y: 0, z: 0 } }
  const block = { ...touch('B', 'block', 0.3), deliberate: false, tick: 2 }
  assert.equal(flightStep(s, [block]), null)
  return JSON.parse(JSON.stringify(s))
}

function flightStep(s, touches = [], evidence = []) {
  const ctx = { dt: 1 / 60, prevLastTouch: s.lastTouch, prevBall: s.ball.pos, touches, evidence }
  if (touches.length) s.lastTouch = touches.at(-1)
  return evaluateFouls(s, ctx)
}

test('chained parries and passive contacts survive JSON recovery without refreshing the shot deadline', () => {
  for (const shooter of ['A', 'B']) for (const t of [0.399, 0.4, 0.401]) {
    const s = deflectedStrike(shooter)
    s.tick = 120
    const parry = { ...touch('K', 'parry', 0.1), tick: 120 }
    assert.equal(flightStep(s, [parry, { ...touch('B', 'body', 0.9), deliberate: false, tick: 120 }]), null)
    const recovered = JSON.parse(JSON.stringify(s))
    assert.deepEqual(recovered.discipline.flight, { tick: 1, t: 0.4 })
    recovered.tick++
    const d = flightStep(recovered, [], [challenge({ t, pos: point(38, 5) })])
    assert.equal(d.type, t < 0.4 ? 'advantage' : 'restart')
    assert.equal(recovered.discipline.flight, undefined)
  }
})

test('interruption of a masked shot cannot revive it on a later loose ball', () => {
  for (const mode of ['catch', 'pass', 'dribble', 'controlled', 'held', 'dead', 'settled', 'wide']) {
    const s = deflectedStrike()
    s.tick++
    if (mode === 'controlled') s.possession = 0
    if (mode === 'held') s.ball.heldBy = 'K'
    if (mode === 'dead') s.phase = 'stoppage'
    if (mode === 'settled') finalizeSanctions(s, { type: 'restart', team: 1, t: 0.4 }, {})
    if (mode === 'wide') s.ball.vel.z = 20
    const hits = ['catch', 'pass', 'dribble'].includes(mode)
      ? [{ ...touch(mode === 'catch' ? 'K' : 'A', mode, 0.5), tick: s.tick }] : []
    assert.equal(flightStep(s, hits), null)
    if (mode !== 'wide') assert.equal(s.discipline.flight, undefined, mode)
    s.phase = 'live'
    s.possession = s.ball.heldBy = null
    s.tick++
    const d = flightStep(s, [{ ...touch('B', 'block', 0.1), deliberate: false, tick: s.tick }],
      [challenge({ pos: point(38, 5) })])
    assert.equal(d.restart.kind, 'penalty', mode)
  }
})

test('a prior parry keeps a penalty pending until a catch, with one sanction on recall', () => {
  const s = deflectedStrike()
  s.tick++
  const parry = { ...touch('K', 'parry', 0.1), tick: s.tick }
  assert.equal(flightStep(s, [parry]), null)
  s.tick++
  const foul = challenge({ pos: point(39, 3), reckless: true })
  assert.equal(flightStep(s, [], [foul]).type, 'advantage')
  assert.equal(s.advantage.shot, false)
  s.tick++
  const caught = { ...touch('K', 'catch', 0.6), tick: s.tick }
  s.ball.heldBy = 'K'
  const d = flightStep(s, [caught])
  assert.equal(d.reason, 'advantage recalled')
  assert.equal(d.offenceTick, s.tick - 1)
  assert.equal(d.t, caught.t)
  assert.equal(d.restart.kind, 'penalty')
  assert.deepEqual(d.pos, foul.pos)
  assert.deepEqual(colors(finalizeSanctions(s, d, {})), ['yellow'])
  assert.equal(settlePeriodSanctions(s, null, {}), null)
  assert.equal(s.discipline.flight, undefined)
})

test('same-tick shot and deflection use only deliberate play before the foul, with real crossing order', () => {
  for (const at of [0.2, 0.6, 0.9]) {
    const s = match({ tick: 1 })
    s.ball.pos = ball(52.4)
    const power = { ...touch('A', 'power', 0.2), tick: 1 }
    const block = { ...touch('B', 'block', 0.7), tick: 1, deliberate: false }
    assert.equal(flightStep(s, [power, block]), null)
    assert.deepEqual(s.discipline.flight, { tick: 1, t: 0.2 })
    s.tick++
    const pass = { ...touch('B', 'pass', at), tick: s.tick }
    const foul = challenge({ pos: point(39, 3), t: 0.4 })
    const ctx = { dt: 1 / 60, prevLastTouch: block, prevBall: s.ball.pos,
      path: [{ t: 0, pos: ball(52.4) }, { t: 1, pos: ball(52.7) }], touches: [pass], evidence: [foul] }
    s.lastTouch = pass
    const d = evaluateFouls(s, ctx)
    // The .7 crossing comes before only the final clearance.
    assert.equal(d.type, at === 0.9 ? 'advantage' : 'restart')
    assert.equal(s.discipline.flight, undefined)
  }
})

/**
 * The lightweight fixtures gain discipline memory on the first tick.
 * Settlement only writes advantageFoulTeam to their empty context, and
 * synthetic restart rulings can omit the reason. The full match fixture
 * also supplies restart preparation and booking statistics.
 * @import {Context, Decision, Player, Restart, State, Team} from '../contracts/index.mjs'
 * @import {Call, Memory, Ruling} from '../discipline/index.mjs'
 * @typedef {Pick<Player, 'id'|'team'|'position'|'pos'|'vel'|'facing'|'yellow'|'red'> &
 *   {recovery?:number}} KeeperTestPlayer
 * @typedef {Pick<State, 'tick'|'phase'|'lastTouch'|'advantage'|'penaltyExtended'> & {
 *   players:KeeperTestPlayer[], ball:Pick<State['ball'], 'pos'|'vel'|'heldBy'>,
 *   discipline?:Memory}} SettlementInput
 * @typedef {SettlementInput & {discipline:Memory}} KeeperFixture
 * @typedef {Pick<Context, 'advantageFoulTeam'>} SettlementContext
 * @typedef {Omit<Decision, 'reason'> & {reason?:string}} TestRuling
 * @typedef {<D extends TestRuling|null>(s:SettlementInput, d:D, ctx:SettlementContext) => D} FinalizeFixture
 * @typedef {(s:SettlementInput, d:Ruling|null, ctx:SettlementContext) => Ruling|null} EndFixture
 * @typedef {Call & {restart:Restart}} RestartCall
 * @typedef {Restart & {preparedTick?:number}} PreparedRestart
 * @typedef {NonNullable<Memory['shove']>} Shove
 * @typedef {State & {discipline:Memory, restart:PreparedRestart|null,
 *   stats:[{fouls:number,yellowCards:number},{fouls:number,yellowCards:number}]}} KeeperMatch
 */

// C05 pair measurements before collision response, in metres and m/s.
function keeperContact(fields = {}) {
  return { type: 'keeperContact', playerId: 'B', team: 1, victimId: 'H',
    pos: point(-48.868211, -1.382), t: 0.044806, depth: 0.075669,
    playerIn: 4.619825, keeperIn: 0, speed: 5.540816, drive: 0.833781, moveStrength: 1, ...fields }
}

function holdingKeeper() {
  const s = /** @type {SettlementInput} */ (match({ possession: 0 }))
  assert.equal(tick(s, [], [touch('H', 'catch', 0.5, ball(-49))]), null)
  return /** @type {KeeperFixture} */ (s)
}

test('held keeper charge needs actual penetration, inward command and attributable motion', () => {
  for (const fields of [
    { depth: 0 }, { depth: -0.01 }, { playerIn: 0, drive: 0 }, // tangent or coincident centres
    { playerIn: 0, speed: 0, drive: 0, keeperIn: 2 }, // keeper runs into a stationary opponent
    { playerIn: 1.728314, speed: 1.728314, drive: 0 }, // neutral player pushed by a third player
    { playerIn: 5.649, speed: 5.705, drive: 0 }, // coasting or recovery-locked
    { drive: 0.35 }, { playerIn: 0.8, speed: 4 }, // cutting across or turning late
    { playerIn: -2 }, { keeperIn: 5 }, { keeperIn: -5 }, // retreat, keeper initiative or separating
    { playerIn: 0.214292, speed: 0.259325, drive: 0.873728 }, // residual pressure
    { team: 0 }, { victimId: 'A' }, { victimId: 'K' }, { speed: undefined }, { t: NaN }
  ]) {
    assert.equal(tick(holdingKeeper(), [keeperContact(fields)]), null, JSON.stringify(fields))
  }
  const s = holdingKeeper()
  s.players[1].recovery = 0.267 // the impact itself caused the stumble
  const charge = keeperContact({ t: 0, speed: 9.1, playerIn: 9 })
  const d = /** @type {RestartCall} */ (tick(s, [charge]))
  assert.deepEqual(d.restart, { kind: 'direct', team: 0, pos: charge.pos })
  assert.equal(d.t, 0)
  assert.deepEqual(d.cards, [])
})

test('a fresh catch, loose save or released ball cannot establish continued keeper control', () => {
  for (const kind of ['catch', 'parry', 'punch', 'tip']) {
    assert.equal(tick(match(), [keeperContact()], [touch('H', kind, 0.2, ball(-49))]), null)
  }
  for (const t of [0, 0.565436, 0.693108]) {
    const s = holdingKeeper()
    const body = { ...touch('B', 'body', t, ball(-49)), deliberate: false }
    assert.equal(tick(s, [keeperContact()], [touch('H', 'throw', 0, ball(-49)), body]), null)
    assert.equal(s.lastTouch, body)
    assert.equal(s.discipline.control, null)
  }
})

test('only a settled stoppage ends the keeper countdown, including on immediate restore', () => {
  const s = holdingKeeper()
  s.tick = 264
  assert.equal(/** @type {FinalizeFixture} */ (finalizeSanctions)(s, tick(s), {}), null)
  const cue = { kind: 'keeper', team: 0, seconds: 4 }
  assert.deepEqual(s.discipline.countdown, cue)
  const control = { ...s.discipline.control }
  /** @type {KeeperFixture} */
  const continued = JSON.parse(JSON.stringify(s))
  const advantage = /** @type {Decision} */ (tick(continued, [keeperContact({ clearChance: true })]))
  assert.equal(/** @type {FinalizeFixture} */ (finalizeSanctions)(continued, advantage, {}).type, 'advantage')
  assert.deepEqual(continued.discipline.countdown, cue)
  assert.deepEqual(continued.discipline.control, control)
  ;/** @type {EndFixture} */ (settlePeriodSanctions)(continued, null, {})
  assert.equal(continued.discipline.countdown, null)
  assert.equal(continued.discipline.control, null)

  for (const earlier of [false, true]) {
    /** @type {KeeperFixture} */
    const live = JSON.parse(JSON.stringify(s))
    const charge = /** @type {RestartCall} */ (tick(live, [keeperContact()]))
    assert.equal(charge.restart.kind, 'direct')
    assert.deepEqual(live.discipline.countdown, cue)
    /** @type {TestRuling} */
    const winner = earlier ? { type: 'restart', team: 1, t: 0.01,
      restart: { kind: 'indirect', team: 1, pos: point(-46) } } : charge
    assert.deepEqual(/** @type {FinalizeFixture} */ (finalizeSanctions)(live, winner, {}), winner)
    /** @type {KeeperFixture} */
    const restored = JSON.parse(JSON.stringify(live))
    assert.equal(restored.discipline.countdown, null)
    assert.equal(restored.discipline.control, null)
  }
})

test('settling keeper control leaves throw and goal kick countdowns alone', () => {
  for (const kind of ['throw', 'goalKick']) {
    const s = /** @type {KeeperFixture & ReturnType<typeof match>} */ (
      match({ phase: 'restart', restart: { kind, team: 0, pos: point(-49) } }))
    tick(s, [{ type: 'delay' }])
    const delay = { ...s.discipline.delay }
    ;/** @type {EndFixture} */ (settlePeriodSanctions)(s, null, {})
    assert.deepEqual(s.discipline.countdown, { kind, team: 0, seconds: 5 })
    assert.deepEqual(s.discipline.delay, delay)
  }
})

test('keeper charges compete with the eight-second limit and separate misconduct in time order', () => {
  for (const t of [0.4, 0.6]) {
    const s = holdingKeeper()
    s.tick = 480
    const d = /** @type {RestartCall} */ (tick(s, [keeperContact({ t })]))
    assert.equal(d.restart.kind, t < 0.5 ? 'direct' : 'corner')
    assert.equal(d.team, t < 0.5 ? 0 : 1)
    assert.ok(Math.abs(d.t - Math.min(t, 0.5)) < 1e-12)
    assert.equal(/** @type {FinalizeFixture} */ (finalizeSanctions)(s, d, {}), d)
    assert.equal(s.discipline.control, null)
    assert.equal(s.discipline.countdown, null)
  }
  const charge = keeperContact({ t: 0.4 })
  for (const t of [0.3, 0.4, 0.5]) for (const reverse of [false, true]) {
    const reports = [charge, challenge({ t, dangerous: true, advantage: false })]
    const d = /** @type {RestartCall} */ (tick(holdingKeeper(), reverse ? reports.reverse() : reports))
    assert.equal(d.t, Math.min(0.4, t))
    assert.deepEqual(colors(d), t <= 0.4 ? ['red'] : [])
  }
  const booked = holdingKeeper()
  booked.players[1].yellow = 1
  assert.deepEqual(colors(tick(booked, [keeperContact({ reckless: true })])), ['yellow', 'red'])
  const s = holdingKeeper()
  assert.equal(/** @type {Decision} */ (tick(s, [keeperContact({ clearChance: true, reckless: true })])).type, 'advantage')
  assert.deepEqual(colors(/** @type {FinalizeFixture} */ (finalizeSanctions)(
    s, { type: 'restart', team: 0, t: 1 }, {})), ['yellow'])
  assert.equal(/** @type {EndFixture} */ (settlePeriodSanctions)(s, null, {}), null)
})

test('Ves and Kes held-contact reports at either end produce one defending free kick at the contact',
  requires('sim-qa/match.mjs', 'integration/simulation.mjs'), async () => {
    const { matchFactory } = await import('../sim-qa/match.mjs')
    const { place, xyz } = await import('../sim-qa/support.mjs')
    const make = await matchFactory(42)
    for (const team of /** @type {Team[]} */ ([0, 1])) for (const id of ['VGR-ves', 'VGR-kes']) {
      const { s, teams, context, adjudicate, tick } =
        /** @type {ReturnType<typeof make> & {s:KeeperMatch}} */ (make())
      const keeper = teams[team][0]
      const opponent = team ? teams[0][9] : /** @type {Player} */ (teams[1].find(p => p.id === id))
      const sign = s.attack[team]
      const report = keeperContact({ playerId: opponent.id, team: opponent.team, victimId: keeper.id,
        ...(id === 'VGR-kes' ? { pos: point(-48.369024, 1.76501), t: 0.80421, depth: 0.017123,
          playerIn: 5.236761, speed: 5.571429, drive: 0.939932 } : {}) })
      report.pos.x *= sign
      place(keeper, report.pos.x - 0.56 * sign, report.pos.z)
      place(opponent, report.pos.x + 0.1 * sign, report.pos.z)
      s.ball.pos = xyz(keeper.pos.x + 0.36 * sign, 1.1, keeper.pos.z)
      s.ball.heldBy = keeper.id
      s.possession = team
      s.lastTouch = { ...touch(keeper.id, 'catch', 0.5, s.ball.pos), team, tick: 0 }
      assert.equal(adjudicate(context()), null)
      s.tick += 263
      const ctx = /** @type {Context} */ (context())
      ctx.evidence.push(report, { ...report })
      const d = /** @type {RestartCall} */ (adjudicate(ctx))
      assert.deepEqual([d.t, d.playerId, d.cards], [report.t, opponent.id, []])
      assert.deepEqual(s.restart, { kind: 'direct', team, pos: report.pos })
      const restored = JSON.parse(JSON.stringify(s))
      assert.equal(restored.discipline.countdown, null)
      assert.equal(restored.discipline.control, null)
      for (let i = 0; i < 40 && !s.restart?.preparedTick; i++) tick()
      assert.ok(/** @type {PreparedRestart} */ (s.restart).preparedTick)
      assert.deepEqual(s.ball.pos, xyz(report.pos.x, 0.11, report.pos.z))
      assert.equal(s.ball.heldBy, null)
      assert.equal(s.discipline.control, null)
      assert.equal(s.events.filter(e => e.type === 'whistle').length, 1)
      assert.equal(s.stats[opponent.team].fouls, 1)
      assert.equal(s.stats[opponent.team].yellowCards, 0)
      assert.deepEqual(s.score, [0, 0])
    }
  })

function approachingKeeper() {
  const s = holdingKeeper()
  const p = s.players[1]
  p.pos = point(-48)
  p.vel = point(-1)
  return s
}

/** @param {number} preIn @param {number} targetIn */
function approach(preIn, targetIn, deltaIn = 0, playerId = 'B') {
  return { type: 'keeperApproach', playerId, team: 1, victimId: 'H', preIn, targetIn, deltaIn }
}

test('held charges measure analog direction separately from strength and require meaningful drive', () => {
  for (const moveStrength of [0.70, 0.85, 1]) {
    const drive = moveStrength * Math.SQRT1_2
    const contact = keeperContact({ moveStrength, drive })
    assert.equal(/** @type {RestartCall} */ (tick(holdingKeeper(), [contact])).restart.kind, 'direct')
    assert.equal(tick(holdingKeeper(), [{ ...contact, drive: drive - 1e-6 }]), null)
  }
  for (const moveStrength of [undefined, NaN, 0, 0.05, 2]) {
    assert.equal(tick(holdingKeeper(), [keeperContact({ moveStrength })]), null)
  }
  const floor = 0.5 / 9.5
  const contact = keeperContact({ drive: floor, moveStrength: floor, playerIn: 0.5, speed: 0.5 })
  assert.equal(/** @type {RestartCall} */ (tick(holdingKeeper(), [contact])).restart.kind, 'direct')
  assert.equal(tick(holdingKeeper(), [{ ...contact, drive: floor - 1e-6 }]), null)
})

test('prior inward impulse suppresses only excess speed, even when the approach has no further impacts', () => {
  for (const [before, gain, speed] of [[0, 0.771586, 0.597526], [0.307687, 0.402979, 0.53175]]) {
    let s = approachingKeeper()
    assert.equal(tick(s, [approach(before, 0.29366, gain)]), null)
    assert.deepEqual(s.discipline.shove, { tick: s.tick, ids: ['B'] })
    s = JSON.parse(JSON.stringify(s))
    for (let i = 0; i < 10; i++) assert.equal(tick(s, [approach(0.65, 0.29366)]), null)
    const contact = keeperContact({ moveStrength: 0.053, drive: 0.053, speed, playerIn: speed })
    assert.equal(tick(s, [contact, approach(speed, 0.29366)]), null)
    assert.equal(tick(s, [approach(speed, 0.29366), contact]), null)
    const d = /** @type {RestartCall} */ (tick(s, [{ ...contact, drive: 0.15, moveStrength: 0.15 }, approach(speed, speed)]))
    assert.equal(d.restart.kind, 'direct')
    assert.deepEqual(d.cards, [])
    assert.equal(s.discipline.shove, undefined)
  }
})

test('a later push cannot rewrite a current contact or cancel another player’s charge', () => {
  for (const reverse of [false, true]) {
    const s = approachingKeeper()
    s.players.push({ ...player('C', 1, 'FW', -48), vel: point(-1) })
    const events = [approach(0, 0, 1.4), approach(0, 0, 1.5, 'C')]
    tick(s, events)
    assert.deepEqual(/** @type {Shove} */ (s.discipline.shove).ids, ['B', 'C'])
    const contact = keeperContact({ playerIn: 1, speed: 1 })
    const reports = [contact, approach(1, 0.3, -0.8), { ...contact, playerId: 'C', t: 0.8 },
      approach(1, 1.1, 0, 'C')]
    const d = /** @type {RestartCall} */ (tick(s, reverse ? reports.reverse() : reports))
    assert.equal(d.playerId, 'C')
    assert.equal(d.t, 0.8)
    assert.equal(s.discipline.shove, undefined)
  }
})

test('keeper shove history needs consecutive evidence for the same live holder and opponent', () => {
  for (const reset of ['missing', 'gap', 'drop', 'response', 'red', 'removed', 'holder', 'release', 'stop', 'period', 'dead']) {
    const s = approachingKeeper()
    tick(s, [approach(0, 0, 1.4)])
    assert.ok(s.discipline.shove)
    if (reset === 'gap') s.tick++
    if (reset === 'response') s.players[1].vel = point(-0.49)
    if (reset === 'red') s.players[1].red = true
    if (reset === 'removed') s.players.splice(1, 1)
    if (reset === 'dead') s.phase = 'stoppage'
    if (reset === 'holder') {
      s.players[3].red = true
      s.players.push(player('H2', 0, 'GK', -49))
      s.ball.heldBy = 'H2'
    }
    if (reset === 'release') s.ball.heldBy = null
    if (reset === 'stop') /** @type {FinalizeFixture} */ (finalizeSanctions)(
      s, { type: 'restart', team: 0, t: 0 }, {})
    else if (reset === 'period') /** @type {EndFixture} */ (settlePeriodSanctions)(s, null, {})
    else tick(s, reset === 'missing' ? [] : [{ ...approach(reset === 'drop' ? 0.49 : 1, 0.3),
      victimId: s.ball.heldBy }])
    assert.equal(s.discipline.shove, undefined, reset)
  }
})

test('missing approach evidence or invalid history cannot excuse an active charge', () => {
  for (const ids of [null, 'B', {}, [null, 'B']]) {
    /** @type {Omit<KeeperFixture, 'discipline'> & {discipline:{shove?:{tick:number, ids:unknown}}}} */
    const s = approachingKeeper()
    s.discipline.shove = { tick: s.tick, ids }
    const contact = keeperContact({ playerIn: 1, speed: 1 })
    assert.equal(/** @type {RestartCall} */ (tick(s, [contact, approach(1, 0.3)])).restart.kind, 'direct')
    assert.equal(s.discipline.shove, undefined)
  }
  for (const reports of [[], [approach(1, NaN)], [approach(1, 0.3, NaN)]]) {
    const s = approachingKeeper()
    tick(s, [approach(0, 0, 1.4)])
    const contact = keeperContact({ playerIn: 1, speed: 1 })
    assert.equal(/** @type {RestartCall} */ (tick(s, [contact, ...reports])).restart.kind, 'direct')
    assert.equal(s.discipline.shove, undefined)
  }
})

test('prior shove survives continuing advantage, then expires on the eight-second whistle', () => {
  const s = approachingKeeper()
  s.tick = 478
  tick(s, [approach(0, 0, 1.4)])
  const contact = keeperContact({ playerIn: 1, speed: 1, drive: 0.053, moveStrength: 0.053 })
  const reports = [contact, approach(1, 0.3)]
  const advantage = /** @type {Decision} */ (tick(s, [...reports, challenge({ reckless: true, clearChance: true })]))
  assert.equal(/** @type {FinalizeFixture} */ (finalizeSanctions)(s, advantage, {}).type, 'advantage')
  assert.deepEqual(/** @type {Shove} */ (s.discipline.shove).ids, ['B'])
  const d = /** @type {FinalizeFixture} */ (finalizeSanctions)(s, /** @type {RestartCall} */ (tick(s, reports)), {})
  assert.equal(d.restart.kind, 'corner')
  assert.deepEqual(colors(d), ['yellow'])
  assert.equal(s.discipline.shove, undefined)
  assert.equal(s.discipline.countdown, null)
  assert.equal(/** @type {EndFixture} */ (settlePeriodSanctions)(s, null, {}), null)
})

test('a concurrent assisting impulse cannot erase an already active charge', () => {
  // Seed 42 at tick 601. Ves is already charging when Dem makes contact.
  const s = approachingKeeper()
  const speed = 1.21343537414966
  const contact = keeperContact({ playerIn: speed, speed, drive: 0.7, moveStrength: 0.7, t: 0.541205 })
  const d = /** @type {RestartCall} */ (tick(s, [approach(speed, 3.878571, 1.283997), contact]))
  assert.equal(d.restart.kind, 'direct')
  assert.equal(d.t, contact.t)
  assert.deepEqual(d.cards, [])
  assert.equal(s.discipline.shove, undefined)
})

test('repeated assistance carries through a second push and ends on a voluntary approach', () => {
  const s = approachingKeeper()
  tick(s, [approach(0, 0, 1.23895)])
  tick(s, [approach(1.09, 0.29)])
  tick(s, [approach(0.93705, 0.28473, 1.01682)])
  const contact = keeperContact({ speed: 1.78189, playerIn: 1.78189, drive: 0.053, moveStrength: 0.053 })
  assert.equal(tick(s, [contact, approach(contact.speed, 0.28619)]), null)
  assert.deepEqual(/** @type {Shove} */ (s.discipline.shove).ids, ['B'])
  tick(s, [approach(1.5, 3)])
  assert.equal(s.discipline.shove, undefined)
  assert.equal(/** @type {RestartCall} */ (tick(s, [contact, approach(contact.speed, 0.28619)])).restart.kind, 'direct')
})
