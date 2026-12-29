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

test('only the current stand-in loses a deliberate touch during a dive',()=>{
  for (const team of [0,1]) {
    const {p,s,ctx} = setup()
    Object.assign(p,{team,position:'DF',keeper:{mode:'dive'}})
    const starter = {...player('starter',team),position:'GK',pos:v(10)}
    s.players = [starter,p]
    planTouches(s,ctx)
    assert.deepEqual(ctx.contacts.map(c=>c.playerId),[p.id])

    starter.red = true
    ctx.contacts = []
    planTouches(s,ctx)
    assert.deepEqual(ctx.contacts,[])

    const block = {playerId:p.id,kind:'block'}
    ctx.contacts = [block]
    planTouches(s,ctx)
    assert.deepEqual(ctx.contacts,[block])

    ctx.contacts = []
    p.keeper.mode = 'recover'
    planTouches(s,ctx)
    assert.deepEqual(ctx.contacts.map(c=>c.playerId),[p.id])

    // A replacement keeper takes priority even if the DF retains stale dive data.
    ctx.contacts = []
    p.keeper.mode = 'dive'
    s.players.push({...player('reserve',team),position:'GK',pos:v(10)})
    planTouches(s,ctx)
    assert.deepEqual(ctx.contacts.map(c=>c.playerId),[p.id])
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

// Real B04 pad, C04/C05 contact ordering and B02 sweeps. Integrated tests
// have no fallback solver. The session branch contains only C03.
const integrated = existsSync(new URL('../integration/practice.mjs', import.meta.url))
const live = {skip: !integrated && 'requires the integrated simulation'}
async function laneRunner() {
  const {createInput} = await import('../input/index.mjs')
  const {planStrikes} = await import('../strike/index.mjs')
  const {planDuels} = await import('../duels/index.mjs')
  const {clubs} = await import('../roster/index.mjs')
  const {samples} = await import('../contracts/samples.mjs')
  return function run(angle, {pre=100, team=0, sprint=false, shield=false, control, defender} = {}) {
    const s = samples().live
    const p = s.players.find(q => q.id === 'CBA-orl')
    const sign = team ? -1 : 1
    Object.assign(p,{team, pos:v(), facing:v(sign)})
    if (control) p.attributes = {...p.attributes,control}
    Object.assign(s,{seed:42, tick:0, players:[p], possession:team, selected:team?[null,p.id]:[p.id,null]})
    Object.assign(s.ball,{pos:{x:0.5*sign,y:0.11,z:0}, vel:{x:0,y:0,z:0}, spin:{x:0,y:0,z:0}})
    if (defender) {
      const marker = player('back',1)
      marker.pos = defender
      s.players.push(marker)
    }
    const pad = {buttons:[]}
    const input = createInput({target:Object.assign(new EventTarget(),{navigator:{getGamepads:()=>[pad]}})})
    const hits = []
    let lost = 0, peak = 0
    try {
      for (let age=-pre;age<120;age++) {
        const a = age<0 ? 0 : typeof angle==='function' ? angle(age) : angle
        const rad = a*Math.PI/180
        pad.axes = a===null ? [0,0,sign,0] : [sign*Math.cos(rad),sign*Math.sin(rad),sign,0]
        pad.buttons[7] = {pressed:typeof sprint==='function' ? sprint(age) : sprint}
        pad.buttons[6] = {pressed:shield}
        const c = input.sample({tick:++s.tick,matchId:s.matchId,attacking:true})
        const ctx = {commands:{[p.id]:c,back:command(v())},dt,clubs,contacts:[],touches:[],
          evidence:[],prevBall:{...s.ball.pos},path:[],emit:()=>{},rng:()=>0.5}
        for (const q of s.players) movePlayer(q,ctx.commands[q.id],ctx)
        planStrikes(s,ctx)
        planDuels(s,ctx)
        planTouches(s,ctx)
        stepBall(s,ctx)
        updatePossession(s,ctx)
        if (age<0) continue
        if (s.possession!==team) lost++
        peak = Math.max(peak,Math.hypot(s.ball.pos.x-p.pos.x,s.ball.pos.z-p.pos.z))
        for (const h of ctx.touches) {
          const {x,z} = s.ball.vel
          const gap = Math.hypot(h.pos.x-p.pos.x+p.vel.x*(1-h.t)*dt,h.pos.z-p.pos.z+p.vel.z*(1-h.t)*dt)
          if (h.playerId===p.id && h.kind==='dribble') {
            const boot = ctx.contacts.find(k=>k.kind==='dribble')
            const radius = 0.46 + 0.1*p.balance + 0.09*Math.abs(Math.cos(2*Math.PI*p.stride))
              + 0.07*Math.min(1,Math.hypot(p.vel.x,p.vel.z)/8)
            const axis = k=>h.pos[k]-p.pos[k]+p.vel[k]*(1-h.t)*dt-0.1*p.facing[k]
            assert.ok(Math.hypot(axis('x'),axis('z'),2.5*(h.pos.y-0.11)) <= radius+0.002)
            assert.equal(boot.foot,h.foot)
            assert.ok(['L','R'].includes(h.foot))
            assert.ok(Math.abs(Math.hypot(...['x','y','z'].map(k=>h.pos[k]-h.contactPoint[k]))-0.11)<1e-8)
          }
          hits.push({age,gap,foot:h.foot,kind:h.kind,id:h.playerId,
            heading:Math.atan2(z*sign,x*sign)*180/Math.PI,speed:Math.hypot(x,z)})
        }
      }
    } finally { input.dispose() }
    return {hits,lost,peak}
  }
}

test('pad cuts renew at real boot contacts across starting strides and leave sprint windows',live,async t=>{
  const run = await laneRunner()
  for (const angle of [90,135,180]) {
    const first = []
    let escaped = 0
    for (let pre=65;pre<=125;pre++) {
      const {hits,lost} = run(angle,{pre})
      assert.equal(lost,0)
      assert.ok(hits.length>=3 && hits.every(h=>h.kind==='dribble'))
      assert.ok(hits[0].age<=11)
      assert.ok(hits.some(h=>Math.cos((h.heading-angle)*Math.PI/180)>0.98 && h.speed>2))
      first.push(hits[0])
      const sprint = run(angle,{pre,sprint:true})
      if (!sprint.hits.length && sprint.lost>0) escaped++
    }
    const range = key => [Math.min(...first.map(h=>h[key])),Math.max(...first.map(h=>h[key]))]
    assert.ok(escaped>0 && escaped<61)
    t.diagnostic(JSON.stringify({angle,firstTick:range('age'),gap:range('gap'),sprintMisses:escaped}))
  }
})

test('repeated cuts, loaded shield, stop and pivot, mirrored feet and live opposition',live,async()=>{
  const run = await laneRunner()
  const route = age=>age<55 ? 90 : 0
  const home = run(route)
  const away = run(route,{team:1})
  assert.deepEqual(home,away)
  assert.equal(home.lost,0)
  assert.ok(home.hits.some(h=>h.age<55 && h.heading>75))
  assert.ok(home.hits.some(h=>h.age>80 && Math.abs(h.heading)<12))
  assert.deepEqual(new Set(home.hits.map(h=>h.foot)),new Set(['L','R']))
  const shield = run(-90,{shield:true})
  assert.equal(shield.lost,0)
  assert.ok(shield.peak<home.peak)
  const pivot = run(age=>age<60 ? null : 180)
  assert.equal(pivot.lost,0)
  assert.ok(pivot.hits.some(h=>h.age>=60 && Math.abs(h.heading)>155 && h.speed>2))
  assert.notEqual(run(90,{control:50}).hits[0].heading,run(90,{control:95}).hits[0].heading)
  const duel = run(90,{defender:v(9.4,0.3)})
  assert.ok(duel.hits.some(h=>h.id==='back'))
  assert.ok(duel.lost>0)
})

test('rolling, descending and over-height passes meet the same reachable boot',live,async t=>{
  function receive(height,vertical,marked,control=85) {
    const {p,s,ctx} = setup()
    p.facing = v(-0.6,0.8)
    p.attributes.control = control
    ctx.commands.mid = command(v(0,1))
    if (marked) {
      const marker = player('back',1)
      marker.pos = v(1.05,0.82)
      s.players.push(marker)
      ctx.commands.back = command(v())
    }
    Object.assign(s.ball,{pos:{x:-0.48,y:height,z:0.22},vel:{x:12,y:vertical,z:0}})
    for (const q of s.players) movePlayer(q,ctx.commands[q.id],ctx)
    planTouches(s,ctx)
    stepBall(s,ctx)
    updatePossession(s,ctx)
    if (!ctx.touches.length) return null
    assert.equal(s.lastTouch.playerId,p.id)
    const {x,y,z} = s.ball.vel
    return {angle:Math.atan2(z,x)*180/Math.PI,x,y,possession:s.possession}
  }
  const roll = receive(0.11,0,false)
  const bounce = receive(0.24,-1.5,false)
  const pressed = receive(0.24,-1.5,true)
  const novice = receive(0.24,-1.5,true,40)
  t.diagnostic(JSON.stringify({roll,bounce,pressed,novice}))
  assert.equal(roll.possession,0)
  assert.ok(roll.angle>bounce.angle && bounce.angle>pressed.angle && pressed.angle>novice.angle)
  assert.ok(Math.abs(pressed.y)<1.5)
  assert.equal(receive(0.55,-1.5,false),null)
})

test('11v11 outside carry coasts straight or brakes after the input, with both seats seeing the same contact',live,async()=>{
  const {createPractice} = await import('../integration/practice.mjs')
  const {createSync,encodeSnapshot} = await import('../sync/index.mjs')
  const wire = obj=>JSON.parse(JSON.stringify(obj))
  const packet = (s,base=null)=>wire(encodeSnapshot(s,base,-1,1000+s.tick*1000*dt))
  const seen = new Set()
  function verify(s,before) {
    const h = s.lastTouch
    const event = s.events.find(e=>e.tick===h.tick && e.playerId===h.playerId && e.kind===h.kind)
    assert.equal(event.foot,h.foot)
    assert.deepEqual(event.contactPoint,h.contactPoint)
    assert.ok(h.contactPoint && ['L','R'].includes(h.foot))
    for (const seat of [0,1]) {
      const client = createSync({seat,send:assert.fail})
      try {
        assert.ok(client.receive(packet(before)))
        assert.ok(client.receive(packet(s,before)))
        const out = client.sample()
        assert.deepEqual(out.lastTouch,wire(h))
        assert.deepEqual(out.events,wire(s.events))
      } finally { client.dispose() }
    }
    seen.add(h.foot)
  }
  const straight = []
  let straightNext
  for (const angle of [0,90,-90,180]) {
    for (const cut of angle ? [198,199,200] : [199]) {
      const game = createPractice({seed:42})
      const s = game.getState()
      const contacts = []
      for (let tick=1;tick<=254;tick++) {
        const a = (tick<cut ? 0 : tick===cut && angle===180 ? 135 : angle)*Math.PI/180
        const move = tick>=19 && tick<=45 ? v(0.25,0.4) :
          tick<112 ? v() : v(Math.cos(a),Math.sin(a))
        const c = {...command(move),matchId:s.matchId,tick,seq:tick,aim:v(0.5,Math.sqrt(0.75)),assist:0.5}
        if (tick>=3 && tick<=45) Object.assign(c,{action:'through',
          edge:tick===3?'press':tick===45?'release':'hold',held:Math.min(tick-2,42)*dt})
        const before = !angle && seen.size<2 ? structuredClone(s) : null
        game.step(c)
        const h = s.lastTouch
        if (!angle) straight[tick] = structuredClone(s.ball)
        else if (tick<cut) assert.deepEqual(s.ball,straight[tick])
        if (h?.tick!==tick || h.kind!=='dribble') continue
        if (before && !seen.has(h.foot)) verify(s,before)
        if (tick>=cut && h.playerId==='CBA-orl') contacts.push(tick)
      }
      assert.ok(contacts.length>=2)
      if (angle) assert.ok(contacts[0]<straightNext)
      else straightNext = contacts[0]
    }
  }
  assert.deepEqual(seen,new Set(['L','R']))
})

test('sprint push leaves time to challenge and rewards slowing down before the cut',live,async()=>{
  const run = await laneRunner()
  const held = run(45,{sprint:true})
  const late = run(45,{sprint:age=>age<0})
  assert.ok(!held.hits.length && !late.hits.length)
  for (const ticks of [6,12]) {
    const brake = run(45,{sprint:age=>age < -ticks})
    assert.equal(brake.lost,0)
    assert.ok(brake.hits.some(h=>Math.abs(h.heading-45)<5))
  }
  const straight = run(0,{sprint:true})
  assert.equal(straight.lost,0)
  assert.ok(straight.hits.every(h=>h.speed>9))
  const duel = run(45,{sprint:true,defender:v(11.9,0.25)})
  assert.equal(duel.hits[0].id,'back')
  assert.ok(duel.lost>0)
})

test('only a new plant of the opposite foot can redirect a committed sprint push',()=>{
  function step({foot='R',age=14,action='none',sprint=true,move=v(Math.SQRT1_2,Math.SQRT1_2),roll=9}={}) {
    const {p,s,ctx} = setup()
    p.vel.x = 9
    p.pos.x = p.vel.x*dt
    s.ball.vel.x = roll
    s.lastTouch = {tick:s.tick-age,playerId:p.id,kind:'dribble',foot}
    p.nextDribbleTick = s.lastTouch.tick+20
    ctx.commands.mid = {...command(move,sprint),action}
    planTouches(s,ctx)
    planTouches(s,ctx)
    return ctx.contacts.map(c=>c.foot)
  }
  assert.deepEqual(step(),['L'])
  assert.deepEqual(step({foot:'L'}),[])
  assert.deepEqual(step({age:11}),[])
  assert.deepEqual(step({move:v(1,0.02)}),[])
  assert.deepEqual(step({action:'shot'}),[])
  assert.deepEqual(step({roll:11}),[])
})

test('fast carry tolerates stick jitter and a brief release before re-acceleration',live,async()=>{
  const run = await laneRunner()
  const jitter = run(age=>age%2 ? -2 : 2,{sprint:true})
  const straight = run(0,{sprint:true})
  assert.deepEqual(jitter.hits.map(h=>h.age),straight.hits.map(h=>h.age))
  assert.equal(jitter.lost,0)
  const resume = run(45,{sprint:age=>age < -6 || age>=6})
  assert.equal(resume.lost,0)
  assert.ok(resume.hits.some(h=>h.speed>9 && Math.abs(h.heading-45)<5))
  for (const sign of [-1,1]) {
    const cut = run(sign*45,{pre:109,sprint:true})
    assert.equal(cut.lost,0)
    assert.ok(cut.hits.every((h,i)=>!i || h.age-cut.hits[i-1].age>=11))
    assert.ok(cut.hits.some(h=>h.speed>8 && Math.abs(h.heading-sign*45)<5))
  }
})
