import test from 'node:test'
import assert from 'node:assert/strict'
import { stepBall, netDisplacement } from '../ball/index.mjs'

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

function tick(s, contacts = []) {
  s.tick++
  const ctx = {
    dt, contacts, touches: [], prevBall: { ...s.ball.pos }, path: [],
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
