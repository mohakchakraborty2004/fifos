import test from 'node:test'
import assert from 'node:assert/strict'
import { planStrikes } from '../strike/index.mjs'

const dt = 1 / 60
const zero = () => ({ x: 0, y: 0, z: 0 })
const norm = v => Math.hypot(v.x, v.y, v.z)

function player(id, team, x, z) {
  return {
    id, team, pos: { x, z }, home: { x, z }, vel: { x: 0, z: 0 },
    facing: { x: team ? -1 : 1, z: 0 }, position: 'FW', role: 'ST', number: 9,
    attributes: { passing: 99, shooting: 99 }, stamina: 1, balance: 1,
    stride: 0, recovery: 0, yellow: 0, red: false
  }
}

function fixture(action, options = {}) {
  const p = player('k', 0, 0, 0)
  const c = {
    tick: 100, seq: 25, matchId: 'm', move: { x: 0, z: 0 }, aim: { x: 1, z: 0 },
    edge: 'release', action, held: 0.35, sprint: false, shield: false, assist: 0,
    ...options
  }
  const ball = { pos: { x: 0.55, y: 0.11, z: 0 }, vel: zero(), spin: zero(), heldBy: null }
  const s = {
    matchId: 'm', tick: 100, phase: 'live', attack: [1, -1], clubs: ['CBA', 'VGR'],
    players: [p], ball, lastTouch: null, possession: 0, restart: null, events: []
  }
  const ctx = {
    dt, commands: { k: c }, contacts: [], touches: [], evidence: [], path: [],
    emit: () => assert.fail('speculative event'), prevBall: { ...ball.pos },
    clubs: [{ id: 'CBA', players: [{ id: 'k', foot: 'R', height: 1.8 }] }]
  }
  return { p, c, ball, s, ctx }
}

// Only evaluate the requested momentum change. B02 owns the actual collision.
function strike({ p, c, ball, s, ctx }) {
  const before = structuredClone({ s, c })
  planStrikes(s, ctx)
  assert.deepEqual({ s, c }, before)
  assert.deepEqual(ctx.touches, [])
  assert.equal(ctx.contacts.length, 1)
  const [k] = ctx.contacts
  assert.equal(k.kind, c.action)
  assert.equal(k.playerId, p.id)
  assert.equal(k.team, p.team)
  assert.ok(k.id && k.t >= 0 && k.t <= 1 && k.radius > 0)
  assert.ok(norm(k.impulse) > 0 && norm(k.impulse) <= 16 + 1e-10)
  assert.ok(Number.isFinite(norm(k.spin) + norm(k.vel)))
  const v = zero()
  const separation = zero()
  for (const axis of ['x', 'y', 'z']) {
    v[axis] = ball.vel[axis] + k.impulse[axis] / 0.43
    separation[axis] = ball.pos[axis] + ball.vel[axis] * dt * k.t - k.pos[axis]
  }
  assert.ok(norm(separation) <= 0.11 + k.radius)
  return { v, k }
}

test('through ball leads a runner, with continuous assistance and a manual endpoint', () => {
  function slope(assist) {
    const f = fixture('through', { assist })
    const runner = player('run', 0, 13, 1)
    runner.vel.z = 5
    f.s.players.push(runner)
    const { v } = strike(f)
    return v.z / v.x
  }
  assert.equal(slope(0), 0)
  assert.ok(slope(1) > 1 / (13 - 0.55))
  assert.ok(slope(0.5) > 0 && slope(0.5) < slope(1))
})

test('assistance weighs range, rejects backward targets and avoids an intercepted lane', () => {
  const f = fixture('pass', { assist: 1 })
  f.s.players.push(player('rear', 0, -10, 0), player('near', 0, 12, 0),
    player('wide', 0, 12, 5), player('far', 0, 22, -1))
  assert.equal(strike(f).v.z, 0)
  f.ctx.contacts = []
  f.s.players.push(player('marker', 1, 6, 0))
  assert.ok(strike(f).v.z > 3)
})

test('chip gets under a grounded ball with lift and backspin', () => {
  const { k, v } = strike(fixture('chip'))
  assert.ok(k.pos.y < 0.11 && k.pos.y - k.radius < 0)
  assert.ok(v.y > 7 && v.y / v.x > 0.7 && k.spin.z > 0)
})

test('cross carries across the pitch with loft and inward curl', () => {
  const f = fixture('cross', { aim: { x: 0, z: -1 }, held: 0.6 })
  const { k, v } = strike(f)
  assert.ok(v.z < -17 && v.y > 7)
  assert.ok(k.spin.x > 0 && k.spin.y > 20)
})

