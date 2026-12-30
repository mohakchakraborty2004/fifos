import test from 'node:test'
import assert from 'node:assert/strict'
import { stepBall } from '../ball/index.mjs'
import { DT as dt, DEFAULT_SETTINGS } from '../contracts/index.mjs'
import { planDuels } from '../duels/index.mjs'
import { createInput } from '../input/index.mjs'
import { createMatch, stepMatch } from '../match/index.mjs'
import { movePlayer } from '../movement/index.mjs'
import { pitch } from '../pitch/index.mjs'
import { clubs } from '../roster/index.mjs'
import { prepareRestart, executeRestart, confirmRestart } from '../restarts/index.mjs'
import { planStrikes } from '../strike/index.mjs'
import { planKeepers, keeperContacts } from '../keeper/index.mjs'
import { create, step } from '../integration/simulation.mjs'
import { matchFactory } from '../sim-qa/match.mjs'
import { command, launch, place, xy, xyz } from '../sim-qa/support.mjs'

const feet = () => ({x:0,z:0})

function fixture({keeperX=-51, x=-43, y=1, z=0, vx=-16, vy=2.3, vz=0, spin=0} = {}) {
  const pos = {x:keeperX,z:0}
  const p = {
    id:'GK0', team:0, position:'GK', role:'GK', number:1,
    attributes:{handling:84,pace:65,acceleration:70,stamina:80,strength:80,control:70,
      passing:65,shooting:30,tackling:38,composure:84},
    pos, vel:feet(), facing:{x:1,z:0}, home:{...pos}, stamina:1, balance:1, stride:0,
    recovery:0, yellow:0, red:false
  }
  return {
    matchId:'C08', tick:0, phase:'live', period:1, seed:1, attack:[1,-1],
    clock:0, added:0, score:[0,0], players:[p], settings:{weather:'dry',stadium:'Harbour',
      halfSeconds:360,knockout:false}, clubs:['CBA','VGR'], selected:['DF0','FW1'],
    nextSelected:['DF0','FW1'], restart:null, advantage:null, offside:null, events:[],
    stats:[{},{}], possession:1, lastTouch:null,
    ball:{pos:{x,y,z},vel:{x:vx,y:vy,z:vz},spin:{x:0,y:spin,z:0},heldBy:null}
  }
}

function tick(s, commands = {}) {
  const ctx = {commands, dt, contacts:[], touches:[], evidence:[], clubs:[],
    prevBall:{...s.ball.pos}, path:[], rng:() => 0.5, emit:() => assert.fail('unconfirmed event')}
  s.tick++
  const before = structuredClone(s.ball)
  planKeepers(s,ctx)
  // Unit scenarios hold the feet fixed to isolate glove travel.
  keeperContacts(s,ctx)
  assert.deepEqual(ctx.touches,[])
  assert.deepEqual(s.ball,{...before,heldBy:s.ball.heldBy})
  assert.ok(ctx.contacts.length <= 1)
  return ctx
}

// Small C04 launch / B02 free-flight fixture. Independently check the sphere
// separation at the proposed contact time. No synthetic touch on a miss.
function flight(s, limit=120) {
  for (let i=0; i<limit; i++) {
    const {contacts:[c]} = tick(s)
    const {pos:b, vel:v} = s.ball
    if (c) {
      assert.ok(c.t >= 0 && c.t <= 1 && c.save)
      const t = c.t * dt
      const separation = Math.hypot(b.x+v.x*t-c.pos.x,b.y+v.y*t-c.pos.y,b.z+v.z*t-c.pos.z)
      assert.ok(separation <= 0.11+c.radius+1e-9)
      assert.ok(c.radius <= 0.14 && Math.hypot(c.vel.x,c.vel.y,c.vel.z) <= 7.5+1e-9)
      assert.equal(s.ball.heldBy,null)
      return c
    }
    b.x += v.x*dt
    b.z += v.z*dt
    b.y = Math.max(0.11,b.y + v.y*dt - 9.81*dt*dt/2)
    v.y = b.y === 0.11 ? 0 : v.y - 9.81*dt
    if (Math.abs(b.x) > 52.61) return null
  }
  return null
}

// B02 owns these writes. This test double confirms exactly one valid touch.
function confirm(s, c) {
  s.lastTouch = {tick:s.tick, playerId:c.playerId, team:c.team, kind:c.kind, t:c.t,
    pos:{...s.ball.pos}, save:c.save, deliberate:c.deliberate}
  for (const axis of ['x','y','z']) s.ball.vel[axis] += c.impulse[axis] / 0.43
  if (c.kind === 'catch') s.ball.heldBy = c.playerId
}

test('catch requires confirmation, then the AI distributes once from the held ball', () => {
  const s = fixture()
  const c = flight(s)
  assert.equal(c.kind,'catch')
  const miss = structuredClone(s)
  miss.ball.pos.z = 4
  tick(miss)
  assert.equal(miss.ball.heldBy,null)
  confirm(s,c)
  s.ball.pos = {x:-50.6,y:1.2,z:0}
  const receiver = {...s.players[0],position:'DF',id:'DF0',pos:{x:-35,z:-6}}
  s.players.push(receiver)
  let release
  for (let i=0; i<120 && !release; i++) release = tick(s).contacts[0]
  assert.equal(release.kind,'throw')
  assert.equal(s.ball.heldBy,null)
  assert.equal(release.deliberate,true)
  assert.equal(release.save,false)
  assert.deepEqual(release.pos,s.ball.pos)
  assert.ok(release.impulse.x > 0 && release.impulse.z < 0)
  confirm(s,release)
  assert.deepEqual(tick(s).contacts,[])
})

test('driven shot spills live, recovers and can make a second save', () => {
  const s = fixture({x:-40,vx:-31,vy:1.7})
  const c = flight(s)
  assert.equal(c.kind,'parry')
  confirm(s,c)
  assert.equal(s.ball.heldBy,null)
  assert.ok(s.ball.vel.x > 0 && Math.abs(s.ball.vel.z) > 1)
  assert.deepEqual(tick(s).contacts,[])
  s.ball = fixture({x:-45,vx:-12,vy:2}).ball
  s.lastTouch = {playerId:'FW1',team:1,kind:'shot',tick:s.tick,t:0,deliberate:true,save:false,pos:s.ball.pos}
  assert.equal(flight(s).kind,'catch')
})

test('chip clears an advanced keeper and drops below the bar', () => {
  const s = fixture({keeperX:-44,x:-35,y:0.11,vx:-13,vy:7.8})
  assert.equal(flight(s),null)
  assert.ok(s.ball.pos.x < -52.61 && s.ball.pos.y < 2.33 && s.ball.pos.y > 0.11)
})

test('a late shot inside the post beats a keeper at full stretch', () => {
  const s = fixture({x:-41,vx:-31,z:3.3,vy:1.6})
  assert.equal(flight(s),null)
  assert.ok(s.ball.pos.x < -52.61)
  assert.ok(s.players[0].keeper.dive > 0)
  assert.ok(Math.abs(s.players[0].keeper.hand.z) < 2.1)
})

test('lateral dive, low smother, high tip and cross punch have finite reach', () => {
  const wide = fixture({z:1.4,vx:-13})
  assert.equal(flight(wide).kind,'catch')
  assert.equal(wide.players[0].keeper.mode,'dive')
  assert.equal(flight(fixture({x:-46,y:0.11,vx:-7,vy:0})).kind,'catch')
  assert.equal(flight(fixture({y:2.22,vy:2.35})).kind,'tip')
  assert.equal(flight(fixture({x:-50.58,y:1.9,z:-8,vx:0,vy:2.45,vz:16})).kind,'punch')
  assert.equal(flight(fixture({spin:80})).kind,'parry')
})

test('reaction accounts for sight lines and momentum, preserves manual input', () => {
  const s = fixture({z:1.4})
  const screened = structuredClone(s)
  screened.players.push({...s.players[0],id:'DF0',position:'DF',pos:{x:-47,z:0.7}})
  const wrong = structuredClone(s)
  wrong.players[0].vel.z = -3
  const manual = {action:'none',move:{x:0,z:-1},aim:{x:1,z:0}}
  assert.equal(tick(s,{GK0:manual}).commands.GK0,manual)
  tick(screened)
  tick(wrong)
  assert.ok(screened.players[0].keeper.delay > s.players[0].keeper.delay)
  assert.ok(wrong.players[0].keeper.delay > s.players[0].keeper.delay)
})

test('position follows angle, cover, rush and end changes', () => {
  const s = fixture({keeperX:-50,x:-31,z:7,vx:0,vy:0})
  const base = tick(s).commands.GK0
  assert.ok(base.move.z > 0 && base.move.x > 0)
  s.players.push({...s.players[0],id:'DF0',position:'DF',pos:{x:-40.5,z:3.5}})
  assert.ok(tick(s).commands.GK0.move.x < base.move.x)
  assert.equal(tick(s,{DF0:{action:'rush',edge:'hold'}}).commands.GK0.sprint,true)
  s.attack = [-1,1]
  s.players[0].pos.x = 50
  s.ball.pos.x = 31
  assert.ok(tick(s).commands.GK0.move.x < 0)
})

test('no glove intervention outside the box, on a backpass or at a restart', () => {
  const outside = fixture({keeperX:-34,x:-27})
  const pass = fixture()
  pass.lastTouch = {team:0,kind:'pass',deliberate:true,save:false,playerId:'DF0'}
  const restart = fixture()
  restart.phase = 'restart'
  for (const s of [outside,pass,restart]) assert.equal(flight(s),null)
})

test('manual early release and idle-controller deadline both produce a throw', () => {
  for (const early of [false,true]) {
    const s = fixture()
    s.ball.heldBy = 'GK0'
    s.ball.pos = {x:-50.6,y:1.2,z:0}
    const cmd = {action:early ? 'pass' : 'none',edge:'release',aim:{x:1,z:1}}
    let c
    for (let i=0; i<310 && !c; i++) c = tick(s,{GK0:cmd}).contacts[0]
    assert.equal(c.kind,'throw')
    assert.ok(early ? s.tick === 1 : s.tick >= 300 && s.tick <= 301)
  }
})

test('shootout attempts alternate keepers at +X even after a change of ends', () => {
  for (const [team,attempt] of [[0,1],[1,2],[1,1],[0,2]]) {
    const s = fixture({keeperX:52.5, x:41.5, vx:16, vy:3})
    s.phase = 'shootout'
    s.shootout = {team,attempt}
    s.attack = attempt === 1 ? [-1,1] : [1,-1]
    s.players.push({...s.players[0],id:'GK1',team:1})
    const c = flight(s)
    assert.equal(c.kind,'catch')
    assert.equal(c.team,1-team)
    assert.ok(c.pos.x < 52.5 && c.pos.x > 52)
    confirm(s,c)
    const release = {action:'pass',edge:'release',aim:{x:-1,z:0}}
    assert.deepEqual(tick(s,{[c.playerId]:release}).contacts,[])
  }
})

test('in-flight snapshot reproduces a dive and its exact tick fraction', () => {
  const s = fixture({z:1.55})
  for (let i=0; i<17; i++) flight(s,1)
  assert.equal(s.players[0].keeper.mode,'dive')
  const replay = JSON.parse(JSON.stringify(s))
  const c = flight(s)
  assert.equal(c.save,true)
  assert.deepEqual(flight(replay),c)
})

const separation = (a,b) => Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)
const carryTarget = p => xyz(p.pos.x+0.36*p.facing.x,1.1,p.pos.z+0.36*p.facing.z)

function checkHeld(s,p) {
  assert.equal(s.ball.heldBy,p.id)
  assert.deepEqual(s.ball.vel,xyz())
  assert.deepEqual(s.ball.spin,xyz())
}

