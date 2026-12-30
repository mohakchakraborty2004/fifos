import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateFouls, finalizeSanctions } from '../discipline/index.mjs'
import { decide } from '../referee/index.mjs'
import { prepareRestart } from '../restarts/index.mjs'
import { createMatch, stepMatch, trackPenalty, substitute, recordInjury, endGoalHold, PHASE_SECONDS } from '../match/index.mjs'

const dt = 1 / 60
const ids = ['CBA', 'VGR']
const clubs = ids.map((id, team) => ({
  id, captain: id + 1,
  players: Array.from({ length: 20 }, (_, i) => ({
    id: id + i, team, number: i + 1, position: i ? 'MF' : 'GK', role: i ? 'CM' : 'GK',
    attributes: { pace: 70 + i }
  }))
}))
const goal = team => ({ type: 'goal', team, reason: 'crossed', playerId: ids[team] + 1 })
const foul = (kind = 'direct') => ({ type: 'restart', team: 1, reason: 'trip',
  playerId: 'CBA3', restart: { kind, team: 1, pos: { x: 4, z: 2 } } })

function fixture(settings = { halfSeconds: 15 }, matchId = 'm1', competition) {
  const s = createMatch({ matchId, seed: 42, clubs: ids, settings, competition })
  assert.deepEqual(s.players, [])
  s.players = clubs.flatMap(({ players }) => players.slice(0, 11).map(p => ({
    ...p, pos: { x: 1, z: 0 }, home: { x: 1, z: 0 }, vel: { x: 0, z: 0 },
    facing: { x: p.team ? -1 : 1, z: 0 }, stamina: 1, balance: 1, stride: 0, recovery: 0,
    yellow: 0, red: false
  })))
  return s
}

function context(s) {
  return { dt, clubs, emit(type, data) {
    const event = { type, tick: s.tick, id: s.matchId + ':' + s.events.length, ...data }
    s.events.push(event)
    return event
  } }
}

function tick(s, decision = null) {
  s.tick++
  stepMatch(s, decision, context(s))
}

function wait(s, ticks) {
  for (let i = 0; i < ticks; i++) tick(s)
}

function take(s) {
  assert.ok(['kickoff', 'restart', 'shootout'].includes(s.phase))
  s.lastRestart = { ...s.restart, tick: s.tick + 1, t: 0, otherTouched: false }
  s.restart = null
  if (s.phase !== 'shootout') s.phase = 'live'
}

test('loopback match and rematch at 15s per half, one goal per ruling, no leaked state', () => {
  const settings = { halfSeconds: 15 }
  const first = fixture(settings)
  const clean = structuredClone(first)
  const play = (s, team) => {
    assert.equal(s.restart.team, 0)
    wait(s, 30)
    assert.equal(s.clock, 0)
    take(s)
    wait(s, 99)
    const ruling = { ...goal(team), id: 'g1' }
    tick(s, ruling)
    stepMatch(s, ruling, context(s))
    assert.equal(s.phase, 'goal')
    for (let i = 0; i < 180; i++) tick(s, ruling)
    assert.equal(s.phase, 'kickoff')
    assert.equal(s.restart.team, 1 - team)
    assert.equal(s.added, 540)
    assert.equal(s.clock, 840)
    take(s)
    tick(s, ruling)
    wait(s, 799)
    assert.equal(s.phase, 'halftime')
    assert.equal(s.clock, 2700 + s.added)
    assert.deepEqual(s.attack, [1, -1])
    wait(s, 300)
    assert.deepEqual(s.attack, [-1, 1])
    assert.equal(s.period, 2)
    assert.equal(s.restart.team, 1)
    assert.equal(s.added, 0)
    assert.equal(s.clock, 0)
    take(s)
    wait(s, 900)
    assert.equal(s.phase, 'fulltime')
    assert.equal(s.clock, 2700)
    tick(s, goal(1 - team))
    assert.equal(s.winner, team)
    assert.equal(s.events.filter(e => e.type === 'goal').length, 1)
    assert.equal(s.events.filter(e => e.type === 'fulltime').length, 1)
    assert.deepEqual(s.score, team ? [0, 1] : [1, 0])
    assert.deepEqual(s.stats.map(side => side.goals), s.score)
    assert.deepEqual(JSON.parse(JSON.stringify(s)), s)
  }
  play(first, 0)
  first.stats[0].shots = 17
  first.settings.weather = 'wet'
  first.clubs.reverse()
  const before = structuredClone(first)
  const rematch = fixture(settings, 'm2')
  assert.deepEqual(rematch, { ...clean, matchId: 'm2' })
  play(rematch, 1)
  assert.deepEqual(first, before)
  assert.ok(rematch.events.every(e => e.id.startsWith('m2:')))
})

test('setup and countdown owned by host, default clock and phase durations, no tick ownership', () => {
  const s = fixture({})
  assert.equal(s.settings.halfSeconds, 360)
  assert.deepEqual(PHASE_SECONDS, { goal: 3, stoppage: 0.5, halftime: 5, extra: 5 })
  for (const phase of ['setup', 'countdown']) {
    s.phase = phase
    tick(s, goal(0))
    assert.equal(s.phase, phase)
  }
  s.phase = 'kickoff'
  take(s)
  wait(s, 60)
  assert.equal(s.tick, 62)
  assert.equal(s.clock, 7.5)
  assert.deepEqual(s.score, [0, 0])
  assert.throws(() => fixture({ halfSeconds: 0 }), RangeError)
})

test('one restart decision, dead time, delayed turnover, no scoring from stale or non-live rulings', () => {
  const s = fixture()
  take(s)
  s.offside = s.advantage = { team: 0 }
  const d = foul('throw')
  tick(s, d)
  d.restart.pos.x = 95
  assert.equal(s.restart.pos.x, 4)
  assert.equal(s.offside, null)
  assert.equal(s.advantage, null)
  assert.equal(s.events[0].reason, 'trip')
  assert.equal(s.events[0].tick, 1)
  assert.equal(s.phase, 'stoppage')
  tick(s, goal(1))
  wait(s, 29)
  assert.equal(s.phase, 'restart')
  assert.equal(s.added, 90)
  tick(s, { ...foul('throw'), restart: { kind: 'throw', team: 0, pos: { x: 4, z: 2 } } })
  assert.equal(s.restart.team, 0)
  take(s)
  tick(s, { ...goal(1), matchId: 'm0' })
  tick(s, { ...goal(1), tick: 1 })
  tick(s, { ...goal(0), shootout: true, attempt: 1 })
  assert.deepEqual(s.score, [0, 0])
  tick(s, goal(1))
  assert.deepEqual(s.score, [0, 1])
  assert.equal(s.events[0].restart.pos.x, 4)
})

test('last-tick penalty, retake, then goal counts before interval with no phantom kickoff', () => {
  const s = fixture({ halfSeconds: 1 })
  take(s)
  wait(s, 59)
  for (let i = 0; i < 2; i++) {
    tick(s, foul('penalty'))
    assert.equal(s.penaltyExtended, true)
    wait(s, 30)
    take(s)
    wait(s, 5)
    assert.equal(s.phase, 'live')
    assert.equal(s.clock, 2700)
  }
  tick(s, { ...goal(1), penaltyComplete: true })
  assert.equal(s.penaltyExtended, false)
  wait(s, 180)
  assert.deepEqual(s.score, [0, 1])
  assert.equal(s.phase, 'halftime')
  assert.equal(s.restart, null)
  wait(s, 300)
  take(s)
  wait(s, 59)
  tick(s, goal(0))
  wait(s, 180)
  assert.equal(s.phase, 'fulltime')
  assert.equal(s.winner, null)
})