test('placed shot requests opposite Magnus deflection from opposite feet', () => {
  for (const foot of ['R', 'L']) {
    const f = fixture('placed')
    f.ctx.clubs[0].players[0].foot = foot
    f.p.stride = foot === 'L' ? 0.5 : 0
    const { k, v } = strike(f)
    assert.ok(v.x >= 20 && v.z === 0)
    const lateral = k.spin.x * v.y - k.spin.y * v.x
    assert.ok(foot === 'R' ? lateral < -900 : lateral > 900)
    assert.ok(k.pos.z * lateral < 0)
  }
})

test('all four releases are single requests with no steering on later ticks', () => {
  for (const action of ['through', 'chip', 'cross', 'placed']) {
    const f = fixture(action, { assist: 1 })
    const runner = player('run', 0, 11, 3)
    f.s.players.push(runner)
    const { k, v } = strike(f)
    const snapshot = structuredClone(k)
    planStrikes(f.s, f.ctx)
    assert.equal(f.ctx.contacts.length, 1)
    f.ball.vel = v
    f.ball.spin = { ...k.spin }
    const after = structuredClone(f.ball)
    for (let i = 1; i <= 60; i++) {
      f.s.tick++
      f.ctx.contacts = []
      runner.pos.z -= 0.15
      f.c.aim.z = -1
      // First tick replays a stale release, then fresh aim-only input.
      if (i > 1) Object.assign(f.c, { action: 'none', tick: f.s.tick, edge: 'hold' })
      planStrikes(f.s, f.ctx)
      assert.deepEqual(f.ctx.contacts, [])
      assert.deepEqual(f.ball, after)
      assert.deepEqual(k, snapshot)
    }
  }
})

test('actions retain their kind, charge saturates, and launch speeds stay in range', () => {
  for (const action of ['pass', 'driven', 'through', 'loft', 'cross', 'cutback',
    'oneTwo', 'shot', 'placed', 'power', 'chip', 'volley', 'header']) {
    function speed(held) {
      const f = fixture(action, { held })
      if (action === 'volley') f.ball.pos.y = 0.9
      if (action === 'header') f.ball.pos.y = 1.9
      return norm(strike(f).v)
    }
    assert.ok(speed(0) < speed(0.7))
    assert.equal(speed(0.7), speed(2))
    if (action === 'pass') assert.deepEqual([speed(0), speed(0.7)], [8, 18])
    if (action === 'power') assert.ok(speed(0) >= 20 && speed(0.7) <= 33.001)
  }
})

test('full ground pass has room for grass losses against the provisional 54-tick reference', () => {
  const f = fixture('pass', { held: 0.7 })
  f.p.attributes.passing = 69
  const { v } = strike(f)
  // 14.42 m is a tuning target only. Actual carry depends on B02 friction.
  const meanSpeed = 14.42 / (54 * dt)
  assert.ok(v.x > meanSpeed && v.x <= 18)
})

test('a confirmed strike cannot be replayed across the command tick boundary', () => {
  const f = fixture('shot', { tick: 101 })
  const { k } = strike(f)
  f.s.lastTouch = { playerId: k.playerId, kind: k.kind, tick: 100 }
  f.s.tick = 101
  f.ctx.contacts = []
  planStrikes(f.s, f.ctx)
  assert.deepEqual(f.ctx.contacts, [])
})

test('recovery, reach, height, cancellation, keeper control and dead play prevent requests', () => {
  for (const patch of [
    f => { f.p.recovery = 0.1 }, f => { f.p.red = true },
    f => { f.ball.pos.x = 1.4 }, f => { f.ball.pos.x = -0.8 },
    f => { f.ball.pos.y = 1 }, f => { f.c.action = 'header' },
    f => { f.c.action = 'volley' }, f => { f.c.edge = 'press' },
    f => { f.c.edge = 'hold' }, f => { f.c.action = 'cancel' },
    f => { f.c.action = 'slide' }, f => { f.c.matchId = 'other' },
    f => { f.s.phase = 'stoppage' }, f => { f.ball.heldBy = 'k' },
    f => { f.ctx.contacts.push({ kind: 'throw', playerId: 'keeper' }) }
  ]) {
    const f = fixture('shot')
    patch(f)
    const before = structuredClone(f.ctx.contacts)
    planStrikes(f.s, f.ctx)
    assert.deepEqual(f.ctx.contacts, before, String(patch))
  }
})