function checkGather(s,p,previous) {
  checkHeld(s,p)
  const {pos} = s.ball
  const start = p.keeper.feet
  const translated = xyz(previous.x+(p.pos.x-start.x),previous.y,previous.z+(p.pos.z-start.z))
  const target = carryTarget(p)
  const gap = separation(translated,target)
  assert.ok(separation(previous,pos) <= 0.20+1e-9, `world travel at tick ${s.tick}`)
  assert.ok(separation(translated,pos) <= 7.5*dt+1e-9, `glove travel at tick ${s.tick}`)
  if (gap <= 7.5*dt && separation(previous,target) <= 0.20) {
    assert.deepEqual(pos,target)
  } else if (separation(previous,translated)+7.5*dt <= 0.20) {
    // When the world limit cannot bind, close the full relative step.
    assert.ok(Math.abs(gap-separation(pos,target)-7.5*dt) < 1e-9)
  }
}

for (const [action,weather,x,z,held,onset,height] of [
  ['shot','dry',25,0.30,0.30,91,0.110],
  ['chip','rain',35,0.85,0.30,113,0.616],
  ['chip','dry',35,1.50,0.45,97,2.294],
  ['placed','dry',35,2.70,0.45,49,0.176],
  ['loft','dry',40,2.70,0.15,61,2.178]
]) {
  test(`${weather} ${action} gathers from impact and can be thrown while turning`, async () => {
    const make = await matchFactory(20260064)
    const {s,tick,teams} = make({weather})
    const keeper = place(teams[1].find(p=>p.position==='GK'),51,0)
    const striker = place(teams[0].find(p=>p.position==='FW'),x,0)
    s.selected[0] = striker.id
    launch(s,xyz(x+0.55,pitch.ballRadius,0.13))
    tick({action,edge:'release',held,aim:xy(1,z/(51-x))})
    assert.equal(s.lastTouch.kind,action)
    while (s.tick<onset && !s.ball.heldBy) tick()
    const caught = structuredClone(s.lastTouch)
    assert.equal(caught.kind,'catch')
    assert.equal(caught.playerId,keeper.id)
    assert.equal(caught.tick,onset)
    assert.ok(caught.t>0 && caught.t<1)
    assert.ok(Math.abs(caught.pos.y-height)<0.001)
    if (action==='placed' || action==='loft') {
      assert.equal(keeper.keeper.mode,'dive')
      assert.ok(keeper.vel.z>2.5)
    }
    assert.deepEqual(s.ball.pos,caught.pos)
    checkHeld(s,keeper)

    const steps = Math.ceil(separation(caught.pos,carryTarget(keeper))/(7.5*dt))
    for (const turning of [false,true]) {
      const state = structuredClone(s)
      const p = state.players.find(q=>q.id===keeper.id)
      const run = turning ? {move:xy(0,1),sprint:true} : {}
      for (let age=1; age<=16; age++) {
        const previous = {...state.ball.pos}
        const feetBeforeMove = {...p.pos}
        step(state,[command(state,0),command(state,1,run)],[true,true])
        assert.deepEqual(p.keeper.feet,feetBeforeMove)
        assert.deepEqual(state.lastTouch,caught)
        checkGather(state,p,previous)
        if (!turning) assert.equal(state.ball.pos.y===1.1,age>=steps)
        if (turning && age===2) {
          // Fork a release during the gather. The original continues carrying.
          const fork = JSON.parse(JSON.stringify(state))
          assert.ok((fork.ball.pos.y-caught.pos.y)*(1.1-fork.ball.pos.y)>0)
          const pass = command(fork,1,{...run,action:'pass',edge:'release'})
          step(fork,[command(fork,0),pass],[true,true])
          assert.equal(fork.ball.heldBy,null)
          assert.equal(fork.lastTouch.kind,'throw')
          assert.equal(fork.lastTouch.playerId,p.id)
          assert.equal(fork.lastTouch.t,0)
          assert.deepEqual(fork.lastTouch.pos,state.ball.pos)
        }
      }
      if (turning) assert.ok(p.facing.z>0.9 && p.pos.z>keeper.pos.z+0.1)
      assert.deepEqual(state.ball.pos,carryTarget(p))
    }
  })
}

test('held balls without a matching catch retain immediate carry', () => {
  for (const lastTouch of [null,{kind:'catch',playerId:'other'},{kind:'parry',playerId:'GK0'}]) {
    const s = fixture({x:-51,y:pitch.ballRadius})
    const p = s.players[0]
    s.ball.heldBy = p.id
    if (lastTouch) s.lastTouch = {...lastTouch,tick:0,t:0.5,pos:{...s.ball.pos},team:0,save:true,deliberate:false}
    stepBall(s,tick(s))
    checkHeld(s,p)
    assert.deepEqual(s.ball.pos,carryTarget(p))
  }
})

// Integrated cases start with a stationary ball. Only B04 input initiates the
// strike, and only B02 advances the ball and confirms touches.
function starter(team, index, x, z, facing) {
  const club = clubs[team]
  const player = club.players.find(p => p.id === club.xi[index])
  return {...player, team, pos:{x,z}, home:{x,z}, facing:{x:facing,z:0}, vel:feet(),
    recovery:0, red:false, balance:1, stamina:1, stride:0, yellow:0}
}

function keyboard(matchId,angle=0) {
  const target = new EventTarget()
  const input = createInput({target})
  const sample = tick => input.sample({tick,matchId,attacking:true,dt,forward:{x:Math.sin(angle),z:-Math.cos(angle)}})
  sample(0)
  return {
    sample,
    key(code, type='keydown') {
      target.dispatchEvent(Object.assign(new Event(type),{code}))
    }
  }
}

function playShot(team, {
  action='shot', charge=1, x=41, z=0, keeperX=51, manual=false, keeperFirst=false,
  shootout=false, penalty=false, attack=[1,-1], angle=0, cornerZ=0, recorded=null, defend=null
} = {}) {
  const sign = shootout ? 1 : attack[team]
  const striker = starter(team,recorded?.takerIndex ?? 9,sign*(x-0.5),z,sign)
  const keeper = starter(1-team,0,sign*keeperX,0,-sign)
  const outlet = starter(1-team,1,sign*32,-9,-sign)
  const s = {
    matchId:'C08-live', seed:recorded?.seed ?? 42, tick:0, phase:shootout ? 'shootout' : penalty ? 'restart' : 'live', period:1,
    attack, clock:0, score:[0,0], added:0, settings:{...DEFAULT_SETTINGS},
    players:[striker,keeper,outlet], clubs:clubs.slice(0,2).map(c => c.id),
    selected:team ? [outlet.id,striker.id] : [striker.id,outlet.id], nextSelected:['',''],
    lastTouch:null, possession:team, restart:null, advantage:null, offside:null, events:[], stats:[{},{}],
    ball:{pos:{x:x*sign,y:pitch.ballRadius,z},vel:{...feet(),y:0},spin:{...feet(),y:0},heldBy:null}
  }
  if (shootout) s.shootout = {attempt:team+1,kicks:[],team,takerId:striker.id}
  if (shootout || penalty) {
    s.restart = {kind:'penalty',team,takerId:striker.id,pos:{x:sign*(pitch.halfLength-pitch.penaltyDistance),z:0}}
  }
  const keys = keyboard(s.matchId,angle)
  const gloves = keyboard(s.matchId)
  keys.key(sign > 0 ? 'ArrowRight' : 'ArrowLeft')
  if (action === 'chip' || action === 'power') keys.key('KeyE')
  if (action === 'power' || action === 'placed') keys.key('KeyR')
  keys.key('KeyK')

  const touches = [], dives = [], frames = []
  const speed = () => Math.hypot(s.ball.vel.x,s.ball.vel.y,s.ball.vel.z)
  const planners = keeperFirst ? [keeperContacts,planStrikes] : [planStrikes,keeperContacts]
  let saved, released, crossed, prediction, beforeKick, heldTicks = 0
  const releaseTick = recorded?.tick ?? charge+1
  for (let tick=recorded?.startTick ?? recorded?.tick ?? 1; tick<releaseTick+260; tick++) {
    s.tick = tick
    s.clock = tick*dt
    if (tick === releaseTick) keys.key('KeyK','keyup')
    const commands = {[striker.id]:keys.sample(tick)}
    if (recorded && tick===releaseTick) {
      Object.assign(commands[striker.id],recorded.command)
    } else if (s.restart) {
      // C12 maps the full lateral stick to a slope of 0.38, at either end.
      const aimZ = cornerZ/(pitch.penaltyDistance*0.38)
      commands[striker.id].aim = {x:sign*Math.sqrt(1-aimZ*aimZ),z:aimZ}
    }
    const input = defend?.(tick)
    if (input) commands[keeper.id] = {tick,matchId:s.matchId,seq:tick,move:feet(),aim:feet(),edge:'hold',...input}
    if (manual && s.ball.heldBy) {
      if (tick === saved+12) {
        gloves.key(sign > 0 ? 'ArrowLeft' : 'ArrowRight')
        gloves.key('KeyJ')
      }
      if (tick === saved+13) gloves.key('KeyJ','keyup')
      commands[keeper.id] = gloves.sample(tick)
    }
    const ctx = {
      dt, clubs, commands, contacts:[], touches:[], evidence:[], prevBall:{...s.ball.pos}, path:[],
      rng:() => assert.fail('unexpected randomness'),
      emit(type,data) {
        const event = {id:s.matchId+s.events.length,type,tick,...data}
        s.events.push(event)
        return event
      }
    }
    const previousHolder = s.ball.heldBy
    prepareRestart(s,ctx)
    const oldHand = keeper.keeper?.hand
    const wasDiving = keeper.keeper?.dive
    planKeepers(s,ctx)
    if (!wasDiving && keeper.keeper?.dive) {
      dives.push({tick,side:keeper.keeper.side,t:keeper.keeper.target.t})
    }
    if (!prediction && s.lastTouch?.playerId === striker.id && keeper.keeper?.target) {
      prediction = structuredClone({ball:s.ball,target:keeper.keeper.target})
    }
    for (const p of s.players) movePlayer(p,commands[p.id],ctx)
    if (s.restart && tick===releaseTick) beforeKick = structuredClone(keeper)
    executeRestart(s,ctx)
    if (s.phase === 'live') {
      for (const plan of planners) plan(s,ctx)
    } else keeperContacts(s,ctx)
    if (defend && tick>=releaseTick) {
      frames.push({...structuredClone(keeper.keeper),tick,x:keeper.pos.x,z:keeper.pos.z,vz:keeper.vel.z})
    }
    if (oldHand && keeper.keeper) {
      const h = keeper.keeper.hand
      assert.ok(Math.hypot(h.x-oldHand.x,h.y-oldHand.y,h.z-oldHand.z) <= 7.5*dt+1e-9)
    }
    assert.deepEqual(ctx.touches,[])
    if (!previousHolder) assert.equal(s.ball.heldBy,null)
    const incoming = speed()
    stepBall(s,ctx)
    confirmRestart(s,ctx)

    // Each of these isolated attempts has at most one contact per tick.
    assert.deepEqual(ctx.touches.map(t => t.kind),ctx.contacts.map(c => c.kind),
      `Unexpected solver outcome on tick ${tick} for ${keeper.id}`)
    if (previousHolder && s.ball.heldBy) {
      checkGather(s,keeper,ctx.prevBall)
      heldTicks++
    }
    for (const touch of ctx.touches) {
      assert.deepEqual(s.lastTouch,touch)
      const contact = ctx.contacts.find(c => c.playerId === touch.playerId && c.kind === touch.kind)
      assert.ok(contact)
      // Reconstruct the moving collider at the solver's actual time of impact.
      const elapsed = dt*(touch.t-contact.t)
      const gap = Math.hypot(...['x','y','z'].map(k => touch.pos[k]-contact.pos[k]-contact.vel[k]*elapsed))
      assert.ok(gap <= pitch.ballRadius+contact.radius+1e-7)
      if (touch.save) {
        saved = tick
        assert.equal(touch.playerId,keeper.id)
        assert.ok(contact.radius <= 0.14)
      }
      if (touch.kind === 'catch') {
        checkHeld(s,keeper)
        assert.deepEqual(s.ball.pos,touch.pos)
      }
      if (touch.kind === 'throw') {
        released = tick
        assert.equal(previousHolder,keeper.id)
        assert.equal(ctx.contacts.length,1)
        assert.deepEqual(touch.pos,ctx.prevBall)
        assert.equal(touch.deliberate,true)
        assert.equal(touch.save,false)
      }
      touches.push({...touch,held:s.ball.heldBy,speed:speed(),vel:{...s.ball.vel},incoming})
    }
    crossed = ctx.path.find(p => sign*p.pos.x >= pitch.halfLength+pitch.ballRadius)?.pos
    if (crossed) break
    if (shootout && heldTicks >= 90) break
    if (saved && !s.ball.heldBy && tick === (released ?? saved)+20) break
  }
  return {touches,dives,frames,heldTicks,crossed,prediction,beforeKick,lastRestart:s.lastRestart,events:s.events.map(e => e.type),ball:s.ball,tick:s.tick}
}

