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

function advance(p, c, ticks) {
  for (let i = 0; i < ticks; i++) {
    const before = { ...p.vel }
    movePlayer(p, c, ctx)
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