function knockout() {
  const s = fixture({ halfSeconds: 1, knockout: true }, 'cup', { extraKick: 1 })
  s.players[1].red = true
  s.players[2].yellow = 1
  for (const period of [1, 2, 3, 4]) {
    assert.equal(s.period, period)
    assert.equal(s.restart.team, [0, 1, 1, 0][period - 1])
    take(s)
    wait(s, period <= 2 ? 60 : 20)
    assert.equal(s.clock, period <= 2 ? 2700 : 900)
    assert.equal(s.phase, ['halftime', 'extra', 'halftime', 'shootout'][period - 1])
    if (period !== 4) wait(s, 300)
  }
  assert.equal(s.players[2].yellow, 0)
  assert.equal(s.shootout.eligible[1].length, 10)
  assert.equal(s.shootout.excluded[1].length, 1)
  assert.ok(!s.shootout.eligible[0].includes('CBA1'))
  return s
}

function kick(s, type, keeperId) {
  const { team, attempt, takerId } = s.shootout
  assert.deepEqual(s.restart, { kind: 'penalty', team, takerId, pos: { x: 41.5, z: 0 } })
  if (keeperId) {
    prepareRestart(s, { ...context(s), commands: {} })
    assert.equal(s.restart.keeperId, keeperId)
    assert.equal(s.restart.takerId, takerId)
  }
  take(s)
  tick(s)
  const d = { type, team, shootout: true, attempt, reason: type === 'goal' ? 'crossed' : 'saved' }
  tick(s, d)
  tick(s, d)
  assert.equal(s.shootout.kicks.length, attempt)
  assert.deepEqual(s.score, [0, 0])
  return takerId
}

test('C11/C12 shootout, retake, stale and wrong-team results, early mathematical elimination', () => {
  const s = knockout()
  const first = s.shootout.takerId
  take(s)
  tick(s, { ...goal(1), shootout: true, attempt: 1 })
  tick(s, goal(0))
  tick(s, foul('penalty'))
  assert.equal(s.shootout.attempt, 1)
  assert.equal(s.restart.takerId, first)
  for (let i = 0; i < 3; i++) {
    kick(s, 'goal')
    assert.equal(s.phase, 'shootout')
    kick(s, 'miss')
  }
  assert.equal(s.phase, 'fulltime')
  assert.equal(s.winner, 0)
  assert.deepEqual(s.shootout.score, [3, 0])
  assert.equal(s.events.filter(e => e.type === 'goal').length, 0)
})

test('eligible rotation, replay from JSON, sudden death only after equal kicks', () => {
  const s = JSON.parse(JSON.stringify(knockout()))
  const order = [[], []]
  for (let i = 0; i < 10; i++) {
    for (const team of [0, 1]) order[team].push(kick(s, 'goal'))
  }
  assert.equal(new Set(order.flat()).size, 20)
  assert.equal(kick(s, 'miss'), order[0][0])
  assert.equal(s.phase, 'shootout')
  assert.equal(kick(s, 'goal'), order[1][0])
  assert.equal(s.phase, 'fulltime')
  assert.equal(s.winner, 1)
  assert.deepEqual(s.shootout.score, [10, 11])
})

function verifyTwoRotations(s, team, keeper, size) {
  const { eligible, excluded } = s.shootout
  const [opponent, ...outfield] = s.players.filter(p => p.team !== team)
  assert.deepEqual(eligible.map(side => side.length), [size, size])
  assert.deepEqual(eligible.map(side => new Set(side).size), [size, size])
  assert.deepEqual(excluded[team], [])
  assert.deepEqual(excluded[1 - team], outfield.slice(size - 1).reverse().map(p => p.id))
  assert.equal(eligible[1 - team].at(-1), opponent.id)
  const expected = structuredClone(eligible)
  for (let cycle = 0; cycle < 2; cycle++) {
    for (let i = 0; i < 2 * size; i++) {
      const side = (s.competition.shootoutKick + i) % 2
      assert.equal(s.shootout.team, side)
      const taker = kick(s, 'miss', side === team ? opponent.id : keeper.id)
      assert.equal(taker, expected[side][Math.floor(i / 2)])
    }
    assert.deepEqual(s.shootout.eligible, expected)
    assert.deepEqual(s.shootout.taken, [size * (cycle + 1), size * (cycle + 1)])
  }
}

test('a keeper injury at the extra-time whistle affects both rotations only if still open', () => {
  for (const team of [0, 1]) for (const first of [0, 1]) for (const cleared of [false, true]) {
    const s = nearWhistle(4, 1)
    s.competition.shootoutKick = first
    const [keeper, defender] = s.players.filter(p => p.team === team)
    defender.position = 'DF'
    assert.ok(recordInjury(s, { playerId: keeper.id, reason: 'injury' }))
    if (cleared) assert.ok(recordInjury(s, { playerId: keeper.id, cleared: true }))
    tick(s)
    const eligible = s.shootout.eligible[team]
    assert.equal(eligible.includes(keeper.id), cleared)
    assert.equal(eligible[0], defender.id)
    if (cleared) assert.equal(eligible.at(-1), keeper.id)
    verifyTwoRotations(s, team, cleared ? keeper : defender, cleared ? 11 : 10)
  }
})

test('after a keeper dismissal the stand-in defends every opposing kick and takes their turn', () => {
  for (const team of [0, 1]) for (const first of [0, 1]) for (const injured of [false, true]) {
    const s = nearWhistle(4, 1)
    s.competition.shootoutKick = first
    s.personnel[team].used = s.competition.subs
    const [keeper, firstDF, nextDF] = s.players.filter(p => p.team === team)
    firstDF.position = nextDF.position = 'DF'
    if (injured) recordInjury(s, { playerId: firstDF.id, reason: 'unable to continue' })
    recordInjury(s, { playerId: nextDF.id, reason: 'assessment' })
    recordInjury(s, { playerId: nextDF.id, cleared: true })
    tick(s, { type: 'card', team, reason: 'violent', cards: [{ color: 'red', playerId: keeper.id }] })
    const { eligible } = s.shootout
    const size = injured ? 9 : 10
    const standIn = injured ? nextDF : firstDF
    assert.ok(!eligible[team].includes(keeper.id))
    if (injured) assert.ok(!eligible[team].includes(firstDF.id))
    assert.equal(eligible[team][0], standIn.id)
    verifyTwoRotations(s, team, standIn, size)
    assert.equal(standIn.position, 'DF')
  }
})

test('dismissals during shootout equalise both sides even below seven', () => {
  const s = knockout()
  for (const p of s.players.slice(2, 6)) p.red = true
  tick(s)
  assert.deepEqual(s.shootout.eligible.map(a => a.length), [6, 6])
  assert.equal(s.phase, 'shootout')
  assert.ok(!s.players.find(p => p.id === s.restart.takerId).red)
})

test('mutual replay skip uses actual elapsed interruption and preserves end-of-period decision', () => {
  const s = fixture({ halfSeconds: 1 })
  assert.equal(endGoalHold(s), false)
  take(s)
  tick(s, goal(1))
  wait(s, 9)
  assert.equal(endGoalHold(s), true)
  assert.equal(endGoalHold(s), false)
  tick(s)
  assert.equal(s.phase, 'kickoff')
  assert.equal(s.restart.team, 0)
  assert.equal(s.added, 450)
  take(s)
  wait(s, 58)
  tick(s, goal(1))
  endGoalHold(s)
  tick(s)
  assert.equal(s.phase, 'halftime')
  assert.equal(s.restart, null)
  assert.deepEqual(s.score, [0, 2])
})

