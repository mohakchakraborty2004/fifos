import { test } from 'node:test'
import assert from 'node:assert/strict'
import { movePlayer } from '../movement/index.mjs'

const dt = 1 / 60
const ctx = Object.freeze({ dt })
const forward = Object.freeze({ x: 1, z: 0 })
const lateral = Object.freeze({ x: 0, z: 1 })
const sprint = Object.freeze({
  tick: 1, seq: 1, matchId: 'B03', move: forward, aim: forward,
  action: 'none', edge: 'hold', held: 0, sprint: true, shield: false, assist: 0.5
})

/** @returns {import('../contracts/index.mjs').Player} */
function player(ratings = {}) {
  return {
    id: 'B03-1', team: 0, position: 'MF', role: 'CM', number: 8,
    attributes: {
      pace: 80, acceleration: 80, passing: 80, shooting: 80, control: 80,
      strength: 80, tackling: 80, stamina: 80, handling: 1, composure: 80, ...ratings
    },
    pos: { x: 0, z: 0 }, vel: { x: 0, z: 0 }, facing: { ...forward }, home: { x: 0, z: 0 },
    stamina: 1, balance: 1, stride: 0, recovery: 0, yellow: 0, red: false
  }
}

const norm = v => Math.hypot(v.x, v.z)
const dot = (a, b) => a.x * b.x + a.z * b.z

/** @param {Parameters<typeof movePlayer>[2]} [context] */
function advance(p, c, ticks, context = ctx) {
  for (let i = 0; i < ticks; i++) {
    const before = { ...p.vel }
    movePlayer(p, c, context)
    assert.ok(norm({ x: p.vel.x - before.x, z: p.vel.z - before.z }) <= 11 * dt + 1e-10)
    assert.ok(dot(before, p.vel) >= 0, 'velocity reversed in a single tick')
    assert.ok(Math.abs(norm(p.facing) - 1) < 1e-10)
    assert.ok(p.stride >= 0 && p.stride < 1)
    assert.ok(p.balance >= 0 && p.balance <= 1)
    assert.ok(p.stamina >= 0 && p.stamina <= 1)
  }
  return p
}

test('sprint accelerates to the rated 7–9.5 m/s range without diagonal gain', () => {
  const slow = advance(player({ pace: 1, acceleration: 1 }), sprint, 30)
  const fast = advance(player({ pace: 99, acceleration: 99 }), sprint, 30)
  assert.ok(0 < slow.vel.x && slow.vel.x < fast.vel.x && fast.vel.x < 7)
  assert.equal(advance(slow, sprint, 90).vel.x, 7)
  assert.equal(advance(fast, sprint, 90).vel.x, 9.5)
  const diagonal = advance(player({ pace: 99 }), { ...sprint, move: { x: 1, z: 1 } }, 120)
  assert.ok(Math.abs(norm(diagonal.vel) - 9.5) < 1e-10)
  const jog = advance(player(), { ...sprint, sprint: false }, 120)
  const half = advance(player(), { ...sprint, sprint: false, move: { x: 0.5, z: 0 } }, 120)
  assert.ok(jog.vel.x < slow.vel.x)
  assert.equal(half.vel.x, jog.vel.x / 2)
})

test('releasing input brakes progressively, then position and stride stay fixed', () => {
  const p = advance(player(), sprint, 120)
  const start = p.pos.x
  const stride = p.stride
  for (let i = 0; i < 75 && p.vel.x > 0; i++) {
    const speed = p.vel.x
    advance(p, undefined, 1)
    assert.ok(p.vel.x < speed && p.vel.x >= 0)
  }
  assert.equal(p.vel.x, 0)
  assert.ok(p.pos.x - start > 2 && p.pos.x - start < 6)
  assert.notEqual(p.stride, stride)
  const stopped = structuredClone(p)
  advance(p, null, 60)
  assert.deepEqual(p.pos, stopped.pos)
  assert.equal(p.stride, stopped.stride)
  assert.equal(p.balance, 1)
})

test('opposite sprint plants at rest before pushing off, including diagonal reversals', () => {
  for (const move of [forward, { x: -0.6, z: 0.8 }]) {
    const p = player()
    p.facing = { ...move }
    advance(p, { ...sprint, move }, 120)
    const reverse = { ...sprint, move: { x: -move.x, z: -move.z } }
    advance(p, reverse, 1)
    assert.ok(dot(p.vel, move) > 8 && dot(p.facing, move) > 0.99)
    let ticks = 1
    while (norm(p.vel) > 0 && ticks < 90) {
      advance(p, reverse, 1)
      assert.ok(dot(p.vel, move) >= 0)
      ticks++
    }
    assert.ok(ticks > 30 && ticks < 90)
    assert.equal(norm(p.vel), 0)
    assert.ok(p.balance < 1)
    advance(p, reverse, 1)
    assert.ok(dot(p.vel, move) < 0 && norm(p.vel) < 0.14)
    advance(p, reverse, 120)
    assert.ok(dot(p.vel, move) < -8 && dot(p.facing, move) < -0.99)
  }
})

