import test from 'node:test'
import assert from 'node:assert/strict'
import { stepBall, netDisplacement, predictFlight } from '../ball/index.mjs'
import { samples } from '../contracts/samples.mjs'
import { clubs } from '../roster/index.mjs'
import { createLoop } from '../runtime/index.mjs'
import { planStrikes } from '../strike/index.mjs'
import { prepareRestart, executeRestart, confirmRestart } from '../restarts/index.mjs'

const dt = 1 / 60, r = 0.11, mass = 0.43
const frameX = 52.44, postZ = 3.72, barY = 2.5
const v = (x = 0, y = 0, z = 0) => ({ x, y, z })
const norm = a => Math.hypot(a.x, a.y, a.z)
const near = (a, b, tol = 1e-8) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`)
function state(pos = v(0, r), vel = v(), spin = v(), weather = 'dry') {
  return {
    tick: 0, settings: { weather }, players: [], attack: [1, -1], score: [0, 0],
    events: [], lastTouch: null, ball: { pos, vel, spin, heldBy: null }
  }
}

function tick(s, contacts = [], commands = {}) {
  s.tick++
  const ctx = {
    dt, contacts, commands, touches: [], prevBall: { ...s.ball.pos }, path: [],
    emit(type, data) {
      const event = { type, tick: s.tick, ...data }
      s.events.push(event)
      return event
    }
  }
  stepBall(s, ctx)
  assert.deepEqual(ctx.path[0], { pos: ctx.prevBall, t: 0 })
  assert.deepEqual(ctx.path.at(-1), { pos: s.ball.pos, t: 1 })
  for (const [i, p] of ctx.path.entries()) {
    if (i) assert.ok(p.t > ctx.path[i - 1].t)
    assert.ok(p.pos.y >= r && Number.isFinite(norm(p.pos)))
  }
  return ctx
}

function run(s, ticks) {
  for (let i = 0; i < ticks; i++) tick(s)
  return s.ball
}

function contact(overrides = {}) {
  return {
    id: 'a', team: 0, playerId: 'p1', kind: 'pass', t: 0.5,
    pos: v(0, r), radius: 0.1, vel: v(), impulse: v(4.3), ...overrides
  }
}

test('gravity and speed-dependent air resistance act without player ownership', () => {
  const dropped = run(state(v(0, 5)), 6)
  near(dropped.vel.y, -0.981, 0.002)
  near(dropped.pos.y, 5 - 9.81 / 200, 0.001)
  const slow = run(state(v(0, 10), v(10)), 30)
  const fast = run(state(v(0, 10), v(30)), 30)
  assert.ok(fast.vel.x > 23 && fast.vel.x / 30 < slow.vel.x / 10 && slow.vel.x < 10)
})

test('Magnus direction follows omega cross velocity and spin decays', () => {
  const fly = spin => run(state(v(0, 8), v(26), spin), 60)
  const left = fly(v(0, 50)), right = fly(v(0, -50)), straight = fly(v())
  near(left.pos.z, -right.pos.z)
  assert.ok(left.pos.z < -1 && left.spin.y > 0 && left.spin.y < 50)
  assert.ok(fly(v(0, 0, 50)).pos.y > straight.pos.y + 1)
  assert.ok(fly(v(0, 0, -50)).pos.y < straight.pos.y - 1)
  near(straight.pos.z, 0)
})

test('wet grass reduces bounce and allows longer skids', () => {
  const bounce = weather => run(state(v(0, 0.16), v(0, -10), v(), weather), 1)
  near(bounce('dry').vel.y, 5.8, 0.2)
  near(bounce('wet').vel.y, 4.6, 0.2)
  const skid = weather => run(state(v(0, r), v(12), v(), weather), 36)
  const dry = skid('dry'), wet = skid('wet')
  assert.ok(wet.pos.x > dry.pos.x && wet.vel.x > dry.vel.x)
  assert.ok(dry.spin.z < wet.spin.z && wet.spin.z < 0)
})

test('skid converges to rolling about both axes, then exact stable rest', () => {
  const s = state(v(0, r), v(8, 0, 6), v(0, 15))
  const b = run(s, 60)
  near(b.spin.x * r, b.vel.z)
  near(-b.spin.z * r, b.vel.x)
  assert.ok(b.vel.x > 0 && b.vel.z > 0 && norm(b.vel) < 10)
  run(s, 360)
  assert.equal(norm(b.vel) + norm(b.spin), 0)
  const rest = structuredClone(b)
  run(s, 300)
  assert.deepEqual(b, rest)
})

test('18 m/s rolling pass stays near the provisional 14.42 m / 54 tick target', () => {
  const b = run(state(v(0, r), v(18), v(0, 0, -18 / r)), 54)
  near(b.pos.x, 14.42, 0.4)
})

test('high-speed ground sweep catches the impact and passive energy decays', () => {
  const s = state(v(0, 1.7), v(0, -220))
  const ctx = tick(s)
  assert.ok(ctx.path.some(p => p.pos.y === r && p.t > 0 && p.t < 1))
  assert.ok(s.ball.vel.y > 0 && s.ball.vel.y < 130)
  const falling = state(v(0, 2), v(7, 0, 3), v(-20, 15, 35))
  const energy = ({ pos, vel, spin }) =>
    9.81 * pos.y + norm(vel) ** 2 / 2 + r ** 2 * norm(spin) ** 2 / 3
  for (let i = 0; i < 450; i++) {
    const before = energy(falling.ball)
    tick(falling)
    assert.ok(energy(falling.ball) <= before + 1e-7)
  }
  assert.equal(falling.ball.pos.y, r)
  assert.equal(norm(falling.ball.vel), 0)
})

test('both goal frames sweep posts, bar and rounded joints at 200 m/s', () => {
  for (const sign of [-1, 1]) {
    for (const [y, z, part] of [[1, -postZ, 'post'], [1, postZ, 'post'], [barY, 0, 'bar'],
      [barY + 0.05, postZ + 0.05, 'post']]) {
      const s = state(v(51 * sign, y, z), v(200 * sign))
      const { path } = tick(s)
      assert.equal(s.events.length, 1)
      assert.equal(s.events[0].type, 'post')
      assert.equal(s.events[0].part, part)
      assert.ok(s.ball.vel.x * sign < 0 && norm(s.ball.vel) < 150)
      if (y <= barY) near(Math.max(...path.map(p => p.pos.x * sign)), frameX - 0.17, 0.001)
      assert.ok(path.every(p => Math.abs(p.pos.x) < frameX))
    }
    const over = state(v(51 * sign, barY + 0.3), v(200 * sign))
    tick(over)
    assert.deepEqual(over.events, [])
  }
})

test('back net absorbs shots after whole-ball crossing and supplies a local damped ripple', () => {
  for (const sign of [-1, 1]) {
    const s = state(v(51 * sign, 1), v(400 * sign))
    const { path } = tick(s)
    const [event] = s.events
    const crossing = path.find(p => p.pos.x === sign * (52.5 + r))
    assert.ok(crossing && crossing.t < event.t)
    assert.equal(event.type, 'net')
    assert.equal(event.part, 'back')
    near(event.pos.x, sign * (frameX + 2))
    assert.ok(sign * s.ball.vel.x < 0 && norm(s.ball.vel) < 35)
    const ripple = netDisplacement(event, event.pos, 0.08)
    assert.ok(ripple.x * sign > 0.2)
    assert.ok(norm(netDisplacement(event, { ...event.pos, z: 2 }, 0.08)) < 0.01)
    assert.equal(norm(netDisplacement(event, event.pos, 2)), 0)
    assert.deepEqual(s.score, [0, 0])
    assert.equal(s.lastTouch, null)
  }
})

test('outside side net cannot produce a path through the opening, roof is two-sided', () => {
  for (const sign of [-1, 1]) {
    const s = state(v(52, 1, 5 * sign), v(145, 0, -130 * sign))
    const { path } = tick(s)
    assert.equal(s.events[0].part, 'side')
    assert.ok(s.ball.vel.z * sign > 0)
    assert.ok(path.every(p => Math.abs(p.pos.z) >= postZ + r - 1e-8))
    assert.deepEqual(s.score, [0, 0])
    assert.ok(s.events.every(e => e.type === 'net'))
    const roof = state(v(53, barY + sign), v(0, -sign * 200))
    tick(roof)
    assert.equal(roof.events[0].part, 'roof')
    assert.ok(roof.ball.vel.y * sign > 0)
  }
})

test('impulse and target spin apply once at the planned time, including after JSON restore', () => {
  const s = state(v(0, 1))
  const kick = contact({ pos: v(0, 1), spin: v(0, 23), t: 0.6 })
  const { touches } = tick(s, [kick, kick])
  assert.equal(touches.length, 1)
  assert.equal(touches[0], s.lastTouch)
  near(s.lastTouch.t, 0.6)
  assert.equal(s.lastTouch.deliberate, true)
  assert.equal(s.events[0].type, 'kick')
  near(s.ball.vel.x, 10, 0.02)
  near(s.ball.spin.y, 23, 0.04)
  near(s.ball.pos.x, 10 * dt * 0.4, 0.001)
  const restored = JSON.parse(JSON.stringify(s))
  assert.equal(tick(restored, [kick]).touches.length, 0)
  tick(s, [kick])
  run(s, 150)
  run(restored, 150)
  assert.deepEqual(restored, s)
})

test('interrupted kick misses after a prior strike, overlapping boot can reach below grade', () => {
  const early = contact({ id: 'early', t: 0.13, pos: v(0, -0.07), impulse: v(12.9) })
  const late = contact({ id: 'late', t: 0.9, playerId: 'p2', impulse: v(-4.3) })
  for (const contacts of [[early, late], [late, early]]) {
    const s = state()
    const { touches } = tick(s, contacts)
    assert.equal(touches.length, 1)
    assert.equal(touches[0].playerId, 'p1')
    near(touches[0].t, early.t)
    assert.ok(s.ball.vel.x > 29 && s.ball.vel.x < 30)
  }
  const miss = state()
  tick(miss, [{ ...early, pos: v(0, -0.2) }])
  assert.equal(miss.lastTouch, null)
})

test('time of impact orders moving bodies, gloves and boots, including sweeps between samples', () => {
  for (const kind of ['body', 'boot', 'glove']) {
    const s = state(v(-1, 1), v(160))
    const blocker = contact({
      kind, t: 0, pos: v(0, 1), vel: v(-12), radius: 0.055, impulse: undefined
    })
    const later = { ...blocker, id: 'b', playerId: 'p2', pos: v(0.7, 1) }
    const { touches } = tick(s, [later, blocker])
    assert.equal(touches.length, 1)
    assert.equal(touches[0].kind, kind)
    assert.equal(touches[0].deliberate, false)
    const { pos, t } = touches[0]
    near(Math.hypot(pos.x + 12 * dt * t, pos.y - 1), r + blocker.radius)
    assert.ok(s.ball.vel.x < 0 && t > 0.25 && t < 0.35)
  }
})

test('touch order and path retain a goal-line crossing even when a save returns the ball', () => {
  const s = state(v(52.4, 1), v(80))
  const c = contact({ id: 'save', playerId: 'gk', team: 1, kind: 'parry', t: 0,
    pos: v(52.95, 1), impulse: undefined, save: true })
  const { path } = tick(s, [c])
  assert.ok(path.find(p => p.pos.x === 52.5 + r).t < s.lastTouch.t)
  assert.ok(s.ball.pos.x < 52.5)
  assert.equal(s.events[0].type, 'save')
  assert.equal(s.lastTouch.save, true)
  assert.equal(s.lastTouch.kind, 'parry')
  assert.deepEqual(s.score, [0, 0])
})

test('a legal catch holds through movement, then distribution retains throw semantics', () => {
  const s = state(v(-48, 1.1), v(-22))
  const keeper = { id: 'gk', team: 0, position: 'GK', pos: { x: -48.6, z: 0 }, facing: { x: 1, z: 0 } }
  s.players.push(keeper)
  const glove = contact({ playerId: 'gk', kind: 'catch', pos: v(-48.4, 1.1), save: true, impulse: undefined })
  tick(s, [glove])
  assert.equal(s.ball.heldBy, keeper.id)
  assert.equal(s.lastTouch.kind, 'catch')
  assert.equal(s.lastTouch.save, true)
  assert.equal(norm(s.ball.vel), 0)
  keeper.pos.z = 0.1
  const { touches } = tick(s, [contact({ pos: { ...s.ball.pos } })])
  assert.equal(touches.length, 0)
  near(s.ball.pos.z, keeper.pos.z)
  s.ball.heldBy = null
  tick(s, [contact({ id: 'out', playerId: 'gk', kind: 'throw', pos: { ...s.ball.pos },
    deliberate: true, save: false, impulse: v(6, 2, 0) })])
  assert.equal(s.lastTouch.kind, 'throw')
  assert.equal(s.lastTouch.deliberate, true)
  assert.equal(s.lastTouch.save, false)
  assert.ok(s.ball.vel.x > 13 && s.ball.vel.y > 4)
})

test('catch requires reach, a keeper and the correct penalty area after changing ends', () => {
  for (const [x, gloveX, position, allowed] of [[48, 49, 'GK', false], [48, 48, 'DF', false],
    [-48, -48, 'GK', false], [0, 0, 'GK', false], [48, 48, 'GK', true]]) {
    const s = state(v(x, 1))
    s.attack = [-1, 1]
    s.players.push({ id: 'gk', team: 0, position })
    tick(s, [contact({ playerId: 'gk', kind: 'catch', pos: v(gloveX, 1), impulse: undefined })])
    assert.equal(s.ball.heldBy, allowed ? 'gk' : null)
    assert.equal(s.events.length, Number(allowed))
  }
})

test('shootout catches use the +X goal for both teams regardless of period direction', () => {
  for (const team of [0, 1]) {
    for (const x of [52, -52]) {
      const s = state(v(x, 1))
      s.phase = 'shootout'
      s.shootout = { attempt: team === 1 ? 1 : 2 }
      s.attack = team === 0 ? [1, -1] : [-1, 1]
      s.players.push({ id: 'gk', team, position: 'GK' })
      tick(s, [contact({ playerId: 'gk', team, kind: 'catch', pos: v(x, 1), save: true })])
      assert.equal(s.ball.heldBy, x > 0 ? 'gk' : null)
      assert.equal(s.events.length, x > 0 ? 1 : 0)
    }
  }
})

test('the assigned defender can catch a released shootout penalty for either team', () => {
  for (const team of [0, 1]) {
    const { live: s, command } = samples()
    s.tick++
    s.players.find(p => p.team !== team && p.position === 'GK').red = true
    s.phase = 'shootout'
    const eligible = [0, 1].map(t => s.players.filter(p => p.team === t && !p.red).map(p => p.id))
    s.shootout = { team, attempt: 1, takerId: s.selected[team], eligible }
    s.restart = { kind: 'penalty', team, pos: { x: 41.5, z: 0 } }
    const ctx = { dt, commands: {}, contacts: [], touches: [], evidence: [], emit() {} }
    const { takerId, keeperId } = prepareRestart(s, ctx)
    const keeper = s.players.find(p => p.id === keeperId)
    assert.equal(keeper.position, 'DF')
    ctx.commands[takerId] = { ...command, action: 'shot', held: 0.1, aim: { x: 1, z: 0 }, move: { x: 0, z: 0 } }
    executeRestart(s, ctx)
    stepBall(s, ctx)
    assert.equal(confirmRestart(s, ctx), true)
    assert.equal(s.restart, null)

    // B02 still requires a swept glove contact after placement state is cleared.
    const glove = contact({ kind: 'catch', team: keeper.team, playerId: keeper.id,
      pos: v(52.08, 0.125, 0.11), radius: 0.125, impulse: undefined, save: true })
    for (let i = 0; i < 60 && !s.ball.heldBy && s.ball.pos.x < 52.5; i++) tick(s, [glove])
    assert.equal(s.ball.heldBy, keeperId)
    assert.equal(s.lastTouch.playerId, keeperId)
    assert.equal(s.lastTouch.kind, 'catch')
    assert.equal(s.events.filter(e => e.type === 'save').length, 1)
    assert.equal(keeper.position, 'DF')
  }
})

test('a stand-in catch requires the active defender, actual reach and legal ball position', () => {
  const { live } = samples()
  const [keeper, stand, field] = live.players.filter(p => p.team === 1)
  const attacker = live.players.find(p => p.team === 0 && p.position === 'GK')
  keeper.red = true
  const eligible = [0, 1].map(t => live.players.filter(p => p.team === t && !p.red).map(p => p.id))
  live.phase = 'shootout'
  live.shootout = { team: 0, attempt: 1, eligible }

  function attempt(player, { x = 52, reach = 0, team = player.team } = {}) {
    const s = structuredClone(live)
    s.ball = state(v(x, 1)).ball
    const glove = contact({ kind: 'catch', team, playerId: player.id, pos: v(x + reach, 1), impulse: undefined })
    const { touches } = tick(s, [glove])
    assert.equal(touches.length, Number(!!s.ball.heldBy))
    assert.equal(s.events.length, touches.length)
    return s.ball.heldBy
  }
  assert.equal(attempt(stand), stand.id)
  for (const other of [keeper, field, attacker, { id: 'absent', team: 1 }]) assert.equal(attempt(other), null)
  for (const invalid of [{ team: 0 }, { x: -52 }, { x: 52.62 }, { x: 35.8 }, { reach: 1 }]) {
    assert.equal(attempt(stand, invalid), null)
  }
  eligible[1] = eligible[1].filter(id => id !== stand.id)
  assert.equal(attempt(stand), null)
  assert.equal(attempt(field), field.id)

  live.phase = 'live'
  live.shootout = null
  assert.equal(attempt(stand), stand.id)
  live.personnel = [{ injuries: [] }, { injuries: [{ playerId: stand.id, clearedTick: null }] }]
  assert.equal(attempt(stand), null)
  assert.equal(attempt(field), field.id)
  live.personnel[1].injuries[0].clearedTick = live.tick
  assert.equal(attempt(stand), stand.id)

  // A natural keeper entering for an outfielder supersedes the earlier assignment.
  const reserve = { ...keeper, id: 'reserve', red: false }
  live.players.splice(live.players.indexOf(field), 1, reserve)
  assert.equal(attempt(stand), null)
  assert.equal(attempt(reserve), reserve.id)
})

test('keeper deflections preserve save kind and never attach', () => {
  for (const kind of ['parry', 'tip', 'punch']) {
    const s = state(v(0, 1))
    tick(s, [contact({ kind, save: true, pos: v(0, 1), impulse: v(0, 3) })])
    assert.equal(s.lastTouch.kind, kind)
    assert.equal(s.lastTouch.save, true)
    assert.equal(s.ball.heldBy, null)
    assert.ok(s.ball.vel.y > 6)
  }
})

test('a vertical drop onto the bar or net roof settles without a stream of impacts', () => {
  for (const x of [frameX, frameX + 1]) {
    const s = state(v(x, 3), v(0, -1))
    run(s, 200)
    near(s.ball.pos.y, barY + r + (x === frameX ? 0.06 : 0))
    assert.ok(s.events.length > 0 && s.events.length < 20)
    const settled = structuredClone(s.events)
    run(s, 60)
    assert.deepEqual(s.events, settled)
  }
})

test('corner flag colliders share the pitch coordinates and leave the ball in play on rebound', () => {
  const s = state(v(51, 0.2, 34), v(200))
  const { path } = tick(s)
  assert.equal(s.events[0].part, 'flagpost')
  assert.ok(path.every(p => p.pos.x < 52.5))
  assert.ok(s.ball.vel.x < 0)
})

test('a driven ball comes to rest inside the net without further impacts', () => {
  const s = state(v(52, 1.8), v(33), v(0, 0, 45))
  const b = run(s, 360)
  assert.ok(b.pos.x > 52.61 && b.pos.x < 54.44)
  assert.equal(norm(b.vel), 0)
  assert.equal(b.pos.y, r)
  assert.deepEqual(s.events.map(e => e.type), ['net'])
})

test('crossing samples distinguish the outside edge, equality and full clearance', () => {
  const stationary = state(v(52.61, r))
  assert.ok(tick(stationary).path.every(p => p.pos.x === 52.61))
  for (const sign of [-1, 1]) {
    const s = state(v(0, 1, 34 * sign), v(0, 0, 20 * sign))
    const { path } = tick(s)
    const i = path.findIndex(p => p.pos.z === sign * 34.11)
    assert.ok(i > 0 && i < path.length - 1)
    assert.ok(path[i - 1].pos.z * sign < 34.11 && path[i + 1].pos.z * sign > 34.11)
  }
})

test('prediction is read-only and matches 60 Hz flight, bounce, slide and roll on both surfaces', () => {
  for (const weather of ['dry', 'wet']) {
    const s = state(v(0, r), v(21, 6), v(0, 50, -20), weather)
    const start = structuredClone(s.ball)
    for (const n of [1, 45, 80, 120, 180]) {
      const expected = predictFlight(start, n * dt, weather)
      const { pos, vel, spin } = run(s, n - s.tick)
      assert.deepEqual(expected, { pos, vel, spin })
    }
    assert.deepEqual(start, state(v(0, r), v(21, 6), v(0, 50, -20)).ball)
  }
  const b = state(v(52, 1, postZ), v(30)).ball
  assert.ok(predictFlight(b, 0.1).pos.x > 54, 'forecasts exclude goal geometry')
  const copy = predictFlight(b, 0)
  copy.pos.x++
  assert.equal(b.pos.x, 52)
})

test('Magnus saturates at high spin and cannot add speed or turn a stationary ball', () => {
  const fly = (speed, spin) => predictFlight(state(v(0, 4), v(speed), v(0, spin)).ball, 1 / 240)
  const straight = fly(25, 0), fast = fly(25, 300), extreme = fly(25, 30000)
  near(norm(fast.vel), norm(straight.vel))
  near(fast.vel.z, extreme.vel.z)
  assert.ok(fast.vel.z < fly(25, 10).vel.z && fast.vel.z > -0.04)
  assert.ok(Math.abs(fly(5, 300).vel.z) < Math.abs(fast.vel.z) / 20)
  near(fly(0, 300).pos.z, 0)
})

test('net impulse changes incoming momentum exactly once and target spin supersedes torque', () => {
  const incoming = state(v(0, 1), v(-8, 2, 1), v(8, 32, -40))
  const free = predictFlight(incoming.ball, dt)
  for (const kind of ['pass','driven','through','loft','cross','cutback','oneTwo','shot',
    'placed','power','chip','volley','header','throw','dribble']) {
    const s = structuredClone(incoming)
    const c = contact({ kind, t: 1, pos: v(-0.25, 1, 0.1), vel: v(21, 3, 5),
      impulse: v(12, 1.5, -2), spin: v(-6, 18, 12) })
    const ctx = tick(s, [c, c])
    assert.equal(ctx.touches.length, 1)
    for (const axis of ['x', 'y', 'z']) {
      near(mass * (s.ball.vel[axis] - free.vel[axis]), c.impulse[axis])
    }
    assert.deepEqual(s.ball.spin, c.spin)
  }
})

test('unweighted off-centre impulses generate spin and passive sliding dissipates energy', () => {
  for (const sign of [-1, 1]) {
    const s = state(v(0, 1))
    const y = predictFlight(s.ball, dt).pos.y
    tick(s, [contact({ t: 1, pos: v(-0.12, y, sign * 0.09), impulse: v(mass * 8) })])
    near(s.ball.spin.y, sign * 0.6 * 8 / (2 / 3 * r))
    const block = state(v(0, 1), v(20, 0, sign * 5))
    tick(block, [contact({ kind: 'body', t: 0, pos: v(0.21, 1), impulse: undefined })])
    assert.ok(block.ball.vel.x < 0 && block.ball.spin.y * sign > 0)
    assert.ok(norm(block.ball.vel) ** 2 + 2 / 3 * r ** 2 * norm(block.ball.spin) ** 2 < 425)
  }
})

test('only confirmed foot strikes carry anatomical side and a surface point, never client metadata', () => {
  const s = state(v(0, 1))
  const cases = [['pass','L'], ['shot','R'], ['header','L'], ['throw','R'], ['tip','L'],
    ['pass','unknown'], ['pass',undefined]]
  for (const [kind, foot] of cases) {
    const c = contact({ kind, foot, id: String(s.tick), t: 0.4,
      pos: { ...s.ball.pos, x: s.ball.pos.x - 0.12 }, impulse: v(0.1), spin: v() })
    const ctx = tick(s, [c], { p1: { foot: 'R' } })
    const strike = kind === 'pass' || kind === 'shot'
    for (const reported of [s.lastTouch, ctx.touches[0], s.events.at(-1)]) {
      assert.equal('foot' in reported, strike && ['L', 'R'].includes(foot))
      if (reported.foot) assert.equal(reported.foot, foot)
      assert.equal('contactPoint' in reported, strike)
      assert.equal('strike' in reported, false)
      near(reported.t, 0.4)
      assert.deepEqual(reported.pos, s.lastTouch.pos)
    }
  }
  const before = structuredClone(s.lastTouch)
  assert.equal(tick(s, [contact({ pos: v(7, 1), foot: 'L' })]).touches.length, 0)
  assert.deepEqual(s.lastTouch, before)
})

test('a glancing net impact reports incident normal speed and absorbs energy at the actual sheet', () => {
  for (const side of [-1, 1]) {
    const s = state(v(53, 1, side * (postZ - r - 0.02)), v(24, 0, side * 2))
    const initial = structuredClone(s.ball)
    tick(s)
    const [e] = s.events
    assert.equal(e.type, 'net')
    assert.equal(e.part, 'side')
    near(e.pos.z, side * postZ)
    near(e.normal.z, -side)
    assert.ok(e.t > 0 && e.t < 1)
    near(e.speed, Math.abs(predictFlight(initial, e.t * dt).vel.z))
    assert.ok(e.speed < 2 && norm(s.ball.vel) < 8)
  }
})

test('mirrored C04 shots at 30, 60 and 120 fps preserve contact geometry, curl and net impact', t => {
  function shot(sign, offset, fps) {
    const { live: s, command } = samples()
    const p = s.players.find(q => q.id === 'CBA-sar')
    p.pos = { x: 34.45 * sign, z: -offset * sign }
    p.facing = { x: sign, z: 0 }
    s.attack = [sign, -sign]
    s.players = [p]
    s.ball = state(v(35 * sign, r)).ball
    const foot = offset > 0 ? 'R' : 'L' // Sarlo prefers his left foot in a central stance.
    const cmd = { ...command, aim: { ...p.facing }, action: 'placed', held: 0.7, assist: 0 }
    const commands = { [p.id]: cmd }
    const contacts = []
    planStrikes(s, { dt, clubs, commands, contacts })
    assert.equal(contacts.length, 1)
    const [c] = contacts
    const loop = createLoop({ step(_, n) {
      // Reverse the stick on alternate runs after the strike.
      if (n === 2 && fps !== 60) cmd.aim.x *= -1
      const ctx = tick(s, n === 1 ? contacts : [], commands)
      if (n !== 1) return
      const [hit] = ctx.touches
      assert.equal(hit.kind, 'placed')
      assert.equal(hit.foot, c.foot)
      if (c.foot !== undefined) {
        assert.equal(hit.foot, foot)
        assert.equal(s.events[0].foot, foot)
        assert.equal(s.lastTouch.foot, foot)
      }
      assert.deepEqual(hit.contactPoint, s.events[0].contactPoint)
      assert.deepEqual(hit.pos, ctx.path.find(q => q.t === hit.t).pos)
      const axes = ['x', 'y', 'z']
      const toBoot = axes.map(k => c.pos[k] + (hit.t - c.t) * dt * c.vel[k] - hit.pos[k])
      const reach = Math.hypot(...toBoot)
      assert.ok(reach <= c.radius + r + 1e-8)
      for (const [i, k] of axes.entries()) {
        near(hit.contactPoint[k] - hit.pos[k], r * toBoot[i] / reach)
      }
      assert.ok(norm(s.ball.vel) > 20 && norm(s.ball.vel) < 27)
    } })
    for (let i = 0; i < fps * 2; i++) loop.advance(1 / fps)
    assert.deepEqual(s.events.map(e => e.type), ['kick', 'net'])
    const net = s.events[1]
    near(net.pos.x * sign, 54.44)
    assert.ok(net.pos.z * sign * (foot === 'L' ? 1 : -1) > 0.8)
    assert.ok(norm(s.ball.vel) < 1)
    return { ball: s.ball, events: s.events }
  }
  for (const sign of [-1, 1]) for (const offset of [-0.25, 0, 0.25]) {
    const reference = shot(sign, offset, 60)
    for (const fps of [30, 120]) assert.deepEqual(shot(sign, offset, fps), reference)
    t.diagnostic(`attack ${sign}, offset ${offset}, foot ${reference.events[0].foot}, back net z = ${reference.events[1].pos.z.toFixed(3)} m`)
  }
})

test('C12 restarts keep their planned velocity and spin, with measurable in- and outswing', t => {
  function release(kind, curl = 0) {
    const { live: s, command } = samples()
    s.tick++
    s.phase = kind === 'kickoff' ? 'kickoff' : 'restart'
    s.restart = { kind, team: 0, pos: { x: 22, z: 6 } }
    const ctx = { dt, commands: {}, contacts: [], touches: [], evidence: [], emit() {} }
    const { takerId } = prepareRestart(s, ctx)
    const action = kind === 'corner' ? 'cross' : kind === 'penalty' ? 'shot' : 'pass'
    ctx.commands[takerId] = { ...command, action, shield: true, held: 0.85,
      aim: kind === 'corner' ? { x: -0.32, z: -1 } : { x: 1, z: 0 }, move: { x: 0, z: curl } }
    const c = executeRestart(s, ctx)
    const initial = { pos: { ...s.ball.pos }, spin: { ...c.spin },
      vel: v(c.impulse.x / mass, c.impulse.y / mass, c.impulse.z / mass) }
    const expected = predictFlight(initial, dt)
    stepBall(s, ctx)
    assert.equal(ctx.touches.length, 1)
    assert.equal(ctx.touches[0].t, 0)
    assert.equal(confirmRestart(s, ctx), true)
    for (const field of ['vel', 'spin', 'pos']) for (const axis of ['x', 'y', 'z']) {
      near(s.ball[field][axis], expected[field][axis])
    }
    run(s, 59)
    return s.ball.pos
  }
  for (const kind of ['kickoff','direct','indirect','goalKick','throw','penalty']) release(kind)
  const straight = release('corner')
  const inside = release('corner', 1), outside = release('corner', -1)
  assert.ok(straight.x - inside.x > 1 && outside.x - straight.x > 1)
  t.diagnostic(`corner x at 1 s = ${[inside, straight, outside].map(p => p.x.toFixed(3)).join(', ')} m`)
})

// Sample at the solver's actual path points, including fractional impacts.
// Heights are measured under the ball. Roll includes the zero-speed limit.
function measure(s, contacts = []) {
  const start = { ...s.ball.pos }
  const peaks = [], hits = []
  let peak = 0, roll, range, firstSpin
  for (let i = 0; i < 360; i++) {
    const { path } = tick(s, i ? [] : contacts)
    const { pos, vel, spin } = s.ball
    for (const point of path.slice(1)) {
      if (point.pos.y === r && peak > 0) {
        hits.push((i + point.t) * dt)
        peaks.push(peak)
        peak = 0
        firstSpin ??= spin.z
      }
      peak = Math.max(peak, point.pos.y - r)
    }
    if (pos.y === r && vel.y === 0 && Math.hypot(vel.x + r * spin.z, vel.z - r * spin.x) < 1e-8) {
      roll ??= (i + 1) * dt
    }
    if (i === 179) range = Math.hypot(pos.x - start.x, pos.z - start.z)
  }
  return { hits, peaks: peaks.slice(1), roll, range, firstSpin }
}

test('two metre drop rebounds in the pitch reference range, decays and settles without chatter', t => {
  for (const weather of ['dry', 'wet']) {
    const s = state(v(0, 2 + r), v(), v(), weather)
    const { hits, peaks, roll } = measure(s)
    near(hits[0], 0.6428, 0.0001)
    assert.ok(peaks[0] >= 0.60 && peaks[0] <= 1)
    near(peaks[0], weather === 'dry' ? 0.77 : 0.61, 0.02)
    near(peaks[1], weather === 'dry' ? 0.33 : 0.23, 0.02)
    for (let i = 1; i < peaks.length; i++) {
      assert.ok(peaks[i] < peaks[i - 1] / 2)
      assert.ok(hits[i + 1] - hits[i] < hits[i] - hits[i - 1])
    }
    assert.ok(roll < 3 && roll >= hits.at(-1) && roll - hits.at(-1) < dt)
    assert.deepEqual(s.ball.pos, v(0, r))
    assert.equal(norm(s.ball.vel) + norm(s.ball.spin), 0)
    assert.deepEqual(s.events, [])
    t.diagnostic(JSON.stringify({ weather, peaks, hits, roll }))
  }
})

test('C01 20 Hz endpoints and fractional samples preserve the impact and remaining flight', () => {
  for (const weather of ['dry', 'rain']) for (const sign of [-1, 1]) {
    for (const [y, vx, vy, wz, impact] of [[0.21, 17, -4, 40, 1.469657], [0.125, 22, -0.7, -15, 1.126073]]) {
      const s = state(v(0, y), v(sign * vx, vy), v(0, 0, sign * wz), weather)
      const initial = structuredClone(s.ball)
      tick(s)
      const path = tick(s).path
      const floor = path.filter(q => q.pos.y === r)
      assert.equal(floor.length, 1)
      near(1 + floor[0].t, impact, 1e-6)
      const at = predictFlight(initial, (1 + floor[0].t) * dt, weather)
      near(at.pos.y, r, 1e-7)
      near(at.pos.x, floor[0].pos.x, 1e-6)
      assert.ok(s.ball.pos.y > r && s.ball.vel.y > 0)
      tick(s)
      const predicted = predictFlight(initial, 3 * dt, weather)
      for (const key of ['pos', 'vel', 'spin']) assert.deepEqual(predicted[key], s.ball[key])
    }
  }
})

test('turf responds to normal loading and contact slip, including overspin and backspin', () => {
  for (const weather of ['dry', 'wet']) {
    const impact = (vx, down, spin) => predictFlight(
      state(v(0, r), v(vx, -down), v(0, 0, spin), weather).ball, 1e-6, weather)
    const soft = impact(0, 3, 0), hard = impact(0, 12, 0)
    assert.ok(hard.vel.y > soft.vel.y && hard.vel.y / 12 < soft.vel.y / 3)
    const roll = impact(10, 4, -10 / r)
    const top = impact(10, 4, -15 / r)
    const back = impact(10, 4, 5 / r)
    assert.ok(top.vel.x > roll.vel.x && roll.vel.x > back.vel.x)
    assert.ok(roll.vel.y > top.vel.y && top.vel.y > back.vel.y)
    assert.ok(top.spin.z > -15 / r && back.spin.z < 5 / r)
    near(roll.vel.x + r * roll.spin.z, 0, 1e-5)
    assert.equal(impact(8, 0.25, 0).vel.y, 0)
  }
})

test('C04 deliveries separate grounded passes, grazing skids, dipping drives and lofts', t => {
  for (const action of ['pass', 'driven', 'power', 'loft']) {
    const flights = ['dry', 'wet'].map(weather => {
      const { live: s, command } = samples()
      const p = s.players.find(q => q.id === 'CBA-sar')
      p.pos = { x: -0.55, z: 0 }
      p.facing = { x: 1, z: 0 }
      s.players = [p]
      s.settings.weather = weather
      s.ball = state().ball
      const commands = { [p.id]: { ...command, action, aim: p.facing, held: 0.7, assist: 0 } }
      const contacts = []
      planStrikes(s, { dt, clubs, commands, contacts })
      const flight = measure(s, contacts)
      assert.equal(s.events.filter(e => e.type === 'kick').length, 1)
      assert.ok(flight.roll <= 6)
      t.diagnostic(JSON.stringify({ action, weather, ...flight }))
      return flight
    })
    const [dry, wet] = flights
    assert.ok(wet.range > dry.range)
    if (action === 'pass') {
      assert.ok(flights.every(f => !f.hits.length))
      continue
    }
    near(dry.hits[0], wet.hits[0])
    assert.ok(dry.peaks[0] > wet.peaks[0] && wet.peaks[0] > 0)
    assert.ok(dry.firstSpin < 0 && wet.firstSpin < 0)
    if (action === 'driven') assert.ok(dry.peaks[0] < 0.02 && dry.roll < wet.roll)
    if (action === 'power') assert.ok(dry.peaks[0] > 0.08 && dry.peaks[0] < 0.3)
    if (action === 'loft') assert.ok(dry.peaks[0] > 1 && wet.peaks[0] > 0.7)
  }
})

test('oblique post and crossbar impacts exchange spin without adding energy at either end', t => {
  for (const part of ['post', 'bar']) for (const sign of [-1, 1]) {
    const rebound = spin => {
      const s = state(v(52 * sign, part === 'post' ? 1 : barY, part === 'post' ? postZ : 0),
        v(25 * sign, -1, 3), v(0, 20 * sign, spin * sign))
      const energy = b => norm(b.vel) ** 2 / 2 + r ** 2 * norm(b.spin) ** 2 / 3 + 9.81 * b.pos.y
      const initial = energy(s.ball)
      tick(s)
      const [hit] = s.events
      assert.equal(s.events.length, 1)
      assert.equal(hit.part, part)
      assert.ok(hit.t > 0.6 && hit.t < 0.7 && s.ball.vel.x * sign < 0)
      assert.ok(energy(s.ball) < initial)
      return s.ball
    }
    const back = rebound(25), top = rebound(-25)
    assert.ok(top.vel.y > back.vel.y)
    t.diagnostic(JSON.stringify({ part, sign, vel: back.vel, spin: back.spin }))
  }
})

test('a live C08 parry remains loose and bounces on its subsequent turf contact', async t => {
  const { playCurvedShot } = await import('../sim-qa/opening.mjs')
  let loose
  await playCurvedShot(42, (_, s) => {
    if (s.lastTouch?.kind === 'parry' && s.lastTouch.tick === s.tick) {
      loose = structuredClone(s.ball)
    }
  })
  assert.equal(loose.heldBy, null)
  assert.ok(loose.vel.y > 0)
  for (const weather of ['dry', 'wet']) {
    const s = state(undefined, undefined, undefined, weather)
    s.ball = structuredClone(loose)
    const flight = measure(s)
    assert.ok(flight.hits[0] > 0.2 && flight.hits[0] < 0.6)
    assert.ok(flight.peaks[0] > 0.05 && flight.peaks[0] < 0.25)
    assert.ok(flight.firstSpin > 0 && flight.range > 5)
    assert.deepEqual(s.events, [])
    t.diagnostic(JSON.stringify({ weather, ...flight }))
  }
})

const separation = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const chest = p => v(p.pos.x + 0.36 * p.facing.x, 1.1, p.pos.z + 0.36 * p.facing.z)

test('live low, high and diving catches gather from the confirmed centre and survive a replay', async t => {
  const { matchFactory } = await import('../sim-qa/match.mjs')
  const { place, launch, xy } = await import('../sim-qa/support.mjs')
  const { step } = await import('../integration/simulation.mjs')
  const make = await matchFactory(20260064)
  for (const [weather, action, x, z, held] of [
    ['dry', 'shot', 25, 0.3, 0.3], ['rain', 'chip', 35, 0.85, 0.3],
    ['dry', 'chip', 35, 1.5, 0.45], ['dry', 'placed', 35, 2.7, 0.45],
    ['dry', 'loft', 40, 2.7, 0.15]
  ]) {
    const { s, tick: advance } = make({ weather })
    const keeper = place(s.players.find(p => p.id === 'VGR-ave'), 51, 0)
    const shooter = place(s.players.find(p => p.id === 'CBA-orl'), x, 0)
    s.selected[0] = shooter.id
    launch(s, v(x + 0.55, r, 0.13))
    advance({ action, edge: 'release', held, aim: xy(1, z / (51 - x)) })
    while (!s.ball.heldBy && s.tick < 150 && s.phase === 'live') advance()
    assert.equal(s.ball.heldBy, keeper.id)
    const caught = structuredClone(s.lastTouch)
    assert.equal(caught.kind, 'catch')
    assert.deepEqual(s.ball.pos, caught.pos)
    const start = caught.tick - 1 + caught.t
    near(s.discipline.control.start, start)
    const high = action === 'loft' || action === 'chip' && weather === 'dry'
    assert.ok(high ? caught.pos.y > 1.7 : caught.pos.y < 0.9)
    if (action === 'placed' || action === 'loft') {
      assert.equal(keeper.keeper.mode, 'dive')
      assert.ok(Math.abs(keeper.vel.z) > 1)
    }

    const initialGap = separation(caught.pos, chest(keeper))
    let settled, peak = 0, replay
    for (let i = 1; i <= 25; i++) {
      const prev = { ...s.ball.pos }
      const feet = { ...keeper.pos }
      advance()
      assert.deepEqual(keeper.keeper.feet, feet)
      const carried = v(prev.x + keeper.pos.x - feet.x, prev.y, prev.z + keeper.pos.z - feet.z)
      assert.ok(separation(s.ball.pos, carried) <= 7.5 * dt + 1e-9)
      if (i === 2) {
        // Release from the current hand position, even before full retraction.
        replay = JSON.parse(JSON.stringify(s))
        const early = structuredClone(s)
        step(early, [null, { ...samples().command, matchId: early.matchId,
          action: 'pass', edge: 'release', aim: xy(-1) }])
        assert.equal(early.ball.heldBy, null)
        assert.equal(early.lastTouch.kind, 'throw')
        assert.deepEqual(early.lastTouch.pos, s.ball.pos)
        assert.equal(early.lastTouch.t, 0)
        assert.equal(early.discipline.control, null)
      } else if (replay) {
        step(replay)
        assert.deepEqual(replay.ball, s.ball)
      }
      peak = Math.max(peak, separation(s.ball.pos, prev))
      const target = chest(keeper)
      const gap = separation(s.ball.pos, target)
      if (gap === 0) settled ??= i
      if (settled) assert.deepEqual(s.ball.pos, target)
      assert.equal(s.ball.heldBy, keeper.id)
      assert.equal(norm(s.ball.vel) + norm(s.ball.spin), 0)
      assert.deepEqual(s.lastTouch, caught)
      near(keeper.keeper.held, i * dt)
      near(s.discipline.control.start, start)
    }
    assert.ok(peak <= 12 * dt + 1e-9)
    assert.ok(settled > 1 && settled < 25)
    assert.equal(s.events.filter(e => e.type === 'save').length, 1)
    t.diagnostic(JSON.stringify({ weather, action, tick: caught.tick, initialGap, peak, settled }))
  }
})

function heldState(sign, pos) {
  const s = state(pos)
  const keeper = { id: 'gk', team: sign > 0 ? 1 : 0, position: 'GK',
    pos: { x: 51 * sign, z: 0 }, facing: { x: -sign, z: 0 } }
  s.phase = 'live'
  s.players = [keeper]
  s.ball.heldBy = keeper.id
  s.lastTouch = { playerId: keeper.id, team: keeper.team, kind: 'catch',
    pos: { ...pos }, tick: 0, t: 0.7, deliberate: false, save: true }
  return s
}

test('held steps are bounded during cuts, preserve pauses and resume exact carry', () => {
  for (const sign of [-1, 1]) {
    const s = heldState(sign, v(50.4 * sign, r))
    const [keeper] = s.players
    const saved = structuredClone(s.ball)
    s.tick++
    stepBall(s, { dt: 0, contacts: [] })
    assert.deepEqual(s.ball, saved)
    for (let i = 0; i < 10; i++) {
      const prev = s.ball.pos
      const gap = separation(prev, chest(keeper))
      const ctx = tick(s)
      near(separation(s.ball.pos, prev), Math.min(7.5 * dt, gap))
      assert.equal(ctx.touches.length, 0)
    }
    assert.deepEqual(s.ball.pos, chest(keeper))
    keeper.facing.x *= -1
    keeper.keeper = { feet: { ...keeper.pos } }
    keeper.pos.x += 0.15 * sign
    const before = s.ball.pos
    tick(s)
    near(separation(s.ball.pos, before), 12 * dt)
    for (let i = 0; i < 14; i++) {
      keeper.keeper.feet = { ...keeper.pos }
      keeper.pos.z += 0.15
      tick(s)
    }
    assert.deepEqual(s.ball.pos, chest(keeper))
    assert.deepEqual(s.events, [])
    // Legacy holds lacking a matching confirmed touch use ordinary carry.
    s.lastTouch = null
    keeper.facing.x *= -1
    tick(s)
    assert.deepEqual(s.ball.pos, chest(keeper))
  }
})

test('secure gather respects the posts and bar and exposes actual whole-ball exits to C11', async () => {
  const { decide } = await import('../referee/index.mjs')
  for (const sign of [-1, 1]) {
    for (const [y, z] of [[0.35, postZ], [0.35, -postZ], [barY, 0]]) {
      const s = heldState(sign, v(52.26 * sign, y, z))
      const [keeper] = s.players
      keeper.pos = { x: 52.4 * sign, z }
      keeper.facing.x = sign
      const ctx = tick(s)
      assert.ok(ctx.path.some(q => q.t > 0 && q.t < 1))
      for (const q of ctx.path) {
        const d = Math.hypot(q.pos.x - frameX * sign, z ? q.pos.z - z : q.pos.y - barY)
        assert.ok(d >= 0.17 - 1e-9)
      }
      assert.equal(s.ball.heldBy, keeper.id)
      assert.deepEqual(s.events, [])
      assert.equal(decide(s, ctx), null)
    }
    const s = heldState(sign, v(52.40 * sign, 1.1))
    s.players[0].pos.x = 52.4 * sign
    s.players[0].facing.x = sign
    assert.equal(decide(s, tick(s)), null)
    const ctx = tick(s)
    const decision = decide(s, ctx)
    assert.equal(decision.type, 'goal')
    near(decision.pos.x, sign * 52.61)
    assert.ok(decision.t > 0 && decision.t < 1)
    assert.deepEqual(s.score, [0, 0])
  }
})

test('C10 measures control from the fractional catch through the gather', async () => {
  const { evaluateFouls } = await import('../discipline/index.mjs')
  const s = heldState(1, v(50.4, r))
  s.ball.heldBy = s.lastTouch = null
  const glove = contact({ kind: 'catch', playerId: 'gk', team: 1, pos: { ...s.ball.pos },
    impulse: undefined, t: 0.25, save: true })
  const advance = contacts => evaluateFouls(s, { ...tick(s, contacts), evidence: [] })
  assert.equal(advance([glove]), null)
  for (let i = 1; i < 480; i++) {
    assert.equal(advance([]), null)
    near(s.discipline.control.start, 0.25)
    if (i === 180) assert.equal(s.discipline.countdown.seconds, 5)
  }
  const ruling = advance([])
  assert.equal(ruling.reason, 'keeper delay')
  near(ruling.t, 0.25)
  assert.equal(s.events.length, 1)
})

test('gather distance uses elapsed simulation seconds across step sizes', () => {
  for (const hz of [30, 60, 120]) {
    const s = heldState(-1, v(-50.4, r))
    const initial = { ...s.ball.pos }
    for (let i = 0; i < hz / 10; i++) {
      s.tick++
      stepBall(s, { dt: 1 / hz, contacts: [] })
    }
    near(separation(initial, s.ball.pos), 0.75)
  }
})

// Compare all authoritative outputs, including ordered events and the full
// referee path, for the same tick with and without a cutoff request.
function sampled(initial, contacts = []) {
  function solve(request) {
    const s = structuredClone(initial)
    s.tick++
    const ctx = { dt, contacts: structuredClone(contacts), touches: [], rng: assert.fail,
      emit(type, data) { s.events.push({ type, ...data }) }, ...request }
    stepBall(s, ctx)
    return { s, ctx }
  }
  const { s, ctx } = solve()
  assert.ok(!('ballSample' in ctx))
  function at(t) {
    const result = solve({ ballSampleAt: t })
    assert.deepEqual(result.s, s)
    for (const key of ['path', 'touches', 'contacts']) assert.deepEqual(result.ctx[key], ctx[key])
    const value = result.ctx.ballSample
    assert.equal(value.t, t)
    assert.notEqual(value.pos, result.s.ball.pos)
    assert.notEqual(value.vel, result.s.ball.vel)
    assert.ok(result.ctx.path.every(p => p.pos !== value.pos))
    return value
  }
  assert.deepEqual(at(1), { t: 1, pos: s.ball.pos, vel: s.ball.vel, heldBy: s.ball.heldBy })
  return { s, ctx, at }
}

test('cutoff at tick end includes the last impact and reused contexts retain no stale sample', () => {
  const ctx = { dt, contacts: [contact({ t: 1 })], touches: [], emit() {}, ballSampleAt: 1 }
  const s = state()
  stepBall(s, ctx)
  assert.equal(ctx.touches[0].t, 1)
  assert.deepEqual(ctx.ballSample.vel, s.ball.vel)
  near(ctx.ballSample.vel.x, 10)
  ctx.contacts = []
  for (const t of [undefined, -0.01, 1.01, NaN, Infinity, null]) {
    ctx.ballSampleAt = t
    stepBall(s, ctx)
    assert.ok(!('ballSample' in ctx))
  }
})

test('cutoff keeps post-touch velocity when path subtraction flips the control threshold', () => {
  const pos = v(0.77, r)
  const first = contact({ kind: 'dribble', t: 0.4000000000000006, pos, impulse: v(3.50965 * mass), spin: v() })
  const late = contact({ id: 'b', kind: 'block', t: 0.400000000002, pos, impulse: v(-5) })
  const { ctx, at } = sampled(state(pos), [first, late])
  const [a, b] = ctx.touches
  assert.ok(a.t <= 0.4 + 1e-12 && b.t > 0.4 + 1e-12)
  const slope = (b.pos.x - a.pos.x) / ((b.t - a.t) * dt)
  assert.ok(slope > 3.5)
  const alone = sampled(state(pos), [first])
  const line = alone.ctx.path.find(p => p.t > a.t)
  assert.ok((line.pos.x - a.pos.x) / ((line.t - a.t) * dt) < 3.5)
  assert.deepEqual(at(0.4), alone.at(0.4))
  near(at(0.4).vel.x, 3.50965, 1e-14)
  near(at(a.t - 2e-12).vel.x, 0)
  assert.ok(at(b.t).vel.x < 0)
})

test('cutoff includes simultaneous touches at zero and in play, excluding later impulses', () => {
  for (const t of [0, 0.4]) {
    const a = contact({ t, id: 'a', impulse: v(mass), spin: v() })
    const b = contact({ t, id: 'b', impulse: v(2 * mass), spin: v() })
    const late = contact({ t: 0.6, id: 'c', impulse: v(-3) })
    const { ctx, at } = sampled(state(), [late, b, a])
    assert.deepEqual(ctx.touches.map(q => q.t), [t, t, 0.6])
    near(at(t).vel.x, 3)
    near(at(t + 0.5e-12).vel.x, 3)
    if (t) near(at(t - 0.5e-12).vel.x, 3)
    assert.ok(at(0.6).vel.x < 0)
  }
})

test('interior cutoff integrates a partial trapezoid independent of later contacts', () => {
  const first = contact({ kind: 'block', t: 0.141836, impulse: v(3.5221 * mass), spin: v() })
  const expected = predictFlight(state(v(0, r), v(3.5221)).ball, (0.4 - first.t) * dt)
  const baseline = sampled(state(), [first]).at(0.4)
  assert.ok(expected.vel.x > 3.5)
  near(baseline.vel.x, expected.vel.x, 1e-14)
  near(baseline.pos.x, expected.pos.x, 1e-14)
  for (const t of [0.400000000002, 0.48, 0.6]) {
    const late = contact({ t, id: 'b', kind: 'dribble', impulse: v(-1.72) })
    const { at, ctx } = sampled(state(), [first, late])
    assert.equal(ctx.touches.length, 2)
    assert.deepEqual(at(0.4), baseline)
    assert.ok(at(t).vel.x < 0)
  }
})

test('a later contact pre-empting turf cannot change an earlier sample', () => {
  const s = state(v(0, 0.118), v(3, -1))
  const ground = sampled(s)
  const hit = ground.ctx.path.find(q => q.pos.y === r)
  const boot = sampled(s, [contact({ t: 0.44, impulse: v(0, 5 * mass) })])
  assert.ok(hit.t > 0.45 && boot.ctx.path.every(p => p.pos.y > r))
  assert.deepEqual(ground.at(0.4), boot.at(0.4))
  assert.ok(ground.at(0.45).vel.y < 0 && boot.at(0.45).vel.y > 0)
  assert.ok(ground.at(hit.t - 2e-12).vel.y < 0)
  const after = ground.at(hit.t)
  assert.deepEqual(after.pos, hit.pos)
  assert.ok(after.vel.y > 0)
  assert.deepEqual(ground.at(hit.t - 0.5e-12).vel, after.vel)
})

test('frame samples switch to the exact rebound at contact and stay close to the swept path', () => {
  for (const sign of [-1, 1]) {
    const s = state(v(52 * sign, 1, postZ), v(35 * sign))
    const { s: final, ctx, at } = sampled(s)
    const hit = final.events.find(e => e.type === 'post')
    const point = ctx.path.find(p => p.t === hit.t)
    assert.ok(at(hit.t - 2e-12).vel.x * sign > 0)
    const after = at(hit.t)
    assert.deepEqual(after.pos, point.pos)
    assert.ok(after.vel.x * sign < 0)
    assert.deepEqual(at(hit.t - 0.5e-12).vel, after.vel)
    for (const t of [0.1, 0.4, hit.t - 2e-12, 0.6, 0.9]) {
      const a = ctx.path.findLast(p => p.t <= t), b = ctx.path.find(p => p.t > t)
      const u = (t - a.t) / (b.t - a.t)
      const chord = Object.fromEntries(['x', 'y', 'z'].map(k => [k, a.pos[k] + (b.pos[k] - a.pos[k]) * u]))
      assert.ok(separation(at(t).pos, chord) < 0.00005)
    }
  }
})

test('cutoff distinguishes the incoming shot, confirmed catch and moving held centre', () => {
  const s = heldState(1, v(50.4, 1))
  s.ball.heldBy = s.lastTouch = null
  s.ball.vel = v(10)
  const glove = contact({ kind: 'catch', playerId: 'gk', team: 1, t: 0.4, pos: s.ball.pos, impulse: undefined })
  const { ctx, at } = sampled(s, [glove])
  assert.equal(at(0.3).heldBy, null)
  assert.ok(at(0.3).vel.x > 9)
  for (const t of [0.4, 0.8]) {
    assert.deepEqual(at(t), { t, pos: ctx.touches[0].pos, vel: v(), heldBy: 'gk' })
  }
  const carry = heldState(1, v(52.26, 0.35, postZ))
  carry.players[0].pos = { x: 52.4, z: postZ }
  carry.players[0].facing.x = 1
  const held = sampled(carry)
  const middle = held.at(0.5)
  assert.equal(middle.heldBy, 'gk')
  assert.deepEqual(middle.vel, v())
  near(middle.pos.x, 52.27)
  assert.ok(middle.pos.y > 0.35 && middle.pos.y < held.s.ball.pos.y)
})