test('shootout requires an active kick, accepts same-tick result and rejects duplicate next tick', () => {
  const s = knockout()
  const d = { type: 'goal', team: 0, attempt: 1, shootout: true, reason: 'crossed' }
  tick(s, d)
  assert.deepEqual(s.shootout.score, [0, 0])
  take(s)
  tick(s, d)
  assert.deepEqual(s.shootout.score, [1, 0])
  take(s)
  tick(s, d)
  assert.equal(s.restart, null)
  assert.deepEqual(s.shootout.score, [1, 0])
  tick(s, { ...foul('penalty'), attempt: 2 })
  assert.equal(s.restart.takerId, s.shootout.takerId)
  assert.equal(s.shootout.attempt, 2)
})

const sub = (s, out, incoming, signal, team = /** @type {0|1} */ (0)) =>
  substitute(s, team, ids[team] + out, ids[team] + incoming, { ...context(s), substitutionSignal: signal })

test('five subs, three opportunities, grouped changes, separate interval and personnel reset', () => {
  const s = fixture({ halfSeconds: 1 })
  assert.equal(sub(s, 1, 11).ok, false)
  take(s)
  assert.equal(sub(s, 1, 11).ok, false)
  tick(s, foul())
  assert.equal(s.personnel[0].captain, 'CBA1')
  assert.ok(recordInjury(s, { playerId: 'CBA1', reason: 'ankle' }))
  s.selected[0] = 'CBA1'
  s.restart.takerId = 'CBA1'
  assert.equal(sub(s, 1, 11).ok, true)
  assert.equal(s.selected[0], 'CBA11')
  assert.equal(s.players[1].id, 'CBA11')
  assert.equal(s.restart.takerId, undefined)
  assert.notEqual(s.personnel[0].captain, 'CBA1')
  assert.equal(sub(s, 2, 1).ok, false)
  assert.equal(substitute(s, 0, 'CBA2', 'VGR14', context(s)).ok, false)
  wait(s, 30)
  assert.equal(sub(s, 2, 12).ok, true)
  assert.equal(s.personnel[0].opportunities, 1)
  for (const i of [3, 4, 5]) {
    take(s)
    tick(s, foul())
    assert.equal(sub(s, i, 10 + i).ok, i < 5)
    wait(s, 30)
  }
  assert.equal(s.personnel[0].opportunities, 3)
  take(s)
  wait(s, 56)
  assert.equal(s.phase, 'halftime')
  assert.equal(sub(s, 5, 15).ok, true)
  assert.equal(sub(s, 6, 16).reason, 'subLimit')
  assert.equal(s.personnel[0].used, 5)
  assert.equal(s.personnel[0].opportunities, 3)
  assert.equal(s.events.filter(e => e.type === 'sub').length, 5)
  assert.equal(s.personnel[0].injuries[0].playerId, 'CBA1')
  assert.equal(fixture().personnel[0].used, 0)
})

test('ten-second boundary, referee exceptions, locked late entry after 60 running seconds', () => {
  const s = fixture({})
  take(s)
  tick(s, foul())
  const signal = { tick: s.tick }
  wait(s, 600)
  assert.ok(sub(s, 1, 11, signal).ok)
  wait(s, 1)
  assert.ok(sub(s, 2, 12, { ...signal, exception: 'injury' }).ok)
  assert.ok(sub(s, 3, 13, { ...signal, exception: 'safety' }).ok)
  assert.ok(sub(s, 4, 14, signal).ok)
  assert.equal(sub(s, 5, 14).ok, false)
  assert.equal(s.players.length, 21)
  assert.equal(s.personnel[0].waiting.length, 1)
  wait(s, 120)
  take(s)
  wait(s, 3598)
  tick(s, foul())
  assert.equal(s.players.length, 21)
  wait(s, 30)
  assert.equal(s.players.length, 21)
  take(s)
  tick(s, foul())
  assert.equal(s.players.length, 22)
  assert.equal(s.personnel[0].waiting.length, 0)
  assert.equal(s.players.filter(p => p.id === 'CBA14').length, 1)
  assert.equal(s.events.filter(e => e.type === 'sub').length, 4)
})

// The same 60 running seconds span zero to three changes of ends depending
// on compression. The interval itself contributes no time toward admission.
for (const [halfSeconds, period] of [[90, 1], [45, 2], [27, 3], [24, 4]]) {
  test(`late flank replacement enters in period ${period} on the original tactical side`, () => {
    for (const team of /** @type {const} */ ([0, 1])) {
      const s = fixture({ halfSeconds })
      s.settings.knockout = true
      const index = team * 11 + 1
      const out = s.players[index]
      out.position = 'DF'
      out.home = team ? { x: 32, z: -20 } : { x: -32, z: 17 }
      out.pos = team ? { x: 24, z: -13 } : { ...out.home }
      const line = [34, 34.2].map((z, t) => ({ t, pos: { x: 0, y: 1, z } }))
      take(s)
      officiate(s, [], line)
      const signal = { tick: s.tick }
      wait(s, 601)
      assert.ok(sub(s, 1, 11, signal, team).ok)
      take(s)
      for (let i = 1; i < 3600; i++) {
        tick(s)
        if (s.phase === 'halftime' || s.phase === 'extra') {
          wait(s, 300)
          take(s)
        }
      }
      assert.equal(s.period, period)
      assert.equal(s.players.length, 21)
      assert.equal(s.personnel[team].waiting.length, 1)
      assert.ok(Math.abs(s.personnel[team].waiting[0].elapsed - 3599 * dt) < 1e-9)
      officiate(s, [], line)
      assert.equal(s.tick, signal.tick + 601 + 3600 + 300 * (period - 1))
      assert.equal(s.personnel[team].waiting.length, 0)
      const incoming = s.players[index]
      const sign = period % 2 ? 1 : -1
      assert.equal(incoming.id, ids[team] + 11)
      assert.deepEqual(incoming.home, { x: sign * out.home.x, z: sign * out.home.z })
      assert.deepEqual(incoming.pos, { x: sign * out.pos.x, z: sign * out.pos.z })
      assert.deepEqual(incoming.facing, { x: s.attack[team], z: 0 })
      const entries = s.events.filter(e => e.type === 'sub')
      assert.equal(entries.length, 1)
      assert.deepEqual(entries[0].pos, incoming.pos)
    }
  })
}

test('cards, captain succession, no replacement of dismissed players, minimum seven', () => {
  const s = fixture()
  take(s)
  const caution = { type: 'card', team: 0, reason: 'reckless',
    cards: [{ playerId: 'CBA1', color: 'yellow', reason: 'reckless' }] }
  s.players[1].yellow = 1 // Already applied by referee on this tick
  tick(s, caution)
  assert.equal(s.players[1].red, false)
  tick(s, { ...foul(), cards: caution.cards })
  assert.equal(s.players[1].red, true)
  assert.notEqual(s.personnel[0].captain, 'CBA1')
  assert.equal(sub(s, 1, 11).ok, false)
  wait(s, 30)
  take(s)
  for (const i of [2, 3, 4, 5]) {
    assert.equal(s.phase, 'live')
    tick(s, { type: 'card', team: 0, reason: 'red',
      cards: [{ playerId: 'CBA' + i, color: 'red', reason: 'violent' }] })
  }
  assert.equal(s.phase, 'fulltime')
  assert.equal(s.endReason, 'minimumPlayers')
  assert.equal(s.winner, null)
  assert.equal(s.personnel[0].dismissed.length, 5)
})

