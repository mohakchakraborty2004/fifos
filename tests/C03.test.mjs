import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { planTouches, updatePossession } from '../dribble/index.mjs'

const dt = 1 / 60
const v = (x = 0, z = 0) => ({x, z})
const player = (id = 'mid', team = 0) => ({
  id, team, position: team ? 'DF' : 'MF', number: 8, role: 'central',
  attributes: { pace: 80, acceleration: 78, passing: 76, shooting: 70, control: 85,
    strength: 80, tackling: 76, stamina: 86, handling: 10, composure: 80 },
  pos: v(), home: v(), vel: v(), facing: v(team ? -1 : 1), stamina: 1, balance: 1,
  stride: 0, recovery: 0, yellow: 0, red: false
})
const command = (move = v(1), sprint = false) => ({
  tick: 60, seq: 1, matchId: 'C03', move, aim: move, action: 'none',
  edge: 'hold', held: 0, sprint, shield: false, assist: 0
})
function setup() {
  const p = player()
  const s = {
    matchId: 'C03', seed: 1, tick: 60, phase: 'live', period: 1, clock: 1, added: 0,
    score: [0, 0], attack: [1, -1], clubs: ['CBA', 'VGR'], players: [p],
    settings: {halfSeconds:360, knockout:false, weather:'dry', stadium:'Harbour'},
    ball: {pos:{x:0.5, y:0.11, z:0}, vel:{x:0, y:0, z:0}, spin:{x:0, y:0, z:0}, heldBy:null},
    lastTouch:null, possession:null, selected:['mid','back'], nextSelected:['mid','back'],
    restart:null, advantage:null, offside:null, events:[], stats:[{},{}]
  }
  const ctx = {
    dt, commands: {mid: command()}, contacts: [], touches: [], evidence: [], path: [],
    rng: () => { throw Error('reception should be deterministic') },
    prevBall: {...s.ball.pos}, clubs: [],
    emit: (type, data) => {
      const event = {id:'C03-' + s.events.length, tick:s.tick, type, ...data}
      s.events.push(event)
      return event
    }
  }
  return {s, p, ctx}
}

// Isolated branch fixture: verify sphere overlap, apply the advertised N s
// impulse, and coast on level ground. Use the actual modules when present.
function coast(s, ctx) {
  const {pos, vel} = s.ball
  function advance(t) {
    pos.x += t * dt * vel.x
    pos.z += t * dt * vel.z
  }
  const hit = ctx.contacts[0]
  if (!hit) return advance(1)
  advance(hit.t)
  if (Math.hypot(pos.x-hit.pos.x, pos.y-hit.pos.y, pos.z-hit.pos.z) <= 0.11 + hit.radius) {
    vel.x += hit.impulse.x / 0.43
    vel.z += hit.impulse.z / 0.43
    const {playerId, team, kind, t} = hit
    s.lastTouch = {playerId, team, kind, tick:s.tick, t, pos:{...pos}, deliberate:true, save:false}
    ctx.touches.push(s.lastTouch)
  }
  advance(1-hit.t)
}
const hasBall = existsSync(new URL('../ball/index.mjs', import.meta.url))
const hasMovement = existsSync(new URL('../movement/index.mjs', import.meta.url))
const stepBall = hasBall ? (await import('../ball/index.mjs')).stepBall : coast
const movePlayer = hasMovement ? (await import('../movement/index.mjs')).movePlayer : () => {}

// Reset a 16 m/s ground pass with a marker on the receiver's far shoulder.
// Both players use the same planners each tick. Nobody is assigned the ball.
function opening(sprint, closed) {
  const {s, p, ctx} = setup()
  const back = player('back', 1)
  back.pos = v(1.05, 0.82)
  s.players.push(back)
  p.facing = closed ? v(1) : v(-0.6, 0.8)
  s.ball.pos.x = -1.05
  s.ball.pos.z = 0.22 // into the stride, clear of the standing leg
  s.ball.vel.x = 16
  s.ball.spin.z = -16 / 0.11
  ctx.commands.mid = command(v(0, 1), sprint)
  ctx.commands.back = command(v())
  const trace = []
  for (let i = 0; i < 17; i++, s.tick++) {
    ctx.prevBall = {...s.ball.pos}
    ctx.contacts = []
    ctx.path = []
    ctx.touches = []
    for (const runner of s.players) {
      const c = ctx.commands[runner.id]
      c.tick = s.tick
      c.seq = i+1
      movePlayer(runner, c, ctx)
    }
    planTouches(s, ctx)
    stepBall(s, ctx)
    updatePossession(s, ctx)
    trace.push({ tick: s.tick, touches: ctx.touches.map(t => t.playerId), facing: {...p.facing},
      runnerSpeed: Math.hypot(p.vel.x, p.vel.z),
      vel: {...s.ball.vel}, pos: {...s.ball.pos}, possession: s.possession })
  }
  return trace
}

