import test from 'node:test'
import { existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import { liveStrikePower, planStrikes } from '../strike/index.mjs'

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

test('chip speed keeps linear release control across the keeper reach boundary', () => {
  function speed(ticks) {
    const f = fixture('chip', { held: ticks * dt })
    f.p.attributes.shooting = 83
    return norm(strike(f).v)
  }
  const tap = speed(0), full = speed(42)
  for (const ticks of [1, 21, 25, 26, 41]) {
    assert.ok(Math.abs(speed(ticks) - (tap + (full - tap) * ticks / 42)) < 1e-10)
  }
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

test('live power stays empty for non-strikes, unknown actions and negative holds', () => {
  for (const action of ['none', 'run', 'tackle', 'cancel', 'throw', 'unknown', 'toString']) {
    assert.equal(liveStrikePower(action, 0.7), 0)
  }
  assert.equal(liveStrikePower('shot', -0.1), 0)
})

test('actions retain their kind, charge saturates, and launch speeds stay in range', () => {
  for (const action of ['pass', 'driven', 'through', 'loft', 'cross', 'cutback',
    'oneTwo', 'shot', 'placed', 'power', 'chip', 'volley', 'header']) {
    function speed(held) {
      const f = fixture(action, { held })
      if (action === 'volley') f.ball.pos.y = 0.9
      if (action === 'header') f.ball.pos.y = 1.9
      const { k, v } = strike(f)
      if (action === 'header') assert.ok(!Object.hasOwn(k, 'foot'))
      else assert.equal(k.foot, 'R')
      return norm(v)
    }
    const half = liveStrikePower(action, 0.35)
    assert.equal(half, action === 'chip' ? 0.5 : 0.4825)
    assert.equal(liveStrikePower(action, 0), 0)
    assert.equal(liveStrikePower(action, 0.70), 1)
    assert.equal(liveStrikePower(action, 2), 1)
    const power = (speed(0.35) - speed(0)) / (speed(0.70) - speed(0))
    assert.ok(Math.abs(power - half) < 1e-10, action)
    assert.ok(speed(0) < speed(0.7))
    assert.equal(speed(0.7), speed(2))
    if (action === 'pass') assert.ok(Math.abs(speed(0) - 8) < 1e-10 && Math.abs(speed(0.7) - 18) < 1e-10)
    if (action === 'power') assert.ok(speed(0) >= 20 && speed(0.7) <= 33.001)
  }
})

test('full ground pass has room for grass losses against the provisional 54-tick reference', () => {
  const f = fixture('pass', { held: 0.7 })
  f.p.attributes.passing = 69
  const { v, k } = strike(f)
  assert.ok(Math.abs(k.spin.z * 0.11 + v.x) < 1e-10)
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

test('C12 owns restarts, including the taker, without interference from C04', () => {
  for (const phase of ['kickoff', 'restart', 'shootout', 'extra']) {
    const f = fixture('pass')
    f.s.phase = phase
    f.s.restart = { kind: 'kickoff', team: 0, pos: { x: 0, z: 0 }, takerId: 'k' }
    planStrikes(f.s, f.ctx)
    assert.deepEqual(f.ctx.contacts, [])
    const existing = { kind: 'pass', playerId: 'k', impulse: { x: 6, y: 1, z: 0 } }
    f.ctx.contacts.push(structuredClone(existing))
    planStrikes(f.s, f.ctx)
    assert.deepEqual(f.ctx.contacts, [existing])
  }
})

test('frozen stride at rest allows either foot, running stride affects timing', () => {
  function kick(foot, speed, stride) {
    const f = fixture('shot')
    f.ctx.clubs[0].players[0].foot = foot
    f.p.vel.x = speed
    f.p.stride = stride
    return strike(f)
  }
  assert.deepEqual(kick('R', 0, 0).v, kick('L', 0, 0).v)
  for (const [foot, ready] of [['R', 0], ['L', 0.5]]) {
    const planted = kick(foot, 4, ready)
    const late = kick(foot, 4, 0.5 - ready)
    assert.ok(late.k.t > planted.k.t && late.v.x < planted.v.x)
  }
})

test('weak foot, balance, pressure and incoming momentum affect the impulse', () => {
  const clean = strike(fixture('shot'))
  for (const patch of [
    f => { f.ball.pos.z = -0.32 },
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

test('anatomical foot and strike direction rotate together for moving receives', () => {
  for (const sign of [-1, 1]) {
    for (const z of [-0.13, 0.13]) {
      const f = fixture('placed', { aim: { x: sign, z: 0 } })
      f.p.facing.x = sign
      f.p.vel.x = 2 * sign
      f.s.attack = [sign, -sign]
      f.ball.pos.x *= sign
      f.ball.pos.z = z * sign
      f.ball.vel.x = -8 * sign
      const { k, v } = strike(f)
      assert.equal(k.foot, z < 0 ? 'L' : 'R')
      assert.ok(v.x * sign > 0 && k.spin.y * z > 0)
      assert.ok(!('strike' in k || 'charge' in k || 'contactPoint' in k))
    }
  }
  const unknown = fixture('pass')
  unknown.ctx.clubs = []
  assert.ok(!('foot' in strike(unknown).k))
})

test('normal impulse follows closing speed, with no pull on a faster departing ball', () => {
  for (const incoming of [-10, 0, 4]) {
    const f = fixture('pass')
    f.ball.vel.x = incoming
    const { k } = strike(f)
    const reducedMass = 0.43 * 3.44 / (0.43 + 3.44)
    const impulse = reducedMass * 1.62 * (k.vel.x - incoming)
    assert.ok(Math.abs(k.impulse.x - impulse) < 1e-10)
  }
  const f = fixture('pass', { held: dt })
  f.ball.vel.x = 14
  planStrikes(f.s, f.ctx)
  assert.deepEqual(f.ctx.contacts, [])
})

test('charge, approach, rushed setup and contact offset transfer to the launch', () => {
  for (const kind of ['pass', 'shot', 'loft', 'power']) {
    function run({ held = 0.7, vx = 0, z = 0, weakFoot = 2 } = {}) {
      const f = fixture(kind, { held })
      f.p.vel.x = vx
      f.ball.pos.z = z
      f.ctx.clubs[0].players[0].weakFoot = weakFoot
      return strike(f)
    }
    const clean = run(), tap = run({ held: dt }), wide = run({ z: 0.7 })
    assert.ok(norm(tap.k.vel) < norm(clean.k.vel) && norm(tap.v) < norm(clean.v))
    assert.ok(norm(run({ vx: 7 }).v) > norm(clean.v))
    assert.ok(norm(run({ vx: -7 }).v) < norm(clean.v))
    assert.ok(norm(run({ held: dt, vx: -7 }).v) < norm(tap.v))
    assert.ok(norm(wide.v) < norm(clean.v) && wide.k.spin.y > clean.k.spin.y)
    assert.ok(norm(run({ z: -0.25 }).v) < norm(run({ z: -0.25, weakFoot: 5 }).v))
  }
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

// C04 can be checked out alone. Run the end-to-end regression whenever the
// actual upstream modules are available, without replacing them with mocks.
const integrated = ['ball', 'pitch', 'movement', 'input'].every(name =>
  existsSync(new URL('../' + name + '/index.mjs', import.meta.url)))

test('B04 releases through B03, C04 and B02 produce independent flight on B01 turf', {
  skip: !integrated && 'requires B01–B04 in the integration tree'
}, async () => {
  const { createInput } = await import('../input/index.mjs')
  const { movePlayer } = await import('../movement/index.mjs')
  const { stepBall } = await import('../ball/index.mjs')
  const { pitch } = await import('../pitch/index.mjs')
  const { clubs } = await import('../roster/index.mjs')

  function flight(kind, keys, reverse) {
    const target = new EventTarget()
    const input = createInput({ target })
    const key = (code, down) => target.dispatchEvent(
      Object.assign(new Event(down ? 'keydown' : 'keyup'), { code }))
    const forward = kind === 'cross' ? { x: 0, z: -1 } : { x: 1, z: 0 }
    const start = { x: kind === 'placed' ? 37 : 0, y: pitch.ballRadius, z: kind === 'cross' ? 22 : 0 }
    const players = [9, 8].map(i => {
      const row = clubs[0].players.find(q => q.id === clubs[0].xi[i])
      const pos = i === 9 ? { x: start.x - 0.55 * forward.x, z: start.z - 0.55 * forward.z }
        : { x: kind === 'through' ? 10 : kind === 'cross' ? 0 : 14.42, z: 0 }
      return { ...row, pos, team: 0, facing: forward, vel: { x: 0, z: 0 },
        balance: 1, stamina: 1, stride: 0, recovery: 0, red: false }
    })
    const [p, receiver] = players
    const s = {
      matchId: 'carry', tick: 0, phase: 'live', attack: [1, -1], possession: 0,
      clubs: clubs.slice(0, 2).map(c => c.id), players, settings: { weather: 'dry' },
      ball: { pos: { ...start }, vel: zero(), spin: zero(), heldBy: null }, lastTouch: null
    }
    const runner = new EventTarget()
    const running = createInput({ target: runner })
    if (kind === 'through') runner.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyW' }))
    const heldTicks = kind === 'pass' ? 42 : 21
    const events = [], touches = [], path = []
    let gap = Infinity, carry, apex = 0
    for (const code of ['ArrowUp', ...keys]) key(code, true)
    for (let i = -heldTicks; i < 125; i++) {
      if (i === 0) for (const code of keys) key(code, false)
      if (i === 1 && reverse) {
        key('ArrowUp', false)
        key('ArrowDown', true)
        key('KeyS', true)
      }
      const frame = { tick: ++s.tick, matchId: s.matchId, forward, attacking: true, dt }
      const c = input.sample(frame)
      if (i === 0) assert.deepEqual([c.action, c.edge], [kind, 'release'])
      const ctx = {
        dt, clubs, commands: { [p.id]: c, [receiver.id]: running.sample(frame) },
        contacts: [], touches: [], prevBall: { ...s.ball.pos }, path: [],
        emit: (type, data) => events.push({ type, ...data })
      }
      for (const player of players) movePlayer(player, ctx.commands[player.id], ctx)
      planStrikes(s, ctx)
      assert.equal(ctx.contacts.length, i === 0 ? 1 : 0)
      stepBall(s, ctx)
      touches.push(...ctx.touches)
      if (i < 0) continue
      path.push(...ctx.path)
      const { x, y, z } = s.ball.pos
      gap = Math.min(gap, Math.hypot(x - receiver.pos.x, z - receiver.pos.z))
      apex = Math.max(apex, y)
      if (i === 53) carry = Math.hypot(x - start.x, z - start.z)
    }
    input.dispose()
    running.dispose()
    assert.deepEqual(touches.map(t => t.kind), [kind])
    assert.equal(events.filter(e => e.type === 'kick').length, 1)
    if (kind === 'pass') assert.ok(Math.abs(carry - 14.42) <= 0.4, '54 ticks including release')
    if (kind === 'through') assert.ok(gap < 0.5 && carry > 10)
    if (kind === 'chip') assert.ok(apex > 3 && apex < 5)
    if (kind === 'cross') assert.ok(apex > 2 && gap < 1)
    if (kind === 'placed') {
      const edge = path.find(q => q.pos.x === pitch.halfLength + pitch.ballRadius)
      assert.ok(edge && edge.pos.z < -0.7 && edge.pos.z > -pitch.goalWidth / 2)
    }
    return path
  }

  for (const [kind, keys] of Object.entries({
    pass: ['KeyJ'], through: ['KeyI'], chip: ['KeyE', 'KeyK'], cross: ['KeyL'], placed: ['KeyR', 'KeyK']
  })) {
    assert.deepEqual(flight(kind, keys, false), flight(kind, keys, true))
  }
})
