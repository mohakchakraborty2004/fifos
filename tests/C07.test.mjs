import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { clubs } from '../roster/index.mjs'
import { planAI } from '../tactics/index.mjs'

const dt = 1 / 60
const movementTest = {
  skip: !existsSync(new URL('../movement/index.mjs', import.meta.url)) && 'B03 pending integration'
}
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
const pressActions = ['contain', 'tackle']

// A03 orders each line from the attacking side's right to its left.
function lineup(club, team, sign) {
  let index = 0
  const lines = [1, ...club.formation.split('-').map(Number)]
  return lines.flatMap((size, line) => Array.from({ length: size }, (_, slot) => {
    const id = club.xi[index++]
    const { position, role, number, attributes } = club.players.find(p => p.id === id)
    const x = line === 0 ? -49 : -32 + 28 * (line - 1) / (lines.length - 2)
    const z = size === 1 ? 0 : (1 - 2 * slot / (size - 1)) * (size === 2 ? 8 : 21)
    const home = { x: x * sign, z: z * sign }
    return { id, team, position, role, number, attributes, home, pos: { ...home },
      facing: { x: sign, z: 0 }, vel: { x: 0, z: 0 }, balance: 1, stamina: 1,
      stride: 0, recovery: 0, yellow: 0, red: false }
  }))
}

function match(home = clubs[0], away = clubs[1], sign = 1) {
  return {
    matchId: 'drill', seed: 53, tick: 601, phase: 'live', period: sign === 1 ? 1 : 2,
    clock: 10, added: 0, score: [0, 0], attack: [sign, -sign],
    settings: { halfSeconds: 360, knockout: false, weather: 'dry', stadium: 'Harbour' },
    clubs: [home.id, away.id], players: [...lineup(home, 0, sign), ...lineup(away, 1, -sign)],
    ball: { pos: { x: 0, y: 0.11, z: 0 }, vel: { x: 0, y: 0, z: 0 }, spin: { x: 0, y: 0, z: 0 } },
    lastTouch: null, possession: 0, selected: [home.xi[9], away.xi[9]],
    nextSelected: [home.xi[8], away.xi[8]], restart: null, advantage: null, offside: null,
    events: [], stats: [{}, {}]
  }
}

function plan(s, commands = {}) {
  const ctx = { commands, clubs, dt, contacts: [], touches: [], evidence: [], path: [],
    rng: () => 0.25, emit: () => assert.fail('AI emitted an event'), prevBall: { ...s.ball.pos } }
  planAI(s, ctx)
  assert.deepEqual(ctx.contacts, [])
  return commands
}

function turnover(sign = 1) {
  const s = match(clubs[0], clubs[1], sign)
  const [press, cover, carrier, check, runner] = [2, 3, 20, 17, 21].map(i => s.players[i])
  press.pos = { x: -3.6 * sign, z: 1.1 * sign }
  cover.pos = { x: -10 * sign, z: -4 * sign }
  carrier.pos = { x: 0.3 * sign, z: 0 }
  check.pos = { x: 4 * sign, z: -4 * sign }
  runner.pos = { x: -2 * sign, z: 4 * sign }
  const before = plan(s)
  assert.ok(!pressActions.includes(before[press.id].action))
  s.tick++
  s.possession = 1
  return { s, press, cover, carrier, check, runner }
}

test('turnover in either half produces one presser, goal-side cover and two passing angles', () => {
  for (const sign of [1, -1]) {
    const { s, press, cover, check, runner } = turnover(sign)
    const c = plan(s)
    const pressing = s.players.filter(p => pressActions.includes(c[p.id]?.action))
    assert.deepEqual(pressing, [press])
    assert.ok(sign * c[press.id].move.x > 0.9)
    const coverMove = c[cover.id].move
    assert.ok(sign * coverMove.x > 0.6 && sign * coverMove.z > 0.6)
    assert.ok(sign * c[check.id].move.x > 0 && sign * c[runner.id].move.x < 0)
    assert.ok(c[check.id].move.z * c[runner.id].move.z < 0)
  }
})

