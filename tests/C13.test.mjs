import test from 'node:test'
import assert from 'node:assert/strict'
import { clubs } from '../roster/index.mjs'
import { selectPlayers } from '../selection/index.mjs'

const v = (x = 0, z = 0) => ({ x, z })
const zero = { x: 0, y: 0, z: 0 }

function fixture() {
  const sides = clubs.slice(0, 2).map((club, team) => {
    const xi = club.xi.map(id => club.players.find(p => p.id === id))
    const outfield = xi.filter(p => p.position !== 'GK')
    const positions = [v(-1, team), v(1, team), v(-1, 9), v(-45, 0)]
    return [...outfield.slice(0, 3), xi.find(p => p.position === 'GK')].map((p, i) => ({
      ...p, team, pos: positions[i], home: { ...positions[i] }, vel: v(), facing: v(team ? -1 : 1),
      stamina: 1, balance: 1, stride: 0, recovery: 0, yellow: 0, red: false
    }))
  })
  const s = {
    matchId: 'duel', tick: 0, phase: 'live', period: 1, attack: [1, -1],
    players: sides.flat(), ball: { pos: { ...zero, y: 0.11 }, vel: { ...zero }, spin: { ...zero } },
    possession: null, lastTouch: null, restart: null,
    selected: sides.map(side => side[0].id), nextSelected: sides.map(side => side[1].id)
  }
  return { s, home: sides[0], away: sides[1] }
}

function command(s, changes = {}) {
  return {
    tick: s.tick, seq: s.tick + 1, matchId: s.matchId, move: v(), aim: v(),
    action: 'none', edge: 'hold', held: 0, sprint: false, shield: false, assist: 0.5,
    ...changes
  }
}

const press = { action: 'switch', edge: 'press' }
const ctx = Object.freeze({ dt: 1 / 60, commands: Object.freeze({}) })

test('two human seats keep distinct owners through a three-second loose-ball scramble', () => {
  const { s, home, away } = fixture()
  const changes = []
  const previews = new Set()
  for (s.tick = 0; s.tick < 180; s.tick++) {
    const previous = [...s.selected]
    s.ball.pos.x = s.tick % 2 ? 0.38 : -0.38
    // A defender breaks clear, then a short ricochet momentarily favours the old player.
    if (s.tick === 60) home[1].pos.x = away[1].pos.x = 6
    if (s.tick >= 60) s.ball.pos.x = s.tick > 60 && s.tick < 67 ? -1 : 6
    let input = {}
    if (s.tick === 30) input = { ...press, move: v(0, 1) }
    if (s.tick === 31) input = { ...press, seq: 31 } // retransmission
    if (s.tick >= 32 && s.tick < 36) input = { action: 'switch', edge: 'hold' }
    if (s.tick === 36) input = { action: 'switch', edge: 'release' }
    const inputs = [command(s, input), command(s)]
    selectPlayers(s, inputs, ctx)
    if (s.tick >= 30 && s.tick < 60) previews.add(s.nextSelected[0])

    for (const team of [0, 1]) {
      const side = team ? away : home
      const id = s.selected[team]
      if (id !== previous[team]) changes.push([s.tick, team, id])
      assert.ok(side.some(p => p.id === id))
      assert.ok(side.some(p => p.id === s.nextSelected[team] && p.id !== id))
    }
    // Integration routes humans by the new IDs before C07 fills the remaining slots.
    const commands = Object.fromEntries(inputs.map((c, team) => [s.selected[team], c]))
    assert.equal(Object.keys(commands).length, 2)
  }
  assert.equal(previews.size, 1)
  assert.deepEqual(changes, [[30, 0, home[2].id], [60, 0, home[1].id], [60, 1, away[1].id]])
})

test('world-space switch preview matches the press, including after halftime', () => {
  const { s, home, away } = fixture()
  s.period = 2
  s.attack.reverse()
  const directions = [{ move: v(1, 0), aim: v(0, 1) }, { aim: v(1, 0) }]
  selectPlayers(s, directions.map(d => command(s, d)), ctx)
  assert.deepEqual(s.nextSelected, [home[2].id, away[1].id])
  const preview = [...s.nextSelected]
  s.tick++
  selectPlayers(s, directions.map(d => command(s, { ...d, ...press })), ctx)
  assert.deepEqual(s.selected, preview)
  s.tick++
  selectPlayers(s, [command(s, { ...press, move: v(0, -1) }), command(s, { action: 'run', edge: 'press' })], ctx)
  assert.deepEqual(s.selected, [home[0].id, away[1].id])
})