test('opening drill resets and yields either a controlled turn or a live interception', t => {
  t.diagnostic(`ball=${hasBall ? 'B02' : 'fixture'}, movement=${hasMovement ? 'B03' : 'fixture'}`)
  const close = opening(false, false)
  const rushed = opening(true, true)
  assert.deepEqual(opening(false, false), close)
  assert.deepEqual(opening(true, true), rushed)
  const first = trace => trace.find(frame => frame.touches.includes('mid'))
  if (hasMovement) {
    assert.ok(first(close).runnerSpeed > 0)
    assert.ok(first(close).facing.z > 0.8)
    assert.ok(first(rushed).facing.x > 0.7)
  }
  assert.ok(first(close).vel.z > Math.abs(first(close).vel.x))
  assert.equal(first(close).possession, 0)
  assert.equal(close.at(-1).possession, 0)
  assert.ok(close.every(frame => !frame.touches.includes('back')))
  assert.ok(first(rushed).vel.x > first(opening(true, false)).vel.x)
  assert.ok(first(rushed).vel.z > first(opening(false, true)).vel.z)
  assert.equal(first(rushed).possession, null)
  const interception = rushed.find(frame => frame.touches.includes('back'))
  assert.ok(interception && interception.tick > first(rushed).tick)
  assert.equal(interception.possession, 1)
  // Both boots remain in range. An opponent's interception cannot reset
  // the sprinter's stride and allow another push one tick later.
  assert.deepEqual(rushed.flatMap(frame => frame.touches), ['mid', 'back'])
  assert.equal(rushed.at(-1).possession, 1)
  t.diagnostic(`first touch vx,vz (m/s) close=${first(close).vel.x.toFixed(2)},${first(close).vel.z.toFixed(2)} sprint=${first(rushed).vel.x.toFixed(2)},${first(rushed).vel.z.toFixed(2)} defender tick=${interception.tick}`)
})

test('proposals are bounded, swept, cancellable and leave state to physics', () => {
  const {s, ctx} = setup()
  s.ball.pos.x = 1.05
  s.ball.vel.x = -33
  const before = structuredClone(s)
  planTouches(s, ctx)
  planTouches(s, ctx)
  assert.deepEqual(s, before)
  assert.deepEqual(ctx.touches, [])
  assert.equal(ctx.contacts.length, 1)
  const [hit] = ctx.contacts
  assert.ok(hit.t > 0 && hit.t < 1)
  assert.ok(Math.hypot(...Object.values(hit.impulse)) <= 8.6 + 1e-10)
  assert.ok(hit.pos.x < 0.6)
  s.ball.pos.z += 1 // another collision diverts the ball
  stepBall(s, ctx)
  updatePossession(s, ctx)
  assert.equal(s.lastTouch, null)
  assert.equal(s.possession, null)
})

test('extension, approach speed and hip direction limit boot range', () => {
  function count(stride, facing, speed = 0) {
    const {s, p, ctx} = setup()
    p.stride = stride
    p.facing = v(facing)
    p.vel.x = speed
    s.ball.pos.x = 0.72
    planTouches(s, ctx)
    return ctx.contacts.length
  }
  assert.equal(count(0, 1), 1)
  assert.equal(count(0.25, 1), 0)
  assert.equal(count(0.25, 1, 8), 1)
  assert.equal(count(0, -1), 0)
})

test('no reach, no intent at rest, recovery and existing actions prevent touches', () => {
  for (const arrange of [
    ({s}) => { s.ball.pos.x = 1 },
    ({s}) => { s.ball.pos.y = 0.6 },
    ({s}) => { s.ball.vel.x = 12 },
    ({s}) => { s.phase = 'restart' },
    ({p}) => { p.red = true },
    ({p}) => { p.recovery = dt },
    ({ctx}) => { ctx.commands = {} },
    ({ctx}) => { ctx.commands.mid.action = 'slide' },
    ({ctx}) => { Object.assign(ctx.commands.mid, {action:'through', edge:'release'}) },
    ({ctx}) => { ctx.contacts.push({playerId:'mid', kind:'pass'}) },
    ({ctx}) => { ctx.contacts.push({playerId:'keeper', kind:'throw'}) },
    ({s}) => { s.lastTouch = {tick:s.tick - 1, playerId:'mid', kind:'dribble'} }
  ]) {
    const f = setup()
    arrange(f)
    const previous = structuredClone(f.ctx.contacts)
    planTouches(f.s, f.ctx)
    assert.deepEqual(f.ctx.contacts, previous, String(arrange))
  }
})