for (const team of [0,1]) {
  const keeperId = clubs[1-team].xi[0]
  const out = team ? 1 : -1
  for (const manual of [false,true]) {
    for (const keeperFirst of [false,true]) {
      const mode = manual ? 'manual' : 'AI'
      const order = keeperFirst ? 'before' : 'after'
      test(`${keeperId} catches and makes one ${mode} throw with gloves ${order} strikes`, () => {
        const r = playShot(team,{manual,keeperFirst})
        assert.deepEqual(r.touches.map(t => t.kind),['shot','catch','throw'])
        assert.deepEqual(r.events,['kick','save','kick'])
        const [,caught,release] = r.touches
        assert.equal(caught.save,true)
        assert.equal(caught.held,keeperId)
        assert.equal(caught.speed,0)
        assert.equal(release.tick-caught.tick,manual ? 13 : 84)
        assert.equal(r.heldTicks,release.tick-caught.tick-1)
        assert.equal(release.playerId,keeperId)
        assert.equal(release.held,null)
        assert.ok(release.vel.x*out > 0)
        assert.equal(r.tick,release.tick+20)
        assert.equal(r.ball.heldBy,null)
        assert.ok((r.ball.pos.x-release.pos.x)*out > 3)
        assert.ok(!r.crossed)
      })
    }
  }

  test(`${keeperId} parries a power shot and the rebound stays free`, () => {
    const r = playShot(team,{action:'power',charge:42})
    assert.deepEqual(r.touches.map(t => t.kind),['power','parry'])
    assert.deepEqual(r.events,['kick','save'])
    const [launch,parry] = r.touches
    assert.ok(launch.speed > 30 && parry.speed < parry.incoming)
    assert.equal(parry.save,true)
    assert.equal(parry.held,null)
    assert.ok(out*parry.vel.x > 0 && Math.abs(parry.vel.z) > 7)
    assert.equal(r.heldTicks,0)
    assert.equal(r.ball.heldBy,null)
    assert.equal(r.tick,parry.tick+20)
    assert.ok((r.ball.pos.x-parry.pos.x)*out > 2 && Math.abs(r.ball.pos.z) > 2)
    assert.ok(!r.crossed)
  })

  for (const options of [{action:'chip',x:35,keeperX:41,charge:26},{action:'power',x:42,z:3.3,charge:42}]) {
    test(`${keeperId} cannot reach the ${options.action} shot inside the posts`, () => {
      const r = playShot(team,options)
      assert.deepEqual(r.touches.map(t => t.kind),[options.action])
      assert.ok(r.crossed && r.crossed.y+pitch.ballRadius < pitch.goalHeight)
      assert.ok(Math.abs(r.crossed.z)+pitch.ballRadius < pitch.goalWidth/2)
    })
  }

  for (const attack of [[1,-1],[-1,1]]) {
    test(`shootout attempt ${team+1} lets ${keeperId} catch at +X with attack [${attack}]`, () => {
      const r = playShot(team,{shootout:true,attack,x:pitch.halfLength-pitch.penaltyDistance,keeperX:pitch.halfLength})
      assert.equal(r.lastRestart.kind,'penalty')
      assert.equal(r.lastRestart.team,team)
      assert.equal(r.lastRestart.takerId,clubs[team].xi[9])
      assert.deepEqual(r.touches.map(t => t.kind),['shot','catch'])
      assert.equal(r.touches[0].playerId,r.lastRestart.takerId)
      assert.equal(r.touches[0].pos.x,pitch.halfLength-pitch.penaltyDistance)
      assert.ok(r.touches[0].vel.x > 16)
      assert.equal(r.touches[1].save,true)
      assert.equal(r.touches[1].held,keeperId)
      assert.ok(r.touches[1].pos.x > 0)
      assert.equal(r.heldTicks,90)
      assert.equal(r.ball.heldBy,keeperId)
      assert.ok(!r.crossed)
    })
  }
}

test('25-tick chips by different forwards fall on opposite sides of the reach limit', () => {
  const opts = {action:'chip',x:35,keeperX:41,charge:25}
  const home = playShot(0,opts)
  const away = playShot(1,opts)
  assert.ok(home.touches[0].speed < away.touches[0].speed)
  assert.deepEqual(home.touches.map(t => t.kind),['chip','catch','throw'])
  assert.deepEqual(away.touches.map(t => t.kind),['chip'])
  assert.ok(away.crossed && away.crossed.y+pitch.ballRadius < pitch.goalHeight)
})

// Compare with a separately advanced ball at the reported arrival time,
// including B02's actual substep path on the last tick.
function checkForecast({ball,target},weather='dry') {
  assert.ok(target.t > 0 && target.t <= 1.35)
  const sim = {ball:structuredClone(ball),settings:{weather}}
  const ctx = {dt,contacts:[],emit() {}}
  let bounced = false
  for (let i=0; i<Math.ceil(target.t/dt); i++) {
    const vy = sim.ball.vel.y
    stepBall(sim,ctx)
    if (vy < 0 && sim.ball.vel.y >= 0) bounced = true
  }
  const fraction = target.t/dt - (Math.ceil(target.t/dt)-1)
  const index = ctx.path.findIndex(point => point.t >= fraction)
  const a = ctx.path[index-1], b = ctx.path[index]
  const u = (fraction-a.t)/(b.t-a.t)
  for (const axis of ['x','y','z']) {
    const actual = a.pos[axis]+(b.pos[axis]-a.pos[axis])*u
    assert.ok(Math.abs(target[axis]-actual)<0.005, `${axis} forecast ${target[axis]} vs ${actual}`)
  }
  return bounced
}

for (const team of [0,1]) {
  const sign = team ? -1 : 1
  for (const angle of [-0.10,-0.22]) {
    const near = angle > -0.15
    test(`team ${team} placed shot bends toward ${near?'near':'far'} post on the predicted flight`, () => {
      const r = playShot(team,{action:'placed',charge:42,x:31,z:sign*4,angle})
      const {ball,target} = r.prediction
      checkForecast(r.prediction)
      assert.ok(Math.abs(ball.spin.y)>50)
      const straight = ball.pos.z+ball.vel.z*target.t
      assert.ok(Math.abs(straight-target.z)>0.4)
      assert.ok(target.z*sign*(near?1:-1)>0.8)
      assert.deepEqual(r.touches.map(t => t.kind),['placed','parry'])
      assert.equal(r.ball.heldBy,null)
    })
  }

  for (const attack of [[1,-1],[-1,1]]) {
    test(`team ${team} C12 penalties at both edges beat a central keeper with attack [${attack}]`, () => {
      const opts = {shootout:true,attack,charge:27}
      const central = playShot(team,opts)
      assert.deepEqual(central.touches.map(t => t.kind),['shot','parry'])
      for (const side of [-1,1]) {
        const stretch = playShot(team,{...opts,cornerZ:side*2.7})
        assert.deepEqual(stretch.beforeKick,central.beforeKick)
        assert.deepEqual(stretch.touches.map(t => t.kind),['shot','parry'])
        assert.ok(side*stretch.touches[1].pos.z>2.5)
        const cornerZ = side*3.05
        const edge = playShot(team,{...opts,cornerZ})
        assert.deepEqual(edge.beforeKick,central.beforeKick)
        assert.equal(edge.lastRestart.kind,'penalty')
        assert.deepEqual(edge.touches.map(t => t.kind),['shot'])
        assert.ok(edge.touches[0].vel.x>24)
        assert.ok(edge.crossed.x>pitch.halfLength && Math.abs(edge.crossed.z-cornerZ)<0.04)
        assert.ok(edge.crossed.y+pitch.ballRadius<pitch.goalHeight)
      }
    })
  }

  test(`team ${team} C12 post rebound cannot trigger a new dive after passing the keeper`, () => {
    const r = playShot(team,{shootout:true,cornerZ:sign*pitch.goalWidth/2,charge:30})
    assert.ok(r.events.includes('post'))
    assert.deepEqual(r.touches.map(t => t.kind),['shot'])
    assert.ok(sign*r.ball.pos.z < -2)
    assert.deepEqual(r.dives.filter(d => d.t <= 0),[])
  })

  test(`team ${team} C12 post rebound returning into reach is caught and distributed`, () => {
    const r = playShot(team,{penalty:true,cornerZ:sign*3.65,charge:34})
    assert.deepEqual(r.touches.map(t => t.kind),['shot','catch','throw'])
    assert.ok(r.events.includes('post') && r.events.indexOf('post')<r.events.indexOf('save'))
    const caught = r.touches[1]
    assert.equal(caught.held,clubs[1-team].xi[0])
    assert.ok(sign*caught.pos.x > 52 && Math.abs(caught.pos.z)<0.4)
    assert.ok(!r.crossed)
  })

  test(`a set glove can still block immediately at the ${sign>0?'+X':'-X'} end`, () => {
    // Drop vertically onto the glove at its current horizontal position.
    const s = fixture({keeperX:sign*51,x:sign*(51-0.42),z:0.11,y:1.274,vx:0,vy:-14})
    s.attack = [-sign,sign]
    const ctx = tick(s)
    const g = s.players[0].keeper
    assert.equal(g.mode,'set')
    assert.equal(g.target.t,0)
    ctx.emit = () => {}
    stepBall(s,ctx)
    assert.deepEqual(ctx.touches.map(t => [t.kind,t.t,t.save]),[['parry',0,true]])
    assert.equal(s.ball.heldBy,null)
  })

  test(`an early deflection allows a fresh dive at the ${sign>0?'+X':'-X'} end`, () => {
    const s = fixture({keeperX:sign*51,x:sign*34,y:1,vx:sign*27,vy:2})
    s.attack = [-sign,sign]
    const p = s.players[0]
    while (s.tick<50 && !s.lastTouch?.save) {
      const ctx = tick(s)
      if (s.tick===13) {
        assert.equal(p.keeper.mode,'reach')
        assert.equal(p.keeper.target.z,0)
        ctx.contacts.push({playerId:'DF0',team:0,kind:'body',id:'deflection',t:0,
          pos:{...s.ball.pos,z:-sign*0.2},vel:{...feet(),y:0},radius:0.12,
          impulse:{x:-sign*0.6,y:0,z:sign*pitch.ballMass*3.1},deliberate:false})
      }
      if (s.tick===14) {
        assert.equal(s.lastTouch.kind,'body')
        assert.ok(p.keeper.delay>0 && p.keeper.target.t>p.keeper.delay)
        assert.ok(sign*p.keeper.target.z>1.3)
      }
      ctx.emit = () => {}
      stepBall(s,ctx)
    }
    assert.equal(p.keeper.mode,'dive')
    assert.equal(p.keeper.side,sign)
    assert.equal(s.lastTouch.kind,'parry')
    assert.ok(sign*s.lastTouch.pos.z>1.3)
    assert.equal(s.ball.heldBy,null)
  })

  test(`team ${team} open-play power tests reaction time and both corners`, () => {
    const opts = {action:'power',charge:33,x:43}
    const middle = playShot(team,opts)
    assert.deepEqual(middle.touches.map(t => t.kind),['power','parry'])
    for (const side of [-1,1]) {
      const angle = Math.atan2(sign*side*2.85,pitch.halfLength-opts.x)
      const r = playShot(team,{...opts,angle})
      assert.deepEqual(r.touches.map(t => t.kind),['power'])
      assert.ok(side*r.crossed.z > 2.8 && side*r.crossed.z < 3)
      assert.ok(r.crossed.y < pitch.goalHeight-pitch.ballRadius)
    }
    const close = playShot(team,{...opts,x:45})
    assert.deepEqual(close.touches.map(t => t.kind),['power'])
    assert.ok(close.crossed.y < 0.6 && Math.abs(close.crossed.z)<0.1)
  })

  test(`nominated goalkeeper keeps the release command on shootout attempt ${21+team}`, () => {
    const s = fixture({keeperX:52.5,x:41.5,y:pitch.ballRadius,vx:0,vy:0})
    const taker = starter(team,0,41,0,1)
    const defender = starter(1-team,0,52.5,0,-1)
    s.players = [taker,defender]
    s.phase = 'shootout'
    s.shootout = {team,attempt:21+team,takerId:taker.id}
    s.restart = {kind:'penalty',team,takerId:taker.id,pos:{x:41.5,z:0}}
    const command = {matchId:s.matchId,tick:1,seq:1,action:'shot',edge:'release',
      held:0.45,aim:{x:0.6,z:0.8},move:feet()}
    const ctx = tick(s,{[taker.id]:command})
    assert.equal(ctx.commands[taker.id],command)
    assert.equal(taker.keeper,undefined)
    assert.equal(defender.keeper.sign,-1)
  })

  test(`ordinary penalty team ${team} releases through C12 toward its attacking end`, () => {
    const r = playShot(team,{penalty:true,charge:27,cornerZ:-3.05})
    assert.equal(r.lastRestart.kind,'penalty')
    assert.deepEqual(r.touches.map(t => t.kind),['shot'])
    assert.ok(sign*r.touches[0].vel.x>24)
    assert.ok(sign*r.crossed.x>pitch.halfLength && Math.abs(r.crossed.z+3.05)<0.04)
  })
}