test('a sprinting right-angle cut carries momentum and costs balance', () => {
  const p = advance(player(), sprint, 120)
  const cut = { ...sprint, move: lateral }
  advance(p, cut, 15)
  assert.ok(p.vel.x > p.vel.z && p.vel.z > 0)
  assert.ok(p.balance < 1 && p.facing.x > 0 && p.facing.z > 0)
  advance(p, cut, 120)
  assert.deepEqual(p.facing, lateral)
  assert.ok(p.vel.z > 8 && p.vel.x === 0)
})

test('nearby stick angles across 120° give nearby sprint cuts in both directions', () => {
  const approach = advance(player(), sprint, 120)
  const cut = degrees => {
    const angle = degrees * Math.PI / 180
    const c = { ...sprint, move: { x: Math.cos(angle), z: Math.sin(angle) } }
    const p = advance(structuredClone(approach), c, 1)
    assert.ok(p.vel.x < approach.vel.x && p.vel.z * degrees > 0)
    return advance(p, c, 29)
  }
  for (const sign of [-1, 1]) {
    const a = cut(sign * 119.99)
    const b = cut(sign * 120.01)
    assert.ok(Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z) < 0.002)
    assert.ok(Math.hypot(a.vel.x - b.vel.x, a.vel.z - b.vel.z) < 0.005)
    assert.ok(b.vel.x > 0 && b.pos.z * sign > 0.4 && b.balance < 1)
  }
})

test('sprint steering fades into a full braking plant without shifting the abrupt cutoff', () => {
  const approach = advance(player(), sprint, 120)
  let prior
  for (let tenths = 900; tenths <= 1800; tenths++) {
    const angle = tenths * Math.PI / 1800
    const move = { x: Math.cos(angle), z: Math.sin(angle) }
    const p = advance(structuredClone(approach), { ...sprint, move }, 30)
    if (prior) {
      assert.ok(p.pos.z <= prior.pos.z + 1e-10)
      assert.ok(prior.pos.z - p.pos.z < 0.015, 'lateral jump at ' + tenths / 10 + '°')
    }
    prior = p
  }
  assert.deepEqual(prior.vel, advance(approach, null, 30).vel)
})

test('shield and contain override sprint, allow lateral steps and retain aim', () => {
  for (const stance of [{ shield: true }, { action: 'contain' }]) {
    const c = { ...sprint, ...stance, move: lateral }
    const p = advance(player(), c, 90)
    assert.deepEqual(p.facing, forward)
    assert.ok(p.vel.z > 2 && p.vel.z < 4 && p.vel.x === 0)
    const back = advance(player(), { ...c, move: { x: -1, z: 0 } }, 90)
    assert.ok(back.vel.x < 0 && -back.vel.x < p.vel.z)
    assert.deepEqual(back.facing, forward)
    advance(p, { ...c, aim: { x: 0, z: 0 } }, 10)
    assert.deepEqual(p.facing, forward)
    advance(p, { ...c, aim: lateral }, 30)
    assert.deepEqual(p.facing, lateral)
  }
})

test('fatigue limits sprint speed, endurance slows depletion and rest restores stamina', () => {
  const fresh = advance(player(), sprint, 120)
  const tired = advance(player({ stamina: 1 }), sprint, 1200)
  const fit = advance(player({ stamina: 99 }), sprint, 1200)
  assert.ok(tired.stamina < fit.stamina && fit.stamina < fresh.stamina && fresh.stamina < 1)
  assert.ok(tired.vel.x < fresh.vel.x)
  const remaining = tired.stamina
  advance(tired, null, 180)
  assert.ok(tired.stamina > remaining)
})

test('recovery suppresses drive while braking, then balance builds back up', () => {
  const p = player()
  p.balance = 0.2
  p.vel.x = 1
  p.recovery = 0.5
  advance(p, sprint, 1)
  assert.ok(p.vel.x > 0 && p.vel.x < 1)
  advance(p, sprint, 29)
  assert.equal(p.vel.x, 0)
  assert.equal(p.recovery, 0)
  assert.ok(p.balance > 0.2)
  advance(p, sprint, 1)
  assert.ok(p.vel.x > 0 && p.vel.x < advance(player(), sprint, 1).vel.x)
  advance(p, sprint, 119)
  assert.equal(p.balance, 1)
  assert.ok(p.vel.x > 7)
})