test('provisional restart does not stop advantage, recall stops once', () => {
  const s = fixture()
  take(s)
  tick(s, { ...foul(), type: 'advantage' })
  assert.equal(s.phase, 'live')
  assert.equal(s.restart, null)
  tick(s, foul())
  assert.equal(s.phase, 'stoppage')
  assert.equal(s.events.filter(e => e.type === 'whistle').length, 1)
})

test('knockout lead after first extra period still requires second, then no shootout', () => {
  const s = fixture({ halfSeconds: 1, knockout: true })
  for (let i = 0; i < 2; i++) {
    take(s)
    wait(s, 360)
  }
  take(s)
  tick(s, goal(0))
  wait(s, 180)
  take(s)
  wait(s, 19)
  assert.equal(s.phase, 'halftime')
  wait(s, 300)
  take(s)
  wait(s, 20)
  assert.equal(s.period, 4)
  assert.equal(s.phase, 'fulltime')
  assert.equal(s.winner, 0)
  assert.equal(s.shootout, null)
})

test('extended penalty stays active on a rebound and ends with a secure catch', () => {
  const s = fixture({ halfSeconds: 1 })
  take(s)
  wait(s, 59)
  tick(s, foul('penalty'))
  assert.equal(s.penaltyExtended, true)
  wait(s, 30)
  take(s)
  tick(s, { type: 'play', team: 1, reason: 'post' })
  assert.equal(s.penaltyExtended, true)
  assert.equal(s.phase, 'live')
  tick(s, { type: 'play', team: 1, reason: 'caught', penaltyComplete: true })
  assert.equal(s.phase, 'halftime')
  assert.equal(s.penaltyExtended, false)
  assert.deepEqual(s.score, [0, 0])
})

// Simulate B02's touch and matching event plus C05's event-only attempts.
function actionTick(s, actions, possession, decision = null) {
  s.tick++
  s.possession = possession
  const ctx = { ...context(s), touches: [], contacts: [{ team: 0, kind: 'shot' }] }
  for (const [team, kind, t, type = 'kick', outcome] of actions) {
    const play = { team, playerId: ids[team] + 1, kind, tick: s.tick, t, save: type === 'save' }
    if (!outcome) ctx.touches.push(play)
    const event = ctx.emit(type, outcome ? { ...play, outcome } : play)
    s.events.push({ ...event })
  }
  stepMatch(s, decision, ctx)
  stepMatch(s, decision, ctx)
}

test('official statistics count each confirmed action once through JSON replay and reset on rematch', () => {
  const s = fixture()
  const fresh = structuredClone(s.stats)
  take(s)
  actionTick(s, [[0, 'through', 0.1], [1, 'slide', 0.3, 'tackle']], 1)
  actionTick(s, [[0, 'tackle', 0.1, 'tackle', 'miss'], [1, 'dribble', 0.4]], 1)
  actionTick(s, [[1, 'power', 0.1]], null)
  const replay = JSON.parse(JSON.stringify(s))
  for (const state of [s, replay]) {
    actionTick(state, [[0, 'catch', 0.4, 'save']], 0)
    actionTick(state, [[0, 'pass', 0.2], [0, 'shot', 0.6], [1, 'catch', 0.9, 'save']],
      null, { ...goal(0), t: 0.8 })
    assert.deepEqual(state.stats, [
      { goals: 1, shots: 1, shotsOnTarget: 1, saves: 1, passes: 2, tackles: 1,
        corners: 0, fouls: 0, yellowCards: 0, redCards: 0, possessionTicks: 1, possession: 33 },
      { goals: 0, shots: 1, shotsOnTarget: 1, saves: 0, passes: 0, tackles: 1,
        corners: 0, fouls: 0, yellowCards: 0, redCards: 0, possessionTicks: 2, possession: 67 }
    ])
    const frozen = structuredClone(state.stats)
    actionTick(state, [[0, 'shot', 0.1]], 1, goal(0))
    wait(state, 179)
    assert.deepEqual(state.stats, frozen)
  }
  assert.deepEqual(s.stats, replay.stats)
  const rematch = fixture({ halfSeconds: 15 }, 'second')
  assert.deepEqual(rematch.stats, fresh)
  assert.ok(rematch.stats.every(side => Object.values(side).every(v => v === 0)))
})

test('a player-first attempt counts at body contact without admitting the later ball touch', () => {
  const cases = /** @type {const} */ ([
    ['tackle', 0.4290057142857136, 0.4448997511683556],
    ['slide', 0.5373280000000021, 0.5677633904632656]
  ])
  for (const [kind, playerT, ballT] of cases) for (const team of /** @type {const} */ ([0, 1])) {
    const other = team === 0 ? 1 : 0
    for (const t of [playerT - 0.01, playerT, (playerT + ballT) / 2, ballT, ballT + 0.01]) {
      const s = fixture()
      take(s)
      const tick = ++s.tick
      const ball = { team, kind, playerId: ids[team] + 1, t: ballT, tick, pos: s.ball.pos,
        deliberate: true, save: false }
      const challenge = { ...ball, type: 'challenge', outcome: 'playerFirst', ballFirst: false,
        t: playerT, playerT, ballT, victimId: ids[other] + 1 }
      const pass = /** @type {const} */ ({ ...ball, kind: 'pass', team: other, playerId: challenge.victimId, t: 0.15 })
      const ctx = { ...context(s), tick, clubs: [], rng: () => 0, commands: {}, contacts: [],
        touches: [pass, ball], evidence: [challenge, { ...challenge }], prevBall: s.ball.pos, path: [] }
      ctx.emit('kick', pass)
      ctx.emit('tackle', ball)
      const raw = structuredClone(s.events)
      const expected = structuredClone(s.stats)
      Object.assign(expected[team], { tackles: Number(t >= playerT), fouls: 1 })
      Object.assign(expected[other], { passes: 1 })
      const decision = /** @type {const} */ ({ type: 'restart', team: other, t, reason: 'careless challenge',
        restart: { kind: 'direct', team: other, pos: { x: 0.063, z: 0 } } })
      stepMatch(s, decision, ctx)
      stepMatch(s, decision, ctx)
      assert.deepEqual(s.stats, expected)
      assert.deepEqual(s.events.slice(0, 2), raw)
      assert.equal(s.events.length, 3)
      assert.equal(s.events[2].type, 'whistle')
      assert.equal(ball.t, ballT)
    }
  }
})