test('real B03 movement closes the gap, holds cover and separates outlets over 90 ticks',
  movementTest, async () => {
    const { movePlayer } = await import('../movement/index.mjs')
    const { s, press, cover, carrier, check, runner } = turnover()
    const spread = distance(check.pos, runner.pos)
    for (let i = 0; i < 90; i++, s.tick++) {
      // Hold the opponent on the ball while the two blocks reorganise.
      const commands = plan(s, { [carrier.id]: {} })
      for (const p of s.players) {
        if (p.position !== 'GK' && p !== carrier) movePlayer(p, commands[p.id], { dt })
      }
    }
    assert.ok(distance(press.pos, s.ball.pos) < 1)
    assert.ok(distance(cover.pos, { x: -6, z: 0 }) < 2)
    assert.ok(distance(check.pos, runner.pos) > spread + 5)
    assert.ok(check.pos.x > 4 && runner.pos.x < -5)
  })

test('tired or isolated presser drops inside while a supported high press attacks the ball', () => {
  const { s, press, cover } = turnover()
  s.players[9].pos.x = 16
  press.pos = { x: -1, z: 4 }
  assert.ok(plan(s)[press.id].move.x > 0)
  press.stamina = 0.18
  assert.ok(plan(s)[press.id].move.x < 0)
  press.stamina = 1
  cover.pos.x = -23
  assert.ok(plan(s)[press.id].move.x < 0)
})

test('preserves humans without inspecting input, ignores dismissed players and keeps state immutable', () => {
  const { s, carrier, press } = turnover()
  press.red = true
  const before = structuredClone(s)
  const human = new Proxy({}, { get: () => assert.fail('inspected human command') })
  const commands = plan(s, { [carrier.id]: human })
  assert.equal(commands[carrier.id], human)
  delete commands[carrier.id]
  assert.equal(commands[press.id], undefined)
  assert.equal(Object.keys(commands).length, 18)
  const replay = plan(s, { [carrier.id]: { aim: { x: 0, z: 1 }, action: 'shot' } })
  delete replay[carrier.id]
  assert.deepEqual(commands, replay)
  assert.deepEqual(s, before)
})

test('every A03 XI supplies bounded, finite commands on both sides of possession', () => {
  for (const [i, club] of clubs.entries()) {
    const s = match(club, clubs[(i + 1) % clubs.length])
    for (const possession of [0, 1, null]) {
      s.possession = possession
      s.ball.pos.z = 31
      s.ball.vel.x = 14
      const commands = plan(s)
      assert.equal(Object.keys(commands).length, 20)
      for (const p of s.players) {
        const c = commands[p.id]
        if (p.position === 'GK') {
          assert.equal(c, undefined)
          continue
        }
        assert.equal(c.matchId, s.matchId)
        assert.equal(c.tick, s.tick)
        assert.equal(c.seq, s.tick)
        assert.ok(Math.hypot(c.move.x, c.move.z) <= 1 + 1e-10)
        assert.ok(Math.abs(Math.hypot(c.aim.x, c.aim.z) - 1) < 1e-10)
        assert.ok(c.held >= 0 && c.assist >= 0 && c.assist <= 1)
        assert.equal(typeof c.sprint, 'boolean')
        assert.equal(typeof c.shield, 'boolean')
      }
    }
  }
})

test('AI takes kickoff and each restart, including after a delay and without a nominated taker', () => {
  const s = match()
  const taker = s.players[20]
  for (const kind of ['kickoff', 'throw', 'corner', 'drop', 'goalKick', 'direct', 'indirect', 'penalty']) {
    s.phase = 'restart'
    const [x, z] = ({ throw: [7, 34], corner: [-52.5, 34], goalKick: [47, 0],
      penalty: [-41.5, 0], indirect: [-20, 7] })[kind] ?? [0, 0]
    s.restart = { kind, team: 1, takerId: taker.id, pos: { x, z } }
    for (const tick of [0, 60, 127]) {
      s.tick = tick
      const c = plan(s)
      assert.deepEqual(Object.keys(c).filter(id => c[id].edge === 'release'), [taker.id])
      assert.equal(c[taker.id].action, kind === 'corner' ? 'cross' :
        kind === 'penalty' ? 'shot' : kind === 'goalKick' ? 'loft' : 'pass')
      assert.ok(c[taker.id].held > 0)
    }
  }
  s.phase = 'kickoff'
  s.restart = null
  const commands = plan(s)
  assert.equal(commands[s.players[9].id].action, 'pass')
  assert.ok(commands[s.players[9].id].aim.x < 0)
  assert.ok(commands[s.players[20].id].move.x > 0)
})