test('shield and sprint change the next push from the same running stride', () => {
  function push(sprint, shield) {
    const {s, p, ctx} = setup()
    p.stride = 0.45
    p.vel.x = s.ball.vel.x = 5
    p.pos.x = p.vel.x * dt
    Object.assign(ctx.commands.mid, {sprint, shield})
    planTouches(s, ctx)
    const [hit] = ctx.contacts
    assert.equal(hit.vel.x, p.vel.x)
    assert.ok(hit.spin.z < 0)
    return hit.impulse.x
  }
  const close = push(false, false)
  assert.ok(push(true, true) < close)
  assert.ok(push(true, false) > 2 * close)
})

test('a concurrent challenge survives and equal reach uses stable player IDs', () => {
  const {s, ctx} = setup()
  s.players.push(player('alpha'))
  ctx.commands.alpha = command()
  const challenge = {kind:'tackle', playerId:'other'}
  ctx.contacts.push(challenge)
  planTouches(s, ctx)
  const expected = structuredClone(ctx.contacts)
  s.players.reverse()
  ctx.contacts = [challenge]
  planTouches(s, ctx)
  assert.deepEqual(ctx.contacts, expected)
  assert.equal(ctx.contacts[0], challenge)
  assert.equal(ctx.contacts[1].playerId, 'alpha')
})

test('only handling or a reachable confirmed touch gives possession in play', () => {
  const {s, ctx} = setup()
  s.ball.heldBy = 'mid'
  planTouches(s, ctx)
  assert.deepEqual(ctx.contacts, [])
  updatePossession(s, ctx)
  assert.equal(s.possession, 0)
  s.ball.heldBy = null
  updatePossession(s, ctx)
  assert.equal(s.possession, null)
  s.lastTouch = {playerId:'mid', team:0, tick:s.tick, kind:'parry', save:true}
  updatePossession(s, ctx)
  assert.equal(s.possession, null)
  s.lastTouch = {playerId:'mid', team:0, tick:s.tick, kind:'dribble'}
  updatePossession(s, ctx)
  assert.equal(s.possession, 0)
  s.ball.pos.x = 1.6
  updatePossession(s, ctx)
  assert.equal(s.possession, null)
  s.phase = 'restart'
  s.possession = 1
  updatePossession(s, ctx)
  assert.equal(s.possession, 1)
})

test('only an active keeper dive rules out an otherwise playable dribble',()=>{
  for (const mode of ['dive','recover','set']) {
    const {p,s,ctx} = setup()
    p.position = 'GK'
    p.keeper = {mode,side:1}
    planTouches(s,ctx)
    assert.deepEqual(ctx.contacts.map(c=>c.kind),mode==='dive'?[]:['dribble'])
    ctx.contacts = [{playerId:p.id,kind:'block'}]
    planTouches(s,ctx)
    assert.deepEqual(ctx.contacts,[{playerId:p.id,kind:'block'}])
  }
})

test('rain dip leaves a diving keeper to collision and save planners',{
  skip:!existsSync(new URL('../sim-qa/match.mjs',import.meta.url)) && 'requires the integrated simulation'
},async()=>{
  const {matchFactory} = await import('../sim-qa/match.mjs')
  const {launch,place,xyz} = await import('../sim-qa/support.mjs')
  const {s,tick,teams} = (await matchFactory(20260064))({weather:'rain'})
  const p = place(teams[1].find(q=>q.position==='GK'),51,0)
  s.selected[1] = p.id
  launch(s,xyz(35,1.3,1.45),xyz(26,-4.5,0),xyz(0,0,19))
  while (s.tick<42) {
    tick()
    if (p.keeper.mode==='dive') {
      assert.ok(!s.events.some(e=>e.tick===s.tick && e.playerId===p.id && e.kind==='dribble'))
    }
  }
  assert.equal(p.keeper.mode,'dive')
  assert.equal(p.recovery,0)
  assert.ok(p.keeper.dive>0)
})