test('only a matching late tackle event can add an attempt, never a second one or a late save', () => {
  const challenge = { type: 'challenge', kind: 'tackle', outcome: 'playerFirst', team: 1,
    playerId: 'VGR1', victimId: 'CBA1', ballFirst: false, playerT: 0.3, t: 0.3, ballT: 0.6 }
  // Evidence override, corresponding event (or none), expected attempts.
  const cases = /** @type {const} */ ([
    [{}, {}, 1], [{}, null, 0], [{}, { tick: 0 }, 0], [{}, { type: 'touch' }, 0],
    [{}, { outcome: 'miss' }, 0], [{ team: 0 }, {}, 0], [{ playerId: 'VGR2' }, {}, 0],
    [{ kind: 'slide' }, {}, 0], [{ ballT: 0.61 }, {}, 0], [{ type: 'pressure' }, {}, 0],
    [{ ballFirst: true }, {}, 0], [{ outcome: 'followThrough' }, {}, 0],
    [{ playerT: null }, {}, 0], [{ ballT: null }, {}, 0]
  ])
  for (const [change, event, tackles] of cases) for (const counted of [false, true]) {
    const s = fixture()
    take(s)
    const tick = ++s.tick
    const ball = /** @type {const} */ ({ team: 1, playerId: 'VGR1', kind: 'tackle', tick, t: 0.6,
      pos: s.ball.pos, deliberate: true, save: false })
    const ctx = { ...context(s), tick, clubs: [], rng: () => 0, commands: {}, contacts: [],
      touches: [ball], evidence: [{ ...challenge, ...change }], prevBall: s.ball.pos, path: [] }
    if (event) ctx.emit('tackle', { ...ball, ...event })
    ctx.emit('kick', { team: 0, playerId: 'CBA1', kind: 'shot', t: 0.1 })
    if (counted) ctx.emit('tackle', { ...ball, t: 0.3, outcome: 'playerFirst' })
    ctx.emit('save', { team: 1, playerId: 'VGR0', kind: 'save', t: 0.7 })
    const expected = structuredClone(s.stats)
    Object.assign(expected[0], { goals: 1, shots: 1, shotsOnTarget: 1 })
    Object.assign(expected[1], { tackles: counted ? 1 : tackles })
    stepMatch(s, { type: 'goal', team: 0, reason: 'crossed', t: 0.5 }, ctx)
    assert.deepEqual(s.stats, expected)
    assert.deepEqual(s.score, [1, 0])
  }
})

test('current-tick events survive rolling log eviction, stale touches and unconfirmed inputs do not count', () => {
  const s = fixture()
  take(s)
  for (let i = 1; i <= 75; i++) {
    s.tick++
    const ctx = context(s)
    const e = ctx.emit('kick', { team: 0, playerId: 'CBA1', kind: 'cross', t: 0.1 })
    s.events.push({ ...e })
    s.events = s.events.slice(-64)
    stepMatch(s, null, ctx)
  }
  s.tick++
  stepMatch(s, null, { ...context(s), touches: [{ team: 0, kind: 'shot', tick: 1, t: 0 }],
    contacts: [{ kind: 'shot', team: 0 }] })
  assert.equal(s.stats[0].passes, 75)
  assert.equal(s.stats[0].shots, 0)
  assert.equal(s.stats[0].possession, 0)
  assert.equal(s.stats[1].possession, 0)
})

test('C14 counters use the ruling once for advantage, recall, cards and corners', () => {
  const s = fixture()
  take(s)
  tick(s, { ...foul(), type: 'advantage' })
  const card = { playerId: 'CBA1', color: 'yellow', reason: 'reckless' }
  tick(s, { ...foul(), reason: 'advantage recalled', offenceTick: 1, cards: [card] })
  wait(s, 30)
  take(s)
  tick(s, { ...foul(), cards: [card, { ...card, color: 'red', reason: 'second caution' }] })
  wait(s, 30)
  take(s)
  actionTick(s, [[1, 'placed', 0.1], [0, 'tip', 0.3, 'save']], null, { ...foul('corner'), reason: 'goalLine' })
  wait(s, 30)
  assert.equal(s.stats[0].fouls, 2)
  assert.equal(s.stats[0].yellowCards, 2)
  assert.equal(s.stats[0].redCards, 1)
  assert.equal(s.stats[1].corners, 1)
  assert.equal(s.stats[1].shotsOnTarget, 1)
  take(s)
  tick(s, { ...foul('indirect'), reason: 'offside' })
  assert.equal(s.stats[0].fouls, 2)
})

test('shootout contacts, goals and retakes leave match statistics unchanged', () => {
  const s = knockout()
  const before = structuredClone(s.stats)
  take(s)
  actionTick(s, [[0, 'shot', 0.1], [1, 'tip', 0.2, 'save']], 1, foul('penalty'))
  kick(s, 'goal')
  assert.deepEqual(s.stats, before)
})

test('touch-only physics, separate actions in one tick and a parry into goal count once', () => {
  const s = fixture()
  take(s)
  s.tick++
  const shot = { tick: s.tick, t: 0.1, team: 0, playerId: 'CBA1', kind: 'chip' }
  const save = { tick: s.tick, t: 0.6, team: 1, playerId: 'VGR0', kind: 'parry', save: true }
  stepMatch(s, { ...goal(0), t: 0.9 }, { ...context(s), touches: [shot, { ...shot }, save] })
  assert.equal(s.stats[0].shots, 1)
  assert.equal(s.stats[0].shotsOnTarget, 1)
  assert.equal(s.stats[0].goals, 1)
  assert.equal(s.stats[1].saves, 1)
})

// Observe C03's sample before stepMatch can clear it at a goal or interval.
// The audit counts live time independently of both the match clock and stats.
function auditControl(s, controlAt) {
  let live = 0, unclaimed = 0
  const controlled = [0, 0]
  assert.deepEqual(s.stats.map(side => [side.possessionTicks, side.possession]), [[0, 0], [0, 0]])
  while (s.phase !== 'fulltime') {
    assert.ok(s.tick < 3000, 'compressed match should finish')
    if (s.phase === 'kickoff') {
      s.possession = s.restart.team // C12 assigns a taker before release.
      wait(s, 3)
      take(s)
    }
    if (s.phase !== 'live') {
      tick(s)
      continue
    }

    live++
    const team = controlAt(live)
    if (team === null) unclaimed++
    else controlled[team]++

    // Two first-time away shots, neither with a playable following step.
    const shots = live === 180 || live === 1200 ? [[1, 'shot', 0.3]] : []
    actionTick(s, shots, team, live === 450 ? goal(0) : null)
    assert.deepEqual(s.stats.map(side => side.possessionTicks), controlled)
  }
  assert.equal(live, 1800)
  assert.equal(s.stats[0].possessionTicks + s.stats[1].possessionTicks + unclaimed, live)
  assert.deepEqual(s.score, [1, 0])
  assert.equal(s.stats[1].shots, 2)
  return { controlled, unclaimed, share: s.stats.map(side => side.possession) }
}

test('control share excludes unclaimed time and resets to zero on a loose-ball rematch', () => {
  // Include the last tick of the first period, when the phase changes.
  const first = fixture()
  assert.deepEqual(auditControl(first, n => n > 840 && n <= 900 ? 0 : null),
    { controlled: [60, 0], unclaimed: 1740, share: [100, 0] })
  const rematch = fixture(first.settings, 'loose-rematch')
  assert.deepEqual(auditControl(rematch, () => null),
    { controlled: [0, 0], unclaimed: 1800, share: [0, 0] })
  assert.equal(first.stats[0].possessionTicks, 60)
})

test('control audit includes release and period-ending samples and excludes dead ticks', () => {
  const sample = n => n <= 40 ? 0 : n > 1660 ? 1 : null
  assert.deepEqual(auditControl(fixture(), sample),
    { controlled: [40, 140], unclaimed: 1620, share: [22, 78] })
})

// Exercise the real ruling pipeline. Each 15-second half advances by three
// game seconds per tick. The added time must elapse before the card is due.
function nearWhistle(period, remaining) {
  const s = fixture({ halfSeconds: 15, knockout: period > 2 })
  take(s)
  s.period = period
  if (period % 2 === 0) s.attack = [-1, 1]
  s.possession = 0
  s.added = 24
  s.clock = (period > 2 ? 900 : 2700) + s.added - remaining * 3
  return s
}