for (const shootoutKick of [0,1]) {
  test(`shootout starting with team ${shootoutKick} keeps the assigned keeper through retakes and handover`, () => {
    const s = createMatch({matchId:'order',seed:42,clubs:['CBA','VGR'],
      settings:{knockout:true},competition:{shootoutKick}})
    s.players = [0,1].flatMap(team => clubs[team].xi.map((_,i)=>starter(team,i,0,0,1)))
    Object.assign(s,{period:4,clock:900,phase:'live',restart:null,attack:[-1,1]})
    const frame = () => ({tick:++s.tick,dt,clubs,commands:{},contacts:[],touches:[],
      evidence:[],prevBall:{...s.ball.pos},path:[],emit() {}})
    stepMatch(s,null,frame())
    assert.equal(s.phase,'shootout')

    for (const team of [shootoutKick,1-shootoutKick]) {
      const {attempt,takerId} = s.shootout
      assert.equal(s.shootout.team,team)
      const keeper = s.players.find(p=>p.team!==team && p.position==='GK')
      const side = team ? -1 : 1
      function advance(held=0, choice=0) {
        const ctx = frame()
        prepareRestart(s,ctx)
        const idle = {tick:s.tick,seq:s.tick,matchId:s.matchId,move:feet(),aim:feet(),edge:'hold',action:'none'}
        if (s.restart) {
          assert.equal(s.restart.keeperId,keeper.id)
          ctx.commands[keeper.id] = choice ?
            {...idle,action:'rush',edge:'press',aim:{x:0,z:choice}} : idle
          if (held) ctx.commands[takerId] = {...idle,action:'shot',edge:'release',held,aim:{x:1,z:0}}
        }
        planKeepers(s,ctx)
        assert.deepEqual(s.players.filter(p=>p.keeper).map(p=>p.id),[keeper.id])
        assert.equal(keeper.keeper.sign,-1)
        for (const p of s.players) movePlayer(p,ctx.commands[p.id],ctx)
        executeRestart(s,ctx)
        keeperContacts(s,ctx)
        stepBall(s,ctx)
        confirmRestart(s,ctx)
        if (held) assert.equal(s.restart,null)
      }

      // Commit the defender on the first delivery, before the retake.
      advance(0,side)
      advance(0.5)
      assert.equal(s.lastRestart.dive,side)
      for (let i=0;i<20 && !keeper.keeper.dive;i++) advance()
      assert.equal(keeper.keeper.mode,'dive')
      assert.equal(keeper.keeper.side,side)
      assert.ok(side*keeper.keeper.hand.z>0)

      // An ordered retake must clear the old choice without rotating the taker.
      stepMatch(s,{type:'restart',team,reason:'retake',restart:{kind:'penalty',team,pos:{x:41.5,z:0}}},frame())
      assert.equal(s.shootout.attempt,attempt)
      assert.equal(s.restart.takerId,takerId)
      advance()
      assert.equal(keeper.keeper.mode,'set')
      assert.equal(keeper.keeper.penaltySide,0)
      advance(0.01)
      for (let i=0;i<50 && !s.ball.heldBy;i++) advance()
      assert.equal(s.lastTouch.kind,'catch')
      assert.equal(s.ball.heldBy,keeper.id)
      stepMatch(s,{type:'miss',shootout:true,team,attempt,reason:'caught'},frame())
      assert.equal(s.shootout.attempt,attempt+1)
    }
  })
}

function penaltyDive(team, side, aimZ, options={}) {
  const {shootout=false, action='rush', cancel=false, releaseTick=16} = options
  const sign = shootout || !team ? 1 : -1
  const recorded = {
    startTick:1,tick:releaseTick,
    command:{action:'shot',edge:'release',held:0.5,move:feet(),aim:{x:0.6*sign,z:aimZ}}
  }
  return playShot(team,{penalty:true,shootout,recorded,defend(tick) {
    if (tick===11 && side!=null) return {action,edge:'press',aim:{x:0,z:side}}
    if (tick===12 && cancel) return {action:'cancel',edge:'press'}
    if (tick<=releaseTick) return {action:'none'}
    // A later opposite input cannot steer an airborne keeper.
    if (tick>=releaseTick+14 && side && !cancel) return {action:'none',move:{x:0,z:-side}}
  }})
}

for (const team of [0,1]) {
  for (const side of [-1,1]) {
    test(`penalty by team ${team} keeps the chosen Z side ${side} through the dive and impact`, () => {
      for (const correct of [false,true]) {
        const r = penaltyDive(team,side,side*(correct?0.8:-0.8))
        assert.equal(r.lastRestart.dive,side)
        assert.equal(r.lastRestart.tick,16)
        assert.ok(Math.abs(r.frames[0].z-side*0.6)<1e-9)
        assert.equal(r.frames[0].x,team ? -pitch.halfLength : pitch.halfLength)
        const launch = r.frames.find(f=>f.mode==='dive')
        assert.equal(launch.side,side)
        assert.ok(launch.tick>=25 && launch.tick<=30)
        assert.ok(launch.committed.z*side>0)
        assert.ok(launch.target.z*side*(correct?1:-1)>2.5)
        let z = r.frames[0].z, hand = 0
        for (const f of r.frames) {
          if (f.tick<=16 || f.tick>(r.touches[1]?.tick ?? r.tick)) continue
          assert.ok(side*(f.z-z)>=0 && Math.abs(f.z-z)<0.06)
          assert.ok(side*f.vz>0)
          if (f.tick>=launch.tick) {
            assert.equal(f.mode,'dive')
            assert.equal(f.side,side)
            assert.deepEqual(f.committed,launch.committed)
            assert.ok(side*f.hand.z>0)
            assert.ok(side*(f.z+f.hand.z-z-hand)>=-1e-9)
          }
          z = f.z
          hand = f.hand.z
        }
        if (correct) {
          assert.deepEqual(r.touches.map(t=>t.kind),['shot','parry'])
          assert.ok(side*r.touches[1].pos.z>3)
          assert.equal(r.ball.heldBy,null)
          const rebound = r.frames.find(f=>f.tick===r.touches[1].tick+1)
          assert.equal(rebound.mode,'recover')
          assert.equal(rebound.committed,null)
          assert.equal(rebound.side,0)
          assert.equal(rebound.penaltySide,0)
        } else {
          assert.deepEqual(r.touches.map(t=>t.kind),['shot'])
          assert.ok(side*r.crossed.z < -3 && Math.abs(r.crossed.z) < pitch.goalWidth/2-pitch.ballRadius)
          assert.ok(r.crossed.y < pitch.goalHeight-pitch.ballRadius)
        }
      }
    })
  }

  test(`an early penalty choice at the post still holds against team ${team}`, () => {
    const side = team ? -1 : 1
    const r = penaltyDive(team,side,-0.8*side,{releaseTick:46})
    assert.equal(r.frames[0].z*side,3.55)
    assert.equal(r.dives[0].side,side)
    assert.ok(r.frames.every(f=>f.z*side===3.55))
    assert.deepEqual(r.touches.map(t=>t.kind),['shot'])
    assert.ok(r.crossed.z*side < -3)
  })

  test(`penalty by team ${team} leaves neutral and cancelled keepers free to react`, () => {
    for (const side of [-1,1]) {
      const wrong = penaltyDive(team,-side,side*0.45)
      assert.deepEqual(wrong.touches.map(t=>t.kind),['shot'])
      assert.ok(side*wrong.crossed.z > 1.8)
      const right = penaltyDive(team,side,side*0.45)
      assert.deepEqual(right.touches.map(t=>t.kind),['shot','parry'])
      const contact = right.frames.find(f=>f.tick===right.touches[1].tick)
      assert.equal(contact.side,side)
      assert.ok(side*contact.hand.z>0 && side*contact.vz>0)
    }
    const ai = playShot(team,{penalty:true,charge:30,cornerZ:-2})
    assert.equal(ai.dives[0].side,-1)
    assert.deepEqual(ai.touches.map(t=>t.kind),['shot','parry'])
    for (const [side,cancel] of [[null,false],[0,false],[1,true]]) {
      const r = penaltyDive(team,side,-0.45,{cancel})
      assert.equal(r.lastRestart.dive,side===0?0:undefined)
      assert.equal(r.dives[0].side,-1)
      assert.deepEqual(r.touches.map(t=>t.kind),['shot','parry'])
    }
  })

  test(`shootout team ${team} respects a tackle dive and resets on a retake`, () => {
    const r = penaltyDive(team,-1,0.8,{shootout:true,action:'tackle'})
    assert.equal(r.lastRestart.dive,-1)
    assert.equal(r.dives[0].side,-1)
    assert.ok(r.crossed.z>3)
    const s = fixture({keeperX:52.5,x:41.5,y:pitch.ballRadius,vx:0,vy:0})
    const p = s.players[0]
    p.team = 1-team
    s.phase = 'shootout'
    s.shootout = {team,attempt:team+1}
    s.tick = r.tick
    s.lastRestart = r.lastRestart
    p.keeper = structuredClone(r.frames.find(f=>f.mode==='dive'))
    s.restart = {kind:'penalty',team,takerId:'FW',pos:{x:41.5,z:0}}
    tick(s)
    assert.equal(p.keeper.mode,'set')
    assert.equal(p.keeper.side,0)
    assert.equal(p.keeper.penaltySide,0)
    assert.equal(p.keeper.committed,null)
    // The following kick has no selected side, even with stale restart history.
    s.restart = null
    s.ball.vel = {x:25,y:3.5,z:5}
    for (let i=0; i<15; i++) {
      const ctx = tick(s)
      stepBall(s,ctx)
    }
    assert.equal(p.keeper.mode,'dive')
    assert.equal(p.keeper.side,1)
    assert.equal(p.keeper.penaltySide,0)
  })
}