test('a JSON snapshot mid-turn replays exactly with no hidden player state', () => {
  const p = advance(player(), sprint, 120)
  const reverse = { ...sprint, move: { x: -1, z: 0 } }
  advance(p, reverse, 17)
  const restored = JSON.parse(JSON.stringify(p))
  advance(p, reverse, 60)
  advance(restored, reverse, 60)
  assert.deepEqual(restored, p)
})

// Post-duel states. C05 has already applied the impulse and assigned the lock.
function challenged(kind, lock, durationTicks, speed = 0) {
  return {
    ...player(), vel: { x: speed, z: 0 }, balance: 0.35, stride: 0.3, recovery: lock * dt,
    impact: { tick: 100, kind, durationTicks, strength: 0.8, dx: -1, dz: 0 }
  }
}

function stepAfter(p, age, c = null) {
  return advance(p, c, 1, { dt, tick: 100 + age })
}

/**
 * Recording a target must leave prediction and the authoritative step identical.
 * @param {import('../contracts/index.mjs').Player} p
 * @param {import('../contracts/index.mjs').Command | null | undefined} c
 */
function recordedTarget(p, c, tick = 101) {
  const predicted = structuredClone(p)
  const keeperTargets = new Map()
  movePlayer(predicted, c, Object.freeze({ dt, tick }))
  movePlayer(p, c, Object.freeze({ dt, tick, keeperTargets }))
  assert.deepEqual(p, predicted)
  const target = keeperTargets.get(p.id)
  assert.ok(target)
  assert.notEqual(target, p.vel)
  return target
}

test('keeper targets include zero during neutral input and the final recovery tick', () => {
  for (const c of [undefined, null, { ...sprint, move: { x: 0, z: 0 } }, sprint]) {
    const p = player()
    p.vel.x = 2
    if (c === sprint) p.recovery = dt
    assert.deepEqual(recordedTarget(p, c), { x: 0, z: 0 })
    assert.ok(p.vel.x > 0 && p.recovery === 0)
    assert.ok(recordedTarget(p, sprint, 102).x > 7)
  }
})

test('keeper targets account for analog input, pressure and fatigue while braking', () => {
  const run = { ...sprint, sprint: false, move: { x: 0, z: -0.3 } }
  for (const stamina of [1, 0.375]) {
    const p = player({ pace: 99, strength: 99 })
    p.stamina = stamina
    p.vel.z = -3
    p.impact = { tick: 100, kind: 'pressure', durationTicks: 10, strength: 0.2, dx: 0, dz: -1 }
    const neutral = advance(structuredClone(p), null, 1, { dt, tick: 105 })
    const target = recordedTarget(p, run, 105)
    assert.equal(target.x, 0)
    // At half duration this push leaves 98.05% grip on a 6 m/s run.
    const fitness = stamina === 1 ? 1 : 0.875
    assert.ok(Math.abs(target.z + 6 * 0.3 * 0.9805 * fitness) < 1e-10)
    assert.deepEqual(p.vel, neutral.vel)
  }
})

test('keeper targets follow sprint release and the braking plant before momentum catches up', () => {
  const p = advance(player({ pace: 99 }), sprint, 120)
  assert.deepEqual(recordedTarget(p, sprint), { x: 9.5, z: 0 })
  assert.deepEqual(recordedTarget(p, { ...sprint, sprint: false }), { x: 6, z: 0 })
  assert.ok(p.vel.x > 9)
  assert.equal(norm(recordedTarget(p, { ...sprint, move: { x: -1, z: 0 } })), 0)
  assert.ok(p.vel.x > 9)
})

test('pressure limits drive directionally and rewards bracing without injecting a push', () => {
  const p = challenged('pressure', 0, 24)
  const unopposed = structuredClone(p)
  delete unopposed.impact
  const braced = structuredClone(p)
  const withPush = structuredClone(p)
  withPush.impact.dx = 1
  const stronger = structuredClone(p)
  stronger.attributes.strength = 99
  const still = structuredClone(p)
  for (let age = 1; age <= 10; age++) {
    stepAfter(p, age, sprint)
    stepAfter(unopposed, age, sprint)
    stepAfter(braced, age, { ...sprint, shield: true })
    stepAfter(withPush, age, sprint)
    stepAfter(stronger, age, sprint)
    stepAfter(still, age)
  }
  assert.equal(norm(still.vel), 0)
  assert.ok(p.vel.x > 0 && p.vel.x < withPush.vel.x && withPush.vel.x < unopposed.vel.x)
  assert.ok(braced.vel.x > p.vel.x && braced.balance > p.balance)
  assert.ok(stronger.vel.x > p.vel.x)
  assert.equal(p.recovery, 0)
  const running = challenged('pressure', 0, 24, 9)
  for (let age = 1; age <= 12; age++) stepAfter(running, age, sprint)
  assert.ok(running.vel.x > 7 && running.vel.x < 9)
})