const reckless = (playerId = 'VGR1') => ({
  type: 'challenge', kind: 'tackle', playerId, victimId: 'CBA1', team: 1,
  reckless: true, t: 0.1, pos: { x: 0, z: 0 }
})

function officiate(s, evidence = [], path = [], touches = []) {
  s.tick++
  const ctx = { ...context(s), touches, evidence, path, prevBall: s.ball.pos }
  const ruling = decide(s, ctx, null, evaluateFouls(s, ctx))
  const decision = finalizeSanctions(s, ruling, ctx)
  stepMatch(s, decision, ctx)
  return decision
}

for (const remaining of [1, 180]) {
  test(`reckless advantage settles once before regulation and extra-time whistles (ticks left = ${remaining})`, () => {
    for (const period of [1, 2, 3, 4]) {
      const s = nearWhistle(period, remaining)
      if (period === 4) s.score[0] = 1
      const first = officiate(s, [reckless()])
      assert.equal(first.type, 'advantage')
      if (remaining > 1) {
        for (let i = 1; i < remaining - 1; i++) officiate(s)
        assert.equal(s.phase, 'live')
        assert.equal(s.advantage, null)
        assert.equal(s.discipline.cards.length, 1)
        assert.equal(s.stats[1].yellowCards, 0)
        officiate(s)
      }
      const interval = period % 2 === 1
      assert.equal(s.phase, interval ? 'halftime' : 'fulltime')
      assert.equal(s.clock, s.added + (period > 2 ? 900 : 2700))
      assert.equal(s.winner, period === 4 ? 0 : null)
      assert.equal(s.restart, null)
      assert.equal(s.advantage, null)
      assert.deepEqual(s.discipline.cards, [])
      assert.deepEqual(s.events.map(e => e.type), ['card', interval ? 'half' : 'fulltime'])
      assert.equal(s.events[0].tick, remaining)
      assert.equal(s.players.find(p => p.id === 'VGR1').yellow, 1)
      assert.equal(s.stats[1].yellowCards, 1)
      assert.equal(s.stats[1].fouls, 1)
      const ended = structuredClone(s)
      stepMatch(s, first, context(s))
      assert.deepEqual(s, ended)
      if (interval) {
        officiate(s)
        wait(s, 299)
        assert.equal(s.phase, 'kickoff')
        assert.equal(s.period, period + 1)
        assert.equal(s.events.filter(e => e.type === 'card').length, 1)
      }
    }
  })
}

test('standalone period settlement handles a queued caution and a pending one before extra time', () => {
  const s = nearWhistle(2, 181)
  s.settings.knockout = true
  officiate(s, [reckless()])
  for (let i = 0; i < 179; i++) officiate(s)
  assert.equal(s.discipline.cards.length, 1)
  s.tick++
  const ctx = { ...context(s), evidence: [reckless('VGR2')], touches: [] }
  const next = evaluateFouls(s, ctx)
  assert.equal(next.type, 'advantage')
  stepMatch(s, next, ctx)
  assert.equal(s.phase, 'extra')
  assert.deepEqual(s.events.map(e => e.playerId), ['VGR1', 'VGR2', undefined])
  assert.equal(s.stats[1].yellowCards, 2)
  assert.deepEqual(s.discipline.cards, [])
  assert.equal(s.advantage, null)
})

test('shoot-out eligibility and match booking totals include a dismissal at the final whistle', () => {
  const s = nearWhistle(4, 2)
  const card = { playerId: 'VGR1', color: 'yellow', reason: 'reckless challenge' }
  tick(s, { type: 'card', reason: 'earlier caution', team: 1, cards: [card] })
  s.discipline = { cards: [card] }
  tick(s)
  assert.equal(s.phase, 'shootout')
  assert.deepEqual(s.events.map(e => e.color ?? e.type), ['yellow', 'yellow', 'red', 'restart'])
  assert.equal(s.stats[1].yellowCards, 2)
  assert.equal(s.stats[1].redCards, 1)
  assert.ok(!s.shootout.eligible[1].includes('VGR1'))
  assert.deepEqual(s.shootout.eligible.map(side => side.length), [10, 10])
  assert.deepEqual(s.discipline.cards, [])
})

for (const kind of ['throw', 'corner', 'goalKick', 'goal']) {
  test(`standing ${kind} charges only an in-play advantage foul, once on either side`, () => {
    for (const team of [0, 1]) for (const timing of ['same tick', 'prior tick', 'expiry', 'late']) {
      const expiry = timing === 'expiry'
      const s = nearWhistle(2, expiry ? 1 : 10)
      const offender = 1 - team
      s.lastRestart.otherTouched = true
      s.possession = team
      const challenge = { ...reckless(ids[offender] + 1), team: offender, victimId: ids[team] + 1,
        t: timing === 'late' ? 0.8 : 0.1 }
      const prior = timing === 'prior tick'
      if (prior) assert.equal(officiate(s, [challenge]).type, 'advantage')

      // The whole ball crosses at t=0.5. A defender deflects the ball out for
      // a throw or corner. A shot before the goal kick fulfils advantage.
      const path = [0, 1].map(t => ({ t, pos: kind === 'throw'
        ? { x: 0, y: 1, z: 34 + 0.22 * t }
        : { x: s.attack[team] * (52.5 + 0.22 * t), y: 1, z: kind === 'goal' ? 0 : 6 } }))
      const shot = kind === 'goalKick'
      const last = shot || kind === 'goal' ? team : offender
      const touch = { tick: s.tick + 1, t: 0.25, playerId: ids[last] + 2, team: last,
        kind: shot ? 'power' : 'deflection', pos: path[0].pos, deliberate: shot, save: false }
      const ruling = officiate(s, prior ? [] : [challenge], path, [touch])
      assert.equal(ruling.type === 'goal' ? 'goal' : ruling.restart.kind, kind)
      assert.equal(ruling.team, shot ? offender : team)
      assert.equal(s.stats[team].shots, Number(shot))
      assert.equal(s.stats[team].corners, Number(kind === 'corner'))
      assert.equal(s.stats[team].goals, Number(kind === 'goal'))
      const count = timing === 'late' ? 0 : 1
      assert.equal(s.stats[offender].fouls, count)
      assert.equal(s.stats[offender].yellowCards, count)
      assert.equal(s.stats[team].fouls, 0)
      const stats = structuredClone(s.stats)
      stepMatch(s, ruling, context(s))
      wait(s, kind === 'goal' ? 180 : 30)
      assert.equal(s.phase, expiry ? 'fulltime' : kind === 'goal' ? 'kickoff' : 'restart')
      assert.deepEqual(s.stats, stats)
    }
  })
}

test('a shot after the line cannot turn a recalled foul into a second charge', () => {
  for (const prior of [false, true]) {
    const s = nearWhistle(1, 10)
    s.lastRestart.otherTouched = true
    if (prior) assert.equal(officiate(s, [reckless()]).type, 'advantage')
    const path = [52.5, 52.72].map((x, t) => ({ t, pos: { x, y: 1, z: 6 } }))
    const lateShot = { tick: s.tick + 1, t: 0.8, playerId: 'CBA1', team: 0, kind: 'power' }
    const ruling = officiate(s, prior ? [] : [reckless()], path, [lateShot])
    assert.equal(ruling.reason, 'advantage recalled')
    assert.equal(ruling.restart.kind, 'direct')
    assert.equal(s.stats[0].shots, 0)
    assert.deepEqual(s.stats.map(side => side.fouls), [0, 1])
    assert.equal(s.stats[1].yellowCards, 1)
  }
})