test('seed 28 kick 2 never starts a dive after the rebound has passed CBA-nal', () => {
  // Replay C07 834f803 input through C12, independent of later AI shot selection.
  const recorded = {
    seed:28,takerIndex:1,tick:1267,
    command:{action:'shot',edge:'release',held:0.5629595715381205,
      move:{x:0.9539392014169457,z:0.3},aim:{x:0.5104079022912743,z:-0.8599324236698027}}
  }
  const r = playShot(1,{shootout:true,attack:[-1,1],recorded})
  assert.equal(r.beforeKick.id,'CBA-nal')
  assert.equal(r.beforeKick.keeper.attempt,2)
  assert.deepEqual(r.touches.map(t => [t.playerId,t.kind,t.tick]),[['VGR-blu','shot',1267]])
  assert.ok(Math.abs(r.touches[0].vel.z+8.531653053265456)<1e-8)
  assert.equal(r.events.filter(e => e==='post').length,1)
  assert.ok(r.ball.pos.z>2)
  // The uncorrected keeper launched at tick 1309 with zero time remaining.
  assert.deepEqual(r.dives,[])
})

test('rolling forecast includes a wet bounce and stays isolated from the real solver', () => {
  const s = fixture({x:-36,y:1.2,vx:-19,vy:-2,z:0.6})
  s.settings.weather = 'wet'
  const original = structuredClone(s.ball)
  const ctx = tick(s)
  assert.deepEqual(s.ball,original)
  assert.deepEqual(ctx.path,[])
  const target = s.players[0].keeper.target
  assert.ok(checkForecast({ball:s.ball,target},s.settings.weather))
  assert.ok(target.y>=pitch.ballRadius)
  assert.ok(target.t>(s.ball.pos.x-target.x)/19)
})

test('a late deflection invalidates the target but cannot reverse a committed dive', () => {
  const s = fixture({x:-40,y:1,z:1.5,vx:-27,vy:2})
  const p = s.players[0]
  for (let i=0; i<14; i++) {
    const ctx = tick(s)
    if (i===13) {
      assert.equal(p.keeper.mode,'dive')
      assert.equal(p.keeper.side,1)
      ctx.contacts.push({playerId:'DF0',team:0,kind:'body',id:'deflection',t:0,
        pos:{...s.ball.pos,z:1.7},vel:{...feet(),y:0},radius:0.12,
        impulse:{x:1,y:0,z:-pitch.ballMass*15},deliberate:false})
    }
    ctx.emit = () => {}
    stepBall(s,ctx)
  }
  assert.equal(s.lastTouch.kind,'body')
  const committed = {...p.keeper.committed}
  const deflected = tick(s)
  assert.ok(p.keeper.target.z < 0 && p.keeper.delay>0)
  assert.deepEqual(p.keeper.committed,committed)
  assert.ok(p.keeper.hand.z > 0)
  stepBall(s,deflected)
  for (let i=0; i<25; i++) {
    const ctx = tick(s)
    ctx.emit = () => {}
    stepBall(s,ctx)
    assert.equal(ctx.touches.length,0)
  }
  assert.equal(p.keeper.mode,'recover')
  assert.equal(p.keeper.target,null)
  s.phase = 'restart'
  tick(s)
  assert.equal(p.keeper,undefined)
})

// Exercise the actual C12 placement, input routing and B02 response. The
// defender keeps his outfield ratings and roster position throughout.
async function emergencyPenalty(team,shootout=true,exhausted=true) {
  const {create,step:simulate} = await import('../integration/simulation.mjs')
  const {command} = await import('../sim-qa/support.mjs')
  const {palmPosition,clearance} = await import('../sim-qa/flight.mjs')
  const s = create({clubs:['CBA','VGR'],matchId:'stand-in',seed:42,settings:{knockout:true}})
  const defending = 1-team
  const starter = s.players.find(p=>p.team===defending && p.position==='GK')
  starter.red = true
  if (exhausted) s.personnel[defending].used = s.competition.subs
  const sign = shootout ? 1 : s.attack[team]
  if (shootout) {
    s.competition.shootoutKick = team
    Object.assign(s,{period:4,clock:900,phase:'live',restart:null})
    stepMatch(s,null,{dt,clubs,emit(){}})
  } else {
    s.lifecycle.started = true
    s.phase = 'restart'
    s.restart = {kind:'penalty',team,pos:{x:41.5*sign,z:0}}
  }
  simulate(s)
  const p = s.players.find(q=>q.id===s.restart.keeperId)
  assert.equal(p.position,'DF')
  assert.equal(p.team,defending)
  function advance() {
    const prior = p.keeper && palmPosition(p)
    simulate(s)
    if (s.lastTouch?.playerId===p.id && s.lastTouch.tick===s.tick && s.lastTouch.save) {
      assert.ok(prior)
      assert.ok(Math.abs(clearance(prior,palmPosition(p),s.lastTouch))<1e-6)
    }
  }
  function kick(choice,z,held) {
    for (let i=2;i<=16;i++) {
      const inputs = [null,null]
      if (i===11 && choice) inputs[defending] = command(s,defending,{
        action:'rush',edge:'press',aim:{x:0,z:choice}})
      if (i===16) inputs[team] = command(s,team,{
        action:'shot',edge:'release',held,aim:{x:0.6*sign,z}})
      simulate(s,inputs)
    }
    assert.equal(s.restart,null)
    assert.equal(s.lastTouch.kind,'shot')
    assert.equal(s.lastTouch.tick,s.tick)
    assert.equal(s.lastRestart.dive,choice || undefined)
  }
  return {s,p,kick,advance}
}

for (const team of [0,1]) {
  test(`emergency keeper facing team ${team} parries a central shootout kick with outfield handling`, async () => {
    const {s,p,kick,advance} = await emergencyPenalty(team)
    const ratings = {...p.attributes}
    kick(0,0,0.1)
    while (s.tick<56 && !s.lastTouch.save) {
      advance()
      assert.deepEqual(s.players.filter(q=>q.keeper).map(q=>q.id),[p.id])
    }
    assert.equal(s.lastTouch.playerId,p.id)
    assert.equal(s.lastTouch.kind,'parry')
    assert.equal(s.lastTouch.save,true)
    assert.equal(s.ball.heldBy,null)
    assert.ok(s.ball.vel.x<0)
    assert.deepEqual(p.attributes,ratings)
    assert.equal(p.position,'DF')
  })

  test(`an out-of-reach shootout kick by team ${team} still beats the stand-in`, async () => {
    const {s,p,kick,advance} = await emergencyPenalty(team)
    kick(0,0.8,0.5)
    while (s.tick<48 && !s.shootout.kicks.length) advance()
    assert.equal(p.keeper.mode,'dive')
    assert.equal(p.keeper.side,1)
    assert.equal(s.lastTouch.kind,'shot')
    assert.equal(s.shootout.kicks[0].decision,'goal')
  })

  for (const shootout of [false,true]) {
    test(`emergency keeper commits to either side against team ${team}, shootout=${shootout}`, async () => {
      for (const side of [-1,1]) for (const correct of [false,true]) {
        const {s,p,kick,advance} = await emergencyPenalty(team,shootout)
        kick(side,(correct?side:-side)*0.45,0.5)
        let dived = false
        while (s.tick<48 && !s.lastTouch.save && s.phase!=='goal' && !s.shootout?.kicks.length) {
          advance()
          if (p.keeper?.mode==='dive') {
            dived = true
            assert.equal(p.keeper.side,side)
            assert.ok(side*p.keeper.hand.z>0)
          }
        }
        assert.ok(dived)
        if (correct) {
          assert.equal(s.lastTouch.kind,'parry')
          assert.equal(s.lastTouch.playerId,p.id)
          assert.equal(s.lastTouch.save,true)
          assert.equal(p.keeper.side,side)
        } else {
          assert.equal(s.lastTouch.kind,'shot')
          assert.equal(shootout?s.shootout.kicks[0]?.decision:s.phase,'goal')
        }
      }
    })
  }
}

test('only the defending keeper can use gloves in a shootout, even with a cached live pose', () => {
  for (const standIn of [false,true]) {
    const s = fixture({keeperX:51,x:50.58,y:1.04,z:0.11,vx:0,vy:0})
    s.attack = [-1,1]
    const regular = s.players[0]
    regular.red = standIn
    const p = standIn ? starter(0,1,51,0,-1) : regular
    if (standIn) s.players.push(p)
    const ctx = tick(s)
    assert.deepEqual(ctx.contacts.map(c=>c.playerId),[p.id])
    s.phase = 'shootout'
    s.shootout = {team:0,attempt:1,eligible:[[p.id],[]]}
    ctx.contacts.length = 0
    keeperContacts(s,ctx)
    assert.deepEqual(ctx.contacts,[])
    assert.deepEqual(tick(s).contacts,[])
    assert.equal(p.keeper,undefined)
  }
})

test('retake clears an emergency dive and a second dismissal hands over the gloves', async () => {
  const {s,p,kick,advance} = await emergencyPenalty(0)
  kick(1,0.45,0.5)
  while (s.tick<35 && !p.keeper?.dive) advance()
  assert.equal(p.keeper.mode,'dive')
  s.tick++
  stepMatch(s,{type:'restart',team:0,reason:'retake',restart:{kind:'penalty',team:0}}, {dt,clubs,emit(){}})
  advance()
  assert.equal(s.shootout.attempt,1)
  assert.equal(s.restart.keeperId,p.id)
  assert.equal(p.keeper.mode,'set')
  assert.equal(p.keeper.penaltySide,0)
  p.red = true
  advance()
  const next = s.players.find(q=>q.id===s.restart.keeperId)
  assert.notEqual(next,p)
  assert.ok(s.shootout.eligible[1].includes(next.id))
  assert.deepEqual(s.players.filter(q=>q.keeper).map(q=>q.id),[next.id])
  assert.equal(next.keeper.mode,'set')
})

test('an entering reserve replaces an eligible stand-in before an ordinary penalty', async () => {
  const {substitute} = await import('../match/index.mjs')
  const {s,p,kick,advance} = await emergencyPenalty(0,false,false)
  assert.ok(substitute(s,1,'VGR-ves','VGR-cor',{dt,clubs,emit(){}}).ok)
  kick(0,0.3,0.1)
  while (s.tick<56 && !s.lastTouch.save) advance()
  assert.equal(p.position,'DF')
  assert.equal(p.red,false)
  assert.equal(p.keeper,undefined)
  assert.equal(s.lastTouch.playerId,'VGR-cor')
  assert.equal(s.lastTouch.kind,'catch')
  assert.equal(s.ball.heldBy,'VGR-cor')
})