test('slide and fall dissipate momentum along travel, stop without drift and suppress running stride', () => {
  for (const [kind, lock, duration, min, max] of [
    ['slide', 57, 78, 3.1, 3.5], ['fall', 45, 72, 2.4, 2.7]
  ]) {
    const p = challenged(kind, lock, duration)
    p.vel = { x: 3.6, z: -4.8 }
    const direction = { x: 0.6, z: -0.8 }
    if (kind === 'slide') Object.assign(p.impact, { dx: direction.x, dz: direction.z })
    for (let age = 1; age <= duration; age++) {
      const speed = norm(p.vel)
      stepAfter(p, age, age <= lock ? sprint : null)
      assert.ok(speed === 0 ? norm(p.vel) === 0 : norm(p.vel) < speed)
      assert.ok(Math.abs(dot(p.vel, direction) - norm(p.vel)) < 1e-10)
      if (age <= lock) {
        assert.equal(p.stride, 0.3)
        assert.deepEqual(p.facing, forward)
      }
    }
    assert.ok(!Object.hasOwn(p, 'impact'))
    assert.equal(norm(p.vel), 0)
    assert.ok(norm(p.pos) > min && norm(p.pos) < max)
    const stop = { ...p.pos }
    advance(p, null, 60)
    assert.deepEqual(p.pos, stop)
  }
})

test('stumble and get-up keep the exact lock, then restore steering and drive gradually', () => {
  for (const [kind, lock, duration] of [['stumble', 12, 30], ['fall', 45, 72], ['slide', 57, 78]]) {
    const p = challenged(kind, lock, duration, 0.5)
    const c = { ...sprint, move: lateral }
    for (let age = 1; age <= lock; age++) {
      stepAfter(p, age, c)
      assert.equal(p.vel.z, 0)
      assert.deepEqual(p.facing, forward)
      assert.ok(Math.abs(p.recovery - (lock - age) * dt) < 1e-12)
    }
    assert.equal(p.recovery, 0)
    assert.equal(norm(p.vel), 0)
    stepAfter(p, lock + 1, c)
    const initial = p.vel.z
    assert.ok(initial > 0 && initial < 0.07)
    assert.ok(p.facing.z > 0 && p.facing.z < 0.1)
    for (let age = lock + 2; age < duration; age++) stepAfter(p, age, c)
    const before = p.vel.z
    assert.ok(p.impact)
    stepAfter(p, duration, c)
    assert.ok(p.vel.z - before > initial)
    assert.ok(!Object.hasOwn(p, 'impact'))
    advance(p, c, 120)
    assert.deepEqual(p.facing, lateral)
    assert.ok(p.vel.z > 8 && p.balance === 1)
  }
})

test('absolute tick wins over stale input and expiry preserves independent recovery', () => {
  const early = challenged('fall', 1, 60)
  stepAfter(early, 1, sprint)
  assert.equal(early.vel.x, 0)
  stepAfter(early, 2, sprint)
  assert.ok(early.vel.x > 0 && early.vel.x < 0.04)

  const p = challenged('fall', 45, 72, 4)
  const baseline = structuredClone(p)
  delete baseline.impact
  stepAfter(p, 90, sprint)
  advance(baseline, sprint, 1)
  assert.deepEqual(p, baseline)
  for (const age of [-1, 0]) {
    const future = challenged('fall', 45, 72, 4)
    stepAfter(future, age)
    assert.ok(future.impact)
    delete future.impact
    assert.deepEqual(future, baseline)
  }
})

test('fixed steps replay identically at 30/60/120 Hz with JSON restore and command tick fallback', () => {
  function replay(hz, predict) {
    let p = challenged('slide', 57, 78, 8)
    const trace = []
    for (let frame = 1; frame <= 3 * hz; frame++) {
      while (trace.length < Math.floor(frame * 60 / hz)) {
        const age = trace.length + 1
        const c = { ...sprint, tick: 100 + age, move: { x: -1, z: 0 } }
        if (predict && age % 17 === 0) p = JSON.parse(JSON.stringify(p))
        if (predict) advance(p, c, 1)
        else stepAfter(p, age, c)
        trace.push(JSON.stringify(p))
      }
    }
    assert.equal(trace.length, 180)
    assert.ok(p.vel.x < -7)
    return trace
  }
  const expected = replay(60, false)
  assert.deepEqual(replay(30, true), expected)
  assert.deepEqual(replay(120, true), expected)
})

