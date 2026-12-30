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

function plan(s, commands = {}, rng = () => 0.25) {
  const ctx = { commands, clubs, dt, contacts: [], touches: [], evidence: [], path: [],
    rng, emit: () => assert.fail('AI emitted an event'), prevBall: { ...s.ball.pos } }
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

test('preserves human controls without reading private aim, ignores dismissed players and keeps state immutable', () => {
  const { s, carrier, press } = turnover()
  press.red = true
  const before = structuredClone(s)
  const human = new Proxy({ action: 'shot' }, { get(target, key) {
    assert.equal(key, 'action', 'only check for an explicit run request')
    return target[key]
  } })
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
    s.restart = { kind, team: 1, takerId: taker.id, pos: { x, z }, preparedTick: 0 }
    for (const tick of [kind === 'penalty' ? 48 : 0, 60, 127]) {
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

// Two centre-backs away from the duel. Fix the outlets elsewhere so only
// visible neighbour motion changes the first defender's tactical direction.
function supportPair(gap) {
  const s = match()
  const [p, q, check, runner, carrier] = [2, 3, 5, 8, 9].map(i => s.players[i])
  s.players = [p, q, check, runner, carrier]
  p.home.z = 0
  p.pos = { x: -25, z: 0 }
  q.pos = { x: -25, z: gap }
  check.pos = { x: -6, z: 9 }
  runner.pos = { x: 13, z: -8 }
  carrier.pos = { x: 0, z: 0 }
  return { s, p, q }
}

test('closing speed anticipates a crossing, with bounded local and line corrections', () => {
  const { s, p, q } = supportPair(3.5)
  const move = () => plan(s)[p.id].move
  const base = move()
  assert.deepEqual(base, { x: 1, z: 0 })
  q.vel.z = -6
  const closing = move()
  assert.ok(closing.z < -0.2 && distance(closing, base) <= 0.42)
  assert.ok(Math.hypot(closing.x, closing.z) <= 1 + 1e-12)

  q.pos.z = 8
  q.vel.z = 4
  const along = move()
  assert.ok(along.z > 0 && distance(along, base) <= 0.09)
  q.position = 'MF'
  assert.deepEqual(move(), base)
  q.position = 'DF'
  q.pos.z = 15
  assert.deepEqual(move(), base)
  q.pos = { ...p.pos }
  assert.ok(move().z * plan(s)[q.id].move.z < 0, 'coincident teammates split')
})

test('C05 falls and slides suspend movement and group influence until recovery ends', () => {
  for (const kind of ['fall', 'slide']) {
    const { s, p, q } = supportPair(8)
    q.vel.z = 4
    q.impact = { kind }
    q.recovery = 0.5
    const down = plan(s)
    assert.deepEqual(down[q.id].move, { x: 0, z: 0 })
    assert.equal(down[q.id].action, 'none')
    assert.deepEqual(down[p.id].move, { x: 1, z: 0 })
    q.recovery = 0
    assert.ok(plan(s)[p.id].move.z > 0)
    q.recovery = 0.5
    q.pos.z = 1
    assert.ok(plan(s)[p.id].move.z < 0, 'still leaves room for the fallen player')
  }
})

test('steering leaves contact paths, designated pressure and cover intact', () => {
  const { s, p } = supportPair(1)
  const base = { x: 1, z: 0 }
  assert.ok(plan(s)[p.id].move.z < 0)
  p.pendingStrike = { tick: s.tick }
  assert.deepEqual(plan(s)[p.id].move, base)
  delete p.pendingStrike
  s.ball.pos.x = -20
  s.ball.vel.x = -14
  // Isolate support from a fast incoming pass with a closer, human receiver.
  s.players.at(-1).pos.x = -20
  const commands = () => plan(s, { [s.players.at(-1).id]: {} })
  assert.equal(commands()[p.id].move.z, 0)

  const drill = turnover()
  const before = plan(drill.s)
  const [a, b] = [drill.s.players[1], drill.s.players[4]]
  a.pos = { x: -4, z: 1.1 }
  b.pos = { x: -10, z: -4.5 }
  const after = plan(drill.s, { [a.id]: {}, [b.id]: {} })
  for (const role of [drill.press, drill.cover]) assert.deepEqual(after[role.id], before[role.id])
})

test('shuffled rosters give identical commands without reordering state', () => {
  const { s } = turnover()
  for (const possession of [0, 1, null]) {
    s.possession = possession
    const expected = plan(s)
    // 7 is coprime to 22, so every player is retained once.
    s.players = s.players.map((_, i, players) => players[(7 * i + 3) % players.length])
    const ids = s.players.map(p => p.id)
    assert.deepEqual(plan(s), expected)
    assert.deepEqual(s.players.map(p => p.id), ids)
  }
})

test('support cannot push a player farther forward at the offside line or outside a touchline', () => {
  const { s, p, q } = supportPair(0)
  p.pos = { x: 30, z: 32.5 }
  q.pos = { x: 29, z: 32 }
  s.players.push(...match().players.filter(r => r.team === 1))
  for (const opponent of s.players.filter(r => r.team === 1 && r.position !== 'GK')) {
    opponent.pos.x = 31
  }
  const crowded = plan(s)[p.id].move
  q.red = true
  const alone = plan(s)[p.id].move
  assert.deepEqual(crowded, alone)
  assert.ok(crowded.x < 0 && crowded.z < 0)
})

// Replay the same ball path and possession changes with the actual formation
// anchors and B03. A pair-tick counts one unordered pair in one 60 Hz frame.
test('seeded changes of possession limit overlaps without delaying pressure', {
  skip: movementTest.skip || (!existsSync(new URL('../integration/simulation.mjs', import.meta.url)) &&
    'C17 formation anchors pending integration')
}, async t => {
  const { create } = await import('../integration/simulation.mjs')
  const { movePlayer } = await import('../movement/index.mjs')
  const gaps = [], pressure = []
  let overlaps = 0, close = 0, acceleration = 0, peak = 0
  for (const [i, seed] of [42, 20260054, 7007, 173].entries()) {
    const ids = clubs.slice(i * 2, i * 2 + 2).map(c => c.id)
    const s = create({ matchId: 'spacing-' + seed, seed, clubs: ids, settings: { halfSeconds: 360 } })
    s.phase = 'live'
    s.restart = null
    const players = s.players.filter(p => p.position !== 'GK')
    let state = seed
    const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32)
    let target = { x: 0, z: 0 }
    for (let leg = 0; leg < 16; leg++) {
      const start = target
      target = { x: random() * 60 - 30, z: random() * 54 - 27 }
      s.possession = leg % 2
      let pressed = false
      for (let frame = 0; frame < 150; frame++) {
        s.tick++
        for (const k of ['x', 'z']) {
          s.ball.pos[k] = start[k] + (target[k] - start[k]) * frame / 150
          s.ball.vel[k] = (target[k] - start[k]) / 2.5
        }
        const ctx = { dt, clubs, commands: {} }
        planAI(s, ctx)
        for (const p of players) {
          const velocity = { ...p.vel }
          movePlayer(p, ctx.commands[p.id], ctx)
          const a = distance(p.vel, velocity) / dt
          acceleration += a
          peak = Math.max(peak, a)
          if (leg && !pressed && frame <= 120 && p.team !== s.possession && distance(p.pos, s.ball.pos) <= 3) {
            pressed = true
            pressure.push(frame)
          }
        }
        const nearest = players.map(() => Infinity)
        for (const [j, p] of players.entries()) {
          for (let k = j + 1; k < players.length; k++) {
            if (p.team !== players[k].team) continue
            const d = distance(p.pos, players[k].pos)
            nearest[j] = Math.min(nearest[j], d)
            nearest[k] = Math.min(nearest[k], d)
            if (d < 2) close++
            if (d < 0.8) overlaps++
          }
        }
        gaps.push(...nearest)
      }
    }
  }
  const quantile = (values, q) => values.sort((a, b) => a - b)[Math.floor(values.length * q)]
  t.diagnostic(JSON.stringify({ overlaps, close, nearestP05: quantile(gaps, 0.05),
    meanAcceleration: acceleration / gaps.length, peak, transitionsPressed: pressure.length,
    medianPressTicks: quantile(pressure, 0.5) }))
  // The unsteered 4fb2fa4 baseline had 348 overlaps, 3061 close pair-ticks
  // and 48/60 turnovers pressed within two seconds. Allow movement tuning.
  assert.ok(overlaps < 250 && close < 2000)
  assert.ok(pressure.length >= 45 && quantile(pressure, 0.5) < 30)
  assert.ok(peak <= 11 + 1e-8)
})

test('penalty preparation uses the current award and never reads the keeper or pre-rolls a shot', () => {
  const s = match()
  s.phase = 'shootout'
  const taker = s.players[11]
  const keeper = s.players[0]
  const human = new Proxy({}, { get: () => assert.fail('read the keeper command') })
  s.restart = { kind: 'penalty', team: 1, takerId: taker.id, keeperId: keeper.id, pos: { x: 41.5, z: 0 } }
  const waiting = () => {
    const commands = plan(s, { [keeper.id]: human }, () => assert.fail('early random draw'))
    assert.equal(commands[keeper.id], human)
    assert.equal(commands[taker.id].action, 'none')
    assert.deepEqual(commands[taker.id].move, { x: 0, z: 0 })
  }
  waiting()
  s.restart.preparedTick = s.tick
  for (let age = 0; age < 48; age++, s.tick++) waiting()
  const shot = plan(s, { [keeper.id]: human })[taker.id]
  assert.equal(shot.edge, 'release')
  assert.deepEqual(plan(structuredClone(s))[taker.id], shot)
  s.tick++
  assert.equal(plan(s)[taker.id].edge, 'release', 'an unconfirmed contact can retry')
})

test('penalty sticks use C12 world Z, preferred-foot curl and the correct end', () => {
  for (const sign of [1, -1]) {
    const s = match(clubs[0], clubs[1], sign)
    for (const phase of ['restart', 'shootout']) {
      s.phase = phase
      for (const p of s.players) {
        const end = phase === 'shootout' ? 1 : s.attack[p.team]
        s.restart = { kind: 'penalty', team: p.team, takerId: p.id, preparedTick: s.tick - 48, pos: { x: 41.5 * end, z: 0 } }
        const c = plan(s)[p.id]
        assert.equal(c.action, 'shot')
        assert.equal(c.edge, 'release')
        assert.ok(c.held > 0 && c.held <= 0.85)
        assert.ok(c.aim.x * end > 0)
        for (const stick of [c.aim, c.move]) assert.ok(Math.abs(Math.hypot(stick.x, stick.z) - 1) < 1e-12)
        // The fixture's constant 0.25 draws cancel execution error.
        assert.ok(Math.abs(c.aim.z * 11 * 0.38 + 2.9) < 1e-10)
        const profile = clubs[p.team].players.find(q => q.id === p.id)
        assert.equal(Math.sign(c.move.z * end), profile.foot === 'L' ? -1 : 1)
      }
    }
  }
})

test('only an explicitly nominated, unassigned penalty keeper gets a C07 command', () => {
  const s = match()
  s.phase = 'shootout'
  for (const team of [0, 1]) {
    const taker = s.players[11 * team]
    const defender = s.players[11 * (1 - team)]
    s.restart = { kind: 'penalty', team, takerId: taker.id, preparedTick: s.tick - 48, pos: { x: 41.5, z: 0 } }
    const commands = plan(s)
    assert.equal(commands[defender.id], undefined)
    const central = plan(s, {}, () => 0.05)[taker.id]
    assert.equal(central.move.z, 0)
    assert.ok(Math.abs(central.aim.z * 11 * 0.38) < 0.1)
    assert.notEqual(central.held, commands[taker.id].held)
    assert.deepEqual(Object.keys(commands).filter(id => commands[id].edge === 'release'), [taker.id])
    const human = Object.freeze({ ...commands[taker.id], action: 'none', edge: 'hold' })
    const reserved = plan(s, { [taker.id]: human })
    assert.equal(reserved[taker.id], human)
    assert.ok(Object.values(reserved).every(c => c.action === 'none'))
    delete s.restart.takerId
    assert.equal(plan(s)[taker.id], undefined)
  }
})

const matchIntegration = {
  skip: !existsSync(new URL('../integration/simulation.mjs', import.meta.url)) && 'Match pipeline pending integration'
}

test('outfield AI yields the penalty keeper slot until the reserve takes over',
  matchIntegration, async () => {
    const { create, step } = await import('../integration/simulation.mjs')
    const { substitute } = await import('../match/index.mjs')
    for (const team of [0, 1]) for (const exhausted of [false, true]) {
      const s = create({ clubs: ['CBA', 'VGR'], matchId: 'stand-in', seed: 42 })
      const defending = 1 - team
      const dismissed = s.players.find(p => p.team === defending && p.position === 'GK')
      dismissed.red = true
      const squad = s.personnel[defending]
      squad.dismissed.push(dismissed.id)
      if (exhausted) squad.used = s.competition.subs
      const standIn = team ? 'CBA-dem' : 'VGR-blu'
      const reserve = team ? 'CBA-nor' : 'VGR-cor'
      s.lifecycle.started = true
      s.phase = 'restart'
      s.restart = { kind: 'penalty', team, pos: { x: s.attack[team] * 41.5, z: 0 } }
      step(s, [null, null], [false, false])
      assert.equal(s.restart.keeperId, standIn)
      assert.equal(plan(s)[standIn], undefined)
      const human = Object.freeze({ action: 'rush', edge: 'press' })
      assert.equal(plan(s, { [standIn]: human })[standIn], human)

      const change = substitute(s, defending, team ? 'CBA-ban' : 'VGR-ves', reserve, { dt, clubs, emit() {} })
      assert.equal(change.ok, !exhausted)
      if (exhausted) assert.equal(change.reason, 'subLimit')
      const keeper = exhausted ? standIn : reserve
      while (s.tick < 50) {
        step(s, [null, null], [false, false])
        if (s.tick < 49) assert.equal(s.restart.keeperId, keeper)
        else assert.equal(s.phase, 'live')
        const commands = plan(s)
        assert.equal(commands[keeper], undefined)
        if (!exhausted) assert.ok(commands[standIn], 'former keeper returns to outfield duty')
      }
      assert.equal(s.lastRestart.tick, 49)
    }
  })

test('a temporary keeper can still take an explicitly nominated shootout kick', () => {
  const s = match()
  const [keeper, standIn] = s.players
  keeper.red = true
  s.phase = 'shootout'
  s.restart = { kind: 'penalty', team: 0, pos: { x: 41.5, z: 0 },
    takerId: standIn.id, preparedTick: s.tick - 48 }
  const shot = plan(s)[standIn.id]
  assert.equal(shot.action, 'shot')
  assert.equal(shot.edge, 'release')
  s.restart = null
  assert.equal(plan(s)[standIn.id], undefined)
})

test('both shootout orders allow a keeper choice after selection and start fresh on a retake',
  matchIntegration, async () => {
    const { create, step } = await import('../integration/simulation.mjs')
    const { stepMatch } = await import('../match/index.mjs')
    for (const team of [0, 1]) {
      const s = create({ clubs: ['CBA', 'VGR'], matchId: 'retake', seed: 42, settings: { knockout: true } })
      Object.assign(s, { period: 4, phase: 'live', restart: null, clock: 900, attack: [-1, 1] })
      s.competition.shootoutKick = team
      step(s, [null, null], [false, false])
      const taker = s.shootout.takerId
      const keeper = s.players.find(p => p.team !== team && p.position === 'GK')
      for (const side of [-1, 1]) {
        if (side === 1) {
          // A referee-ordered retake keeps the attempt and taker.
          s.tick++
          stepMatch(s, { type: 'restart', team, reason: 'retake',
            restart: { kind: 'penalty', team, pos: { x: 41.5, z: 0 } } }, { dt, clubs, emit() {} })
        }
        assert.equal(s.shootout.attempt, 1)
        assert.equal(s.restart.takerId, taker)
        const ready = s.tick + 1
        for (let age = 0; age <= 48; age++) {
          const inputs = [null, null]
          const connected = [false, false]
          // Briefly leave and re-enter the defending seat mid-preparation.
          connected[1 - team] = age < 9 || age >= 15
          if (age === 24) inputs[1 - team] = {
            matchId: s.matchId, seq: s.tick + 1, tick: s.tick + 1, action: 'rush', edge: 'press',
            aim: { x: 0, z: side }, move: { x: 0, z: 0 }, held: dt, shield: false, sprint: false, assist: 0.5
          }
          step(s, inputs, connected)
          assert.equal(s.selected[1 - team], keeper.id)
          if (age === 48) break
          assert.equal(s.restart.preparedTick, ready)
          assert.equal(s.restart.dive, age < 24 ? undefined : side)
          assert.notEqual(s.lastTouch?.tick, s.tick)
        }
        assert.equal(s.restart, null)
        assert.equal(s.lastRestart.dive, side)
        assert.equal(s.lastTouch.tick, ready + 48)
        assert.equal(s.lastTouch.playerId, taker)
        assert.equal(s.lastTouch.kind, 'shot')
        assert.equal(s.events.filter(e => e.tick === s.tick && e.type === 'kick').length, 1)
      }
    }
  })

test('taker re-entry keeps manual control and a later handoff cannot stall the AI',
  matchIntegration, async () => {
    const { create, step } = await import('../integration/simulation.mjs')
    const s = create({ clubs: ['CBA', 'VGR'], matchId: 'handoff', seed: 42 })
    s.phase = 'restart'
    s.restart = { kind: 'penalty', team: 0, pos: { x: 41.5, z: 0 } }
    for (let age = 0; age < 60; age++) {
      const press = { matchId: s.matchId, seq: 1, tick: s.tick + 1, action: 'shot', edge: 'press',
        aim: { x: 1, z: 0 }, move: { x: 0, z: 0 }, held: dt, shield: false, sprint: false, assist: 0.5 }
      step(s, [age === 20 ? press : null, null], [age >= 20, false])
      assert.equal(s.restart.preparedTick, 1)
      if (age >= 20) assert.equal(s.restart.charge.action, 'shot')
    }
    const restored = structuredClone(s)
    for (const state of [s, restored]) {
      step(state, [null, null], [false, false])
      assert.equal(state.restart, null)
      assert.equal(state.lastTouch.tick, 61)
      assert.equal(state.lastTouch.kind, 'shot')
    }
    assert.deepEqual(s, restored)
  })

test('disconnected regulation penalties reach the correct goal through C12, B02 and C08',
  matchIntegration, async () => {
    const { create, step } = await import('../integration/simulation.mjs')
    for (const sign of [1, -1]) for (const team of [0, 1]) {
      const s = create({ clubs: ['CBA', 'VGR'], matchId: 'reg', seed: 42, settings: { halfSeconds: 360 } })
      s.attack = [sign, -sign]
      const end = s.attack[team]
      s.phase = 'restart'
      s.restart = { kind: 'penalty', team, pos: { x: end * 41.5, z: 0 } }
      for (let tick = 1; tick <= 48; tick++) {
        step(s, [null, null], [false, false])
        assert.equal(s.restart.preparedTick, 1)
        assert.equal(s.selected[1 - team], s.restart.keeperId)
        assert.equal(s.lastTouch, null)
      }
      step(s, [null, null], [false, false])
      assert.equal(s.lastTouch.kind, 'shot')
      assert.equal(s.lastTouch.team, team)
      assert.ok(s.ball.vel.x * end > 0 && Math.abs(s.ball.vel.z) > 4)
      while (s.phase === 'live' && s.tick < 90) step(s, [null, null], [false, false])
      assert.equal(s.score[team], 1)
      assert.ok(s.events.some(e => e.type === 'goal' && e.team === team && e.pos.x * end > 52.5))
    }
  })

test('disconnected shootouts finish with varied kicks even after the keeper rotation',
  matchIntegration, async t => {
    const { create, step } = await import('../integration/simulation.mjs')
    const { planKeepers } = await import('../keeper/index.mjs')
    const { validateInput } = await import('../host/protocol.mjs')
    const keeperSides = new Set()
    let saves = 0, goals = 0, wide = 0, repeats = 0
    for (const seed of [42, 66, 190, 229, 10, 16, 22, 77]) {
      const s = create({ clubs: ['CBA', 'VGR'], matchId: 'shot', seed, settings: { halfSeconds: 1, knockout: true } })
      const last = new Map()
      while (s.phase !== 'fulltime') {
        assert.ok(s.tick < 12000, 'shootout stalled for seed ' + seed)
        if (s.phase === 'shootout' && s.shootout.attempt === 1 && s.restart && seed % 2) s.attack = [1, -1]
        const pending = s.phase === 'shootout' && s.restart
        const id = pending?.takerId
        const taker = id && s.players.find(p => p.id === id)
        if (taker?.position === 'GK' && s.tick + 1 === pending.preparedTick + 48) {
          // Inspect the C07 → C08 handoff on a copy. Advance only the real
          // match below, including all keeper attempts and sudden death.
          const copy = structuredClone(s)
          copy.tick++
          const ctx = { clubs, dt, commands: {}, rng: () => 0.25 }
          planAI(copy, ctx)
          const command = structuredClone(ctx.commands[id])
          assert.equal(command.edge, 'release')
          validateInput(command, copy, -1, -1)
          planKeepers(copy, ctx)
          assert.deepEqual(ctx.commands[id], command)
          keeperSides.add(taker.team)
        }
        step(s, [null, null], [false, false])
        if (!s.shootout) continue
        if (s.lastTouch?.tick === s.tick && s.lastTouch.save) saves++
        if (!taker) continue
        if (s.tick - pending.preparedTick < 48) {
          assert.equal(s.restart, pending)
          assert.notEqual(s.lastTouch?.tick, s.tick)
          continue
        }
        assert.equal(s.tick - pending.preparedTick, 48)
        assert.equal(s.lastTouch.tick, s.tick, 'nominated taker releases before keeper fallback')
        assert.equal(s.lastTouch.playerId, id)
        assert.equal(s.lastTouch.kind, 'shot')
        assert.ok(s.ball.vel.x > 0)
        if (last.has(id)) {
          assert.notDeepEqual(s.ball.vel, last.get(id))
          repeats++
        }
        last.set(id, { ...s.ball.vel })
      }
      assert.equal(s.endReason, 'shootout')
      assert.notEqual(s.shootout.score[0], s.shootout.score[1])
      assert.deepEqual(s.score, [0, 0])
      goals += s.shootout.score[0] + s.shootout.score[1]
      wide += s.shootout.kicks.filter(k => k.reason === 'out' && Math.abs(k.pos.z) > 3.66).length
    }
    t.diagnostic(JSON.stringify({ goals, wide, saves, repeats }))
    assert.deepEqual(keeperSides, new Set([0, 1]))
    assert.ok(goals && saves && wide && repeats)
  })

function runDrill() {
  const s = match()
  const caller = s.players[9]
  const option = s.players[8]
  caller.pos = { x: -0.4, z: 0 }
  option.pos = { x: 8, z: 7 }
  // The other forward is already beyond the line. The midfield is deep.
  s.players[10].pos = { x: 35, z: -6 }
  const input = (edge, seq = s.tick) => Object.freeze({
    tick: s.tick, seq, matchId: s.matchId, action: 'run', edge, held: dt,
    move: { x: 0, z: 0 }, aim: { x: 1, z: 0 }, sprint: false, shield: false, assist: 0.5
  })
  function support(command, state = s, other = {}) {
    const commands = plan(state, { [caller.id]: command, ...other })
    assert.equal(commands[caller.id], command)
    delete commands[caller.id]
    // Compare tactical choices across ticks, ignoring command timestamps.
    return Object.fromEntries(Object.entries(commands).map(([id, { tick, seq, ...c }]) => [id, c]))
  }
  return { s, caller, option, input, support }
}

test('one run press survives gaps without renewing on a hold, duplicate or release', () => {
  const { s, option, input, support } = runDrill()
  const tick = s.tick
  const neutral = { ...input('hold', 0), action: 'none', held: 0 }
  const ordinary = support(neutral)
  for (const c of [input('hold'), input('release'), { ...input('press'), matchId: 'old' },
    { ...input('press'), action: 'switch' }]) assert.deepEqual(support(c), ordinary)
  const called = support(input('press'))
  assert.deepEqual(Object.keys(called).filter(id => called[id].move.x !== ordinary[id].move.x), [option.id])
  assert.ok(called[option.id].move.x > 0.9 && called[option.id].sprint)
  for (const edge of ['hold', 'release', 'press', 'gap']) {
    s.tick++
    const c = edge === 'gap' ? neutral : input(edge, edge === 'press' ? tick : s.tick)
    assert.deepEqual(support(c), called)
    assert.deepEqual(support(neutral, structuredClone(s)), ordinary)
  }
  s.tick = tick + 119
  assert.deepEqual(support(input('hold')), called)
  s.tick++
  assert.deepEqual(support(input('hold')), ordinary)
  assert.deepEqual(support(neutral), ordinary)
  s.tick++
  assert.deepEqual(support(input('press')), called)
})

test('run selection excludes occupied, dismissed, recovering, exhausted and offside options', () => {
  for (const patch of [{ red: true }, { recovery: 0.2 }, { stamina: 0.15 }, { pendingStrike: {} }]) {
    const { s, option, input, support } = runDrill()
    Object.assign(option, patch)
    assert.deepEqual(support(input('press')), support(input('hold'), structuredClone(s)))
  }
  const { option, s, input, support } = runDrill()
  const reserved = { [option.id]: input('hold') }
  assert.deepEqual(support(input('press'), s, reserved), support(input('hold'), structuredClone(s), reserved))
})

test('a called runner brakes onside as the back line steps up', movementTest, async () => {
  const { movePlayer } = await import('../movement/index.mjs')
  const { s, option, input, support } = runDrill()
  for (let frame = 0; frame < 120; frame++, s.tick++) {
    const line = 19 - Math.min(3, frame / 20)
    for (const p of s.players) {
      if (p.team === 1 && p.position !== 'GK') p.pos.x = Math.min(line, p.pos.x)
    }
    const c = support(input(frame ? 'hold' : 'press'))[option.id]
    movePlayer(option, c, { dt })
    assert.ok(option.pos.x < line)
  }
  assert.ok(option.pos.x > 13 && Math.abs(option.vel.x) < 1)
})

test('turnover, substitution, a restart or transfer of control cancels a call', () => {
  for (const reset of ['turnover', 'sub', 'restart', 'control', 'disconnect']) {
    const { s, option, input, support } = runDrill()
    assert.ok(support(input('press'))[option.id].move.x > 0.9)
    s.tick++
    const id = option.id
    if (reset === 'turnover') s.possession = 1
    if (reset === 'sub') s.players[8] = { ...option, id: 'replacement' }
    if (reset === 'control') s.selected[0] = id
    if (reset === 'restart') {
      s.phase = 'restart'
      s.restart = { kind: 'direct', team: 0, pos: { x: 0, z: 0 }, takerId: s.selected[0] }
    }
    const c = input('hold')
    if (reset === 'disconnect') plan(s)
    else assert.deepEqual(support(c), support(c, structuredClone(s)))
    if (reset === 'restart') assert.deepEqual(support(input('press')), support(c))
    s.tick++
    s.players[8] = option
    s.selected[0] = s.players[9].id
    Object.assign(s, { possession: 0, phase: 'live', restart: null })
    assert.deepEqual(support(input('hold')), support(input('hold'), structuredClone(s)))
  }
})

test('seed 42 at tick 32, Q and left bumper add an onside option without moving Sarlo',
  matchIntegration, async t => {
    const { createPractice } = await import('../integration/practice.mjs')
    const { createInput } = await import('../input/index.mjs')
    for (const device of ['KeyQ', 'LB']) {
      const drill = createPractice({ seed: 42 })
      const control = createPractice({ seed: 42 })
      const s = drill.getState()
      const pad = { connected: true, axes: [0, 0, 1, 0], buttons: [] }
      const target = Object.assign(new EventTarget(), { navigator: { getGamepads: () => [pad] } })
      const input = createInput({ target })
      for (let i = 0; i < 32; i++) {
        drill.step(null)
        control.step(null)
      }
      assert.equal(s.selected[0], 'CBA-sar')
      assert.equal(s.possession, 0)
      const runner = s.players.find(p => p.id === 'CBA-rim')
      const start = runner.pos.x
      for (let tick = 33; tick <= 122; tick++) {
        if (tick <= 34) {
          const down = tick === 33
          if (device === 'LB') pad.buttons[4] = { pressed: down, value: +down }
          else target.dispatchEvent(Object.assign(new Event(down ? 'keydown' : 'keyup'), { code: device }))
        }
        const c = input.sample({ tick, matchId: s.matchId, attacking: true })
        if (tick <= 34) {
          assert.equal(c.action, 'run')
          assert.equal(c.edge, tick === 33 ? 'press' : 'release')
        }
        assert.equal(c.aim.x, 1)
        const base = control.step({ ...c, action: 'none', edge: 'hold', held: 0 })
        drill.step(c)
        assert.equal(s.selected[0], 'CBA-sar')
        assert.deepEqual(s.ball, base.ball)
        assert.deepEqual(s.players.find(p => p.id === 'CBA-sar'), base.players.find(p => p.id === 'CBA-sar'))
        const line = s.players.filter(p => p.team === 1).map(p => p.pos.x).sort((a, b) => b - a)[1]
        assert.ok(runner.pos.x < line)
      }
      input.dispose()
      const ordinary = control.getState().players.find(p => p.id === runner.id)
      assert.ok(runner.pos.x > start + 5 && runner.pos.x > ordinary.pos.x + 5)
      assert.ok(runner.pos.x > s.ball.pos.x && Math.abs(runner.pos.z - s.ball.pos.z) > 5)
      t.diagnostic(JSON.stringify({ device, start, neutral: ordinary.pos, called: runner.pos }))
    }
  })

test('either seat can call a forward run in both halves while carrying through input gaps',
  matchIntegration, async t => {
    const { create, step } = await import('../integration/simulation.mjs')
    for (const team of [0, 1]) for (const period of [1, 2]) {
      const seed = period === 1 ? 42 : 7007
      const s = create({ clubs: ['CBA', 'VGR'], matchId: 'run', seed, settings: { halfSeconds: 360 } })
      const caller = s.players[team * 11 + 6]
      Object.assign(s, { phase: 'live', tick: 600, restart: null, period, possession: team })
      if (period === 2) {
        s.attack = [-1, 1]
        for (const p of s.players) {
          p.home = { x: -p.home.x, z: -p.home.z }
          p.pos = { ...p.home }
          p.facing.x *= -1
        }
      }
      const sign = s.attack[team]
      for (const p of s.players) if (p.team === team && p.position === 'FW') p.pos = { x: 3 * sign, z: p.pos.z }
      caller.pos = { x: -9 * sign, z: 0 }
      s.selected[team] = caller.id
      s.ball.pos.x = -8.6 * sign
      s.lastTouch = { playerId: caller.id, team, kind: 'dribble', pos: { ...s.ball.pos },
        tick: s.tick, t: 0, deliberate: true, save: false }
      const control = structuredClone(s)
      const move = { x: sign * 0.65, z: 0 }
      const seat = value => team === 0 ? [value, null] : [null, value]
      const carry = seat({ playerId: caller.id, move, sprint: false })
      for (let i = 0; i < 90; i++) {
        const c = { tick: s.tick + 1, seq: i + 1, matchId: s.matchId, move, aim: { x: sign, z: 0 },
          action: 'run', edge: i ? 'hold' : 'press', held: (i + 1) * dt, sprint: false, shield: false, assist: 0.5 }
        const gap = i % 3 === 1
        step(s, seat(gap ? null : c), [true, true], carry)
        step(control, seat(gap ? null : { ...c, action: 'none', edge: 'hold', held: 0 }), [true, true], carry)
        assert.equal(s.selected[team], caller.id)
        assert.deepEqual(s.ball, control.ball)
      }
      const forward = s.players.find(p => p.team === team && p.role === 'ST')
      const gain = sign * (forward.pos.x - control.players.find(p => p.id === forward.id).pos.x)
      assert.ok(gain > 3 && sign * caller.vel.x > 0)
      t.diagnostic(JSON.stringify({ team, period, seed, runner: forward.id, gain }))
    }
  })

test('one-two needs a confirmed live touch and ends on cancellation, loss or expiry', () => {
  for (const reset of ['cancel', 'control', 'turnover', 'loose', 'restart', 'sub', 'pass', 'expiry']) {
    const { s, caller, option, input, support } = runDrill()
    const neutral = { ...input('hold'), action: 'none' }
    const tick = s.tick - 1
    const touch = { tick, kind: 'oneTwo', team: 0, playerId: option.id, deliberate: true }
    Object.assign(s, { possession: null, lastTouch: touch })
    const ordinary = support(neutral, { ...s, lastTouch: null })
    const accidental = { ...s, lastTouch: { ...touch, deliberate: false } }
    const restart = { ...s, lastRestart: { tick } }
    assert.deepEqual(plan(accidental, { [caller.id]: neutral }), plan(restart, { [caller.id]: neutral }))
    assert.deepEqual(support(neutral, restart), ordinary)
    const run = support(neutral)[option.id]
    assert.ok(run.sprint && run.move.x > 0.8)
    assert.notDeepEqual(run, ordinary[option.id])
    s.tick++
    Object.assign(s, { possession: 0,
      lastTouch: { ...touch, kind: 'dribble', playerId: caller.id, tick: s.tick - 1 } })
    assert.deepEqual(support(neutral)[option.id], run)
    const received = structuredClone(s)
    s.tick++
    if (reset === 'turnover') s.possession = 1
    if (reset === 'loose') Object.assign(s, { possession: null })
    if (reset === 'restart') s.phase = 'restart'
    if (reset === 'sub') option.id += '-sub'
    if (reset === 'pass') Object.assign(s, { lastTouch: { ...touch, playerId: caller.id, kind: 'pass', tick: s.tick - 1 } })
    if (reset === 'expiry') {
      s.tick = tick + 119
      assert.deepEqual(support(neutral)[option.id], run)
      s.tick++
    }
    const manual = reset === 'control' ? { [option.id]: neutral } : {}
    const command = reset === 'cancel' ? { ...neutral, action: 'cancel' } : neutral
    assert.deepEqual(support(command, s, manual), support(command, structuredClone(s), manual), reset)
    // Returning to the original situation must not revive the run.
    Object.assign(s, received, { tick: s.tick + 1 })
    assert.deepEqual(support(neutral), support(neutral, structuredClone(s)), reset)
  }
})

test('seed 42 one-two releases Sarlo into an onside return lane only after selection changes',
  matchIntegration, async () => {
    const { createPractice } = await import('../integration/practice.mjs')
    const { createInput } = await import('../input/index.mjs')
    const { step } = await import('../integration/simulation.mjs')
    function play({ combo = true, team = 0, period = 1, right = false, giveBack = false }) {
      const drill = createPractice()
      const s = drill.getState()
      // Rotate the drill as a unit so the two seats see the same passing lanes.
      if (team === 1) {
        for (const p of s.players) p.team = p.team === 0 ? 1 : 0
        for (const pair of [s.selected, s.nextSelected, s.clubs, s.lineup, s.personnel]) pair.reverse()
        s.lastTouch.team = 1
      }
      if (period === 2) Object.assign(s, { period, attack: [-1, 1] })
      const sign = s.attack[team]
      if (sign === -1) {
        for (const p of s.players) {
          for (const v of [p.home, p.pos, p.vel, p.facing]) { v.x *= -1; v.z *= -1 }
        }
        for (const v of [s.ball.pos, s.ball.vel, s.ball.spin, s.lastTouch.pos]) { v.x *= -1; v.z *= -1 }
      }
      const pad = { connected: true, axes: [0, 0, 0, 0], buttons: [] }
      const target = new EventTarget()
      if (giveBack) Object.assign(target, { navigator: { getGamepads: () => [pad] } })
      const input = createInput({ target: /** @type {Window} */ (target) })
      function key(code = 'KeyJ', down = false) {
        target.dispatchEvent(Object.assign(new Event(down ? 'keydown' : 'keyup'), { code }))
      }
      /** @type {import('../contracts/index.mjs').Player[]} */
      const players = s.players
      const sar = players.find(p => p.id === 'CBA-sar')
      if (!sar) throw new Error('Missing practice passer')
      const touches = []
      let handoff = 0
      for (let tick = 1; tick <= (giveBack ? 210 : 123); tick++) {
        if (tick === 32) {
          if (right) key('ArrowRight', true)
          if (combo) key('KeyE', true)
          key('KeyJ', true)
        }
        if (tick === 33) {
          key('KeyJ')
          if (combo) key('KeyE')
        }
        if (tick === 34 && right) key('ArrowRight')
        if (giveBack && tick === 88) {
          key('KeyJ', true)
          pad.axes = [0, 0, 0.957, -0.29]
        }
        if (giveBack && tick === 112) key('KeyJ')
        if (giveBack && tick === 113) pad.axes = [0, 0, 0, 0]
        const c = input.sample({ tick, matchId: s.matchId, attacking: true, dt, forward: { x: 0, z: -1 } })
        const prev = { ...sar.vel }
        if (team === 0) drill.step(c)
        else step(s, [null, c], [false, true])
        if (tick < 33) continue
        if (s.lastTouch.tick === tick) touches.push([tick, s.lastTouch.kind, s.lastTouch.playerId])
        if (!handoff && s.selected[team] !== sar.id) handoff = tick
        if (!handoff) assert.deepEqual(sar.pos, { x: 18 * sign, z: sign })
        if (!right && (!giveBack || tick <= 112)) {
          assert.ok(distance(prev, sar.vel) <= 11 * dt + 1e-8)
          const line = players.filter(p => p.team !== team).map(p => sign * p.pos.x).sort((a, b) => b - a)[1]
          assert.ok(sign * sar.pos.x < line)
        }
      }
      input.dispose()
      return { x: sign * sar.pos.x, z: sign * sar.pos.z, handoff, touches, selected: s.selected[team] }
    }

    for (const team of [0, 1]) for (const period of [1, 2]) {
      const pass = play({ combo: false, team, period })
      const combo = play({ team, period })
      assert.deepEqual(pass.touches, [[33, 'pass', 'CBA-sar'], [93, 'dribble', 'CBA-osk']])
      assert.deepEqual(combo.touches, [[33, 'oneTwo', 'CBA-sar'], [100, 'dribble', 'CBA-osk']])
      assert.equal(pass.handoff, 57)
      assert.equal(combo.handoff, 58)
      assert.equal(combo.selected, 'CBA-osk')
      assert.ok(Math.abs(pass.x - 14.63) < 0.1)
      assert.ok(combo.x > 21 && combo.x - pass.x > 5 && Math.abs(combo.z - 1) > 1)
    }
    const turnover = play({ right: true })
    assert.deepEqual(turnover.touches[1], [53, 'pass', 'VGR-obu'])
    assert.ok(turnover.handoff > 53 && turnover.x < 18)
    const returned = play({ giveBack: true })
    assert.deepEqual(returned.touches.slice(2, 4), [[112, 'pass', 'CBA-osk'], [200, 'dribble', 'CBA-sar']])
  })

test('seed 42 post-contact one-two label alone changes the passer run at handoff',
  matchIntegration, async () => {
    const { createPractice } = await import('../integration/practice.mjs')
    const { step } = await import('../integration/simulation.mjs')
    const drill = createPractice({ seed: 42 })
    for (let tick = 1; tick <= 32; tick++) drill.step(null)
    const snapshot = drill.step({
      tick: 33, seq: 33, matchId: drill.getState().matchId, move: { x: 0, z: 0 }, aim: { x: 0, z: 0 },
      action: 'oneTwo', edge: 'release', held: dt, sprint: false, shield: false, assist: 0.5
    })
    const { tick, kind, playerId } = snapshot.lastTouch
    assert.deepEqual([tick, kind, playerId], [33, 'oneTwo', 'CBA-sar'])
    // Fork after contact to hold strike velocity, spin and player states constant.
    const combo = structuredClone(snapshot)
    const control = structuredClone(snapshot)
    control.lastTouch.kind = 'pass'
    assert.equal(combo.players.length, 22)
    const index = combo.players.findIndex((/** @type {import('../contracts/index.mjs').Player} */ p) => p.id === playerId)
    assert.ok(index >= 0)
    const runner = combo.players[index]
    const passer = control.players[index]
    const start = runner.pos.x
    for (let frame = 34; frame <= 153; frame++) {
      for (const state of [combo, control]) {
        step(state, [null, null], [true, false])
        assert.equal(state.selected[0], frame < 58 ? playerId : 'CBA-osk')
      }
      assert.deepEqual(combo.ball, control.ball)
      if (frame < 58) assert.deepEqual(combo.players, control.players)
      else assert.ok(runner.pos.x > passer.pos.x, `missing return run at tick ${frame}`)
      if (frame === 123) assert.ok(runner.pos.x - passer.pos.x > 6)
    }
    assert.ok(runner.pos.x - start > 6 && passer.pos.x - start < -4)
  })

test('after player-first contact the presser circles the shield in either direction', () => {
  for (const sign of [1, -1]) {
    const { s, press, carrier } = turnover(sign)
    function decision(state = s, commands = {}) {
      /** @type {import('../contracts/index.mjs').Context['commands']} */
      const planned = plan(state, commands)
      return planned[press.id]
    }
    s.tick = 852
    press.pos = { x: -sign, z: 0 }
    carrier.pos = { x: -0.4 * sign, z: 0 }
    assert.equal(decision().action, 'tackle')
    Object.assign(s, { events: [{ type: 'tackle', tick: 828, playerId: press.id,
      pos: { ...carrier.pos }, outcome: 'playerFirst' }] })
    const jockey = decision()
    assert.equal(jockey.action, 'contain')
    assert.ok(jockey.move.z * sign > 0.6 && jockey.aim.x * sign > 0.99)
    const manual = Object.freeze({ ...jockey, move: { x: -sign, z: 0 }, action: 'none' })
    assert.equal(decision(s, { [press.id]: manual }), manual)
    assert.deepEqual(decision(structuredClone(s)), jockey)

    // An exposed ball in reach can be challenged immediately, even before
    // the original advantage expires. A new play has no inherited restriction.
    carrier.pos.z = sign
    press.pos.x = -0.8 * sign
    assert.equal(decision().action, 'tackle')
    carrier.pos.z = 0
    Object.assign(s, { lastRestart: { tick: 840 } })
    assert.equal(decision().action, 'tackle')
    Object.assign(s, { lastRestart: null })
    for (const pos of [press.pos, carrier.pos, s.ball.pos]) pos.x += 3 * sign
    assert.equal(decision().action, 'tackle')
  }
})

/** @returns {import('../contracts/index.mjs').Command} */
function shortPass(tick = 1, matchId = '', start = 181, release = 193, held = 0.2) {
  const active = tick >= start && tick <= release
  return {
    tick, matchId, seq: tick, move: { x: 0, z: 0 }, aim: { x: 0, z: 0 },
    action: active ? 'pass' : 'none', edge: tick === start ? 'press' : tick === release ? 'release' : 'hold',
    held: tick === release ? held : active ? (tick - start) * dt : 0, sprint: false, shield: false, assist: 0
  }
}

/** @param {import('../contracts/index.mjs').State} s */
function playerFirst(s) {
  return s.events.find(e => e.tick === s.tick && e.type === 'tackle' && e.outcome === 'playerFirst')
}

test('player-first contact gives way to a fresh angle, a real touch and no second foul',
  matchIntegration, async () => {
    const { preDuel } = await import('../sim-qa/pressure.mjs')
    const { step } = await import('../integration/simulation.mjs')
    const neutral = { aim: { x: 0, z: 0 } }
    for (const release of [193, 200]) {
      const { s, tick, first, offender, carrier, connected } = await preDuel(release)
      const advance = () => tick(neutral, neutral, connected)
      advance()
      assert.equal(playerFirst(s)?.playerId, offender.id)
      assert.equal(offender.recovery, 0.32)
      assert.equal(s.advantage && 'playerId' in s.advantage && s.advantage.playerId, offender.id)
      assert.equal(s.lastTouch?.playerId, carrier.id)
      while (s.tick < first + 20) advance()
      assert.equal(offender.recovery, 0)
      if (release === 193) {
        assert.equal(s.lastTouch?.tick, 834)
        const manual = structuredClone(s)
        const passing = structuredClone(s)
        const index = s.players.indexOf(offender)
        for (let t = 849; t <= 900; t++) {
          const c = { ...shortPass(t, s.matchId), move: { x: -1, z: 0 } }
          step(manual, [null, c], [true, true])
          assert.equal(manual.selected[1], offender.id)
          if (t <= 870) step(passing, [shortPass(t, s.matchId, 858, 870), null], [true, false])
        }
        assert.ok(manual.players[index].pos.x < offender.pos.x - 2)
        assert.deepEqual([passing.lastTouch?.kind, passing.lastTouch?.tick, passing.lastTouch?.playerId],
          ['pass', 870, carrier.id])
      }
      const start = { ...offender.pos }
      const ball = { ...s.ball.pos }
      while (s.tick < first + 72) advance()
      assert.ok(distance(start, offender.pos) > 1)
      assert.ok(distance(offender.pos, s.ball.pos) < 1.5)
      while (s.tick < first + 120 && s.lastTouch?.playerId === carrier.id) advance()
      assert.deepEqual([s.lastTouch?.kind, s.lastTouch?.playerId], ['tackle', offender.id])
      for (let i = 0; i < 10; i++) advance()
      assert.ok(distance(ball, s.ball.pos) > 0.4)
      assert.equal('fouls' in s.stats[1] && s.stats[1].fouls, 1)
      if (release === 193) {
        while (s.tick < first + 160) advance()
        assert.deepEqual([s.phase, s.restart?.kind, s.restart?.team], ['restart', 'direct', 0])
      }
    }
  })

test('silent practice still produces an official player-first recall', matchIntegration, async () => {
  const { createPractice } = await import('../integration/practice.mjs')
  const drill = createPractice()
  const s = drill.getState()
  const contacts = []
  for (let tick = 1; tick <= 268; tick++) {
    drill.step(null)
    const e = playerFirst(s)
    if (e) contacts.push([tick, e.playerId])
  }
  assert.deepEqual(contacts, [[108, 'VGR-obu']])
  assert.equal(s.stats[1].fouls, 1)
  assert.ok(s.lastTouch.tick > 108 && s.lastTouch.tick <= 228)
  assert.deepEqual([s.phase, s.restart.kind, s.restart.team], ['restart', 'direct', 0])
})

test('offline kickoff variants keep play moving without repeated player-first contact',
  matchIntegration, async () => {
    const { createPractice } = await import('../integration/practice.mjs')
    for (const { release = 193, held, reverse = false } of [
      { held: 0.2 }, { release: 200, held: 19 * dt }, { held: 0.180 }, { held: 0.187, reverse: true }
    ]) {
      const drill = createPractice({ mode: 'offline', clubs: reverse ? ['VGR', 'CBA'] : ['CBA', 'VGR'] })
      const s = drill.getState()
      const contacts = new Set()
      let travel = 0, stationary = 0
      for (let tick = 1; tick <= 1716; tick++) {
        const pos = { ...s.ball.pos }
        drill.step(shortPass(tick, s.matchId, 181, release, held))
        if (tick === release) assert.equal(s.lastTouch.kind, 'pass')
        if (s.phase !== 'live') continue
        travel += distance(pos, s.ball.pos)
        stationary = !s.ball.heldBy && distance(pos, s.ball.pos) < 0.0001 ? stationary + 1 : 0
        assert.ok(stationary < 180)
        const e = playerFirst(s)
        if (!e) continue
        const key = e.playerId + '/' + s.lastTouch.tick
        assert.ok(!contacts.has(key), key)
        contacts.add(key)
      }
      assert.ok(travel > 30 && s.stats[1].passes > 0)
    }
  })

test('player-first tackles by unselected bots on both connected teams break off and re-engage',
  matchIntegration, async () => {
    const { create, step } = await import('../integration/simulation.mjs')
    const { createInput } = await import('../input/index.mjs')
    for (const [release, foul, id, selected] of /** @type {const} */ ([
      [195, 1452, 'VGR-mor', 'VGR-ven'], [197, 2088, 'CBA-sar', 'CBA-kav']
    ])) {
      const s = create({ matchId: 'normal', seed: 42, clubs: ['CBA', 'VGR'],
        settings: { halfSeconds: 360 }, room: undefined, lineups: undefined })
      const targets = [new EventTarget(), new EventTarget()]
      const inputs = targets.map(target => createInput({ target: /** @type {Window} */ (target) }))
      const contacts = []
      for (let tick = 1; tick <= foul + 150; tick++) {
        if (tick === 181 || tick === release) {
          const key = new Event(tick === 181 ? 'keydown' : 'keyup')
          targets[0].dispatchEvent(Object.assign(key, { code: 'KeyJ' }))
        }
        step(s, inputs.map((input, team) => input.sample({
          tick, matchId: s.matchId, dt, forward: { x: 0, z: -1 },
          attacking: s.possession === team || s.restart?.team === team
        })), [true, true])
        const e = playerFirst(s)
        if (e && e.team != null) contacts.push([tick, e.playerId, s.selected[e.team]])
      }
      for (const input of inputs) input.dispose()
      assert.deepEqual(contacts, [[foul, id, selected]])
      assert.ok(s.lastTouch && s.lastTouch.tick > foul)
    }
  })

test('support follows a winnable pass and breaks on a lost race, deflection or restart', () => {
  for (const sign of [-1, 1]) {
    const s = match(clubs[0], clubs[1], sign)
    const [passer, receiver, runner, rival] = [3, 5, 9, 14].map(i => s.players[i])
    const spot = (x = 0, z = 0) => ({ x: sign * x, z: sign * z })
    s.ball.pos.x = sign * -12
    s.ball.vel.x = sign * 12
    passer.pos = spot(-18)
    receiver.pos = spot(-3, 1)
    runner.pos = spot(0, -8)
    for (const p of s.players) if (p.team === 1) p.pos = spot(28, p.home.z)
    const delivery = { tick: s.tick - 30, kind: 'pass', team: 0, playerId: passer.id, deliberate: true }
    Object.assign(s, { possession: null, lastTouch: delivery })
    function run() {
      /** @type {import('../contracts/index.mjs').Context['commands']} */
      const planned = plan(s)
      return planned[runner.id]
    }
    const before = structuredClone(s)
    const support = run()
    assert.deepEqual(s, before)
    assert.ok(sign * support.move.x > 0.4)
    Object.assign(s, { lastTouch: null })
    const loose = run()
    assert.ok(sign * loose.move.x < 0)
    for (const patch of [{ kind: 'block' }, { team: 1 }, { deliberate: false }, { tick: s.tick - 121 }]) {
      Object.assign(s, { lastTouch: { ...delivery, ...patch } })
      assert.deepEqual(run(), loose)
    }
    Object.assign(s, { lastTouch: delivery })
    rival.pos = spot(-9)
    assert.deepEqual(run(), loose)
    rival.pos = spot(28)
    s.phase = 'restart'
    const restart = run()
    Object.assign(s, { lastTouch: null })
    assert.deepEqual(run(), restart)
  }
})

test('AI carries into space, uses a back pass under pressure and leads only forward runs', () => {
  for (const sign of [-1, 1]) {
    const s = match(clubs[0], clubs[1], sign)
    const [carrier, option, rival] = [5, 9, 14].map(i => s.players[i])
    s.players = s.players.filter(p => p.team === 1 || p === carrier || p === option)
    carrier.pos = { x: -0.3 * sign, z: 0 }
    option.pos = { x: -11 * sign, z: 6 }
    option.vel = { x: 5 * sign, z: 0 }
    for (const p of s.players) if (p.team === 1) p.pos = { x: 35 * sign, z: p.home.z }
    const interval = 10 + Math.round((100 - carrier.attributes.composure) / 4)
    s.tick += interval - (s.tick + carrier.number) % interval
    function choice() {
      /** @type {import('../contracts/index.mjs').Context['commands']} */
      const planned = plan(s)
      return planned[carrier.id]
    }
    const carry = choice()
    assert.ok(carry.action === 'none' && sign * carry.move.x > 0.9)
    rival.pos = { x: sign, z: 0 }
    const recycle = choice()
    assert.ok(recycle.action === 'pass' && sign * recycle.aim.x < 0)
    rival.pos.x = sign * 35
    option.pos.x = sign * 12
    const through = choice()
    assert.ok(through.action === 'through' && sign * through.aim.x > 0.7)
    option.vel.x *= -1
    assert.notEqual(choice().action, 'through')
    option.pos.x = sign * 38
    assert.equal(choice().action, 'none')
  }
})

test('distant AI support advances on a human pass without taking over the receiver', () => {
  const s = match()
  const [sender, receiver, runner] = [3, 5, 8].map(i => s.players[i])
  s.ball.pos.x = -28
  s.ball.vel.x = 12
  sender.pos = { x: -33, z: 0 }
  receiver.pos = { x: -20, z: 0 }
  runner.pos = { x: -10, z: 22 }
  for (const p of s.players) if (p.team === 1) p.pos.x = 20
  const touch = { tick: s.tick - 22, kind: 'pass', team: 0, playerId: sender.id, deliberate: true }
  Object.assign(s, { possession: null, lastTouch: touch })
  s.selected[0] = receiver.id
  const input = Object.freeze({ ...shortPass(s.tick, s.matchId), move: { x: 0, z: 1 } })
  /** @type {import('../contracts/index.mjs').Context['commands']} */
  const commands = plan(s, { [receiver.id]: input })
  assert.equal(commands[receiver.id], input)
  assert.ok(commands[runner.id].move.x > 0.2)
  Object.assign(s, { lastTouch: { ...touch, kind: 'interception', team: 1 } })
  /** @type {import('../contracts/index.mjs').Context['commands']} */
  const reset = plan(s, { [receiver.id]: input })
  assert.ok(reset[runner.id].move.x < 0)
})

for (const [home, away, seed, forward] of /** @type {const} */ ([
  ['CBA', 'VGR', 42, false], ['VGR', 'CBA', 17, true]
])) test(away + ' builds multiple real attacks against idle home input over both halves',
  matchIntegration, async () => {
    const { createPractice } = await import('../integration/practice.mjs')
    const game = createPractice({ mode: 'offline', seed, clubs: [home, away] })
    const s = game.getState()
    let live = 0, attacking = 0, third = 0, attacks = 0, lastShot = -Infinity
    let passes = 0, combination = false
    while (s.phase !== 'fulltime' && s.tick < 60000) {
      const t = s.tick + 1
      const serve = s.restart?.team === 0
      const c = shortPass(t, s.matchId, t - 6, serve ? t : t - 1, 0.1)
      if (serve) {
        if (forward) c.aim.x = s.attack[0]
      }
      c.assist = 0.5
      game.step(c)
      if (s.phase === 'live') {
        live++
        const x = s.attack[1] * s.ball.pos.x
        if (x > 0) attacking++
        if (x > 17.5) third++
      } else passes = 0
      const hit = s.lastTouch
      if (hit?.tick !== t) continue
      if (hit.team !== 1) {
        passes = 0
      } else if (['pass', 'driven', 'through', 'cross', 'loft', 'cutback'].includes(hit.kind)) {
        passes++
      } else if (['shot', 'chip'].includes(hit.kind)) {
        if (t - lastShot > 300) attacks++
        lastShot = t
        if (passes >= 2) combination = true
      }
    }
    assert.equal(s.phase, 'fulltime')
    assert.ok(attacking > live / 4 && third > live / 20)
    assert.ok(attacks >= 2 && combination)
    assert.ok(s.stats[1].shotsOnTarget > 0)
  })

test('offline kickoff still accepts a second human pass at tick 1112', matchIntegration, async () => {
  const { createPractice } = await import('../integration/practice.mjs')
  const drill = createPractice({ mode: 'offline' })
  const s = drill.getState()
  for (let tick = 1; tick <= 1112; tick++) {
    drill.step(tick <= 193 ? shortPass(tick, s.matchId) : shortPass(tick, s.matchId, 1100, 1112))
    if (tick === 193) assert.equal(s.lastTouch.kind, 'pass')
  }
  assert.deepEqual([s.lastTouch.kind, s.lastTouch.tick], ['pass', 1112])
})

test('outfielders peel away from held catches at both ends, including stand-ins',
  matchIntegration, async () => {
    const { create, step } = await import('../integration/simulation.mjs')
    for (const team of /** @type {const} */ ([0, 1])) for (const emergency of [false, true]) {
      const initial = create({ clubs: ['CBA', 'VGR'], seed: 42, matchId: 'caught',
        settings: { halfSeconds: 360 }, room: undefined, lineups: undefined })
      initial.phase = 'live'
      initial.tick = 600
      const sign = initial.attack[team]
      const [natural, reserve, left, right] = initial.players.filter(p => p.team === team)
      const keeper = emergency ? reserve : natural
      if (emergency) {
        natural.red = true
        initial.personnel[team].used = initial.competition.subs
        initial.personnel[team].dismissed.push(natural.id)
      }
      keeper.pos = { x: -48 * sign, z: 0 }
      keeper.facing = { x: sign, z: 0 }
      left.pos = { x: -35 * sign, z: 6 }
      right.pos = { x: -36 * sign, z: -8 }
      initial.ball.heldBy = keeper.id
      initial.ball.pos = { x: -47.64 * sign, y: 1.1, z: 0 }
      initial.possession = team
      initial.lastTouch = { kind: 'catch', tick: initial.tick, playerId: keeper.id, team,
        t: 0, save: true, deliberate: false, pos: { ...initial.ball.pos } }
      initial.selected[team] = keeper.id

      // Immediate contact, short manual distribution, C08, connected
      // opponent with an idle selected player, and automatic timeout.
      for (const age of [1, 30, 84, 240, 301]) {
        const s = structuredClone(initial)
        const opponents = s.players.filter(p => p.team !== team)
        const [bot, selected] = opponents.slice(-2)
        const paired = age === 240
        bot.pos = { x: (paired ? -43 : -47.45) * sign, z: 0.3 }
        selected.pos = { x: (paired ? -46.5 : -45) * sign, z: -1.5 }
        s.selected[1 - team] = selected.id
        const connected = [paired, paired]
        connected[team] = age !== 84
        for (let frame = 1; frame <= age; frame++) {
          assert.equal(s.ball.heldBy, keeper.id)
          if (paired) assert.equal(s.selected[1 - team], selected.id)
          const c = shortPass(s.tick + 1, s.matchId, 0, initial.tick + age)
          c.aim.x = sign
          const release = frame === age && age !== 301 ? c : null
          step(s, team === 0 ? [release, null] : [null, release], connected)
        }
        assert.equal(s.ball.heldBy, null)
        assert.equal(s.lastTouch?.tick, s.tick)
        if (age === 1) {
          // A throw directly into a player cannot erase that player's body.
          assert.deepEqual([s.lastTouch?.kind, s.lastTouch?.playerId], ['body', bot.id])
          continue
        }
        assert.deepEqual([s.lastTouch?.kind, s.lastTouch?.playerId], ['throw', keeper.id])
        assert.ok(distance(bot.pos, s.ball.pos) > (age === 30 ? 0.9 : 2))
        if (paired) {
          assert.equal(s.selected[1 - team], selected.id)
          assert.deepEqual(selected.pos, { x: -46.5 * sign, z: -1.5 })
          assert.ok(distance(bot.pos, s.ball.pos) > 6)
        }
      }
    }
  })

test('a quick AI throw remains contestable after it leaves the keeper', matchIntegration, async () => {
  const { create, step } = await import('../integration/simulation.mjs')
  const s = create({ clubs: ['CBA', 'VGR'], seed: 42, matchId: 'quick',
    settings: { halfSeconds: 360 }, room: undefined, lineups: undefined })
  for (let t = 1; t <= 9815; t++) step(s, [null, null], [false, false])
  assert.equal(s.ball.heldBy, 'VGR-ave')
  for (let t = 9816; t <= 9899; t++) step(s, [null, null], [false, false])
  assert.deepEqual([s.lastTouch?.kind, s.lastTouch?.tick], ['throw', 9899])
  for (let t = 9900; t <= 9906; t++) step(s, [null, null], [false, false])
  assert.deepEqual([s.lastTouch?.kind, s.lastTouch?.tick, s.lastTouch?.playerId], ['body', 9906, 'CBA-yul'])
  assert.ok(s.lastTouch && s.lastTouch.t > 0 && s.lastTouch.t < 1)
})

async function delayedCatch() {
  const { createPractice } = await import('../integration/practice.mjs')
  const { step } = await import('../integration/simulation.mjs')
  const drill = createPractice({ mode: 'offline', seed: 42 })
  const s = drill.getState()
  for (let t = 1; t <= 7598; t++) {
    const c = shortPass(t, s.matchId, t - 6, s.restart?.team === 0 ? t : t - 1, 0.1)
    c.assist = 0.5
    drill.step(c)
  }
  assert.equal(s.ball.heldBy, 'CBA-nal')
  /** @type {import('../contracts/index.mjs').Player[]} */
  const players = s.players
  const mor = players.find(p => p.id === 'VGR-mor')
  const kes = players.find(p => p.id === 'VGR-kes')
  const nal = players.find(p => p.id === 'CBA-nal')
  if (!mor || !kes || !nal) throw new Error('Missing chase participants')

  /** @param {import('../contracts/index.mjs').Player | null} chaser */
  function advance(chaser) {
    assert.equal(s.ball.heldBy, 'CBA-nal')
    const c = shortPass(s.tick + 1, s.matchId)
    c.assist = 0.5
    if (chaser) {
      assert.equal(s.selected[1], chaser.id)
      const gap = distance(chaser.pos, s.ball.pos)
      c.move = c.aim = { x: (s.ball.pos.x - chaser.pos.x) / gap, z: (s.ball.pos.z - chaser.pos.z) / gap }
      c.sprint = gap > 3
    }
    step(s, [null, c], [true, true])
    if (chaser) assert.equal(s.selected[1], chaser.id)
    for (const p of players) {
      if (p.team === 1 && p.id !== s.selected[1]) assert.ok(distance(p.pos, s.ball.pos) > 1, p.id)
    }
  }
  return { s, mor, kes, nal, advance, fouls: s.stats[1].fouls }
}

test('the unselected presser leaves a delayed keeper throw clear during a manual chase',
  matchIntegration, async () => {
    const { s, mor, nal, advance, fouls } = await delayedCatch()
    // Coast to a stop just short of Nal. Mor stays selected and Kes must peel away.
    for (let t = 7599; t <= 7899; t++) {
      advance(t <= 7662 ? mor : null)
      assert.equal(s.selected[1], mor.id)
      assert.ok(distance(mor.pos, nal.pos) > 1)
    }
    assert.ok(distance(mor.pos, s.ball.pos) < 1, 'manual approach was preserved')
    assert.deepEqual([s.lastTouch.kind, s.lastTouch.tick, s.lastTouch.playerId], ['throw', 7899, 'CBA-nal'])
    assert.equal(s.stats[1].fouls, fouls)
  })

test('continuing the manual chase into the holding keeper concedes a direct free kick',
  matchIntegration, async () => {
    const { s, mor, nal, advance, fouls } = await delayedCatch()
    for (let t = 7599; t <= 7699; t++) advance(mor)
    assert.ok(distance(mor.pos, s.ball.pos) < 1, 'manual approach was preserved')
    assert.ok(distance(mor.pos, nal.pos) > 0.56)
    assert.equal(s.stats[1].fouls, fouls)
    advance(mor)
    assert.deepEqual([s.tick, s.phase, s.restart?.kind, s.restart?.team], [7700, 'stoppage', 'direct', 0])
    assert.ok(distance(s.restart.pos, { x: -48.414228, z: 1.865494 }) < 0.001)
    assert.equal(s.stats[1].fouls, fouls + 1)
    const events = /** @type {import('../contracts/index.mjs').Event[]} */ (s.events)
    assert.deepEqual(events.filter(e => e.tick === 7700 && e.type === 'whistle').map(e => e.playerId), [mor.id])
    assert.ok(!events.some(e => e.tick === 7700 && e.type === 'card'))
  })

test('a late manual chase blocks the live throw without charging the holding keeper',
  matchIntegration, async () => {
    const { s, kes, nal, advance, fouls } = await delayedCatch()
    for (let t = 7599; t <= 7899; t++) {
      advance(t <= 7811 ? null : kes)
      assert.ok(distance(kes.pos, nal.pos) > 0.56)
    }
    assert.equal(s.phase, 'live')
    assert.equal(s.ball.heldBy, null)
    assert.equal(s.stats[1].fouls, fouls)
    assert.ok(distance(kes.pos, s.ball.pos) < 1, 'manual approach was preserved')
    const events = /** @type {import('../contracts/index.mjs').Event[]} */ (s.events)
    const release = events.find(e => e.tick === 7899 && e.type === 'kick')
    assert.deepEqual([release?.kind, release?.playerId, release?.t], ['throw', nal.id, 0])
    assert.deepEqual([s.lastTouch.kind, s.lastTouch.tick, s.lastTouch.playerId], ['body', 7899, kes.id])
    assert.ok(s.lastTouch.t > 0 && s.lastTouch.t < 1)
  })