test('only the restart taker strikes, preserving other contacts and supporting reversed attack', () => {
  const f = fixture('pass', { aim: { x: 0, z: 0 } })
  f.s.phase = 'restart'
  f.s.restart = { kind: 'kickoff', team: 1, pos: { x: 0, z: 0 }, takerId: 'away' }
  f.s.possession = null
  f.s.players.push(player('away', 1, 1, 0), player('other', 1, 1, 0))
  f.ctx.commands.away = f.ctx.commands.other = f.c
  const existing = { kind: 'block', playerId: 'k' }
  f.ctx.contacts.push(existing)
  planStrikes(f.s, f.ctx)
  assert.equal(f.ctx.contacts.length, 2)
  assert.equal(f.ctx.contacts[0], existing)
  assert.equal(f.ctx.contacts[1].playerId, 'away')
  assert.ok(f.ctx.contacts[1].impulse.x < 0)
})

test('timing, weak foot, balance, pressure and incoming momentum affect the impulse', () => {
  const clean = strike(fixture('shot'))
  for (const patch of [
    f => { f.p.stride = 0.5 }, f => { f.ball.pos.z = -0.32 },
    f => { f.p.balance = 0.4 }, f => { f.s.players.push(player('d', 1, 1, 0)) }
  ]) {
    const f = fixture('shot')
    patch(f)
    assert.ok(strike(f).v.x < clean.v.x)
  }
  const moving = fixture('shot')
  moving.ball.vel.z = 10
  const redirected = strike(moving)
  assert.ok(redirected.k.impulse.z < 0 && redirected.v.z > 0 && redirected.v.z < 1)
  moving.ctx.contacts = []
  moving.ball.vel = { x: -30, y: 0, z: 0 }
  assert.ok(Math.abs(norm(strike(moving).k.impulse) - 16) < 1e-9)
})

// B04 reports a one-frame release, followed by idle samples until another action.
function incomingTap() {
  const f = fixture('placed', { held: dt })
  f.ball.pos.x = 1.6
  f.ball.vel.x = -9
  planStrikes(f.s, f.ctx)
  assert.deepEqual(f.ctx.contacts, [])
  return f
}

function nextFrame(f, x, action = 'none') {
  f.s.tick++
  f.s.ball.pos.x = x
  f.ctx.contacts = []
  f.ctx.commands.k = {
    ...f.c, tick: f.s.tick, seq: f.s.tick, aim: { x: 0, z: 1 },
    action, edge: action === 'none' ? 'hold' : 'press', held: 0
  }
  planStrikes(f.s, f.ctx)
  return f.ctx.contacts
}

test('a receiving tap survives a JSON round trip, retaining release aim and firing once', () => {
  const f = incomingTap()
  f.c.aim.x = -1
  f.s = JSON.parse(JSON.stringify(f.s))
  for (const x of [1.45, 1.3, 1.15]) assert.deepEqual(nextFrame(f, x), [])
  const contacts = nextFrame(f, 1)
  assert.equal(contacts.length, 1)
  assert.equal(contacts[0].kind, 'placed')
  assert.ok(contacts[0].impulse.x > 0 && contacts[0].impulse.z === 0)
  assert.deepEqual(nextFrame(f, 0.85), [])
})

test('cancel, turnover, opponent touch, keeper possession and stoppage discard a receiving tap', () => {
  for (const reason of ['cancel', 'turnover', 'touch', 'keeper', 'stoppage', 'new action']) {
    const f = incomingTap()
    if (reason === 'turnover') f.s.possession = 1
    if (reason === 'touch') f.s.lastTouch = { playerId: 'd', team: 1, tick: f.s.tick }
    if (reason === 'keeper') f.ball.heldBy = 'keeper'
    if (reason === 'stoppage') f.s.phase = 'stoppage'
    const action = reason === 'cancel' ? 'cancel' : reason === 'new action' ? 'pass' : 'none'
    assert.deepEqual(nextFrame(f, 1, action), [], reason)
    Object.assign(f.s, { possession: 0, lastTouch: null, phase: 'live' })
    f.ball.heldBy = null
    assert.deepEqual(nextFrame(f, 0.85), [], reason)
  }
})

test('the receiving window expires after nine ticks and excludes long holds and departing balls', () => {
  for (const ticks of [9, 10]) {
    const f = incomingTap()
    for (let i = 1; i < ticks; i++) assert.deepEqual(nextFrame(f, 1.6 - i * 0.055), [])
    assert.equal(nextFrame(f, 1).length, ticks === 9 ? 1 : 0)
  }
  for (const [held, vx] of [[0.35, -9], [dt, 9]]) {
    const f = fixture('shot', { held })
    f.ball.pos.x = 1.6
    f.ball.vel.x = vx
    planStrikes(f.s, f.ctx)
    assert.deepEqual(f.ctx.contacts, [])
    assert.deepEqual(nextFrame(f, 1), [])
  }
})