test('a stale glove pose grants no contact after medical clearance or in a partial side', () => {
  const s = fixture({x:-50.58,y:1.04,z:0.11})
  const regular = s.players[0]
  const defender = starter(0,1,-51,0,1)
  const injury = {playerId:regular.id,clearedTick:null}
  s.personnel = [{injuries:[injury]},{injuries:[]}]
  s.players.push(defender)
  const ctx = tick(s)
  assert.deepEqual(ctx.contacts.map(c=>c.playerId),[defender.id])
  assert.equal(regular.keeper,undefined)

  // Change eligibility between the two planners, leaving the old pose intact.
  injury.clearedTick = s.tick
  ctx.contacts.length = 0
  keeperContacts(s,ctx)
  assert.deepEqual(ctx.contacts,[])
  assert.deepEqual(tick(s).contacts.map(c=>c.playerId),[regular.id])
  assert.equal(defender.keeper,undefined)
  s.players = [defender]
  assert.deepEqual(tick(s).contacts,[])
  assert.equal(defender.keeper,undefined)
})

test('live stand-in catches and distributes a soft shot but uses no gloves on a direct back-pass', async () => {
  const {matchFactory} = await import('../sim-qa/match.mjs')
  const {launch,place,xyz} = await import('../sim-qa/support.mjs')
  const make = await matchFactory(42)
  for (const backPass of [false,true]) {
    const {s,teams,tick} = make()
    teams[1].find(q=>q.position==='GK').red = true
    s.personnel[1].used = s.competition.subs
    const p = place(teams[1].find(q=>q.id==='VGR-blu'),51,0)
    launch(s,xyz(46,1,0),xyz(8,3,0))
    s.lastTouch = {tick:0,t:1,pos:{...s.ball.pos},save:false,deliberate:true,
      ...(backPass ? {playerId:'VGR-ves',team:1,kind:'pass'} : {playerId:'CBA-sar',team:0,kind:'shot'})}
    while (s.tick<45 && !s.lastTouch.tick && s.phase==='live') tick()
    assert.deepEqual(teams[1].filter(q=>q.keeper).map(q=>q.id),[p.id])
    if (backPass) {
      assert.equal(s.lastTouch.kind,'body')
      assert.equal(s.ball.heldBy,null)
      assert.ok(!s.events.some(e=>e.type==='save'))
      continue
    }
    assert.equal(s.ball.heldBy,p.id)
    assert.equal(s.lastTouch.kind,'catch')
    const start = {...s.ball.pos}
    tick(undefined,{action:'pass',edge:'release'})
    assert.equal(s.lastTouch.kind,'throw')
    assert.equal(s.lastTouch.playerId,p.id)
    assert.deepEqual(s.lastTouch.pos,start)
    assert.equal(s.ball.heldBy,null)
    tick()
    assert.equal(s.events.filter(e=>e.kind==='throw' && e.type==='kick').length,1)
  }
})

function startBackPass(team, emergency, {offset=0.2, held=0.5, assist=0.5, degrees=0}) {
  const s = create({clubs:['CBA','VGR'],seed:42,matchId:'test'})
  Object.assign(s,{phase:'live',tick:301,countdown:0,restart:null,possession:team})
  s.lifecycle.started = true
  const sign = s.attack[team]
  const z = sign*offset
  const passer = s.players.find(p => p.id === (team ? 'VGR-rak' : 'CBA-sul'))
  let keeper = s.players.find(p => p.team === team && p.position === 'GK')
  if (emergency) {
    keeper.red = true
    keeper = s.players.find(p => p.id === (team ? 'VGR-blu' : 'CBA-dem'))
    keeper.pos = xy(-49*sign)
  }
  s.selected[team] = passer.id
  passer.pos = xy(-39.5*sign,z)
  passer.facing = xy(-sign)
  launch(s,xyz(-40*sign,0.11,z))
  const inputs = [null,null]
  const angle = degrees*Math.PI/180
  inputs[team] = command(s,team,{action:'pass',edge:'release',held,assist,
    aim:xy(-sign*Math.cos(angle),-sign*Math.sin(angle))})
  step(s,inputs)
  assert.equal(s.lastTouch.kind,'pass')
  assert.equal(s.lastTouch.playerId,passer.id)
  return {s,keeper,sign,passer}
}

function backPass(team, connected=true, emergency=false) {
  const {s,keeper,sign} = startBackPass(team,emergency,emergency ? {offset:0.4,held:0.2} : {})
  const advance = () => step(s,[null,null],[connected,connected])
  const trap = emergency ? 350 : 339
  while (s.tick < trap) {
    advance()
    assert.ok(!s.ball.heldBy && !s.lastTouch.save)
  }
  assert.equal(s.lastTouch.tick,trap)
  assert.equal(s.lastTouch.kind,'dribble')
  assert.equal(s.lastTouch.playerId,keeper.id)
  assert.equal(s.possession,team)
  return {s,keeper,sign,advance,trap}
}

for (const team of [0,1]) {
  for (const connected of [true,false]) for (const emergency of [false,true]) {
    const role = emergency ? 'stand-in' : 'keeper'
    test(`team ${team} ${role} plays a trapped back-pass out by foot with ${connected ? 'idle seats' : 'AI'}`, () => {
      const {s,keeper,sign,advance,trap} = backPass(team,connected,emergency)
      const planted = keeper.nextDribbleTick
      assert.equal(planted,trap+11)
      while (s.tick < planted) {
        advance()
        assert.notEqual(s.selected[team],keeper.id)
        assert.ok(!s.ball.heldBy && !s.lastTouch.save)
        if (s.tick < planted) assert.equal(s.lastTouch.tick,trap)
      }
      assert.equal(s.lastTouch.playerId,keeper.id)
      assert.equal(s.lastTouch.tick,s.tick)
      assert.equal(s.lastTouch.kind,'pass')
      assert.ok(s.lastTouch.deliberate && s.lastTouch.foot)
      assert.ok(sign*s.ball.vel.x > 4)
      assert.equal(keeper.position,emergency ? 'DF' : 'GK')
      while (s.tick < planted+30) advance()
      assert.ok(sign*(s.ball.pos.x-keeper.pos.x) > 5)
      while (s.tick < 514) advance()
      assert.deepEqual(s.score,[0,0])
    })
  }

  test(`team ${team} can loft under pressure and a closer opponent can block`, () => {
    for (const gap of [3,0.5]) {
      const {s,keeper,sign,advance} = backPass(team)
      const rival = s.players.find(p => p.team !== team && p.position === 'FW')
      place(rival,s.ball.pos.x+gap*sign,s.ball.pos.z)
      while (s.tick < 350) advance()
      assert.ok(!s.ball.heldBy && !s.lastTouch.save)
      assert.equal(s.lastTouch.tick,350)
      if (gap === 3) {
        assert.equal(s.lastTouch.playerId,keeper.id)
        assert.equal(s.lastTouch.kind,'loft')
        assert.ok(s.ball.vel.y > 5 && s.ball.vel.x*sign > 5)
      } else {
        assert.equal(s.lastTouch.playerId,rival.id)
        assert.equal(s.lastTouch.kind,'block')
      }
    }
  })

  test(`team ${team} explicit keeper command wins and an own goal still counts`, () => {
    const {s,keeper,sign,advance} = backPass(team)
    while (s.tick < 349) advance()
    // Inject at the planner boundary. Ordinary live selection skips the GK.
    const manual = command(s,team,{action:'pass',edge:'release',held:0.5,aim:xy(-sign)})
    const ctx = tick(s,{[keeper.id]:manual})
    assert.equal(ctx.commands[keeper.id],manual)
    assert.equal(ctx.contacts.length,0)
    planStrikes(s,ctx)
    ctx.emit = type => assert.equal(type,'kick')
    stepBall(s,ctx)
    assert.equal(s.lastTouch.kind,'pass')
    assert.ok(s.ball.vel.x*sign < 0)
    while (s.tick < 380 && s.phase === 'live') advance()
    assert.equal(s.phase,'goal')
    assert.equal(s.score[1-team],1)
  })
}

test('ordinary outfield possession does not grant keeper instructions', () => {
  const {s,keeper,advance} = backPass(0)
  while (s.tick < 410 && s.lastTouch.playerId === keeper.id) advance()
  assert.equal(s.lastTouch.playerId,'CBA-sul')
  assert.equal(s.lastTouch.kind,'dribble')
  assert.equal(s.possession,0)
  const {commands} = tick(s)
  assert.equal(commands['CBA-sul'],undefined)
  assert.equal(commands[keeper.id].edge,'hold')
})

for (const [team,emergency,options,hit] of [
  [0,false,{assist:0},338],
  [0,false,{offset:0,held:0.7},334],
  [0,false,{degrees:12},340],
  [1,false,{degrees:12},340],
  [0,true,{degrees:12},340],
  [1,true,{degrees:12},340],
  [0,false,{degrees:-12,held:0.2,assist:0},359],
  [1,false,{degrees:-12,held:0.2,assist:0},358]
]) {
  const role = emergency ? 'stand-in' : 'keeper'
  test(`team ${team} ${role} keeps hands off after a back-pass interception at ${hit}`, () => {
    const {s,keeper,passer} = startBackPass(team,emergency,options)
    while (s.tick < hit) step(s)
    assert.equal(s.lastTouch.tick,hit)
    assert.equal(s.lastTouch.playerId,keeper.id)
    assert.equal(s.lastTouch.kind,'interception')
    assert.equal(s.lastTouch.deliberate,false)
    assert.equal(s.discipline.delivery.playerId,passer.id)
    if (hit === 338) assert.ok(Math.abs(s.ball.vel.x-4.883) < 0.001)
    while (s.phase === 'live' && s.tick < hit+90) {
      step(s)
      assert.ok(!s.lastTouch.save && !s.ball.heldBy)
    }
    assert.equal(s.events.some(e => e.type === 'save'),false)
    if (options.degrees === 12 || hit === 359) {
      assert.equal(s.restart?.kind,'corner')
      assert.equal(s.restart.team,1-team)
    } else assert.equal(s.phase,'live')
  })
}

test('incidental touches respect the recipient and keeper release recorded by discipline', () => {
  const {s,keeper,passer} = startBackPass(0,false,{assist:0})
  while (s.tick < 338) step(s)
  const delivery = {...s.discipline.delivery,throwIn:true}
  for (const [from,released,restricted] of [
    [{...delivery,targetId:keeper.id},null,true],
    [{...delivery,targetId:'CBA-kav'},null,false],
    [{...delivery,playerId:keeper.id,throwIn:false},null,false],
    [null,keeper.id,true],
    [null,passer.id,false]
  ]) {
    const rebound = structuredClone(s)
    Object.assign(rebound.discipline,{delivery:from,released})
    step(rebound)
    assert.equal(rebound.lastTouch.kind,restricted ? 'interception' : 'parry')
    assert.equal(rebound.phase,'live')
  }
})