test('repair stale selections and dismissals immediately, even during a manual lock', () => {
  const { s, home, away } = fixture()
  s.selected.fill(home[0].id)
  away[0].red = true
  selectPlayers(s, [command(s, press), null], ctx)
  assert.deepEqual(s.selected, [home[1].id, away[1].id])
  home[1].red = true
  s.tick++
  selectPlayers(s, [], ctx)
  assert.equal(s.selected[0], home[0].id)
  assert.equal(s.nextSelected[0], home[2].id)
  home[2].red = true
  selectPlayers(s, [command(s, press)], ctx)
  assert.equal(s.selected[0], home[0].id)
  assert.equal(s.nextSelected[0], '')
})

test('a stoppage substitution removes outgoing owners and previews even with a stale taker ID', () => {
  const { s, home, away } = fixture()
  selectPlayers(s, [command(s, press)], ctx)
  const outgoing = [home[1], away[1]]
  assert.equal(s.selected[0], outgoing[0].id)
  assert.equal(s.nextSelected[1], outgoing[1].id)
  s.tick++
  s.phase = 'stoppage'
  s.restart = { team: 0, kind: 'direct', pos: v(1), takerId: outgoing[0].id }
  const incoming = outgoing.map(p => {
    const club = clubs[p.team]
    const sub = club.players.find(q => !club.xi.includes(q.id) && q.position !== 'GK')
    s.players[s.players.indexOf(p)] = { ...p, ...sub }
    return sub.id
  })
  selectPlayers(s, [], ctx)
  assert.equal(s.selected[0], incoming[0])
  assert.equal(s.nextSelected[1], incoming[1])
  for (const p of outgoing) assert.ok(![...s.selected, ...s.nextSelected].includes(p.id))
})

test('kickoff and keeper restarts take priority, then return to live outfield selection', () => {
  const { s, home, away } = fixture()
  s.phase = 'kickoff'
  s.restart = { team: 0, kind: 'kickoff', pos: v(), takerId: home[2].id }
  selectPlayers(s, [command(s, press)], ctx)
  assert.equal(s.selected[0], home[2].id)
  s.tick++
  s.phase = 'restart'
  s.restart = { team: 1, kind: 'goalKick', pos: v(-45), takerId: away[3].id }
  selectPlayers(s, [null, command(s, press)], ctx)
  assert.equal(s.selected[1], away[3].id)
  s.tick++
  s.restart = { team: 1, kind: 'throw', pos: v(-1, 9) }
  selectPlayers(s, [], ctx)
  assert.equal(s.selected[1], away[2].id)
  s.tick++
  s.phase = 'live'
  s.restart = null
  s.ball.heldBy = away[3].id
  selectPlayers(s, [], ctx)
  assert.equal(s.selected[1], away[3].id)
  s.tick++
  s.ball.heldBy = null
  s.ball.pos.x = 1
  selectPlayers(s, [], ctx)
  assert.equal(s.selected[1], away[1].id)
})

test('anticipate a rolling ball and prefer a nearby deliberate receiver in possession', () => {
  const { s, home, away } = fixture()
  home[1].pos.x = 4
  s.ball.vel.x = 22
  selectPlayers(s, [], ctx)
  assert.equal(s.selected[0], home[1].id)
  s.tick++
  s.ball.vel.x = 0
  s.possession = 1
  s.lastTouch = { playerId: away[1].id, team: 1, deliberate: true, tick: s.tick - 1 }
  s.ball.pos.z = 1
  selectPlayers(s, [], ctx)
  assert.equal(s.selected[1], away[1].id)
})

test('stable ID ties and isolated match locks, with only the two selection fields writable', () => {
  const { s, home } = fixture()
  const clone = structuredClone(s)
  clone.players.reverse()
  const inputs = [command(s, { ...press, move: v(0, 1) }), null]
  const before = structuredClone({ s, inputs })
  selectPlayers(s, inputs, ctx)
  assert.equal(s.selected[0], home[2].id)
  assert.deepEqual({ s: { ...s, selected: before.s.selected, nextSelected: before.s.nextSelected }, inputs }, before)

  clone.selected[0] = home[2].id
  clone.tick++
  selectPlayers(clone, [], ctx)
  assert.equal(clone.selected[0], [home[0].id, home[1].id].sort()[0])
  s.tick++
  selectPlayers(s, [], ctx)
  assert.equal(s.selected[0], home[2].id)
})