test('a standing goal charges the earlier advantage foul once, including a cardless home foul', () => {
  for (const timing of ['same tick', 'previous tick', 'after crossing']) {
    const s = fixture()
    take(s)
    s.lastRestart.otherTouched = true
    s.possession = 1
    const challenge = { ...reckless('CBA1'), team: 0, victimId: 'VGR1',
      reckless: false, careless: true, t: timing === 'after crossing' ? 0.9 : 0.1 }
    const prior = timing === 'previous tick'
    if (prior) assert.equal(officiate(s, [challenge]).type, 'advantage')
    const path = [{ t: 0, pos: { x: -52.5, y: 1, z: 0 } }, { t: 1, pos: { x: -52.72, y: 1, z: 0 } }]
    const ruling = officiate(s, prior ? [] : [challenge], path)
    assert.equal(ruling.type, 'goal')
    const expected = timing === 'after crossing' ? 0 : 1
    assert.deepEqual(s.stats.map(side => side.fouls), [expected, 0])
    assert.equal(s.stats[0].yellowCards, 0)
    stepMatch(s, ruling, { ...context(s), advantageFoulTeam: 0 })
    assert.ok(endGoalHold(s))
    tick(s)
    assert.equal(s.phase, 'kickoff')
    take(s)
    tick(s)
    assert.deepEqual(s.score, [0, 1])
    assert.deepEqual(s.stats.map(side => side.fouls), [expected, 0])
    assert.equal(s.events.filter(e => e.type === 'goal').length, 1)
  }
})

test('a last-tick goal keeps one foul and one card through the hold and period change', () => {
  for (const period of [1, 2, 3, 4]) {
    const s = nearWhistle(period, 1)
    const path = [52.5, 52.72].map((x, t) => ({ t, pos: { x: x * s.attack[0], y: 1, z: 0 } }))
    const ruling = officiate(s, [reckless()], path)
    assert.equal(ruling.type, 'goal')
    assert.equal(s.phase, 'goal')
    assert.equal(s.stats[1].yellowCards, 1)
    assert.equal(s.stats[1].fouls, 1)
    const restored = JSON.parse(JSON.stringify(s))
    wait(restored, 180)
    const interval = period % 2 === 1
    assert.equal(restored.winner, interval ? null : 0)
    assert.deepEqual(restored.events.map(e => e.type), ['card', 'goal', interval ? 'half' : 'fulltime'])
    if (interval) wait(restored, 300)
    assert.equal(restored.phase, interval ? 'kickoff' : 'fulltime')
    assert.deepEqual(restored.score, [1, 0])
    assert.equal(restored.stats[1].fouls, 1)
    assert.equal(restored.stats[1].yellowCards, 1)
  }
})

test('an extended penalty only settles at completion, never on a retake or moving rebound', () => {
  const s = nearWhistle(2, 1)
  tick(s, foul('penalty'))
  wait(s, 30)
  take(s)
  tick(s, foul('penalty'))
  assert.equal(s.penaltyExtended, true)
  wait(s, 30)
  take(s)
  s.discipline = { cards: [{ playerId: 'CBA1', color: 'yellow', reason: 'reckless challenge' }] }
  tick(s)
  assert.equal(s.phase, 'live')
  assert.equal(s.stats[0].yellowCards, 0)
  assert.equal(s.discipline.cards.length, 1)
  tick(s, { type: 'play', team: 1, reason: 'caught', penaltyComplete: true })
  assert.equal(s.phase, 'fulltime')
  assert.equal(s.penaltyExtended, false)
  assert.deepEqual(s.events.slice(-2).map(e => e.type), ['card', 'fulltime'])
  assert.equal(s.stats[0].yellowCards, 1)
})

// C12 confirms a penalty and stamps lastRestart on the release tick. Exercise
// the pre-ruling projection independently of C11's physical completion tests.
function penaltyFlight(period, remaining) {
  const s = nearWhistle(period, remaining)
  s.lastRestart = { kind: 'penalty', team: 0, takerId: 'CBA1', tick: s.tick + 1,
    t: 0.1, pos: { x: 41.5 * s.attack[0], z: 0 }, otherTouched: false }
  return s
}

function flightTick(s, extended, ruling = null) {
  s.tick++
  const ctx = context(s)
  const before = [s.clock, s.added, s.penaltyExtended]
  trackPenalty(s, ctx)
  assert.equal(ctx.penaltyExtended, extended)
  assert.deepEqual(ctx.pendingPenalty, { tick: s.lastRestart.tick })
  trackPenalty(s, ctx)
  assert.deepEqual([s.clock, s.added, s.penaltyExtended], before)
  stepMatch(s, ruling, ctx)
  stepMatch(s, ruling, ctx)
  assert.doesNotMatch(JSON.stringify(s.events), /pendingPenalty|penaltyExtended|lifecycle/)
}

const caught = { type: 'play', team: 0, reason: 'caught', penaltyComplete: true }

for (const [mode, remaining] of /** @type {const} */ ([
  ['the period is already extended', 1], ['the period expires this tick', 2], ['play continues', 3]
])) {
  test(`penalty rebound attempt cutoff when ${mode}`, () => {
    const ends = remaining <= 2
    const cutoff = 0.75
    for (const team of /** @type {const} */ ([0, 1])) for (const kind of ['tackle', 'slide']) {
      // An event-only miss, then player-first contact before, at or after completion.
      for (const playerT of [null, 0.7, cutoff, 0.8]) {
        const s = penaltyFlight(1, remaining)
        s.possession = null
        const defending = team === 0 ? 1 : 0
        if (!s.lastRestart) throw new Error('Missing penalty')
        Object.assign(s.lastRestart, { team, takerId: ids[team] + 1, pos: { x: 41.5 * s.attack[team], z: 0 } })
        flightTick(s, remaining === 1)
        s.lastRestart.otherTouched = true
        const tick = ++s.tick
        const rebound = { tick, team, playerId: ids[team] + 2, kind: 'dribble', t: cutoff,
          pos: s.ball.pos, deliberate: true, save: false }
        /** @type {import('../contracts/index.mjs').Context} */
        const ctx = { ...context(s), tick, clubs: [], rng: () => 0, commands: {}, contacts: [],
          touches: [rebound], evidence: [], prevBall: s.ball.pos, path: [] }
        trackPenalty(s, ctx)
        assert.equal(ctx.penaltyExtended, ends)
        if (s.penaltyExtended) delete ctx.penaltyExtended // also exercise the state flag alone
        const attempt = /** @type {const} */ ({ team: defending, playerId: ids[defending] + 1, kind, t: 1 })
        if (playerT == null) {
          ctx.emit('tackle', { ...attempt, outcome: 'miss' })
        } else {
          ctx.evidence.push({ ...attempt, type: 'challenge', outcome: 'playerFirst', ballFirst: false,
            victimId: rebound.playerId, t: playerT, playerT, ballT: 1 })
          ctx.touches.push({ ...rebound, ...attempt })
          ctx.emit('tackle', attempt)
        }
        const decision = decide(s, ctx)
        assert.deepEqual(decision, { type: 'play', team, reason: 'penaltyPlayed', t: cutoff, penaltyComplete: true })
        const expected = structuredClone(s.stats[defending])
        stepMatch(s, decision, ctx)
        stepMatch(s, decision, ctx)
        const tackles = Number(!ends || (playerT != null && playerT <= cutoff))
        assert.deepEqual(s.stats[defending], { ...expected, tackles })
        assert.equal(s.phase, ends ? 'halftime' : 'live')
        assert.equal(s.lifecycle.pendingPenalty, null)
        assert.equal(s.events[0].t, 1)
      }
    }
  })
}