const yawStep = (a, b) => Math.atan2(a.x * b.z - a.z * b.x, dot(a, b))

test('running hips wait for the plant and stay continuous across the yaw wrap', () => {
  for (const sign of [-1, 1]) for (const end of [-1, 1]) {
    const p = player({ pace: 99, acceleration: 92, strength: 60 })
    p.facing.x = end
    advance(p, { ...sprint, move: { x: end, z: 0 } }, 120)
    let plant = false
    for (let t = 0; t < 140; t++) {
      // Alternating tiny stick errors either side of an exact U-turn.
      const move = { x: -end, z: sign * end * (t % 2 ? -0.001 : 0.001) }
      const before = p.facing
      advance(p, { ...sprint, move }, 1)
      const yaw = yawStep(before, p.facing)
      assert.ok(Math.abs(yaw) <= 10 * dt + 1e-10)
      if (!t) assert.ok(yaw * sign > 0)
      if (p.vel.x === 0) plant = true
      if (!plant) assert.ok(yaw * sign >= -1e-10)
      assert.ok(dot(p.facing, p.vel) > -1.5, 'running backwards during the pivot')
    }
    assert.ok(plant && p.vel.x * end < -8 && p.facing.x * end < -0.99)
  }
})

test('cut response comes from velocity, scales with entry speed and mirrors at either end', () => {
  for (const end of [-1, 1]) for (const side of [-1, 1]) {
    for (const [amount, boost, limits] of [
      [0.24, false, [9, 15, 11, 11]],
      [1, false, [28, 54, 38, 38]],
      [1, true, [43, 80, 61, 61]]
    ]) {
      const approach = player({ pace: 94, acceleration: 96, strength: 53 })
      approach.facing.x = end
      const run = { ...sprint, sprint: boost, move: { x: end * amount, z: 0 } }
      advance(approach, run, 100)
      for (const [i, degrees] of [45, 90, 135, 180].entries()) {
        const angle = side * degrees * Math.PI / 180
        const move = { x: end * amount * Math.cos(angle), z: end * amount * Math.sin(angle) }
        const p = structuredClone(approach)
        let stopped = false
        let tick = 0
        do {
          const old = p.facing
          advance(p, { ...run, move }, 1)
          tick++
          assert.ok(Math.abs(yawStep(old, p.facing)) <= 10 * dt + 1e-10)
          assert.ok(dot(p.facing, p.vel) > -1.5)
          if (tick === 1) {
            assert.ok(end * (approach.vel.x - p.vel.x) > 0.05)
            if (degrees <= 90) assert.ok(end * side * p.vel.z > 0.1)
          }
          if (!norm(p.vel)) stopped = true
          assert.ok(tick <= limits[i], 'late exit at ' + degrees + '°')
        } while (!norm(p.vel) || Math.abs(yawStep(p.vel, move)) > Math.PI / 36)
        assert.equal(stopped, degrees >= 135)
        const carry = end * (p.pos.x - approach.pos.x)
        if (boost && degrees === 90) {
          assert.ok(carry > 5 && carry < 6.2)
          assert.ok(side * end * p.pos.z > 5)
        }
        if (degrees === 180) assert.ok(carry < (boost ? 4.5 : amount === 1 ? 1.79 : 0.12))
      }
    }
  }
})

test('short repeated feints register on the next step and release without a pending turn', () => {
  const p = advance(player(), { ...sprint, sprint: false, move: { x: 0.25, z: 0 } }, 60)
  for (const side of [1, -1, 1, -1]) {
    const feint = { ...sprint, sprint: false, move: { x: 0.2, z: side * 0.2 } }
    const before = p.vel
    const facing = p.facing
    advance(p, feint, 1)
    assert.ok(side * (p.vel.z - before.z) > 0.05)
    assert.ok(side * yawStep(facing, p.facing) > 0)
    advance(p, feint, 4)
  }
  const facing = p.facing
  advance(p, null, 15)
  assert.equal(norm(p.vel), 0)
  assert.deepEqual(p.facing, facing)
  advance(p, sprint, 1)
  assert.ok(p.vel.x > 0 && p.vel.z === 0)
})