test('human and goalkeeper restart takers retain exclusive control and breaks are idle', () => {
  const s = match()
  s.phase = 'restart'
  for (const taker of [s.players[0], s.players[9]]) {
    s.restart = { kind: 'goalKick', team: 0, pos: { x: -47, z: 0 }, takerId: taker.id }
    const commands = plan(s, taker.position === 'GK' ? {} : { [taker.id]: { action: 'none' } })
    assert.ok(Object.values(commands).every(c => c.action === 'none'))
  }
  for (const phase of ['setup', 'countdown', 'goal', 'stoppage', 'halftime', 'fulltime']) {
    s.phase = phase
    assert.ok(Object.values(plan(s)).every(c => c.action === 'none' && !c.move.x && !c.move.z))
  }
})

test('stationary loose ball yields a live kick within a scan, with a shot in range', () => {
  for (const x of [0, 42]) {
    const s = match()
    s.possession = null
    s.ball.pos.x = x
    const p = s.players[9]
    p.pos = { x: x - 0.3, z: 0 }
    const kicks = []
    for (let i = 0; i < 36; i++, s.tick++) {
      const c = plan(s)[p.id]
      if (c.edge === 'release') kicks.push(c)
    }
    assert.ok(kicks.length > 0)
    if (x === 42) assert.ok(kicks.every(c => c.action === 'shot' && c.aim.x > 0))
  }
})

test('pressure cannot repeat a confirmed strike while the ball is still in reach', () => {
  for (const [x, action] of [[0, 'pass'], [42, 'shot']]) {
    const s = match()
    const carrier = s.players[9]
    s.ball.pos.x = x
    carrier.pos = { x: x - 0.1, z: 0 }
    s.players[7].pos = { x: x + 7, z: 5 }
    s.players[14].pos = { x: x - 0.9, z: -1.6 }
    const command = () => plan(s)[carrier.id]
    assert.equal(command().action, action)
    s.tick++
    assert.equal(command().edge, 'release', 'a missed attempt can retry')
    s.lastTouch = { playerId: carrier.id, team: 0, kind: action, tick: s.tick, t: 0.5,
      pos: { ...s.ball.pos }, deliberate: true, save: false }
    s.ball.pos.x += 0.6
    s.ball.vel.x = action === 'pass' ? 10 : 24
    s.tick += 2
    assert.equal(command().action, 'none')
    s.tick += 10
    s.ball.vel.x = 0
    assert.equal(command().edge, 'release', 'recovery expires even for a stopped ball')
  }
})

test('updated world anchors change the weak-side outlet on the very next tick', () => {
  const s = match()
  s.lineup = [{ seq: 1, formation: '4-3-3', width: 'wide' }]
  const winger = s.players[8]
  s.ball.pos.z = -9
  s.players[9].pos = { x: 0, z: -9 }
  winger.pos = { x: 12, z: 17 }
  winger.home.z = 26
  assert.ok(plan(s)[winger.id].move.z > 0)
  s.lineup[0] = { seq: 2, formation: '4-3-3', width: 'narrow' }
  winger.home.z = 12
  s.tick++
  assert.ok(plan(s)[winger.id].move.z < 0)
})

test('forward checks back when the defensive line steps up, then runs beyond on a moving ball', () => {
  const { s, runner, carrier } = turnover()
  for (const p of s.players) {
    if (p.team === 0 && p.position !== 'GK') p.pos.x = Math.max(-7, p.pos.x)
  }
  runner.pos.x = -9
  assert.ok(plan(s)[runner.id].move.x > 0)
  s.ball.pos.x = -13
  s.ball.vel.x = -4
  carrier.pos.x = -13
  s.tick++
  assert.ok(plan(s)[runner.id].move.x < 0)
})

test('B03 reaches a playable kickoff and retries a stationary ball in live play', movementTest, async () => {
  const { movePlayer } = await import('../movement/index.mjs')
  for (const [i, club] of clubs.entries()) {
    const s = match(club, clubs[(i + 1) % clubs.length])
    // No physics in this drill. Hold the ball at centre to test recovery if
    // a release misses contact or the ball stops just after the restart.
    for (const phase of ['kickoff', 'live']) {
      s.phase = phase
      let reached = false
      for (let tick = 0; tick < 180 && !reached; tick++) {
        const commands = plan(s)
        for (const p of s.players) {
          if (p.position === 'GK') continue
          const c = commands[p.id]
          movePlayer(p, c, { dt })
          if (p.team === 0 && c.edge === 'release' && distance(p.pos, s.ball.pos) < 0.9) reached = true
        }
        s.tick++
      }
      assert.ok(reached, club.id + ' stalled in ' + phase)
    }
  }
})