test('expiry promotes an unresolved penalty advantage once before every period transition', () => {
  for (const period of [1, 2, 3, 4]) for (const prior of [false, true]) {
    const s = nearWhistle(period, prior ? 2 : 1)
    const penalty = { kind: 'penalty', team: 0, pos: { x: 41.5 * s.attack[0], z: 0 } }
    const card = { playerId: 'VGR1', color: 'yellow', reason: 'reckless challenge' }
    const queued = { ...card, playerId: 'VGR2' }
    const advantage = /** @type {const} */ ({ type: 'advantage', team: 0,
      playerId: card.playerId, reason: card.reason, t: 0.1 })
    const original = { ...advantage, type: 'restart', restart: penalty, cards: [card] }
    s.discipline = { cards: [queued] }
    s.advantage = { ...advantage, tick: 1, decision: original, delayed: card, shot: false }
    const expected = { ...s.stats[1], fouls: 1, yellowCards: 2 }
    const frame = () => ({ ...context(s), tick: ++s.tick, clubs: [], rng: () => 0, commands: {}, contacts: [],
      touches: [], evidence: [], prevBall: s.ball.pos, path: [] })
    if (prior) {
      assert.equal(stepMatch(s, advantage, frame()), undefined)
      assert.equal(s.phase, 'live')
    }
    const ctx = frame()
    const promoted = stepMatch(s, prior ? null : advantage, ctx)
    if (!promoted) throw new Error('Expected the recalled penalty at expiry')
    assert.equal(promoted.type, 'restart')
    assert.equal(promoted.reason, 'advantage recalled')
    assert.deepEqual(promoted.restart, penalty)
    assert.deepEqual(promoted.cards, [queued, card])
    assert.equal('offenceTick' in promoted ? promoted.offenceTick : undefined, prior ? 1 : undefined)
    assert.equal(s.phase, 'stoppage')
    assert.deepEqual(s.restart, penalty)
    assert.equal(s.penaltyExtended, true)
    assert.equal(s.clock, s.added + (period > 2 ? 900 : 2700))
    assert.equal(s.advantage, null)
    assert.deepEqual(s.discipline.cards, [])
    assert.deepEqual(s.stats[1], expected)
    assert.equal(stepMatch(s, promoted, ctx), undefined)
    assert.deepEqual(s.events.map(e => e.type), ['card', 'card', 'whistle'])
    wait(s, 30)
    assert.equal(s.phase, 'restart')
    take(s)
    flightTick(s, true)
    assert.equal(stepMatch(s, { type: 'play', team: 1, reason: 'caught', penaltyComplete: true }, frame()), undefined)
    assert.equal(s.phase, ['halftime', 'fulltime', 'halftime', 'shootout'][period - 1])
    assert.equal(s.penaltyExtended, false)
    assert.deepEqual(s.stats[1], expected)
    assert.equal(s.events.filter(e => e.type === 'whistle').length, 1)
  }
})

test('a penalty in flight at expiry reaches its ruling in all four periods', () => {
  for (const period of [1, 2, 3, 4]) {
    const s = penaltyFlight(period, 2)
    const limit = (period > 2 ? 900 : 2700) + s.added
    flightTick(s, false)
    assert.equal(s.clock, limit - 3)
    const repeated = context(s)
    trackPenalty(s, repeated)
    assert.equal(repeated.penaltyExtended, false)
    assert.equal(s.penaltyExtended, false)
    flightTick(s, true)
    assert.equal(s.phase, 'live')
    assert.equal(s.clock, limit)
    assert.equal(s.penaltyExtended, true)
    s.lastRestart.otherTouched = true // a parry does not settle a moving kick
    const copy = JSON.parse(JSON.stringify(s))
    for (const match of [s, copy]) {
      flightTick(match, true)
      assert.equal(match.clock, limit)
      assert.equal(match.phase, 'live')
      flightTick(match, true, { ...goal(0), penaltyComplete: true })
      assert.equal(match.lifecycle.pendingPenalty, null)
      assert.equal(match.penaltyExtended, false)
      assert.equal(match.phase, 'goal')
      assert.equal(match.restart, null)
      assert.equal(match.events.at(-1).restart, null)
      wait(match, 180)
      assert.equal(match.phase, period % 2 ? 'halftime' : 'fulltime')
      assert.deepEqual(match.score, [1, 0])
      assert.deepEqual(match.events.map(e => e.type), ['goal', period % 2 ? 'half' : 'fulltime'])
    }
    assert.deepEqual(copy, s)
  }
})

test('completion on either side of expiry never revives a settled kick', () => {
  for (const remaining of [1, 2, 3]) {
    const s = penaltyFlight(1, remaining)
    flightTick(s, remaining === 1)
    flightTick(s, remaining <= 2, caught)
    assert.equal(s.penaltyExtended, false)
    assert.equal(s.lifecycle.pendingPenalty, null)
    if (remaining === 3) {
      assert.equal(s.phase, 'live')
      const ctx = context(s)
      trackPenalty(s, ctx)
      assert.equal(ctx.pendingPenalty, null)
      s.tick++
      trackPenalty(s, ctx)
      assert.equal(ctx.pendingPenalty, null)
      assert.equal(ctx.penaltyExtended, false)
      stepMatch(s, null, ctx)
    }
    assert.equal(s.phase, 'halftime')
    assert.deepEqual(s.score, [0, 0])
  }
})

test('retakes get a fresh origin, and a missed extended penalty ends the period without a restart', () => {
  const s = penaltyFlight(2, 1)
  flightTick(s, true, foul('penalty'))
  assert.equal(s.phase, 'stoppage')
  assert.equal(s.lifecycle.pendingPenalty, null)
  assert.equal(s.penaltyExtended, true)
  wait(s, 30)
  take(s)
  assert.equal(s.lastRestart.tick, 32)
  flightTick(s, true)
  flightTick(s, true, { ...foul('goalKick'), reason: 'goalLine', penaltyComplete: true })
  assert.equal(s.phase, 'fulltime')
  assert.equal(s.restart, null)
  assert.equal(s.penaltyExtended, false)
  assert.equal(s.lifecycle.pendingPenalty, null)
  assert.deepEqual(s.score, [0, 0])
})

test('release-tick completion, pre-expiry restart, ordinary kicks and shootouts leave no pending kick', () => {
  for (const ruling of [caught, foul('corner'), goal(0)]) {
    const s = penaltyFlight(1, 3)
    flightTick(s, false, ruling)
    const ctx = context(s)
    trackPenalty(s, ctx)
    assert.equal(ctx.pendingPenalty, null)
    assert.equal(s.lifecycle.pendingPenalty, null)
    if (ruling.type === 'goal') assert.equal(s.restart.kind, 'kickoff')
  }
  for (const s of [nearWhistle(1, 1), knockout()]) {
    if (s.phase === 'shootout') take(s)
    s.tick++
    const ctx = context(s)
    trackPenalty(s, ctx)
    assert.equal(ctx.pendingPenalty, null)
    assert.equal(ctx.penaltyExtended, false)
    stepMatch(s, null, ctx)
    assert.equal(s.phase, s.shootout ? 'shootout' : 'halftime')
  }
})