for (const team of [0,1]) {
  test(`team ${team} can catch a clearance blocked by a rival`, () => {
    const {s,keeper,sign,advance} = backPass(team)
    const rival = s.players.find(p => p.team !== team && p.position === 'FW')
    place(rival,s.ball.pos.x+0.7*sign,s.ball.pos.z+0.3*sign)
    while (s.tick < 350) advance()
    assert.equal(s.lastTouch.kind,'loft')
    assert.equal(s.discipline.delivery.playerId,keeper.id)
    while (s.tick < 352) advance()
    assert.equal(s.lastTouch.kind,'block')
    assert.equal(s.lastTouch.playerId,rival.id)
    assert.equal(s.discipline.delivery,null)
    const catchTick = team ? 371 : 363
    while (s.tick < catchTick) advance()
    assert.equal(s.lastTouch.tick,catchTick)
    assert.equal(s.lastTouch.kind,'catch')
    assert.equal(s.ball.heldBy,keeper.id)
    assert.equal(s.phase,'live')
  })
}

test('actual handling of the restricted rebound still incurs an indirect free kick', () => {
  const {s,keeper} = startBackPass(0,false,{assist:0})
  while (s.tick < 338) step(s)
  assert.equal(s.lastTouch.kind,'interception')
  // Inject illegal control independently of the AI glove decision.
  s.ball.heldBy = keeper.id
  step(s)
  assert.equal(s.events.at(-1).reason,'back-pass')
  assert.equal(s.restart.kind,'indirect')
  assert.equal(s.restart.team,1)
})

function postRebound(options={}) {
  return startBackPass(0,false,{offset:-0.2,held:0.4,assist:0,degrees:-17.2,...options})
}

test('two posts leave the settled dribble with the selected defender until challenged', () => {
  const {s,keeper} = postRebound()
  const touches = [], posts = []
  while (s.tick < 1188 && s.phase === 'live') {
    step(s)
    if (s.events.some(e => e.tick === s.tick && e.type === 'post')) posts.push(s.tick)
    if (s.lastTouch.tick === s.tick) touches.push([s.tick,s.lastTouch.playerId,s.lastTouch.kind])
    if (s.tick === 610) {
      assert.equal(s.selected[0],'CBA-pav')
      const manual = structuredClone(s)
      step(manual,[command(manual,0,{action:'pass',edge:'release',held:0.5,assist:0.5}),null])
      assert.equal(manual.lastTouch.playerId,'CBA-pav')
      assert.equal(manual.lastTouch.kind,'pass')
      assert.equal(manual.lastTouch.tick,611)
    }
    if (s.tick >= 680 && s.tick < 1188) {
      assert.equal(keeper.keeper.target,null)
      assert.ok(Math.hypot(keeper.vel.x,keeper.vel.z) < 0.01)
    }
  }
  assert.deepEqual(posts,[369,475])
  assert.deepEqual(touches,[[576,'CBA-nal','dribble'],[578,'CBA-pav','dribble'],[1188,'VGR-ves','tackle']])
  assert.equal(s.phase,'live')
  assert.equal(s.ball.heldBy,null)
})

test('nearby rebound weights preserve a ready keeper outlet and settled outfield control', () => {
  for (const [options,owner,kind,at] of [
    [{held:0.395},'CBA-pav','dribble',539],
    [{held:0.399},'CBA-pav','dribble',581],
    [{held:0.401},'CBA-pav','dribble',555],
    [{held:0.402},'CBA-pav','dribble',572],
    [{offset:-0.19},'CBA-dem','driven',593]
  ]) {
    const {s} = postRebound(options)
    while (s.tick < 640) {
      step(s)
      if (options.held === 0.399 && s.tick === 580) {
        assert.equal(s.lastTouch.playerId,'CBA-nal')
        assert.equal(s.lastTouch.kind,'pass')
      }
    }
    assert.deepEqual([s.lastTouch.playerId,s.lastTouch.kind,s.lastTouch.tick],[owner,kind,at])
  }
})

function settledTeammate() {
  const s = fixture({keeperX:-51,x:-50,y:0.11,vx:0,vy:0})
  s.players.push({...s.players[0],id:'DF0',position:'DF',pos:xy(-49.3)})
  s.lastTouch = {team:0,playerId:'DF0',kind:'dribble',tick:0,deliberate:true,save:false}
  s.possession = 0
  return s
}

test('settled control stays stable across the stationary forecast boundary and yields to manual input', () => {
  const s = settledTeammate()
  const p = s.players[0]
  for (const gap of [2.001,2,1.999,1,0.999,1.001,2.001,1.999]) {
    p.pos.x = s.ball.pos.x-gap
    tick(s)
    assert.equal(p.keeper.target,null)
    assert.equal(p.keeper.mode,'set')
  }
  p.pos.x = -51
  const manual = command(s,0,{move:xy(0,1)})
  assert.equal(tick(s,{GK0:manual}).commands.GK0,manual)
  const rush = command(s,0,{action:'rush'})
  assert.equal(tick(s,{DF0:rush}).commands.GK0.action,'rush')
  assert.ok(p.keeper.target)
})

test('a stale dribble cannot mask a loose ball or opponent touch', () => {
  for (const change of [
    s => { s.possession = null },
    s => { s.players[1].red = true },
    s => { s.players[1].recovery = 0.2 },
    s => { s.players[1].pos.x += 3 },
    s => { s.players[1].vel = xy(4) },
    s => { s.players.pop() },
    s => { s.lastTouch = {...s.lastTouch,playerId:'FW1',team:1} },
    s => { s.ball.vel.x = 0.35 }
  ]) {
    const s = settledTeammate()
    tick(s)
    assert.equal(s.players[0].keeper.target,null)
    change(s)
    tick(s)
    assert.ok(s.players[0].keeper.target)
  }
})

test('a slow roll across either goal line still draws tracking without illegal handling', () => {
  for (const sign of [1,-1]) {
    const s = settledTeammate()
    s.attack = [sign,-sign]
    const [keeper,defender] = s.players
    keeper.pos = xy(-51.5*sign)
    defender.pos = xy(-52*sign,0.3)
    const line = pitch.halfLength+pitch.ballRadius
    launch(s,xyz(-(line-0.035)*sign,pitch.ballRadius),xyz(-0.3*sign),xyz(0,0,0.3*sign/pitch.ballRadius))
    while (s.tick < 20 && -sign*s.ball.pos.x < line) {
      const ctx = tick(s)
      assert.ok(keeper.keeper.target)
      assert.equal(ctx.contacts.length,0)
      stepBall(s,ctx)
    }
    assert.ok(-sign*s.ball.pos.x >= line)
  }
})

function demRebound(degrees) {
  return postRebound({offset:0.2,degrees})
}

test('Nal brakes through Dem’s trap and retreats without reclaiming a settled rebound', () => {
  for (let angle=172179; angle<=172187; angle++) {
    const {s,keeper} = demRebound(angle/10000)
    while (s.tick < 532) step(s)
    assert.equal(s.lastTouch.playerId,'CBA-dem')
    assert.equal(s.lastTouch.tick,532)
    assert.equal(s.selected[0],'CBA-dem')
    while (s.tick < 700) {
      step(s)
      assert.equal(s.lastTouch.tick,532,`unexpected touch at ${s.tick} for ${angle/10000}°`)
      assert.equal(s.ball.heldBy,null)
      assert.equal(s.phase,'live')
    }
    assert.ok(Math.hypot(keeper.pos.x-s.ball.pos.x,keeper.pos.z-s.ball.pos.z) > 1.25)
    assert.ok(Math.hypot(keeper.vel.x,keeper.vel.z) < 0.01)
  }
})

test('a fresh toe entry while braking still deflects the ball once', () => {
  for (const degrees of [17.2188,17.2189,17.219,17.22]) {
    const {s,keeper} = demRebound(degrees)
    while (s.tick < 530) step(s)
    assert.equal(s.lastTouch.playerId,'CBA-dem')
    const touches = []
    while (s.tick < 700) {
      step(s)
      const t = s.lastTouch
      if (t.tick !== s.tick) continue
      touches.push([t.playerId,t.kind])
      if (t.kind === 'interception') {
        assert.ok(t.t > 0 && t.t < 1)
        assert.ok(!t.deliberate && !t.save)
      }
    }
    assert.deepEqual(touches,[[keeper.id,'interception'],['CBA-dem','dribble']])
    assert.equal(s.phase,'live')
  }
})

test('Dem can pass or carry out of pressure while the keeper yields', () => {
  const {s} = demRebound(17.218)
  while (s.tick < 610) step(s)
  assert.equal(s.selected[0],'CBA-dem')
  for (const [input,kind] of [
    [{action:'pass',edge:'release',held:0.5,assist:0.5},'pass'],
    [{move:xy(1)},'dribble']
  ]) {
    const play = structuredClone(s)
    step(play,[command(play,0,input),null])
    assert.equal(play.lastTouch.tick,611)
    assert.equal(play.lastTouch.playerId,'CBA-dem')
    assert.equal(play.lastTouch.kind,kind)
    assert.ok(play.ball.vel.x > 0)
  }
})

test('mirrored and emergency rebounds still allow exits and a teammate pass', () => {
  for (const [team,emergency,until,player,kind] of [
    [1,false,545,'VGR-ave','dribble'],
    [0,true,551,'CBA-sul','dribble'],
    [1,true,563,'VGR-hal','pass']
  ]) {
    const {s} = startBackPass(team,emergency,{held:0.4,assist:0,degrees:17.218})
    while (s.tick < until) {
      step(s)
      assert.ok(!s.lastTouch.save && !s.ball.heldBy)
    }
    assert.equal(s.lastTouch.playerId,player)
    assert.equal(s.lastTouch.kind,kind)
    if (kind === 'dribble') assert.equal(s.restart?.kind,'corner')
    else assert.equal(s.phase,'live')
  }
})

test('a planted keeper at either end responds to a fresh threat, including a stand-in', () => {
  for (const sign of [1,-1]) for (const emergency of [false,true]) {
    const s = settledTeammate()
    const [keeper,defender] = s.players
    s.attack = [sign,-sign]
    keeper.pos = xy(-51*sign)
    keeper.facing = xy(sign)
    defender.pos = xy(-49.3*sign)
    s.ball.pos.x = -50*sign
    if (emergency) {
      s.players.push({...keeper,id:'dismissed',red:true})
      keeper.position = 'DF'
    }
    for (let i=0; i<60; i++) {
      const ctx = tick(s)
      assert.deepEqual(ctx.commands[keeper.id].move,feet())
      assert.equal(ctx.contacts.length,0)
    }
    s.ball.vel.x = -0.3*sign
    tick(s)
    assert.ok(keeper.keeper.target)
    s.lastTouch = {...s.lastTouch,playerId:'FW1',team:1,kind:'shot',tick:s.tick}
    s.possession = null
    // At one metre, a faster ball can beat the same reaction and glove travel.
    for (const speed of [1,3]) {
      const shot = structuredClone(s)
      shot.ball.vel.x = -speed*sign
      shot.ball.spin.z = speed*sign/pitch.ballRadius
      for (let i=0; i<30 && !shot.lastTouch.save; i++) {
        const ctx = tick(shot)
        ctx.emit = type => assert.equal(type,'save')
        stepBall(shot,ctx)
      }
      assert.equal(shot.lastTouch.save,speed === 1)
      if (speed === 1) assert.equal(shot.ball.heldBy,keeper.id)
      else assert.ok(sign*(shot.ball.pos.x-keeper.pos.x) < 0)
    }
  }
})

// Seed 73, OSC v VGR, tick 27333. Keep the two viable targets and the
// selected forward. Mirror the second-half release at the other goal, too.
function outletScene(team=0, emergency=false) {
  const ids = team ? ['VGR','OSC'] : ['OSC','VGR']
  /** @type {import('../contracts/index.mjs').State} */
  const s = create({clubs:ids,seed:73,matchId:'local-offline',settings:DEFAULT_SETTINGS,room:undefined,lineups:undefined})
  s.phase = 'live'
  s.restart = null
  s.attack = [-1,1]
  s.period = 2
  s.tick = 27332
  const side = team ? -1 : 1
  /** @param {number} x @param {number} z */
  const point = (x,z) => xy(side*x,side*z)
  /** @param {string} id @param {number} x @param {number} z */
  function player(id,x,z) {
    const p = s.players.find(q=>q.id===id)
    if (!p) throw Error(id)
    return place(p,x*side,z*side)
  }
  const k = player(emergency?'OSC-sav':'OSC-ela',49.030179177,1.253758815)
  const dismissed = emergency && player('OSC-ela',49,0)
  k.facing = point(-0.997537733,0.070131816)
  const first = player('OSC-maj',39.512847292,17.36308109)
  const other = player('OSC-kur',39.610786985,-16.679503088)
  const rival = player('VGR-mor',48.459339677,1.476684845)
  const second = player('VGR-kes',37.72528112,-4.42583725)
  // Keep full teams for lifecycle checks, with the remaining players upfield.
  if (dismissed) dismissed.red = true
  const nearby = [k,first,other,rival,second]
  const upfield = s.players.filter(q=>!nearby.includes(q))
  upfield.forEach((q,i)=>place(q,side*(q.team===team?6:-6),3*(i-8)))
  s.players = [...nearby,...upfield]
  s.selected = team ? [rival.id,k.id] : [k.id,rival.id]
  s.possession = k.team
  s.ball = {pos:xyz(side*48.671065593,1.1,side*1.279006268),vel:xyz(),spin:xyz(),heldBy:k.id}
  s.lastTouch = {tick:27032,playerId:k.id,team:k.team,kind:'catch',t:0.625,pos:{...s.ball.pos},save:true,deliberate:false}
  return {s,k,first,other,rival,second,point}
}

/** @param {ReturnType<typeof outletScene>} scene
 * @param {{ai?:boolean,manual?:object,age?:number,move?:boolean,replace?:boolean}} [options] */
function distributeScene(scene, {ai=false,manual,age,move=false,replace=false}={}) {
  const {s,k} = scene
  const origin = {...s.ball.pos}
  const cmd = command(s,k.team,{aim:xy(),assist:0.5,...manual})
  /** @type {import('../contracts/index.mjs').Context} */
  const ctx = {tick:s.tick,commands:ai?{}:{[k.id]:cmd},dt,clubs,contacts:[],touches:[],evidence:[],
    path:[],prevBall:origin,rng:()=>0.5,emit:(type)=>({type,tick:s.tick,id:type})}
  planKeepers(s,ctx)
  if (!k.keeper) return ctx
  if (ai) delete ctx.commands[k.id]
  k.keeper.held = age ?? Array(ai?83:300).fill(dt).reduce((a,b)=>a+b,0)
  ctx.tick = ++s.tick
  planKeepers(s,ctx)
  if (replace) ctx.commands[k.id] = {...ctx.commands[k.id]}
  if (move) for (const p of s.players) movePlayer(p,ctx.commands[p.id],ctx)
  keeperContacts(s,ctx)
  planStrikes(s,ctx)
  if (!ctx.contacts.length) return ctx
  assert.equal(ctx.contacts.length,1)
  const c = ctx.contacts[0]
  assert.equal(c.kind,'throw')
  assert.deepEqual(c.pos,origin)
  assert.equal(c.t,0)
  assert.equal(c.playerId,k.id)
  planDuels(s,ctx)
  stepBall(s,ctx)
  assert.equal(ctx.touches[0].kind,'throw')
  assert.deepEqual(ctx.touches[0].pos,origin)
  return ctx
}

for (const team of [0,1]) for (const ai of [false,true]) {
  test(`automatic throw clears Mor at the existing ${ai?'AI':'idle'} deadline, team ${team}`, () => {
    for (const emergency of [false,true]) {
      const early = outletScene(team,emergency)
      const pending = distributeScene(early,{ai,age:(ai?82:299)*dt-1e-10})
      assert.equal(pending.contacts.length,0)
      const scene = outletScene(team,emergency)
      const {s,k,point} = scene
      const ctx = distributeScene(scene,{ai})
      assert.deepEqual(ctx.touches.map(q=>q.kind),['throw'])
      const aim = point(-0.46500532,-0.885307886)
      const launch = ctx.contacts[0].impulse
      if (!launch) throw Error('missing throw impulse')
      assert.ok(Math.abs(launch.x/pitch.ballMass-13*aim.x)<1e-6)
      assert.ok(Math.abs(launch.z/pitch.ballMass-13*aim.z)<1e-6)
      assert.ok(Math.abs(launch.y/pitch.ballMass-4)<1e-6)
      const speed = Math.hypot(s.ball.vel.x,s.ball.vel.z)
      assert.ok(Math.abs(s.ball.vel.z/speed-aim.z)<1e-6)
      assert.equal(s.ball.heldBy,null)
      assert.equal(s.lastTouch?.playerId,k.id)
    }
  })
}

test('manual short and long throws retain requested aim, neutral fallback and power', () => {
  for (const action of ['pass','through','loft','driven','shot','cross']) {
    const long = !['pass','through'].includes(action)
    for (const assist of [0,0.5,1]) for (const aim of [xy(),xy(-0.6,0.8),xy(-0.6,-0.8)]) {
      const scene = outletScene()
      const manual = {action,edge:'release',held:0.35,aim,assist}
      const ctx = distributeScene(scene,{manual,age:assist===1?5:0.4})
      const {impulse} = ctx.contacts[0]
      if (!impulse) throw Error('missing throw impulse')
      const speed = long ? 18 : 13
      const dx = scene.first.pos.x-scene.k.pos.x, dz = scene.first.pos.z-scene.k.pos.z
      const range = Math.hypot(dx,dz)
      const direction = aim.x || aim.z ? aim : xy(dx/range,dz/range)
      assert.ok(Math.abs(impulse.x/pitch.ballMass-speed*direction.x)<1e-6)
      assert.ok(Math.abs(impulse.z/pitch.ballMass-speed*direction.z)<1e-6)
      assert.ok(Math.abs(impulse.y/pitch.ballMass-(long?7:4))<1e-6)
      assert.equal(ctx.touches[1]?.kind,aim.z<0?undefined:'body')
    }
  }
})

test('no change for an open first lane, a later interception, or a tight separating angle', () => {
  for (const ai of [false,true]) for (const [x,z] of [[45,3],[48.28,1.6],[48.38,1.45]]) {
    const scene = outletScene()
    place(scene.rival,x,z)
    const ctx = distributeScene(scene,{ai})
    assert.ok((ctx.contacts[0].impulse?.z??0)>0)
    if (x===45) assert.equal(ctx.touches.length,1)
    else assert.ok(ctx.touches[1].t>0 && ctx.touches[1].t<1)
  }
  const scene = outletScene()
  // The approach along the original launch is tangent to the low torso.
  place(scene.rival,scene.s.ball.pos.x-0.25,scene.s.ball.pos.z-0.099)
  assert.ok((distributeScene(scene).contacts[0].impulse?.z??0)>0)
})

test('a second blocker, out-of-range alternative or sealed exit leaves the original throw live', () => {
  /** @type {Array<(scene:ReturnType<typeof outletScene>)=>void>} */
  const setups = [
    ({second})=>place(second,48.26,0.56),
    ({other})=>place(other,37,-29), // more than 32 m away
    ({other})=>place(other,47,-14), // less than 3 m forward
    ({other})=>place(other,39,12),
    ({second,other})=>place(second,other.pos.x+0.6,other.pos.z)
  ]
  for (const setup of setups) {
    const scene = outletScene()
    setup(scene)
    const ctx = distributeScene(scene)
    // A neutral manual release uses the original receiver ranking.
    const manual = outletScene()
    setup(manual)
    const baseline = distributeScene(manual,{manual:{action:'pass',edge:'release'}})
    assert.deepEqual(ctx.contacts,baseline.contacts)
    assert.deepEqual(ctx.touches,baseline.touches)
    assert.deepEqual(scene.s.ball,manual.s.ball)
    assert.equal(ctx.touches[1].kind,'body')
    assert.equal(ctx.touches[1].t,0)
  }
})

test('moving bodies use the throw origin before the feet advance, preserving late entries', () => {
  for (const ai of [true,false]) for (const late of [false,true]) {
    const scene = outletScene()
    scene.k.vel = xy(-2,1.5)
    if (late) place(scene.rival,48.415,1.518)
    scene.rival.vel = late ? xy(2,-1) : xy(-3,1)
    const ctx = distributeScene(scene,{ai,move:true})
    assert.equal((ctx.contacts[0].impulse?.z??0)>0,late)
    if (late) assert.ok(ctx.touches[1].t>0)
    else assert.equal(ctx.touches.length,1)
  }
})

test('dead balls and shootout holds never trigger an automatic distribution', () => {
  for (const phase of /** @type {const} */ (['stoppage','goal','restart','shootout'])) {
    const scene = outletScene()
    scene.s.phase = phase
    assert.equal(distributeScene(scene).contacts.length,0)
  }
})

test('manual movement, aim and charge preserve the original timeout', () => {
  for (const manual of [
    {move:xy(0.1,0)}, {aim:xy(0,-0.01)}, {action:'pass',edge:'hold',held:0.6},
    {action:'cancel',edge:'press'}, {sprint:true}, {shield:true}, {seq:0,aim:xy(0.1,0)}
  ]) {
    const scene = outletScene()
    const ctx = distributeScene(scene,{manual,age:5})
    assert.ok((ctx.contacts[0].impulse?.z??0)>0)
    assert.equal(ctx.touches[1].kind,'body')
    assert.equal(ctx.touches[1].t,0)
  }
})

test('reuse the keeper receiver range and space ranking when the first target is blocked', () => {
  const scene = outletScene()
  place(scene.other,37,-24)
  const ctx = distributeScene(scene)
  assert.ok((ctx.contacts[0].impulse?.z??0)<0)
  assert.deepEqual(ctx.touches.map(q=>q.kind),['throw'])
})

test('a same-value replacement for an AI pass keeps the requested lane', () => {
  const ctx = distributeScene(outletScene(),{ai:true,replace:true})
  assert.deepEqual(ctx.touches.map(q=>q.kind),['throw','body'])
  assert.equal(ctx.touches[1].t,0)
})

test('routed timeout treats first seq 0, seq 1 and a connected gap equally', () => {
  for (const team of [0,1]) for (const emergency of [false,true]) {
    const {s,k,point} = outletScene(team,emergency)
    // Initialise keeper state on the preceding tick, then restore at timeout.
    s.tick--
    step(s)
    if (!k.keeper) throw Error('missing keeper state')
    k.keeper.held = Array(300).fill(dt).reduce((a,b)=>a+b,0)
    const gap = structuredClone(s)
    step(gap,[null,null],[true,true])
    assert.equal(gap.lastTouch?.kind,'throw')
    assert.equal(gap.lastTouch?.playerId,k.id)
    assert.ok(gap.ball.vel.z*point(0,-1).z > 0)
    for (const seq of [0,1]) {
      const explicit = structuredClone(s)
      const cmd = command(explicit,team,{seq,aim:xy(),assist:0.5})
      step(explicit,team?[null,cmd]:[cmd,null],[true,true])
      assert.deepEqual(explicit.ball,gap.ball)
      assert.deepEqual(explicit.lastTouch,gap.lastTouch)
    }
    const moving = structuredClone(s)
    const carry = {playerId:k.id,move:point(-0.01,0),sprint:false}
    step(moving,[null,null],[true,true],team?[null,carry]:[carry,null])
    assert.equal(moving.lastTouch?.kind,'body')
    assert.equal(moving.lastTouch?.t,0)
  }
})
