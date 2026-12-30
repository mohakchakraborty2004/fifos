import { test } from 'node:test'
import assert from 'node:assert/strict'
import { effectiveKeeper } from '../contracts/keeper.mjs'
import { pitch } from '../pitch/index.mjs'
import { createMatch, stepMatch, recordInjury, substitute } from '../match/index.mjs'
import { startShootout } from '../match/shootout.mjs'
import { clubs } from '../roster/index.mjs'
import { stepBall } from '../ball/index.mjs'
import { evaluateFouls } from '../discipline/index.mjs'
import { decide } from '../referee/index.mjs'
import { createInput } from '../input/index.mjs'
import { create, step, message } from '../integration/simulation.mjs'
import { createMatch as createHostMatch } from '../host/match.mjs'
import { createLoop } from '../runtime/index.mjs'
import { encodeSnapshot } from '../sync/index.mjs'
import { command } from '../sim-qa/support.mjs'
import { prepareRestart, executeRestart, confirmRestart, refreshDefendingRestart, refreshFreeKickWall, refreshPenaltyKeeper, signalDelay } from '../restarts/index.mjs'

const zero = () => ({x:0,z:0})
const copy = obj => JSON.parse(JSON.stringify(obj))
const dist = (a,b) => Math.hypot(a.x-b.x,a.z-b.z)

function state(kind,team=0,pos={x:23,z:-3}) {
  const options = {matchId:'C12',seed:42,clubs:['CBA','VGR'],
    settings:{halfSeconds:360,knockout:true,weather:'dry',stadium:'Harbour'}}
  const s = createMatch(options)
  s.players = clubs.slice(0,2).flatMap((club,team) => club.xi.map((id,i) => {
    const {position,role,number,attributes} = club.players.find(p => p.id === id)
    const home = {x:(team ? 1 : -1)*(50-4.9*i),z:i-5}
    return {id,team,position,role,number,attributes,home,pos:{...home},vel:zero(),
      facing:{x:s.attack[team],z:0},stamina:1,balance:1,stride:0,recovery:0,yellow:0,red:false}
  }))
  s.selected = [clubs[0].xi[9],clubs[1].xi[9]]
  s.nextSelected = [clubs[0].xi[10],clubs[1].xi[10]]
  s.phase = kind === 'kickoff' ? 'kickoff' : 'restart'
  s.restart = {kind,team,pos}
  return s
}

function frame(s) {
  s.tick++
  const ctx = {dt:1/60,disciplineEnabled:true,commands:{},contacts:[],touches:[],evidence:[],prevBall:{...s.ball.pos},
    path:[],clubs,rng:()=>0.5,emit(type,data) {
      const event = {id:s.matchId+':'+s.events.length,tick:s.tick,type,...data}
      s.events.push(event)
      return event
    }}
  prepareRestart(s,ctx)
  return ctx
}

function input(s,ctx,action='pass',extra={},id=s.restart.takerId) {
  ctx.commands[id] = {tick:s.tick,seq:s.tick,matchId:s.matchId,move:zero(),
    aim:{x:s.attack[s.restart.team],z:0},action,edge:'release',held:0.3,
    sprint:false,shield:false,assist:0,...extra}
}

for (const kind of ['kickoff','throw','goalKick','corner','direct','indirect','penalty']) {
  test(kind+' permits an immediate legal restart at either end after a physics touch', () => {
    for (const team of [0,1]) for (const attack of [[1,-1],[-1,1]]) {
      const s = state(kind,team)
      s.attack = attack
      const ctx = frame(s)
      const {takerId,keeperId,pos} = s.restart
      assert.equal(s.selected[team],takerId)
      assert.ok(s.players.some(p => p.team === team && p.id === takerId))
      if (kind === 'kickoff') assert.deepEqual(pos,zero())
      if (kind === 'corner') assert.ok(dist(pos,{x:52.5*attack[team],z:-34}) < 1)
      if (kind === 'goalKick') {
        assert.ok(-pos.x*attack[team]>=47 && Math.abs(pos.z)<=9.16)
        assert.equal(takerId,clubs[team].xi[0])
      }
      if (kind === 'throw') assert.deepEqual(pos,{x:23,z:-34})
      if (kind === 'penalty') assert.deepEqual(pos,{x:41.5*attack[team],z:0})
      input(s,ctx)
      const ball = copy(s.ball)
      executeRestart(s,ctx)
      executeRestart(s,ctx)
      assert.equal(ctx.contacts.length,1)
      assert.equal(ctx.contacts[0].playerId,takerId)
      assert.deepEqual(s.ball,ball)
      assert.equal(s.lastTouch,null)
      assert.deepEqual(ctx.touches,[])
      assert.equal(confirmRestart(s,ctx),false)
      stepBall(s,ctx)
      assert.equal(confirmRestart(s,ctx),true)
      assert.equal(s.phase,'live')
      assert.equal(s.restart,null)
      assert.deepEqual(s.lastRestart,{kind,team,pos,takerId,tick:s.tick,t:0,otherTouched:false})
      if (kind==='penalty') assert.equal(effectiveKeeper(s,1-team)?.id,keeperId)
      assert.equal(confirmRestart(s,ctx),false)
      assert.equal(s.events.filter(e=>e.reason === 'taken').length,1)
      stepMatch(s,decide(s,ctx),ctx)
      assert.equal(s.phase,'live')
      assert.ok(s.clock>0)
      assert.deepEqual(s.score,[0,0])
    }
  })
}

test('grounded header and volley requests use shot charge, contact and attribution',()=>{
  for (const team of [0,1]) for (const kind of ['kickoff','direct','indirect','penalty','corner','goalKick']) {
    function launch(action) {
      const s = state(kind,team)
      let ctx = frame(s)
      input(s,ctx,action,{edge:'press',held:0.4})
      assert.equal(executeRestart(s,ctx),null)
      assert.equal(s.restart.charge.action,'shot')
      ctx = frame(s)
      input(s,ctx,action,{held:0,move:{x:0,z:0.25}})
      const contact = executeRestart(s,ctx)
      assert.equal(contact.kind,'shot')
      assert.equal(ctx.contacts.length,1)
      stepBall(s,ctx)
      assert.equal(confirmRestart(s,ctx),true)
      assert.equal(s.lastTouch.kind,'shot')
      assert.equal(s.lastTouch.deliberate,true)
      assert.deepEqual(s.events.filter(e=>e.type==='kick').map(e=>e.kind),['shot'])
      assert.equal(s.lastRestart.kind,kind)
      stepMatch(s,null,ctx)
      assert.equal(s.stats[team].shots,1)
      return {contact,touches:ctx.touches,ball:s.ball}
    }
    const shot = launch('shot')
    for (const action of ['header','volley']) assert.deepEqual(launch(action),shot)
  }
})

test('a grounded kickoff aimed back to either keeper must be played with the feet',()=>{
  for (const team of [0,1]) {
    const s = create({clubs:['CBA','VGR'],matchId:'backpass',seed:42})
    s.restart.team = team
    const z = team ? -0.025 : 0.03
    const aim = {x:-s.attack[team]*Math.sqrt(1-z*z),z}
    while (s.tick<233) {
      const inputs = [null,null]
      if (s.tick>=180) inputs[team] = command(s,team,{action:'header',aim,
        edge:s.tick===180?'press':s.tick===232?'release':'hold',held:(s.tick-179)/60})
      step(s,inputs)
    }
    const keeper = effectiveKeeper(s,team)
    while (s.tick<390 && s.lastTouch.tick===233) step(s)
    assert.equal(s.lastTouch.playerId,keeper.id)
    assert.equal(s.lastTouch.kind,'dribble')
    assert.equal(s.ball.heldBy,null)
  }
})

test('throw-ins stay throws and other grounded restart controls retain their kinds',()=>{
  for (const action of ['pass','driven','through','loft','cross','cutback','oneTwo','placed','power','chip','header','volley']) {
    const throwing = action==='header' || action==='volley'
    const s = state(throwing?'throw':'direct')
    const ctx = frame(s)
    input(s,ctx,action)
    const kind = throwing ? 'throw' : action
    assert.equal(executeRestart(s,ctx).kind,kind)
    stepBall(s,ctx)
    assert.equal(s.lastTouch.kind,kind)
  }
})

test('drop respects the penalty area, four metres, first ground bounce and early interference',()=>{
  const s = state('drop',0,{x:45,z:0})
  s.players.forEach(p => {p.pos = {...s.restart.pos}})
  let ctx = frame(s)
  assert.equal(s.restart.team,1)
  assert.equal(s.restart.takerId,clubs[1].xi[0])
  for (const p of s.players) if (p.id !== s.restart.takerId) assert.ok(dist(p.pos,s.restart.pos)>=4)
  executeRestart(s,ctx)
  assert.deepEqual(ctx.contacts,[])
  const y = s.ball.pos.y
  assert.ok(y>0.11)
  assert.equal(confirmRestart(s,ctx),false)
  s.ball.pos.y = y/2
  ctx = frame(s)
  assert.equal(s.ball.pos.y,y/2)
  executeRestart(s,ctx)
  ctx.touches.push({t:0.12,playerId:s.restart.takerId})
  assert.equal(confirmRestart(s,ctx),false)
  assert.equal(s.events.at(-1).reason,'dropTouchedEarly')
  ctx = frame(s)
  executeRestart(s,ctx)
  assert.equal(s.ball.pos.y,y)
  for (let i=0;i<45;i++) {
    stepBall(s,ctx)
    if (confirmRestart(s,ctx)) break
    ctx = frame(s)
    executeRestart(s,ctx)
  }
  assert.ok(ctx.path.some(sample => sample.pos.y<=0.11001))
  assert.ok(s.lastRestart.t>0 && s.lastRestart.t<=1)
  assert.equal(s.lastTouch,null)
  assert.equal(s.phase,'live')
})

for (const team of [0,1]) {
  const field = team ? 'VGR-ves' : 'CBA-kav'
  const reserve = team ? 'VGR-cor' : 'CBA-nor'
  function areaDrop(dismissed=true,period=1) {
    const s = kickoffVacancy(team,dismissed?[team]:[],period)
    s.phase = 'restart'
    s.restart = {kind:'drop',team,pos:{x:-45*s.attack[team],z:3}}
    s.players.find(p=>p.id===field).pos = {...s.restart.pos}
    return s
  }

  test('area drop for team '+team+' prefers the acting keeper to nearby or nominated players',()=>{
    for (const period of [1,2]) for (const dismissed of [false,true]) {
      for (const nominee of [undefined,field,clubs[team].xi[0]]) {
        const s = areaDrop(dismissed,period)
        const keeper = effectiveKeeper(s,team)
        if (nominee) s.restart.takerId = nominee
        step(s)
        assert.equal(s.restart.takerId,keeper.id)
        assert.equal(s.selected[team],keeper.id)
        assert.ok(dist(keeper.pos,s.restart.pos)<1)
        for (const p of s.players) if (!p.red && p!==keeper) assert.ok(dist(p.pos,s.restart.pos)>=4)
      }
    }
  })

  for (const replaceKeeper of [false,true]) {
    test('area drop for team '+team+' updates during descent when replacing '+(replaceKeeper?'keeper':'outfielder'),()=>{
      const s = areaDrop()
      const former = effectiveKeeper(s,team)
      s.restart.takerId = former.id
      while (s.tick<3) step(s)
      const before = structuredClone(s.restart)
      const ball = structuredClone(s.ball)
      assert.equal(before.released,true)
      const outId = replaceKeeper ? former.id : field
      assert.ok(message(s,team,{v:1,type:'tactics',matchId:s.matchId,seq:1,outId,inId:reserve}).ok)
      assert.deepEqual(s.restart,{...before,takerId:reserve})
      assert.equal(s.selected[team],reserve)
      assert.notEqual(s.nextSelected[team],reserve)
      assert.ok(dist(effectiveKeeper(s,team).pos,s.restart.pos)<1)
      if (!replaceKeeper) {
        assert.ok(dist(former.pos,s.restart.pos)>=4)
        assert.equal(former.keeper,undefined)
      }
      assert.deepEqual(s.ball,ball)
      const restored = structuredClone(s)
      refreshDefendingRestart(s,former.id,team)
      assert.deepEqual(s,restored)
      while (s.restart && s.tick<35) step(s)
      assert.equal(s.phase,'live')
      assert.equal(s.lastRestart.tick,28)
      assert.equal(s.lastRestart.takerId,reserve)
      assert.equal(s.lastRestart.dropFirstPlayerId,undefined)
      assert.equal(s.lastRestart.otherTouched,false)
      assert.equal(s.lastTouch,null)
      assert.deepEqual(s.events.filter(e=>e.type==='restart').map(e=>e.reason),['ready','taken'])
    })
  }

  test('area drop for team '+team+' can change stand-ins without creating a touch',()=>{
    for (const tick of [3,27]) for (const injured of [false,true]) {
      const s = areaDrop()
      while (s.tick<tick) step(s)
      const control = structuredClone(s)
      const former = effectiveKeeper(s,team)
      if (injured) assert.ok(recordInjury(s,{playerId:former.id,reason:'knock'}))
      else former.red = true
      const next = effectiveKeeper(s,team)
      assert.notEqual(next.id,former.id)
      while (s.tick<28) {
        assert.equal(s.restart.preparedTick,1)
        step(s)
        step(control)
        assert.deepEqual(s.ball,control.ball)
      }
      assert.equal(s.lastRestart.tick,28)
      assert.equal(s.lastRestart.t,control.lastRestart.t)
      assert.equal(s.lastRestart.takerId,next.id)
      assert.equal(s.lastTouch,null)
      if (injured) assert.ok(dist(former.pos,s.lastRestart.pos)>=4)

      // Let a different player reach the ball first after it lands.
      const first = s.players.find(p=>p.id===(team?'VGR-mor':'CBA-yul'))
      const sign = s.attack[team]
      next.pos = {x:-51*sign,z:0}
      first.pos = {x:s.ball.pos.x-0.5*sign,z:s.ball.pos.z}
      first.facing = {x:sign,z:0}
      s.selected[team] = first.id
      const inputs = [null,null]
      inputs[team] = command(s,team,{action:'power',edge:'release',held:0.85,aim:{x:sign,z:0.08}})
      step(s,inputs)
      assert.equal(s.lastTouch.playerId,first.id)
      assert.equal(s.lastRestart.dropFirstPlayerId,first.id)
      assert.equal(s.lastRestart.otherTouched,false)
    }
  })

  test('area drop for team '+team+' repairs a stale restored nominee without restarting the fall',()=>{
    const s = areaDrop()
    step(s)
    s.restart.takerId = field
    const ball = structuredClone(s.ball)
    frame(s)
    assert.equal(s.restart.takerId,effectiveKeeper(s,team).id)
    assert.equal(s.restart.preparedTick,1)
    assert.deepEqual(s.ball,ball)
  })

  test('outside the area a drop for team '+team+' keeps its outfield nominee',()=>{
    for (const [x,z] of [[35.99,3],[45,20.17]]) {
      const s = areaDrop()
      s.restart.pos = {x:-x*s.attack[team],z}
      s.restart.takerId = field
      step(s)
      const previous = effectiveKeeper(s,team).id
      assert.ok(message(s,team,{v:1,type:'tactics',matchId:s.matchId,seq:1,outId:previous,inId:reserve}).ok)
      assert.equal(refreshDefendingRestart(s,previous,team),false)
      step(s)
      assert.equal(s.restart.takerId,field)
      assert.equal(s.selected[team],field)
    }
  })
}

for (const kind of ['throw','goalKick']) {
  test(kind+' delay starts on signal and expires at exactly 300 ticks, even on release',()=>{
    const s = state(kind,1,{x:49,z:-7})
    s.lifecycle.started = true
    s.settings.halfSeconds = 15
    let ctx = frame(s)
    executeRestart(s,ctx)
    assert.equal(evaluateFouls(s,ctx),null)
    assert.equal(s.discipline.countdown,null)
    ctx = frame(s)
    assert.equal(signalDelay(s,ctx),true)
    const start = s.tick
    for (let i=0;i<300;i++) {
      if (i) ctx = frame(s)
      if (i===120) assert.equal(signalDelay(s,ctx),false)
      executeRestart(s,ctx)
      stepBall(s,ctx)
      confirmRestart(s,ctx)
      const foul = evaluateFouls(s,ctx)
      assert.equal(foul,null)
      stepMatch(s,decide(s,ctx,null,foul),ctx)
      assert.deepEqual(s.discipline.countdown,{kind,team:1,seconds:5-Math.floor(i/60)})
      assert.equal(s.restart.team,1)
    }
    ctx = frame(s)
    input(s,ctx)
    executeRestart(s,ctx)
    assert.deepEqual(ctx.contacts,[])
    assert.equal(s.tick-start,300)
    assert.equal(s.clock,900)
    assert.equal(s.added,900)
    assert.equal(s.events.filter(e=>e.reason === 'unfairDelay').length,1)
    stepBall(s,ctx)
    assert.equal(confirmRestart(s,ctx),false)
    const foul = evaluateFouls(s,ctx)
    assert.equal(foul.reason,'restart delay')
    assert.equal(s.discipline.countdown,null)
    assert.equal(s.restart.team,1)
    const decision = decide(s,ctx,null,foul)
    assert.equal(decision?.type,'restart')
    stepMatch(s,decision,ctx)
    assert.equal(s.restart.team,0)
    assert.equal(s.restart.kind,kind === 'throw' ? 'throw' : 'corner')
    ctx = frame(s)
    assert.deepEqual(s.restart.pos,kind === 'throw' ? {x:49,z:-34} : {x:52,z:-33.5})
    input(s,ctx)
    executeRestart(s,ctx)
    stepBall(s,ctx)
    assert.equal(confirmRestart(s,ctx),true)
    assert.equal(s.lastRestart.team,0)
  })

  test(kind+' may be taken on the final tick of an automatic referee signal',()=>{
    const s = state(kind)
    executeRestart(s,frame(s))
    s.tick += 479
    const signal = frame(s)
    executeRestart(s,signal)
    assert.equal(evaluateFouls(s,signal),null)
    assert.equal(s.discipline.countdown.seconds,5)
    s.tick += 298
    const ctx = frame(s)
    input(s,ctx)
    executeRestart(s,ctx)
    assert.equal(s.restart.taking,true)
    stepBall(s,ctx)
    assert.equal(confirmRestart(s,ctx),true)
    assert.equal(evaluateFouls(s,ctx),null)
    assert.equal(s.discipline.countdown,null)
  })
}

const impact = kind => ({kind,tick:0,dx:1,dz:0,strength:0.9,durationTicks:60})

test('a fallen taker can take an immediate free kick only after placement',()=>{
  const s = state('direct')
  const taker = s.players[9]
  s.restart.takerId = taker.id
  taker.impact = impact('fall')
  taker.recovery = 0.8
  taker.yellow = 1
  const injured = s.players[1]
  recordInjury(s,{playerId:injured.id,reason:'strain'})
  injured.impact = impact('fall')
  injured.recovery = 0.6
  const before = structuredClone({injured,personnel:s.personnel})
  s.phase = 'stoppage'
  const ctx = frame(s)
  input(s,ctx)
  s.phase = 'restart'
  assert.equal(executeRestart(s,ctx),null)
  assert.deepEqual(ctx.contacts,[])
  assert.equal(taker.recovery,0.8)
  assert.deepEqual(taker.impact,impact('fall'))

  prepareRestart(s,ctx)
  assert.equal(Object.hasOwn(taker,'impact'),false)
  assert.equal(taker.recovery,0)
  assert.equal(taker.yellow,1)
  assert.equal(executeRestart(s,ctx).playerId,taker.id)
  stepBall(s,ctx)
  assert.equal(confirmRestart(s,ctx),true)
  assert.equal(taker.recovery,0.2)
  assert.deepEqual({injured,personnel:s.personnel},before)
})

test('restart corrections clear impact only on placed players and preserve unrelated recovery',()=>{
  const s = state('throw')
  const [keeper,defender] = s.players.filter(p=>p.team===1)
  keeper.impact = impact('fall')
  keeper.recovery = 0.7
  defender.impact = impact('stumble')
  defender.recovery = 0.3
  const ctx = frame(s)
  assert.deepEqual(defender.impact,impact('stumble'))
  defender.pos = {...s.restart.pos}
  executeRestart(s,ctx)
  assert.equal(Object.hasOwn(defender,'impact'),false)
  assert.equal(defender.recovery,0.3)
  assert.deepEqual(keeper.impact,impact('fall'))
  assert.equal(keeper.recovery,0.7)
  s.phase = 'live'
  s.restart = null
  const players = structuredClone(s.players)
  const live = frame(s)
  executeRestart(s,live)
  confirmRestart(s,live)
  assert.deepEqual(s.players,players)
})

test('an unplaced player keeps the original impact through stoppage and throw-in',()=>{
  const s = state('throw')
  s.phase = 'stoppage'
  const keeper = s.players.find(p=>p.team===1 && p.position==='GK')
  const fall = impact('fall')
  keeper.impact = {...fall}
  keeper.recovery = 0.8
  const lastActiveTick = fall.tick + fall.durationTicks - 1
  while (s.tick < lastActiveTick) {
    const ctx = frame(s)
    if (s.tick === lastActiveTick) input(s,ctx)
    executeRestart(s,ctx)
    stepBall(s,ctx)
    confirmRestart(s,ctx)
    stepMatch(s,decide(s,ctx,null,evaluateFouls(s,ctx)),ctx)
    assert.deepEqual(keeper.impact,fall)
    assert.equal(keeper.recovery,0.8)
  }
  assert.equal(s.phase,'live')
  assert.equal(s.lastRestart.kind,'throw')
})

test('shoot-out placement clears impacts and matches the unaffected lineup',()=>{
  const clean = tiedAfterExtraTime()
  // An unrelated cooldown on a player without an impact must survive placement.
  clean.players[0].recovery = 0.3
  const s = structuredClone(clean)
  for (const [i,p] of s.players.entries()) {
    if (i===0) continue
    p.impact = impact(['slide','fall','pressure','stumble'][i%4])
    if (i%4<2) p.recovery = 0.8
  }
  frame(clean)
  frame(s)
  assert.equal(clean.players[0].recovery,0.3)
  assert.deepEqual(s,clean)
  assert.ok(clean.players.every(p=>!Object.hasOwn(p,'impact')))
})

test('kickoff, goal kick, throw and corner positions remain legal after movement',()=>{
  for (const kind of ['kickoff','goalKick','throw','corner']) {
    const s = state(kind)
    const ctx = frame(s)
    for (const p of s.players) p.pos = {...s.restart.pos}
    executeRestart(s,ctx)
    for (const p of s.players) {
      if (kind === 'kickoff' && p.id !== s.restart.takerId) assert.ok(p.pos.x*s.attack[p.team]<=0)
      if (!p.team) continue
      if (kind === 'goalKick') assert.ok(p.pos.x > -36 || Math.abs(p.pos.z)>20.16)
      if (kind === 'kickoff') assert.ok(dist(p.pos,zero())>=9.15)
      if (kind === 'corner') assert.ok(dist(p.pos,{x:52.5,z:-34})>=10.15)
      if (kind === 'throw') assert.ok(dist(p.pos,s.restart.pos)>=2)
    }
  }
})

test('free kicks respect wall clearance, goal-line exception and penalty area exclusion',()=>{
  for (const [kind,x] of [['direct',25],['indirect',51],['direct',-38]]) {
    const s = state(kind,0,{x,z:0})
    const ctx = frame(s)
    const r = s.restart
    if (kind === 'indirect') assert.equal(r.pos.x,47)
    if (x>0) assert.equal(r.wall.length,3)
    for (const p of s.players) p.pos = {...(r.wall[0]?.pos ?? r.pos)}
    executeRestart(s,ctx)
    for (const p of s.players) {
      if (p.team === 0) {
        for (const w of r.wall) assert.ok(dist(p.pos,w.pos)>=1)
      } else {
        assert.ok(dist(p.pos,r.pos)>=9.15 || (p.pos.x===52.5 && Math.abs(p.pos.z)<=3.66))
        if (x<0) assert.ok(p.pos.x>-36)
      }
    }
  }
})

/** @import {Player, State, Touch} from '../contracts/index.mjs' */
/** @import {PendingRestart} from '../restarts/index.mjs' */
/** @typedef {NonNullable<State['lastRestart']>} TakenRestart */
for (const team of /** @type {const} */ ([0,1])) {
  const sign = team ? -1 : 1
  for (const kind of ['direct','indirect']) {
    test(kind+' in the own box keeps the assigned taker clear of teammates for team '+team,()=>{
      for (const [x,z,kx,kz] of [[48.868211,-1.382,49.388252,-1.343101],
        [47.080475,-0.028207,47.577823,0],[48.800133,-1.438939,49.42,-1.39]]) {
        const mark = {x:-sign*x,z:sign*z}
        const s = state(kind,team,{...mark})
        const [keeper,taker] = s.players.filter(p=>p.team===team)
        keeper.pos = {x:-sign*kx,z:sign*kz}
        taker.pos = {x:mark.x+sign*2,z:mark.z}
        const other = s.players.find(p=>p.team===team && p.position==='FW')
        const before = structuredClone(other)
        for (let tick=1;tick<=61;tick++) {
          const ctx = Object.assign(frame(s),{tick:s.tick})
          const pending = /** @type {PendingRestart} */ (s.restart)
          assert.deepEqual(pending.pos,mark)
          assert.equal(pending.preparedTick,1)
          assert.equal(pending.takerId,taker.id)
          assert.ok(Math.abs(dist(taker.pos,mark)-0.52)<1e-9)
          assert.ok(dist(taker.pos,keeper.pos)>=0.56)
          // Movement between prepare and execute can bring a teammate back in.
          if (tick===30 || tick===61) keeper.pos = {...taker.pos}
          input(s,ctx,'pass',{edge:tick===1?'press':tick===61?'release':'hold',
            aim:{x:sign,z:tick%2?0.25:-0.25},held:0.1})
          executeRestart(s,ctx)
          assert.ok(dist(taker.pos,keeper.pos)>=0.56)
          assert.deepEqual(other,before)
          assert.equal(ctx.contacts.length,Number(tick===61))
          if (tick===61) {
            stepBall(s,ctx)
            assert.equal(confirmRestart(s,ctx),true)
            const taken = /** @type {TakenRestart} */ (s.lastRestart)
            assert.equal(/** @type {Touch} */ (s.lastTouch).playerId,taker.id)
            assert.equal(taken.tick,61)
            assert.deepEqual(taken.pos,mark)
          }
        }
      }
    })
  }

  test('own-area free kick on team '+team+' keeps AI release and keeper fallback timing',()=>{
    for (const keeperTakes of [false,true]) {
      const s = freeKick(team,'direct',false)
      const [keeper,defender] = s.players.filter(p=>p.team===team)
      const taker = keeperTakes ? keeper : defender
      const mark = {x:-sign*47.080475,z:sign*0.028207}
      s.restart = {kind:'direct',team,pos:{...mark},takerId:taker.id}
      const other = keeperTakes ? defender : keeper
      other.pos = {x:-sign*47.577823,z:0}
      const release = keeperTakes ? 61 : 1
      while (s.tick<release) {
        step(s,[null,null],[false,false])
        assert.ok(dist(keeper.pos,defender.pos)>=0.56)
        if (s.tick<release) assert.equal(/** @type {PendingRestart} */ (s.restart).takerId,taker.id)
      }
      assert.equal(s.phase,'live')
      const touch = /** @type {Touch} */ (s.lastTouch)
      assert.deepEqual(/** @type {TakenRestart} */ (s.lastRestart).pos,mark)
      assert.equal(touch.playerId,taker.id)
      assert.equal(touch.tick,release)
      assert.equal(s.events.filter(e=>e.type==='kick').length,1)
    }
  })

  test('own-area free kick on team '+team+' keeps a crowded quick delivery on the pitch and clear of posts',()=>{
    for (const [x,z] of [[52.48,0],[51.92,pitch.postZ],[52.27,-pitch.postZ]]) {
      const mark = {x:-sign*x,z:sign*z}
      const s = state('direct',team,{...mark})
      const own = s.players.filter(p=>p.team===team)
      for (const p of own) p.pos = {...mark}
      if (x===51.92) own[0].pos.x = -sign*pitch.postX
      const ctx = Object.assign(frame(s),{tick:s.tick})
      const pending = /** @type {PendingRestart} */ (s.restart)
      const taker = /** @type {Player} */ (own.find(p=>p.id===pending.takerId))
      assert.ok(Math.abs(dist(taker.pos,mark)-0.52)<1e-9)
      for (const [i,p] of own.entries()) {
        assert.ok(Math.abs(p.pos.x)<=pitch.halfLength && Math.abs(p.pos.z)<=pitch.halfWidth)
        assert.ok(Math.hypot(Math.abs(p.pos.x)-pitch.postX,Math.abs(p.pos.z)-pitch.postZ)>=0.28+pitch.postRadius)
        for (const q of own.slice(i+1)) assert.ok(dist(p.pos,q.pos)>=0.56)
      }
      const placed = structuredClone(own)
      input(s,ctx,'pass',{held:0.1})
      executeRestart(s,ctx)
      assert.deepEqual(own,placed)
      assert.equal(ctx.contacts.length,1)
      stepBall(s,ctx)
      assert.equal(confirmRestart(s,ctx),true)
      assert.equal(/** @type {Touch} */ (s.lastTouch).playerId,taker.id)
      assert.deepEqual(/** @type {TakenRestart} */ (s.lastRestart).pos,mark)
    }
  })
}

function freeKick(team,kind,dismissed=true) {
  const s = create({clubs:['CBA','VGR'],matchId:'wall',seed:42})
  s.phase = 'restart'
  s.lifecycle.started = true
  s.restart = {kind,team,pos:{x:35*s.attack[team],z:0}}
  if (dismissed) effectiveKeeper(s,1-team).red = true
  return s
}

for (const team of [0,1]) {
  const defending = 1-team
  const reserve = team ? 'CBA-nor' : 'VGR-cor'
  const outId = team ? 'CBA-orl' : 'VGR-ves'
  const goal = {x:team ? -51 : 51,z:0}
  for (const kind of ['corner','throw','kickoff','goalKick','drop']) {
    test(kind+' keeper handover before and after preparation against team '+team,()=>{
      for (const prepared of [false,true]) {
        const s = freeKick(team,kind)
        const former = effectiveKeeper(s,defending)
        former.pos = {...goal}
        s.restart.pos = {x:35*s.attack[team],z:kind==='drop'?0:34}
        s.phase = prepared ? (kind==='kickoff'?'kickoff':'restart') :
          (kind==='kickoff'?'goal':'stoppage')
        if (prepared) {
          const ctx = frame(s)
          if (kind!=='drop') {
            input(s,ctx,'pass',{edge:'hold',held:0.25})
            executeRestart(s,ctx)
            assert.equal(s.restart.charge.held,0.25)
          }
        }
        const slot = {...s.players.find(p=>p.id===outId).pos}
        former.keeper = {dive:true}
        const field = prepared ? 'selected' : 'nextSelected'
        const other = prepared ? 'nextSelected' : 'selected'
        s[field][defending] = outId
        s[other][defending] = team ? 'CBA-kav' : 'VGR-yel'
        const before = structuredClone(s.restart)
        assert.ok(substitute(s,defending,outId,reserve,{clubs,dt:1/60,emit(){}}).ok)
        const otherSelection = [...s[other]]
        assert.ok(refreshDefendingRestart(s,former.id))
        assert.deepEqual(s.restart,before)
        assert.deepEqual(s[other],otherSelection)
        assert.equal(s[field][defending],former.id)
        assert.equal(former.keeper,undefined)
        assert.deepEqual(former.pos,slot)
        assert.deepEqual(effectiveKeeper(s,defending).pos,goal)
        const restored = structuredClone(s)
        refreshDefendingRestart(s,former.id)
        assert.deepEqual(s,restored)
        s.phase = kind==='kickoff'?'kickoff':'restart'
        frame(s)
        assert.deepEqual(former.pos,slot)
        assert.deepEqual(effectiveKeeper(s,defending).pos,goal)
        if (prepared) assert.deepEqual(s.restart,before)
        if (kind==='corner' || kind==='throw') {
          for (let i=0;i<60;i++) step(s)
          assert.equal(s.restart.kind,kind)
          assert.deepEqual(effectiveKeeper(s,defending).pos,goal)
          assert.deepEqual(s.restart.charge,before.charge)
        }
      }
    })
  }

  for (const kind of ['corner','throw']) {
    test(kind+' delayed keeper admitted at the next qualifying stoppage against team '+team,()=>{
      const s = freeKick(team,kind)
      const former = effectiveKeeper(s,defending)
      former.pos = {...goal}
      const slot = {...s.players.find(p=>p.id===outId).pos}
      s.tick = 605
      const ctx = frame(s)
      ctx.substitutionSignal = {tick:1}
      assert.ok(substitute(s,defending,outId,reserve,ctx).ok)
      assert.equal(s.personnel[defending].waiting.length,1)
      assert.equal(refreshDefendingRestart(s,former.id),false)
      assert.equal(effectiveKeeper(s,defending).id,former.id)
      s.phase = 'live'
      s.restart = null
      for (let i=0;i<3600;i++) stepMatch(s,null,frame(s))
      assert.equal(s.personnel[defending].waiting.length,1)
      const previous = effectiveKeeper(s,defending).id
      const restart = {kind,team,pos:{x:35*s.attack[team],z:34}}
      stepMatch(s,{type:'restart',reason:'out',team,restart},frame(s))
      assert.equal(s.phase,'stoppage')
      assert.equal(s.personnel[defending].waiting.length,0)
      assert.equal(effectiveKeeper(s,defending).id,reserve)
      assert.ok(refreshDefendingRestart(s,previous))
      assert.deepEqual(s.restart,restart)
      assert.deepEqual(former.pos,slot)
      assert.deepEqual(effectiveKeeper(s,defending).pos,goal)
      const snapshot = structuredClone(s)
      refreshDefendingRestart(s,previous)
      assert.deepEqual(s,snapshot)
      for (let i=0;i<31;i++) step(s)
      assert.equal(s.restart.preparedTick,s.tick)
      assert.deepEqual(effectiveKeeper(s,defending).pos,goal)
      assert.deepEqual(former.pos,slot)
    })
  }
}

function kickoffVacancy(team, sides, period=1) {
  const s = create({clubs:['CBA','VGR'],matchId:'kickoff',seed:42})
  s.phase = 'goal'
  s.lifecycle.started = true
  s.restart = {kind:'kickoff',team,pos:zero()}
  if (period===2) {
    s.period = 2
    s.attack = [-1,1]
    for (const p of s.players) {
      p.home.x *= -1
      p.pos.x *= -1
    }
  }
  for (const side of sides) {
    effectiveKeeper(s,side).red = true
    effectiveKeeper(s,side).pos = {x:-51*s.attack[side],z:0}
  }
  return s
}

for (const team of [0,1]) {
  test('kickoff taker side '+team+' can replace its keeper before or during a charge',()=>{
    for (const period of [1,2]) for (const prepared of [false,true]) {
      const s = kickoffVacancy(team,[team],period)
      const former = effectiveKeeper(s,team)
      const goal = {...former.pos}
      const outId = team ? 'VGR-hal' : 'CBA-pav'
      const inId = team ? 'VGR-cor' : 'CBA-nor'
      if (prepared) {
        s.phase = 'kickoff'
        const inputs = [null,null]
        inputs[team] = command(s,team,{action:'pass',edge:'press',held:0.15})
        step(s,inputs)
        assert.equal(s.restart.charge.held,0.15)
        assert.equal(s.selected[team],s.restart.takerId)
      }
      const field = prepared ? 'nextSelected' : 'selected'
      s[field][team] = outId
      const slot = {...s.players.find(p=>p.id===outId).pos}
      const before = structuredClone(s.restart)
      const picks = {selected:[...s.selected],nextSelected:[...s.nextSelected]}
      picks[field][team] = former.id
      former.keeper = {dive:true}
      assert.ok(message(s,team,{v:1,type:'tactics',matchId:s.matchId,seq:1,outId,inId}).ok)
      const others = structuredClone(s.players.filter(p=>p.team!==team))
      refreshDefendingRestart(s,former.id,team)
      assert.deepEqual(effectiveKeeper(s,team).pos,goal)
      assert.deepEqual(former.pos,slot)
      assert.equal(former.keeper,undefined)
      assert.deepEqual(s.restart,before)
      assert.deepEqual(s.selected,picks.selected)
      assert.deepEqual(s.nextSelected,picks.nextSelected)
      assert.deepEqual(s.players.filter(p=>p.team!==team),others)
      const restored = structuredClone(s)
      refreshDefendingRestart(s,former.id,team)
      assert.deepEqual(s,restored)
      if (prepared) {
        step(s)
        assert.equal(s.restart.takerId,before.takerId)
        assert.equal(s.restart.preparedTick,before.preparedTick)
        assert.deepEqual(s.restart.charge,before.charge)
      }
    }
  })

  test('goal admits waiting keepers for kickoff team '+team+' alone or alongside opponents',()=>{
    for (const sides of [[team],[team,1-team]]) {
      const s = kickoffVacancy(team,sides)
      s.tick = 602
      const previous = []
      for (const side of sides) {
        const outId = side ? 'VGR-ves' : 'CBA-ban'
        const inId = side ? 'VGR-cor' : 'CBA-nor'
        const former = effectiveKeeper(s,side)
        const slot = {...s.players.find(p=>p.id===outId).pos}
        assert.ok(substitute(s,side,outId,inId,{clubs,dt:1/60,emit(){},substitutionSignal:{tick:1}}).ok)
        s.personnel[side].waiting[0].elapsed = 60-1/60
        previous.push({side,former,slot,inId})
      }
      s.phase = 'live'
      s.restart = null
      const sign = -s.attack[team]
      s.ball.pos = {x:52.59*sign,y:0.6,z:2}
      s.ball.vel = {x:6*sign,y:0,z:0}
      // The same goal at the whistle admits the reserve but awards no kickoff.
      if (sides.length===1) {
        const ending = structuredClone(s)
        ending.clock = 2699.99
        step(ending)
        assert.equal(ending.phase,'goal')
        assert.equal(ending.restart,null)
        assert.equal(effectiveKeeper(ending,team).id,previous[0].inId)
        const snapshot = structuredClone(ending)
        assert.equal(refreshDefendingRestart(ending,previous[0].former.id,team),false)
        assert.deepEqual(ending,snapshot)
        for (let i=0;i<180;i++) step(ending)
        assert.equal(ending.phase,'halftime')
      }
      step(s)
      assert.equal(s.tick,603)
      assert.equal(s.phase,'goal')
      assert.deepEqual(s.restart,{kind:'kickoff',team,pos:zero()})
      for (const {side,former,slot,inId} of previous) {
        assert.equal(s.personnel[side].waiting.length,0)
        assert.equal(effectiveKeeper(s,side).id,inId)
        refreshDefendingRestart(s,former.id,side)
        assert.deepEqual(former.pos,slot)
        assert.ok(dist(effectiveKeeper(s,side).pos,{x:-51*s.attack[side],z:0})<0.01)
      }
      const restored = structuredClone(s)
      for (const {side,former} of previous) refreshDefendingRestart(s,former.id,side)
      assert.deepEqual(s,restored)
      while (s.tick<802) step(s)
      assert.equal(s.phase,'kickoff')
      assert.equal(s.restart.preparedTick,784)
      for (const {side} of previous) {
        assert.deepEqual(effectiveKeeper(s,side).pos,effectiveKeeper(restored,side).pos)
      }
    }
  })
}

for (const team of [0,1]) {
  const inId = team ? 'VGR-cor' : 'CBA-nor'
  const winger = team ? 'VGR-mor' : 'CBA-orl'
  const sign = team ? -1 : 1
  for (const kind of ['corner','throw','direct','indirect','goalKick','penalty','kickoff','drop']) {
    test(kind+' taking team '+team+' keeps its goal covered when the taker stays or leaves',()=>{
      for (const replace of [false,true]) {
        const s = kickoffVacancy(team,[team])
        const former = effectiveKeeper(s,team)
        const goal = {...former.pos}
        const takerId = kind==='goalKick' ? former.id : team ? 'VGR-ves' : 'CBA-ban'
        s.phase = kind==='kickoff' ? 'kickoff' : 'restart'
        s.restart = {kind,team,takerId,pos:{x:35*sign,z:kind==='corner'?34:0}}
        s.players.find(p=>p.id===winger).pos = {x:39*sign,z:7}
        const ctx = frame(s)
        if (kind!=='drop') {
          input(s,ctx,'pass',{edge:'hold',held:0.25})
          executeRestart(s,ctx)
          assert.equal(s.restart.charge.held,0.25)
        }
        for (const w of s.restart.wall ?? []) {
          w.pos.z += 0.4
          s.players.find(p=>p.id===w.id).pos = {...w.pos}
        }
        const outId = replace ? takerId : winger
        s.nextSelected[team] = winger
        const spot = {...s.players.find(p=>p.id===takerId).pos}
        const before = structuredClone(s.restart)
        const opponents = structuredClone(s.players.filter(p=>p.team!==team))
        assert.ok(message(s,team,{v:1,type:'tactics',matchId:s.matchId,seq:1,outId,inId}).ok)
        refreshDefendingRestart(s,former.id,team)
        const keeper = effectiveKeeper(s,team)
        const next = s.restart.takerId
        assert.equal(keeper.id,inId)
        assert.ok(next && next!==outId)
        assert.equal(s.selected[team],next)
        assert.notEqual(s.nextSelected[team],next)
        assert.notEqual(s.nextSelected[team],inId)
        assert.deepEqual(s.players.find(p=>p.id===next).pos,spot)
        if (kind==='goalKick' && replace) assert.equal(next,inId)
        else assert.deepEqual(keeper.pos,goal)
        if (replace) {
          before.takerId = next
          delete before.charge
        }
        assert.deepEqual(s.restart,before)
        assert.deepEqual(s.players.filter(p=>p.team!==team),opponents)
        const restored = structuredClone(s)
        refreshDefendingRestart(s,former.id,team)
        assert.deepEqual(s,restored)
        const inputs = [null,null]
        if (kind!=='drop') inputs[team] = command(s,team,{action:'pass',edge:'release',held:0.15,
          aim:kind==='corner'?{x:-0.5*sign,z:-1}:{x:sign,z:0}})
        step(s,inputs)
        if (kind==='drop') for (let i=0;s.restart && i<40;i++) step(s)
        assert.equal(s.phase,'live')
        assert.equal(s.lastRestart.takerId,next)
        assert.equal(s.events.filter(e=>e.reason==='taken').length,1)
        if (keeper.id!==next) assert.deepEqual(keeper.pos,goal)
      }
    })
  }

  for (const kind of ['corner','throw','goalKick']) {
    test(kind+' actual admission restores the taking keeper for team '+team+' before preparation',()=>{
      const s = kickoffVacancy(team,[team])
      const former = effectiveKeeper(s,team)
      s.tick = 602
      assert.ok(substitute(s,team,winger,inId,{clubs,dt:1/60,emit:assert.fail,substitutionSignal:{tick:1}}).ok)
      s.personnel[team].waiting[0].elapsed = 60-1/60
      s.phase = 'live'
      s.restart = null
      const end = kind==='goalKick' ? -sign : sign
      s.ball.pos = kind==='throw' ? {x:20*sign,y:0.2,z:34.09} : {x:52.59*end,y:0.2,z:12}
      s.ball.vel = kind==='throw' ? {x:0,y:0,z:5} : {x:5*end,y:0,z:0}
      s.lastTouch = {kind:'dribble',playerId:effectiveKeeper(s,1-team).id,team:1-team,
        pos:{...s.ball.pos},tick:601,t:1,deliberate:true,save:false}
      step(s)
      assert.equal(s.phase,'stoppage')
      assert.equal(s.restart.kind,kind)
      assert.equal(s.restart.team,team)
      assert.equal(s.personnel[team].waiting.length,0)
      const before = structuredClone(s.restart)
      refreshDefendingRestart(s,former.id,team)
      assert.deepEqual(s.restart,before)
      const keeper = effectiveKeeper(s,team)
      assert.equal(keeper.id,inId)
      assert.ok(dist(keeper.pos,{x:-51*sign,z:0})<0.1)
      const restored = structuredClone(s)
      refreshDefendingRestart(s,former.id,team)
      assert.deepEqual(s,restored)
      for (let i=0;i<31;i++) step(s)
      assert.equal(s.restart.preparedTick,s.tick)
      if (kind==='goalKick') assert.equal(s.restart.takerId,inId)
      else assert.deepEqual(keeper.pos,effectiveKeeper(restored,team).pos)
    })
  }
}

test('a departing penalty taker clears only their charge when neither keeper changes',()=>{
  const s = freeKick(0,'penalty',false)
  s.restart.takerId = 'CBA-pav'
  const ctx = frame(s)
  const {takerId,keeperId} = s.restart
  input(s,ctx,'rush',{edge:'press',aim:{x:0,z:-1}},keeperId)
  input(s,ctx,'shot',{edge:'hold',held:0.6})
  executeRestart(s,ctx)
  const before = structuredClone(s.restart)
  assert.equal(before.dive,-1)
  assert.equal(before.charge.held,0.6)
  const keeper = effectiveKeeper(s,0)
  const best = s.players.filter(p=>p.team===0 && p.id!==takerId)
    .sort((a,b)=>b.attributes.shooting+b.attributes.composure-a.attributes.shooting-a.attributes.composure)[0]
  s.nextSelected[0] = best.id
  assert.ok(substitute(s,0,takerId,'CBA-fel',ctx).ok)
  assert.ok(refreshDefendingRestart(s,keeper.id,0))
  assert.equal(s.selected[0],best.id)
  assert.notEqual(s.nextSelected[0],keeper.id)
  assert.notEqual(s.nextSelected[0],best.id)
  delete before.charge
  before.takerId = best.id
  assert.deepEqual(s.restart,before)
  assert.ok(s.players.find(p=>p.id==='CBA-fel').pos.x<36)
  assert.equal(refreshDefendingRestart(s,keeper.id,0),false)
})

test('explicit taking-side refresh respects release',()=>{
  const s = kickoffVacancy(0,[0])
  const former = effectiveKeeper(s,0)
  assert.ok(substitute(s,0,'CBA-pav','CBA-nor',{clubs,dt:1/60,emit(){}}).ok)
  for (const kind of ['corner','throw','direct','indirect','goalKick','drop','penalty','kickoff']) {
    s.phase = kind==='kickoff' ? 'kickoff' : 'restart'
    s.restart = {kind,team:0,pos:zero(),preparedTick:1,released:true}
    const snapshot = structuredClone(s)
    assert.equal(refreshDefendingRestart(s,former.id,0),false)
    assert.deepEqual(s,snapshot)
  }
})

test('a released or inactive restart cannot swap the keeper',()=>{
  const s = freeKick(0,'throw')
  const former = effectiveKeeper(s,1)
  former.pos = {x:51,z:0}
  frame(s)
  assert.ok(substitute(s,1,'VGR-ves','VGR-cor',{clubs,dt:1/60,emit(){}}).ok)
  for (const phase of ['live','fulltime','restart']) {
    s.phase = phase
    s.restart.released = phase==='restart'
    const snapshot = structuredClone(s)
    assert.equal(refreshDefendingRestart(s,former.id),false)
    assert.deepEqual(s,snapshot)
  }
})

for (const team of [0,1]) for (const kind of ['direct','indirect']) {
  test(kind+' wall leaves the active keeper guarding the goal against team '+team,()=>{
    for (const dismissed of [false,true]) {
      const s = freeKick(team,kind,dismissed)
      const keeper = effectiveKeeper(s,1-team)
      const role = keeper.position
      keeper.pos = {x:s.attack[team]*51,z:0}
      step(s)
      assert.equal(s.restart.wall.length,3)
      assert.ok(!s.restart.wall.some(w=>w.id===keeper.id))
      assert.deepEqual(keeper.pos,{x:s.attack[team]*51,z:0})
      assert.equal(keeper.position,role)
      assert.equal(s.restart.keeperId,undefined)
    }
  })

  for (const field of ['selected','nextSelected']) {
    test(kind+' wall restores '+field+' before tick 7 against team '+team,t=>{
      const s = freeKick(team,kind)
      const defending = 1-team, sign = s.attack[team]
      const former = effectiveKeeper(s,defending)
      const goal = {x:51*sign,z:0}
      former.pos = {...goal}
      const snapshots = []
      let ms = 0
      /** @type {ReturnType<typeof createLoop>|undefined} */
      let loop
      const host = createHostMatch({
        config:{},simulation:{create:()=>s,step,message},codec:{encodeSnapshot},monotonicNow:()=>ms,
        seats:[{socket:1},{socket:2}],createLoop(options){return loop=createLoop(options)},
        send(socket,packet) {
          if (packet.type==='snapshot') snapshots[socket-1] = structuredClone(packet.state)
        },
        changed(){},failed:assert.fail
      })
      t.after(()=>host.stop())
      if (!loop) throw new Error('host did not create its simulation loop')
      for (let tick=1;tick<=6;tick++) {
        // Press after the taker is assigned. Both clocks earn four ticks by t6.
        ms += 17
        if (tick>=2) host.input(team,command(s,team,{
          action:'shot',edge:tick===2?'press':'hold',held:(tick-2)/60,
          aim:{x:sign,z:0.1},move:{x:0,z:0.1}
        }))
        loop.advance(1/60)
      }
      const outId = s[field][defending]
      const inId = team ? 'CBA-nor' : 'VGR-cor'
      const expected = structuredClone(s.restart)
      assert.equal(expected.charge.held,4/60)
      const slot = expected.wall.find(w=>w.id===outId)
      assert.ok(slot)
      slot.id = former.id
      const picks = {selected:[...s.selected],nextSelected:[...s.nextSelected]}
      picks[field][defending] = former.id
      assert.notEqual(picks.selected[defending],picks.nextSelected[defending])
      assert.ok(host.message(defending,{v:1,type:'tactics',matchId:s.matchId,seq:1,outId,inId}).ok)
      for (const seat of [0,1]) host.restore(seat)
      for (const view of [snapshots[0],snapshots[1],s]) {
        assert.equal(view.tick,6)
        assert.deepEqual(view.selected,picks.selected)
        assert.deepEqual(view.nextSelected,picks.nextSelected)
        assert.deepEqual(view.restart,expected)
        assert.deepEqual(view.players.find(p=>p.id===former.id).pos,slot.pos)
        assert.deepEqual(view.players.find(p=>p.id===inId).pos,goal)
      }
      // Reading either snapshot leaves the taker's control uninterrupted.
      const release = command(s,team,{action:'shot',edge:'release',held:5/60,
        aim:{x:sign,z:0.1},move:{x:0,z:0.1}})
      const reference = structuredClone(s)
      step(reference,team ? [null,release] : [release,null])
      ms += 17
      host.input(team,release)
      loop.advance(1/60)
      assert.equal(s.phase,'live')
      assert.deepEqual(s.ball,reference.ball)
      assert.deepEqual(s.events.filter(e=>e.type==='kick').map(e=>e.tick),[7])
    })
  }

  test(kind+' reserve entry preserves the prepared wall and charge against team '+team,()=>{
    for (const change of ['wall','field','keeper']) {
      const s = freeKick(team,kind)
      const defending = 1-team
      const old = effectiveKeeper(s,defending)
      const goal = {x:51*s.attack[team],z:0}
      old.pos = {...goal}
      for (let tick=1;tick<=6;tick++) {
        const inputs = [null,null]
        if (tick===4) inputs[team] = {tick,seq:1,matchId:s.matchId,move:zero(),
          aim:{x:s.attack[team],z:0},action:'shot',edge:'press',held:0.05,
          sprint:false,shield:false,assist:0.5}
        step(s,inputs)
      }
      const r = s.restart
      // Simulate a wall that has shifted since the award.
      for (const w of r.wall) {
        w.pos.z += 0.4
        s.players.find(p=>p.id===w.id).pos = {...w.pos}
      }
      const expected = structuredClone(r)
      assert.equal(expected.charge.held,0.05)
      const field = s.players.find(p=>p.team===defending && !p.red && p!==old &&
        !r.wall.some(w=>w.id===p.id))
      const outId = change==='wall' ? r.wall[0].id : change==='field' ? field.id : old.id
      const slot = {...s.players.find(p=>p.id===outId).pos}
      const reserve = team ? 'CBA-nor' : 'VGR-cor'
      const picks = [s.selected[defending],s.nextSelected[defending]]
      assert.equal(substitute(s,defending,outId,reserve,{clubs,dt:1/60,emit(){}}).ok,true)
      const events = s.events.length
      assert.equal(refreshDefendingRestart(s,old.id),true)
      assert.deepEqual([s.selected[defending],s.nextSelected[defending]],picks)
      if (change==='wall') expected.wall[0].id = old.id
      assert.equal(s.tick,6)
      assert.equal(s.events.length,events)
      assert.deepEqual(r,expected)
      assert.deepEqual(effectiveKeeper(s,defending).pos,goal)
      if (change!=='keeper') assert.deepEqual(old.pos,slot)
      for (const w of r.wall) {
        assert.notEqual(w.id,reserve)
        assert.deepEqual(s.players.find(p=>p.id===w.id).pos,w.pos)
      }
      const restored = structuredClone(s)
      refreshFreeKickWall(s,old.id)
      assert.deepEqual(s,restored)
      step(s)
      assert.deepEqual(r.wall,expected.wall)
      assert.deepEqual(r.charge,expected.charge)
      assert.equal(r.preparedTick,expected.preparedTick)
      assert.equal(r.takerId,expected.takerId)
      assert.deepEqual(effectiveKeeper(s,defending).pos,goal)
    }
  })
}

test('a promoted wall member moves clear of the goal-line wall without interrupting the kick',()=>{
  for (const team of [0,1]) {
    const s = freeKick(team,'indirect',false)
    const sign = s.attack[team]
    s.restart.pos.x = sign*47
    const defending = 1-team
    const natural = effectiveKeeper(s,defending)
    const standIn = s.players.find(p=>p.team===defending && p.position==='DF')
    standIn.pos = {...s.restart.pos}
    const ctx = frame(s)
    const r = s.restart
    assert.ok(r.wall.some(w=>w.id===standIn.id))
    input(s,ctx,'shot',{edge:'hold',held:0.2})
    executeRestart(s,ctx)
    const charge = structuredClone(r.charge)
    natural.red = true
    frame(s)
    assert.equal(effectiveKeeper(s,defending).id,standIn.id)
    assert.equal(r.wall.length,3)
    assert.ok(r.wall.every(w=>w.id!==standIn.id && dist(w.pos,standIn.pos)>=1))
    assert.equal(standIn.pos.x,52.5*sign)
    assert.ok(Math.abs(standIn.pos.z)<3.66)
    assert.deepEqual(r.charge,charge)
  }
})

test('wall refresh ignores unprepared, released and unrelated restarts',()=>{
  const s = freeKick(0,'direct')
  for (const patch of [{},{preparedTick:1,released:true},{preparedTick:1,kind:'penalty'}]) {
    const pending = structuredClone(s)
    Object.assign(pending.restart,patch)
    const before = structuredClone(pending)
    assert.equal(refreshFreeKickWall(pending,'VGR-ave'),false)
    assert.deepEqual(pending,before)
  }
})

test('unavailable takers, wrong commands, cancelling and JSON replay mid-charge',()=>{
  const s = state('direct')
  const dismissed = s.players[2]
  dismissed.red = true
  s.restart.takerId = dismissed.id
  let ctx = frame(s)
  assert.notEqual(s.restart.takerId,dismissed.id)
  input(s,ctx,'pass',{},dismissed.id)
  assert.equal(executeRestart(s,ctx),null)
  recordInjury(s,{playerId:s.restart.takerId,reason:'strain'})
  const previous = s.restart.takerId
  ctx = frame(s)
  assert.notEqual(s.restart.takerId,previous)
  input(s,ctx,'shot',{edge:'press'})
  assert.equal(executeRestart(s,ctx),null)
  ctx = frame(s)
  input(s,ctx,'cancel')
  assert.equal(executeRestart(s,ctx),null)
  assert.equal(s.restart.charge,undefined)
  ctx = frame(s)
  input(s,ctx,'run',{edge:'press'})
  executeRestart(s,ctx)
  ctx = frame(s)
  const receiver = s.nextSelected[0]
  assert.equal(ctx.commands[receiver].sprint,true)
  input(s,ctx,'shot',{edge:'hold',held:0.85})
  assert.equal(executeRestart(s,ctx),null)
  assert.equal(s.restart.charge.power,1)
  const release = state => {
    const next = frame(state)
    input(state,next,'shot',{move:{x:0,z:1},held:0,shield:true})
    return executeRestart(state,next)
  }
  const cloned = copy(s)
  const plan = release(s)
  assert.deepEqual(plan,release(cloned))
  assert.deepEqual(s,cloned)
  assert.ok(plan.impulse.x>13)
  assert.ok(plan.spin.y>0)
})

test('penalty keeper moves along the line and cannot encroach, even on a dive',()=>{
  const s = state('penalty',1)
  const ctx = frame(s)
  const {keeperId,takerId,pos} = s.restart
  for (const p of s.players) p.pos = {...pos}
  input(s,ctx,'rush',{move:{x:1,z:1},aim:{x:0,z:1}},keeperId)
  input(s,ctx,'shot',{aim:{x:1,z:0.8}})
  const c = executeRestart(s,ctx)
  assert.ok(c.impulse.x<0 && c.impulse.z>0)
  assert.equal(s.selected[0],keeperId)
  for (const p of s.players) {
    if (p.id === keeperId) {
      assert.equal(p.pos.x,-52.5)
      assert.ok(p.pos.z>0 && p.pos.z<3.66)
    } else if (p.id !== takerId) {
      assert.ok(p.pos.x>-36 && dist(p.pos,pos)>=9.15)
    }
  }
  stepBall(s,ctx)
  assert.equal(confirmRestart(s,ctx),true)
  assert.equal(s.lastRestart.dive,1)
})

function penaltySetup(team,dismissed=true) {
  const s = create({clubs:['CBA','VGR'],matchId:'replacement',seed:42})
  s.lifecycle.started = true
  s.phase = 'restart'
  s.restart = {kind:'penalty',team,pos:{x:41.5*s.attack[team],z:0}}
  if (dismissed) s.players.find(p=>p.team!==team && p.position==='GK').red = true
  return s
}

function bringOnKeeper(s) {
  const team = 1-s.restart.team
  const inId = team ? 'VGR-cor' : 'CBA-nor'
  const outId = team ? 'VGR-ves' : 'CBA-ban'
  assert.equal(substitute(s,team,outId,inId,{dt:1/60,clubs,emit(){}}).ok,true)
  return inId
}

test('penalty pass controls keep their launch profile and count once as shots',()=>{
  for (const team of [0,1]) {
    function launch(kind,action) {
      const s = state(kind,team)
      const ctx = frame(s)
      input(s,ctx,action,{edge:'press',held:0.425})
      assert.equal(executeRestart(s,ctx),null)
      assert.equal(s.restart.charge.action,action)
      const next = frame(s)
      input(s,next,action,{held:0,aim:{x:0.6,z:-0.8},move:{x:0,z:0.5}})
      const contact = executeRestart(s,next)
      assert.equal(next.contacts.length,1)
      assert.equal(contact.spin.y,14*s.attack[team])
      stepBall(s,next)
      assert.equal(confirmRestart(s,next),true)
      assert.deepEqual(next.touches.map(t=>t.kind),[contact.kind])
      assert.deepEqual(s.events.filter(e=>e.type==='kick').map(e=>e.kind),[contact.kind])
      stepMatch(s,null,next)
      assert.equal(s.stats[team].shots,Number(kind==='penalty'))
      assert.equal(s.stats[team].passes,Number(kind!=='penalty'))
      return {contact,ball:s.ball}
    }
    for (const action of ['pass','through','cutback','oneTwo','driven','loft','cross']) {
      const profile = action==='driven' ? 'power' : ['loft','cross'].includes(action) ? 'chip' : 'shot'
      const reference = launch('penalty',profile)
      assert.equal(reference.contact.kind,profile)
      const attempt = launch('penalty',action)
      assert.deepEqual(attempt.contact,{...reference.contact,kind:'shot'})
      assert.deepEqual(attempt.ball,reference.ball)
      assert.equal(launch('direct',action).contact.kind,action)
    }
  }
})

for (const shootout of [false,true]) for (const team of [0,1]) {
  test((shootout?'shootout':'regulation')+' J and K penalties have one identical outcome for team '+team,()=>{
    function take(key) {
      const s = penaltySetup(team,false)
      if (shootout) {
        s.competition.shootoutKick = team
        startShootout(s,{emit(){}})
      }
      const target = new EventTarget()
      const controls = createInput({target})
      for (const code of [key,'ArrowRight',team?'ArrowUp':'ArrowDown']) {
        target.dispatchEvent(Object.assign(new Event('keydown'),{code}))
      }
      for (let tick=1;tick<=31;tick++) {
        if (tick===31) target.dispatchEvent(Object.assign(new Event('keyup'),{code:key}))
        const inputs = [null,null]
        inputs[team] = controls.sample({tick,matchId:s.matchId,attacking:true,penaltyTaker:true})
        assert.equal(inputs[team].action,key==='KeyJ'?'pass':'shot')
        step(s,inputs)
        if (tick===30) {
          assert.ok(Math.abs(s.restart.charge.held-0.5)<1e-9)
          assert.equal(encodeSnapshot(s,null,0,100).state.restart.charge,undefined)
        }
      }
      controls.dispose()
      assert.equal(s.lastTouch.kind,'shot')
      assert.equal(s.lastRestart.kind,'penalty')
      const launch = structuredClone(s.ball)
      while (s.tick<90 && s.phase!=='goal' && !s.shootout?.kicks.length) step(s)
      assert.equal(s.events.filter(e=>e.type==='kick').length,1)
      assert.equal(s.stats[team].passes,0)
      assert.equal(s.stats[team].shots,shootout?0:1)
      assert.equal(s.stats[team].shotsOnTarget,shootout?0:1)
      assert.equal(s.score[team],shootout?0:1)
      if (shootout) {
        assert.equal(s.shootout.score[team],1)
        assert.deepEqual(s.shootout.kicks.map(k=>k.decision),['goal'])
      } else assert.equal(s.events.filter(e=>e.type==='goal').length,1)
      return {launch,events:s.events,stats:s.stats}
    }
    assert.deepEqual(take('KeyJ'),take('KeyK'))
  })
}

test('a reserve keeper catches the same penalty before or after a stand-in was prepared',()=>{
  for (const team of [0,1]) for (const late of [false,true]) {
    const s = penaltySetup(team)
    const standIn = s.players.find(p=>p.team!==team && p.position==='DF')
    if (!late) bringOnKeeper(s)
    step(s)
    if (late) {
      assert.equal(s.restart.keeperId,standIn.id)
      bringOnKeeper(s)
    }
    // The very next command may release the kick, with no idle setup tick.
    const inputs = [null,null]
    inputs[team] = {tick:s.tick+1,seq:1,matchId:s.matchId,move:zero(),aim:{x:0.6*s.attack[team],z:0.3},
      action:'shot',edge:'release',held:0.1,sprint:false,shield:false,assist:0.5}
    step(s,inputs)
    const keeper = s.players.find(p=>p.team!==team && !p.red && p.position==='GK')
    assert.equal(s.selected[1-team],keeper.id)
    assert.equal(effectiveKeeper(s,1-team)?.id,keeper.id)
    assert.deepEqual(keeper.pos,{x:52.5*s.attack[team],z:0})
    assert.ok(standIn.pos.x*s.attack[team]<36 && dist(standIn.pos,s.lastRestart.pos)>=9.15)
    while (s.phase==='live' && !s.lastTouch.save && s.tick<80) step(s)
    assert.equal(s.lastTouch.kind,'catch')
    assert.equal(s.lastTouch.playerId,keeper.id)
    assert.deepEqual(s.score,[0,0])
    assert.equal(s.events.filter(e=>e.type==='kick').length,1)
  }
})

test('replacing a penalty stand-in clears only that keeper’s commitment once',()=>{
  const s = penaltySetup(0)
  let ctx = frame(s)
  const r = s.restart
  const {takerId,preparedTick} = r
  input(s,ctx,'rush',{edge:'press',aim:{x:0,z:-1}},r.keeperId)
  input(s,ctx,'shot',{edge:'hold',held:0.4})
  executeRestart(s,ctx)
  assert.equal(r.dive,-1)
  assert.ok(r.keeperZ<0)
  const charge = copy(r.charge)
  const reserve = bringOnKeeper(s)
  ctx = frame(s)
  assert.equal(r.keeperId,reserve)
  assert.equal(r.keeperZ,0)
  assert.equal(r.dive,undefined)
  assert.deepEqual(s.selected,[takerId,reserve])
  assert.equal(r.takerId,takerId)
  assert.equal(r.preparedTick,preparedTick)
  assert.deepEqual(r.charge,charge)
  input(s,ctx,'rush',{edge:'press',aim:{x:0,z:1}},reserve)
  executeRestart(s,ctx)
  const offset = r.keeperZ
  assert.ok(offset>0)
  ctx = frame(s)
  assert.equal(r.keeperZ,offset)
  assert.equal(r.dive,1)
  assert.equal(s.events.filter(e=>e.type==='whistle').length,1)
  input(s,ctx,'shot')
  executeRestart(s,ctx)
  stepBall(s,ctx)
  assert.equal(confirmRestart(s,ctx),true)
  assert.equal(s.lastRestart.dive,1)
})

test('a same-tick substitution refreshes only the defending keeper and displaced stand-in',()=>{
  for (const team of [0,1]) for (const dismissed of [false,true]) {
    const s = penaltySetup(team,dismissed)
    s.tick = 604
    step(s)
    const ctx = frame(s)
    const r = s.restart
    const old = r.keeperId
    input(s,ctx,'rush',{edge:'press',aim:{x:0,z:-1}},old)
    input(s,ctx,'shot',{edge:'press',held:0.05})
    executeRestart(s,ctx)
    while (s.tick<609) step(s)
    assert.equal(r.dive,-1)
    assert.equal(r.charge.action,'shot')
    const unchanged = structuredClone(s)
    assert.equal(refreshPenaltyKeeper(s),false)
    assert.deepEqual(s,unchanged)

    const reserve = team ? 'CBA-nor' : 'VGR-cor'
    const outId = dismissed ? (team ? 'CBA-ban' : 'VGR-ves') : old
    assert.equal(substitute(s,1-team,outId,reserve,ctx).ok,true)
    const expected = structuredClone(s)
    assert.equal(refreshDefendingRestart(s,old),true)
    expected.restart.keeperId = reserve
    expected.restart.keeperZ = 0
    delete expected.restart.dive
    expected.selected[1-team] = reserve
    for (const p of s.players) {
      if (p.id===reserve) assert.deepEqual(p.pos,{x:52.5*s.attack[team],z:0})
      else if (p.id===old) assert.ok(p.pos.x*s.attack[team]<36 && dist(p.pos,r.pos)>=9.15)
      else continue
      Object.assign(expected.players.find(q=>q.id===p.id),{pos:p.pos,vel:p.vel,facing:p.facing})
    }
    assert.deepEqual(s,expected)
    const restored = copy(s)
    assert.equal(refreshPenaltyKeeper(restored),false)
    assert.deepEqual(restored,copy(s))
    step(s)
    assert.equal(s.restart.keeperId,reserve)
    assert.equal(s.restart.preparedTick,605)
    assert.deepEqual(s.restart.charge,expected.restart.charge)
  }
})

test('a replaced preview leaves the former stand-in selectable without keeper state',()=>{
  const s = penaltySetup(0)
  step(s)
  const old = s.players.find(p=>p.id===s.restart.keeperId)
  old.keeper = {mode:'set',penaltySide:-1}
  s.nextSelected[1] = 'VGR-ves'
  const reserve = bringOnKeeper(s)
  assert.equal(s.nextSelected[1],reserve)
  assert.equal(refreshPenaltyKeeper(s),true)
  assert.equal(old.keeper,undefined)
  assert.equal(old.position,'DF')
  assert.equal(s.selected[1],reserve)
  assert.equal(s.nextSelected[1],old.id)
  assert.equal(refreshPenaltyKeeper(s),false)
})

test('a substitution refresh leaves other restarts and inactive penalties untouched',()=>{
  const s = penaltySetup(0)
  frame(s)
  bringOnKeeper(s)
  for (const patch of [{released:true},{preparedTick:undefined},{kind:'direct'}]) {
    const current = structuredClone(s)
    Object.assign(current.restart,patch)
    const before = structuredClone(current)
    assert.equal(refreshPenaltyKeeper(current),false)
    assert.deepEqual(current,before)
  }
  s.phase = 'live'
  s.restart = null
  assert.equal(refreshPenaltyKeeper(s),false)
})

test('a released penalty cannot move players or select a replacement',()=>{
  const s = penaltySetup(0)
  frame(s)
  bringOnKeeper(s)
  s.restart.released = true
  const keeper = s.players.find(p=>p.id===s.restart.keeperId)
  keeper.pos.x -= 1
  const before = structuredClone([s.players,s.selected,s.restart])
  const ctx = frame(s)
  assert.equal(executeRestart(s,ctx),null)
  assert.deepEqual([s.players,s.selected,s.restart],before)
})

// Sample both key-ups together, just as a keeper tapping a direction and
// rush/tackle does. B04 emits a release with a neutral aim on the next tick.
function penaltyTap(s,side,key='KeyI',cancel=false) {
  const target = new EventTarget()
  const controls = createInput({target})
  const keys = [key]
  if (side) keys.push(side<0 ? 'ArrowUp' : 'ArrowDown')
  const team = s.restart.team
  for (let tick=1;tick<=16;tick++) {
    if (tick===11 || tick===12) for (const code of keys) {
      target.dispatchEvent(Object.assign(new Event(tick===11 ? 'keydown' : 'keyup'),{code}))
    }
    if (cancel && tick===13) target.dispatchEvent(Object.assign(new Event('keydown'),{code:'Space'}))
    const cmd = controls.sample({tick:s.tick+1,matchId:s.matchId,attacking:false})
    if (tick===11 || tick===12) {
      assert.equal(cmd.action,key==='KeyI' ? 'rush' : 'tackle')
      assert.equal(cmd.edge,tick===11 ? 'press' : 'release')
      assert.equal(cmd.aim.z,tick===11 ? side : 0)
    }
    const inputs = [null,null]
    inputs[1-team] = cmd
    if (tick===16) inputs[team] = {...cmd,action:'shot',edge:'release',held:0.5,
      aim:{x:0.6*Math.sign(s.restart.pos.x),z:0.45}}
    step(s,inputs)
  }
  controls.dispose()
  assert.equal(s.lastRestart.dive,cancel ? undefined : side)
  assert.equal(s.events.filter(e=>e.type==='kick' && e.tick===s.tick).length,1)
}

for (const shootout of [false,true]) for (const team of [0,1]) {
  test((shootout?'shootout':'regulation')+' neutral keeper taps allow later positioning against team '+team,()=>{
    for (const key of ['KeyI','KeyK']) for (const side of [-1,1]) {
      const s = penaltySetup(team,false)
      if (shootout) {
        s.competition.shootoutKick = team
        startShootout(s,{emit(){}})
      }
      const sign = shootout ? 1 : s.attack[team]
      const target = new EventTarget()
      const controls = createInput({target})
      const send = (type,code)=>target.dispatchEvent(Object.assign(new Event(type),{code}))
      const move = side>0 ? 'KeyS' : 'KeyW'
      for (let tick=1;tick<=36;tick++) {
        if (tick===4) send('keydown',key)
        if (tick===5) send('keyup',key)
        if (tick===6) send('keydown',move)
        if (tick===36) send('keyup',move)
        const cmd = controls.sample({tick,matchId:s.matchId,attacking:false})
        if (tick===4 || tick===5) {
          assert.equal(cmd.action,key==='KeyI'?'rush':'tackle')
          assert.equal(cmd.edge,tick===4?'press':'release')
          assert.equal(cmd.aim.z,0)
        }
        const inputs = [null,null]
        inputs[1-team] = cmd
        inputs[team] = command(s,team,{action:'shot',edge:tick===1?'press':tick===36?'release':'hold',
          held:Math.min(tick/60,0.5),aim:{x:sign,z:0.45*side}})
        step(s,inputs)
        if (tick===35) {
          const r = s.restart
          assert.equal(r.dive,0)
          assert.ok(Math.abs(r.keeperZ-2*side)<1e-9, key+' then '+move+' reached '+r.keeperZ)
          assert.deepEqual(effectiveKeeper(s,1-team).pos,{x:52.5*sign,z:r.keeperZ})
          assert.ok(r.charge)
          assert.equal(encodeSnapshot(s,null,0,100).state.restart.charge,undefined)
        }
      }
      controls.dispose()
      assert.equal(s.lastRestart.dive,0)
      assert.deepEqual(s.events.filter(e=>e.type==='kick').map(e=>e.tick),[36])
    }
  })
}

test('neutral keeper commands allow analog steps and a later deliberate dive until cancel',()=>{
  for (const action of ['rush','tackle']) for (const side of [-1,1]) {
    const s = state('penalty')
    function move(action,edge,z) {
      const ctx = frame(s)
      input(s,ctx,action,{edge,aim:zero(),move:{x:0,z}},s.restart.keeperId)
      assert.equal(executeRestart(s,ctx),null)
    }
    move(action,'press',0)
    move(action,'release',0)
    move('none','hold',side/2)
    assert.equal(s.restart.keeperZ,side/30)
    move(action,'press',side)
    move(action,'release',0)
    move('none','hold',-side)
    assert.equal(s.restart.dive,side)
    assert.ok(Math.abs(s.restart.keeperZ-side/3)<1e-9)
    move('cancel','press',-side)
    assert.equal(s.restart.dive,undefined)
    assert.ok(Math.abs(s.restart.keeperZ-4*side/15)<1e-9)
  }
})

test('a released keeper tap commits at either end, while cancel and neutral allow automatic saves',()=>{
  for (const team of [0,1]) for (const [side,cancel] of [[-1,false],[1,false],[0,false],[-1,true]]) {
    const s = create({clubs:['CBA','VGR'],matchId:'tap',seed:42})
    s.phase = 'restart'
    s.restart = {kind:'penalty',team,pos:{x:41.5*s.attack[team],z:0}}
    penaltyTap(s,side,'KeyI',cancel)
    while (s.tick<60 && s.phase==='live' && !s.lastTouch.save) step(s)
    if (side<0 && !cancel) assert.equal(s.phase,'goal')
    else assert.equal(s.lastTouch.save,true)
  }
})

test('a tackle tap belongs only to the current shootout kick in either order',()=>{
  for (const first of [0,1]) {
    const s = create({clubs:['CBA','VGR'],matchId:'tap',seed:42,settings:{halfSeconds:1,knockout:true}})
    s.competition.shootoutKick = first
    while (s.phase!=='shootout' && s.tick<1800) step(s,[null,null],[false,false])
    assert.equal(s.restart.team,first)
    const taker = s.shootout.takerId
    penaltyTap(s,-1,'KeyK')
    s.tick++
    stepMatch(s,{type:'restart',team:first,reason:'encroachment',restart:{kind:'penalty',team:first}},
      {dt:1/60,clubs,emit(){}})
    step(s)
    assert.equal(s.shootout.attempt,1)
    assert.equal(s.shootout.takerId,taker)
    assert.equal(s.restart.dive,undefined)
    penaltyTap(s,-1,'KeyK')
    for (let i=0;i<90 && !s.restart;i++) step(s)
    assert.equal(s.shootout.kicks[0]?.decision,'goal')
    step(s)
    assert.equal(s.shootout.attempt,2)
    assert.equal(s.restart.team,1-first)
    assert.equal(s.restart.dive,undefined)
    assert.equal(s.restart.keeperZ,0)
  }
})

test('a throw entering then leaving over the goal line in one tick gets one ruling',()=>{
  for (const team of [0,1]) for (const end of [1,-1]) for (const z of [-34,34]) {
    // At 52.499 even the first physics substep ends beyond the goal line.
    for (const x of [52.4,52.499]) {
      const s = state('throw',team,{x:end*x,z})
      s.tick = 100
      const ctx = frame(s)
      input(s,ctx,'pass',{aim:{x:end,z:0},held:0.85})
      executeRestart(s,ctx)
      stepBall(s,ctx)
      assert.ok(s.ball.pos.x*end>52.61)
      if (x===52.499) assert.ok(ctx.path.every(p=>p.t===0 || p.pos.x*end>52.5))
      assert.equal(confirmRestart(s,ctx),true)
      assert.equal(confirmRestart(s,ctx),false)
      assert.equal(s.lastRestart.tick,101)
      assert.equal(s.lastRestart.kind,'throw')
      const decision = decide(s,ctx,null,evaluateFouls(s,ctx))
      assert.equal(decision.reason,'goalLine')
      assert.equal(decision.restart.kind,s.attack[team]===end ? 'goalKick' : 'corner')
      assert.equal(decision.restart.team,1-team)
      assert.ok(decision.t>0 && decision.t<1)
      stepMatch(s,decision,ctx)
      assert.equal(s.phase,'stoppage')
      assert.deepEqual(s.restart,decision.restart)
      assert.equal(decide(s,ctx),null)
      assert.equal(s.events.filter(e=>e.reason==='taken').length,1)
      assert.equal(s.events.filter(e=>e.reason==='goalLine').length,1)
      assert.deepEqual(s.score,[0,0])
    }
  }
})

test('a throw from the exact corner heading beyond the end never enters',()=>{
  for (const end of [-1,1]) for (const z of [-34,34]) {
    const s = state('throw',0,{x:end*52.5,z})
    for (let i=0;i<120;i++) {
      const ctx = frame(s)
      if (!i) input(s,ctx,'pass',{aim:{x:end,z:0},held:0.85})
      executeRestart(s,ctx)
      stepBall(s,ctx)
      assert.equal(confirmRestart(s,ctx),false)
      assert.equal(decide(s,ctx,null,evaluateFouls(s,ctx)),null)
      if (!s.restart.released) break
    }
    assert.equal(s.events.filter(e=>e.reason==='throwOutside').length,1)
    assert.equal(s.events.filter(e=>e.reason==='taken').length,0)
    assert.deepEqual(s.restart,{kind:'throw',team:0,pos:{x:end*52.5,z}})
  }
})

test('a throw is live only on entry, a grounded throw outside is retaken',()=>{
  for (const enter of [true,false]) {
    const s = state('throw')
    let ctx = frame(s)
    input(s,ctx)
    const delivery = executeRestart(s,ctx)
    // Keep the entire first flight outside, including the swept samples.
    delivery.impulse.z = -Math.abs(delivery.impulse.z)
    stepBall(s,ctx)
    assert.ok(s.ball.pos.z < -34)
    assert.equal(confirmRestart(s,ctx),false)
    const released = s.tick
    ctx = frame(s)
    input(s,ctx)
    executeRestart(s,ctx)
    assert.deepEqual(ctx.contacts,[])
    if (enter) s.ball.pos.z = -33.9
    else s.ball.pos.y = 0.11
    assert.equal(confirmRestart(s,ctx),enter)
    if (enter) assert.equal(s.lastRestart.tick,released)
    else {
      assert.equal(s.events.at(-1).reason,'throwOutside')
      assert.equal(s.restart.team,0)
    }
  }
})

test('preparation never starts during a lifecycle pause, or without a taker',()=>{
  const s = state('kickoff')
  for (const phase of ['setup','goal','countdown','halftime','stoppage','extra','fulltime']) {
    s.phase = phase
    const ctx = frame(s)
    assert.equal(executeRestart(s,ctx),null)
    assert.equal(confirmRestart(s,ctx),false)
    assert.equal(s.restart.preparedTick,undefined)
    assert.equal(s.events.length,0)
  }
  s.players = []
  s.phase = 'kickoff'
  assert.equal(executeRestart(s,frame(s)),null)
})

test('same-tick follow-up touches remain ordered for C11',()=>{
  const s = state('indirect')
  const ctx = frame(s)
  input(s,ctx)
  executeRestart(s,ctx)
  stepBall(s,ctx)
  const first = s.lastTouch
  s.lastTouch = {...first,t:0.8,team:1,playerId:clubs[1].xi[3]}
  ctx.touches.push(s.lastTouch)
  assert.equal(confirmRestart(s,ctx),true)
  assert.equal(s.lastRestart.takerId,first.playerId)
  assert.equal(s.lastRestart.otherTouched,false)
  assert.deepEqual(ctx.touches,[first,s.lastTouch])
})

function shoot(s,interfere,goal) {
  const snapshot = copy(s.shootout)
  const ctx = frame(s)
  const {team,takerId,keeperId,pos} = s.restart
  assert.equal(team,snapshot.team)
  assert.equal(takerId,snapshot.takerId)
  assert.deepEqual(pos,{x:41.5,z:0})
  assert.equal(s.players.find(p=>p.id===keeperId).pos.x,52.5)
  for (const p of s.players) {
    if (p.id===takerId || p.id===keeperId || p.red) continue
    if (p.position==='GK') assert.deepEqual(p.pos,{x:52.5,z:20.16})
    else assert.ok(dist(p.pos,zero())<9.15)
  }
  input(s,ctx,'shot',{aim:goal ? {x:1,z:0} : {x:0,z:1}})
  assert.ok(executeRestart(s,ctx).impulse.x>0)
  if (interfere) {
    const c = ctx.contacts[0]
    ctx.contacts[0] = {...c,id:'interference',playerId:keeperId,team:1-team}
  }
  stepBall(s,ctx)
  assert.equal(confirmRestart(s,ctx),!interfere)
  assert.equal(s.phase,'shootout')
  assert.deepEqual(s.shootout,snapshot)
  if (interfere) {
    assert.deepEqual(ctx.evidence,[{type:'penaltyRetake',reason:'encroachment',t:0,playerId:keeperId}])
  } else assert.deepEqual(ctx.evidence,[])
  const ruling = decide(s,ctx,null,evaluateFouls(s,ctx))
  if (interfere) {
    assert.equal(ruling?.restart?.kind,'penalty')
    assert.equal(ruling.restart.takerId,takerId)
    assert.equal(ruling.restart.team,team)
  }
  else assert.equal(ruling,null)
  stepMatch(s,ruling,ctx)
  if (interfere) return
  // Follow B02's actual flight until C11 resolves the attempt.
  for (let i=0;i<120;i++) {
    assert.equal(s.restart,null)
    assert.equal(s.phase,'shootout')
    const next = frame(s)
    assert.equal(executeRestart(s,next),null)
    assert.deepEqual(next.contacts,[])
    stepBall(s,next)
    assert.equal(confirmRestart(s,next),false)
    const decision = decide(s,next)
    stepMatch(s,decision,next)
    if (!decision) continue
    assert.equal(decision.attempt,snapshot.attempt)
    assert.equal(decision.type,goal ? 'goal' : 'miss')
    assert.equal(decision.shootout,true)
    return
  }
  assert.fail('C11 did not resolve the kick')
}

function tiedAfterExtraTime(first=0) {
  const s = state('kickoff')
  s.competition.shootoutKick = first
  s.phase = 'live'
  s.restart = null
  s.period = 4
  s.clock = 900
  s.score = [2,2]
  s.attack = [-1,1]
  stepMatch(s,null,frame(s))
  assert.equal(s.phase,'shootout')
  return s
}

function runPress(s,forward,penaltyTaker) {
  const target = new EventTarget()
  const controls = createInput({target})
  for (const code of ['ArrowUp','KeyQ']) target.dispatchEvent(Object.assign(new Event('keydown'),{code}))
  const cmd = controls.sample({tick:s.tick,matchId:s.matchId,attacking:true,forward,penaltyTaker})
  controls.dispose()
  assert.equal(cmd.action,'run')
  assert.equal(cmd.edge,'press')
  assert.deepEqual(cmd.aim,forward)
  return cmd
}

for (const shootout of [false,true]) for (const team of [0,1]) {
  test((shootout?'shootout':'regulation')+' penalty ignores Q before and during charge for team '+team,()=>{
    for (const charged of [false,true]) {
      const base = shootout ? tiedAfterExtraTime(team) : state('penalty',team)
      const sign = shootout ? 1 : base.attack[team]
      const aim = {x:sign,z:0.45}
      const initial = frame(base)
      if (charged) input(base,initial,'shot',{edge:'press',held:0.4,aim})
      executeRestart(base,initial)
      function take(side) {
        const s = structuredClone(base)
        const ctx = frame(s)
        const {takerId,keeperId} = s.restart
        if (side) ctx.commands[takerId] = runPress(s,{x:0.6*sign,z:0.8*side},true)
        input(s,ctx,'rush',{edge:'press',aim:{x:0,z:-1}},keeperId)
        assert.equal(executeRestart(s,ctx),null)
        assert.equal(s.restart.run,undefined)
        assert.equal(s.restart.dive,-1)
        assert.deepEqual(s.restart.charge,base.restart.charge)
        assert.deepEqual(s.nextSelected,base.nextSelected)
        const snapshot = encodeSnapshot(s,null,0,100)
        const next = frame(s)
        assert.deepEqual(next.commands,{})
        input(s,next,'shot',{held:charged?0:0.4,aim})
        const contact = executeRestart(s,next)
        assert.equal(contact.kind,'shot')
        stepBall(s,next)
        assert.equal(confirmRestart(s,next),true)
        assert.equal(s.lastRestart.dive,-1)
        return {snapshot,contact,ball:s.ball}
      }
      const idle = take(0)
      for (const side of [-1,1]) assert.deepEqual(take(side),idle)
    }
  })
}

test('Q still selects a receiver and requests a run on non-penalty kicks and throws',()=>{
  for (const kind of ['kickoff','direct','indirect','goalKick','throw','corner']) {
    const s = state(kind)
    const ctx = frame(s)
    ctx.commands[s.restart.takerId] = runPress(s,{x:1,z:0},false)
    assert.equal(executeRestart(s,ctx),null)
    const {playerId,aim} = s.restart.run
    assert.equal(s.nextSelected[0],playerId)
    const runner = frame(s).commands[playerId]
    assert.equal(runner.sprint,true)
    assert.deepEqual(runner.move,aim)
  }
})

for (const team of /** @type {const} */ ([0,1])) {
  const sign = team ? -1 : 1
  const aim = {x:0,z:-sign}
  function ownFreeKick() {
    /** @type {State} */
    const s = freeKick(team,'direct',false)
    const [keeper,defender,taker] = s.players.filter(p=>p.team===team)
    const r = /** @type {PendingRestart} */ (s.restart)
    r.pos = {x:-50*sign,z:7*sign}
    defender.pos = {x:-50*sign,z:0}
    taker.pos = {x:-49*sign,z:6*sign}
    return {s,r,keeper,defender,taker}
  }

  /** @param {State} s */
  function requestRun(s) {
    const q = command(s,team,{action:'run',edge:'press',aim})
    step(s,team ? [null,q] : [q,null])
    return /** @type {PendingRestart} */ (s.restart).run
  }

  test('Q on team '+team+' bypasses the acting keeper for an outfield receiver',()=>{
    const {s,r,keeper,defender,taker} = ownFreeKick()
    keeper.red = true
    const goal = {...defender.pos}
    const run = requestRun(s)
    assert.equal(r.takerId,taker.id)
    assert.equal(effectiveKeeper(s,team)?.id,defender.id)
    const runner = s.players.find(p=>p.id===run?.playerId)
    if (!runner) throw new Error('missing receiver')
    assert.ok(runner.team===team && runner!==taker && runner!==defender && !runner.red)
    assert.equal(s.nextSelected[team],runner.id)
    const start = runner.pos.z
    while (s.tick<90) step(s)
    assert.deepEqual(defender.pos,goal)
    assert.ok((runner.pos.z-start)*aim.z>1)
  })

  test('Q on team '+team+' does nothing without an outfield receiver',()=>{
    const {s,r,keeper,defender,taker} = ownFreeKick()
    keeper.red = true
    s.players = [keeper,defender,taker]
    const ctx = Object.assign(frame(s),{tick:s.tick})
    input(s,ctx,'run',{edge:'press',aim})
    const preview = s.nextSelected[team]
    executeRestart(s,ctx)
    assert.equal(r.run,undefined)
    assert.equal(s.nextSelected[team],preview)
    assert.deepEqual(frame(s).commands,{})
  })

  test('team '+team+' cancels a restored run on keeper promotion and permits a fresh run after relief',()=>{
    const {s,r,keeper,defender,taker} = ownFreeKick()
    assert.equal(requestRun(s)?.playerId,defender.id)
    assert.equal(effectiveKeeper(s,team)?.id,keeper.id)
    keeper.red = true
    const restored = copy(s)
    const ctx = frame(restored)
    assert.equal(restored.restart.run,undefined)
    assert.ok(!Object.hasOwn(ctx.commands,defender.id))
    const goal = {...defender.pos}
    step(s)
    assert.equal(r.run,undefined)
    assert.deepEqual(defender.pos,goal)
    assert.notEqual(s.nextSelected[team],defender.id)

    const outId = team ? 'VGR-ves' : 'CBA-orl'
    const inId = team ? 'VGR-cor' : 'CBA-nor'
    const outgoing = s.players.find(p=>p.id===outId)
    if (!outgoing) throw new Error('missing outfielder')
    outgoing.pos = {x:-49*sign,z:-5*sign}
    const result = message(s,team,{v:1,type:'tactics',matchId:s.matchId,seq:1,outId,inId})
    assert.ok(typeof result==='object' && result.ok)
    assert.equal(effectiveKeeper(s,team)?.id,inId)
    step(s)
    assert.equal(r.run,undefined)
    assert.equal(requestRun(s)?.playerId,defender.id)
    assert.equal(r.takerId,taker.id)
    assert.deepEqual(effectiveKeeper(s,team)?.pos,goal)
  })
}

test('an emergency keeper stays identifiable through shootout release and a retake',()=>{
  for (const team of [0,1]) {
    const s = tiedAfterExtraTime()
    if (team===1) shoot(s,false,true)
    const defending = 1-team
    const players = s.players.filter(p=>p.team===defending)
    const natural = players.find(p=>p.position==='GK')
    natural.red = true
    s.personnel[defending].used = 5
    const roster = s.players.map(p=>[p.id,p.position])
    const {attempt,takerId} = s.shootout
    const ctx = frame(s)
    const {keeperId} = s.restart
    assert.equal(effectiveKeeper(s,defending)?.id,keeperId)
    assert.ok(players.some(p=>p.id===keeperId && !p.red))
    assert.equal(s.selected[defending],keeperId)
    assert.deepEqual(players.filter(p=>!p.red && p.pos.x===52.5).map(p=>p.id),[keeperId])
    input(s,ctx,'rush',{edge:'press',aim:{x:0,z:1}},keeperId)
    input(s,ctx,'shot',{held:0.1})
    executeRestart(s,ctx)
    stepBall(s,ctx)
    assert.equal(confirmRestart(s,ctx),true)
    assert.equal(s.restart,null)
    assert.equal(effectiveKeeper(s,defending)?.id,keeperId)
    assert.equal(s.lastRestart.dive,1)
    assert.equal(s.lastRestart.takerId,takerId)
    stepMatch(s,{type:'restart',team,reason:'encroachment',restart:{kind:'penalty',team}},ctx)
    frame(s)
    assert.equal(s.shootout.attempt,attempt)
    assert.equal(s.restart.takerId,takerId)
    assert.equal(s.restart.keeperId,keeperId)
    assert.equal(s.restart.keeperZ,0)
    assert.equal(s.restart.dive,undefined)
    assert.deepEqual(s.players.map(p=>[p.id,p.position]),roster)
  }
})

test('shootout exclusions replace a keeper without changing a prepared kick',()=>{
  const s = tiedAfterExtraTime()
  const ctx = frame(s)
  const r = s.restart
  const {keeperId,preparedTick,takerId} = r
  input(s,ctx,'shot',{edge:'hold',held:0.3})
  input(s,ctx,'rush',{edge:'press',aim:{x:0,z:-1}},keeperId)
  executeRestart(s,ctx)
  const charge = copy(r.charge)
  const team = 1-r.team
  s.shootout.eligible[team] = s.shootout.eligible[team].filter(id=>id!==keeperId)
  s.shootout.excluded[team].push(keeperId)
  frame(s)
  assert.ok(s.shootout.eligible[team].includes(r.keeperId))
  assert.equal(s.selected[team],r.keeperId)
  assert.equal(r.dive,undefined)
  assert.equal(r.keeperZ,0)
  assert.equal(r.preparedTick,preparedTick)
  assert.equal(r.takerId,takerId)
  assert.deepEqual(r.charge,charge)
})

test('shootout keepers follow availability on both teams without changing positions',()=>{
  const s = tiedAfterExtraTime()
  const keepers = s.players.filter(p=>p.position==='GK')
  const defenders = s.players.filter(p=>p.team===1 && p.position==='DF')
  for (const p of keepers) recordInjury(s,{playerId:p.id,reason:'injured'})
  recordInjury(s,{playerId:defenders[0].id,reason:'injured'})
  // The first eligible outfielder on the kicking side is on duty as taker.
  frame(s)
  const first = effectiveKeeper(s,0)
  assert.equal(first.id,s.restart.takerId)
  assert.equal(s.restart.keeperId,defenders[1].id)
  assert.equal(first.pos.x,41.5-0.52)
  assert.equal(first.position,'DF')
  assert.equal(defenders[1].position,'DF')
  recordInjury(s,{playerId:keepers[1].id,cleared:true})
  frame(s)
  assert.equal(s.restart.keeperId,keepers[1].id)
  assert.deepEqual(keepers[1].pos,{x:52.5,z:0})
  assert.ok(dist(defenders[1].pos,zero())<9.15)
})

test('a waiting emergency keeper stays beside the penalty area until nominated to kick',()=>{
  const s = tiedAfterExtraTime()
  shoot(s,false,true)
  shoot(s,false,true)
  s.players.find(p=>p.team===0 && p.position==='GK').red = true
  frame(s)
  const waiting = effectiveKeeper(s,0)
  assert.notEqual(waiting.id,s.restart.takerId)
  assert.deepEqual(waiting.pos,{x:52.5,z:20.16})
  assert.equal(waiting.position,'DF')
})

test('an incomplete fixture without evidence of a keeper vacancy does not nominate a defender',()=>{
  const s = state('penalty')
  s.players = [s.players.find(p=>p.team===0 && p.position==='FW'),
    s.players.find(p=>p.team===1 && p.position==='DF')]
  const ctx = frame(s)
  assert.equal(s.restart.keeperId,undefined)
  assert.equal(executeRestart(s,ctx),null)
  assert.equal(ctx.contacts.length,0)
})

test('a late keeper substitution preserves the stand-in across release with no natural GK on the field',()=>{
  const s = state('penalty')
  s.lifecycle.started = true
  s.tick = 605
  const ctx = frame(s)
  input(s,ctx,'shot',{edge:'hold',held:0.3})
  executeRestart(s,ctx)
  const {takerId,keeperId,preparedTick,charge} = s.restart
  ctx.substitutionSignal = {tick:1}
  assert.equal(substitute(s,1,keeperId,'VGR-cor',ctx).ok,true)
  assert.equal(s.personnel[1].waiting.length,1)
  assert.ok(!s.players.some(p=>p.team===1 && p.position==='GK'))
  const next = frame(s)
  const standIn = effectiveKeeper(s,1)
  assert.equal(standIn.position,'DF')
  assert.equal(s.restart.keeperId,standIn.id)
  assert.equal(s.restart.takerId,takerId)
  assert.equal(s.restart.preparedTick,preparedTick)
  assert.equal(s.restart.charge,charge)
  input(s,next,'shot')
  executeRestart(s,next)
  stepBall(s,next)
  assert.equal(confirmRestart(s,next),true)
  assert.equal(s.phase,'live')
  assert.equal(effectiveKeeper(s,1)?.id,standIn.id)
})

test('C10 and C11 preserve the current shoot-out attempt on confirmed interference',()=>{
  const s = tiedAfterExtraTime()
  shoot(s,false,true)
  const {takerId} = s.shootout
  assert.equal(s.lastRestart.team,0)
  assert.equal(s.restart.team,1)
  shoot(s,true,false)
  assert.equal(s.restart.takerId,takerId)
  assert.equal(s.shootout.attempt,2)
  assert.equal(s.shootout.kicks.length,1)
  assert.deepEqual(s.shootout.score,[1,0])
  shoot(s,false,true)
  assert.equal(s.shootout.kicks.length,2)
  assert.equal(s.shootout.kicks[1].playerId,takerId)
  assert.deepEqual(s.shootout.score,[1,1])
})

for (const length of [6,24]) {
  test('B12 and C11 complete a '+length+'-kick shoot-out at +X',()=>{
    const s = tiedAfterExtraTime()
    for (let attempt=1;attempt<=length;attempt++) {
      const team = (attempt-1)%2
      assert.equal(s.shootout.team,team)
      assert.equal(s.shootout.attempt,attempt)
      assert.equal(s.shootout.kicks.length,attempt-1)
      shoot(s,false,team===0 || (length===24 && attempt<length))
      assert.deepEqual(s.score,[2,2])
    }
    assert.equal(s.phase,'fulltime')
    assert.equal(s.winner,0)
    assert.deepEqual(s.shootout.score,length===6 ? [3,0] : [12,11])
    const ids = s.shootout.kicks.slice(0,22).map(k=>k.playerId)
    assert.equal(new Set(ids).size,Math.min(length,22))
  })
}

test('B04 press, missing input, stale or foreign release and cancel cannot commit a kick',()=>{
  const s = state('kickoff')
  for (const extra of [{edge:'press'},null,{tick:1},{matchId:'wrong'}]) {
    const ctx = frame(s)
    if (extra) input(s,ctx,'pass',extra)
    assert.equal(executeRestart(s,ctx),null)
    assert.deepEqual(ctx.contacts,[])
  }
  const ctx = frame(s)
  input(s,ctx,'cancel')
  assert.equal(executeRestart(s,ctx),null)
  assert.equal(s.restart.charge,undefined)
})

// A waiting tick must neither take the restart nor change the award.
function waitForPass(s,command,authoritativeHeld=false) {
  const {kind,team} = s.restart
  const ctx = Object.assign(frame(s),{tick:s.tick,authoritativeHeld})
  if (command) input(s,ctx,command.action ?? 'pass',command)
  assert.equal(executeRestart(s,ctx),null)
  assert.deepEqual(ctx.contacts,[])
  stepBall(s,ctx)
  assert.equal(confirmRestart(s,ctx),false)
  stepMatch(s,decide(s,ctx,null,evaluateFouls(s,ctx)),ctx)
  assert.equal(s.restart?.kind,kind)
  assert.equal(s.restart.team,team)
  assert.equal(s.lastTouch,null)
}

function releasePass(s,held,seq=s.tick+1,authoritativeHeld=false) {
  const {team}=s.restart
  const ctx = Object.assign(frame(s),{tick:s.tick,authoritativeHeld})
  input(s,ctx,'pass',{edge:'release',held,seq})
  executeRestart(s,ctx)
  assert.equal(ctx.contacts.length,1)
  stepBall(s,ctx)
  assert.equal(confirmRestart(s,ctx),true)
  assert.equal(s.phase,'live')
  assert.equal(s.lastRestart.team,team)
  assert.equal(s.events.filter(e=>e.type==='kick').length,1)
  return Math.hypot(s.ball.vel.x,s.ball.vel.z)
}

for (const team of [0,1]) {
  test('seat '+team+' loses its goal kick charge across a disconnect even with the same taker',()=>{
    const s = freeKick(team,'goalKick',false)
    const seats = [{socket:1},{socket:2}]
    let ms = 0
    /** @type {ReturnType<typeof createLoop>|undefined} */
    let loop
    const host = createHostMatch({
      config:{},simulation:{create:()=>s,step,message},codec:{encodeSnapshot},seats,
      monotonicNow:()=>ms,
      /** @param {Parameters<typeof createLoop>[0]} options */
      createLoop(options){return loop=createLoop(options)},
      send(){},changed(){},failed:assert.fail
    })
    try {
      if (!loop) throw new Error('host did not create its simulation loop')
      loop.advance(1/60)
      const taker = s.selected[team]
      for (let i=0;i<=4;i++) {
        ms += 17
        host.input(team,command(s,team,{action:'pass',edge:i?'hold':'press',held:i/60}))
        loop.advance(1/60)
      }
      assert.equal(/** @type {PendingRestart} */ (s.restart).charge?.held,4/60)
      seats[team].socket = 0
      host.clear(team)
      ms += 17
      loop.advance(1/60)
      seats[team].socket = team+1
      host.restore(team)
      assert.equal(s.selected[team],taker)
      assert.equal(/** @type {PendingRestart} */ (s.restart).charge,undefined)
      ms += 17
      host.input(team,command(s,team,{action:'pass',edge:'release',held:0}))
      loop.advance(1/60)
      assert.equal(/** @type {Touch} */ (s.lastTouch).playerId,taker)
      assert.deepEqual(s.events.filter(e=>e.type==='kick').map(e=>e.tick),[8])
      assert.equal(Math.hypot(s.ball.vel.x,s.ball.vel.z),releasePass(state('goalKick',team),0))
    } finally {
      host.stop()
    }
  })

  test('seat '+team+' host release uses the validated duration even after a restored charge',()=>{
    for (const kind of ['kickoff','direct','indirect','throw','corner','goalKick','penalty']) {
      const s = state(kind,team)
      waitForPass(s,{edge:'press',held:0},true)
      waitForPass(s,{edge:'hold',held:0.6},true)
      const pending = /** @type {PendingRestart} */ (s.restart)
      assert.equal(pending.charge?.held,0.6)
      // The first accepted release after control changes can have sequence zero.
      const tap = releasePass(state(kind,team),0)
      const held = releasePass(state(kind,team),0.6)
      assert.ok(held>tap)
      assert.equal(releasePass(structuredClone(s),0,0,true),tap)
      assert.equal(releasePass(structuredClone(s),0,3,true),tap)
      assert.equal(releasePass(structuredClone(s),0,3),held)
      for (const seconds of [1/60,4/60,0.85]) {
        assert.equal(releasePass(structuredClone(s),seconds,3,true),releasePass(state(kind,team),seconds))
      }
    }
  })

  test('seat '+team+' accepted seq zero neutral clears a charge while a missing command preserves it',()=>{
    const s = state('kickoff',team)
    const neutral = {action:'none',edge:'hold',held:0,seq:0}
    waitForPass(s,{edge:'hold',held:0.4},true)
    const pending = /** @type {PendingRestart} */ (s.restart)
    waitForPass(s,null)
    waitForPass(s,neutral)
    assert.equal(pending.charge?.held,0.4)
    waitForPass(s,neutral,true)
    assert.equal(pending.charge,undefined)
    assert.equal(releasePass(s,0,1,true),releasePass(state('kickoff',team),0))
  })

  test('seat '+team+' host tap after cancel, changed action or same-clock press stays a tap',()=>{
    for (const action of ['cancel','shot','pass']) {
      const s = state('kickoff',team)
      waitForPass(s,{edge:'hold',held:0.85},true)
      waitForPass(s,{action,edge:'press',held:0},true)
      assert.equal(releasePass(s,0,3,true),releasePass(state('kickoff',team),0))
    }
  })
}

// B05 coalesced holds 2–19, then rejected the release, neutral and next
// press. Only accepted commands and host gap fills reach the controller.
function interruptedPass(team) {
  const s = state('kickoff',team)
  s.tick = 205
  waitForPass(s,{edge:'press',held:1/60,seq:1})
  for (let i=0;i<9;i++) waitForPass(s,{action:'none',edge:'hold',held:0,seq:0})
  assert.equal(s.restart.charge.held,1/60)
  waitForPass(s,{edge:'hold',held:19/60,seq:19})
  assert.equal(s.restart.charge.held,19/60)
  return s
}

for (const team of [0,1]) {
  test('seat '+team+' shorter hold replaces charge after rejected edges',()=>{
    const s = interruptedPass(team)
    waitForPass(s,{edge:'hold',held:2/60,seq:23})
    assert.equal(s.restart.charge.held,2/60)
    assert.equal(s.restart.charge.power,(2/60)/0.85)
    waitForPass(s,{action:'none',edge:'hold',held:0,seq:0})
    assert.equal(s.restart.charge.held,2/60)
    assert.equal(releasePass(s,3/60,25),releasePass(state('kickoff',team),3/60))
    assert.equal(s.lastTouch.tick,219)
  })

  test('seat '+team+' shorter release alone supplies its own duration',()=>{
    const s = interruptedPass(team)
    waitForPass(s,null)
    waitForPass(s,{action:'none',edge:'hold',held:0,seq:0})
    assert.equal(releasePass(s,3/60,25),releasePass(state('kickoff',team),3/60))
  })
}

test('coalesced continuing holds keep elapsed time and wait for release',()=>{
  const s = interruptedPass(0)
  waitForPass(s,{edge:'hold',held:23/60,seq:23})
  waitForPass(s,{action:'none',edge:'hold',held:0,seq:0})
  assert.equal(s.restart.charge.held,23/60)
  assert.equal(releasePass(s,0,25),releasePass(state('kickoff'),23/60))
})

test('an AI release uses its own power after a longer human hold',()=>{
  const s = interruptedPass(0)
  assert.equal(releasePass(s,0.12),releasePass(state('kickoff'),0.12))
})

for (const reset of ['neutral','cancel','fresh press']) {
  test('lost release followed by '+reset+' cannot inflate a new kickoff tap',()=>{
    const s = state('kickoff')
    const tap = {edge:'press',held:1/60}
    waitForPass(s,tap)
    for (let i=2;i<=8;i++) waitForPass(s,{edge:'hold',held:i/60})
    assert.equal(s.restart.charge.held,8/60)
    // B05 rejected the rest of the burst, including release 17 and cancel 18.
    for (let i=9;i<=18;i++) waitForPass(s,null)
    if (reset==='neutral') {
      for (let i=0;i<60;i++) {
        waitForPass(s,{action:'none',edge:'hold',held:0})
        assert.equal(s.restart.charge,undefined)
      }
    } else if (reset==='cancel') {
      waitForPass(s,{action:'cancel',edge:'press',held:0})
      assert.equal(s.restart.charge,undefined)
    }
    waitForPass(s,tap)
    assert.equal(s.restart.charge.held,1/60)
    assert.equal(releasePass(s,1/60),releasePass(state('kickoff'),1/60))
  })
}

test('paced hold survives absent input and host gap fills until release',()=>{
  const s = state('kickoff')
  waitForPass(s,{edge:'press',held:1/60})
  for (const held of [0.05,0.12,0.3]) {
    waitForPass(s,{edge:'hold',held})
    waitForPass(s,null)
    waitForPass(s,{action:'none',edge:'hold',held:0,seq:0})
    assert.equal(s.restart.charge.held,held)
  }
  assert.equal(releasePass(s,0),releasePass(state('kickoff'),0.3))
})

test('a normal paced release can add the final interval of power',()=>{
  const s = state('kickoff')
  waitForPass(s,{edge:'press',held:1/60})
  for (let i=2;i<=9;i++) waitForPass(s,{edge:'hold',held:i/60})
  const speed = releasePass(s,10/60)
  assert.equal(speed,releasePass(state('kickoff'),10/60))
  assert.ok(speed>releasePass(state('kickoff'),1/60))
})

test('neutral after a lost throw release preserves the award and never auto-throws',()=>{
  const s = state('throw')
  waitForPass(s,{edge:'press',held:1/60})
  waitForPass(s,{edge:'hold',held:0.4})
  waitForPass(s,{action:'none',edge:'hold',held:0})
  for (let i=0;i<60;i++) waitForPass(s,null)
  assert.equal(s.restart.charge,undefined)
  assert.equal(s.discipline.countdown,null)
  assert.equal(s.phase,'restart')
})

test('an extended penalty retains the B12 flag through retake and legal release',()=>{
  const s = state('penalty')
  s.penaltyExtended = true
  let ctx = frame(s)
  input(s,ctx,'shot')
  executeRestart(s,ctx)
  stepBall(s,ctx)
  s.ball.pos = {...s.restart.pos,y:0.11}
  assert.equal(confirmRestart(s,ctx),false)
  assert.equal(s.penaltyExtended,true)
  assert.equal(s.events.at(-1).reason,'stationary')
  ctx = frame(s)
  input(s,ctx,'shot')
  executeRestart(s,ctx)
  stepBall(s,ctx)
  assert.equal(confirmRestart(s,ctx),true)
  assert.equal(s.phase,'live')
  assert.equal(s.penaltyExtended,true)
  assert.equal(s.lastRestart.kind,'penalty')
})

function crossing(ctx,x,z=0) {
  ctx.path = [{t:0,pos:{x:Math.sign(x)*52,y:1,z}},{t:1,pos:{x,y:1,z}}]
}

test('C11 boundary decisions feed directly into C12',()=>{
  for (const [x,z,team,expected] of [[53,0,0,'kickoff'],[53,10,1,'corner'],
    [53,10,0,'goalKick'],[21,35,1,'throw']]) {
    const s = state('kickoff')
    s.phase = 'live'
    s.restart = null
    const ctx = frame(s)
    s.lastTouch = {team,playerId:clubs[team].xi[1],tick:s.tick-1,t:0,kind:'pass'}
    ctx.path = [{t:0,pos:{x:0,y:1,z:0}},{t:1,pos:{x,y:1,z}}]
    const decision = decide(s,ctx)
    s.restart = decision.restart
    assert.equal(s.restart.kind,expected)
    s.phase = 'restart'
    const next = frame(s)
    input(s,next)
    executeRestart(s,next)
    stepBall(s,next)
    assert.equal(confirmRestart(s,next),true)
    assert.equal(decide(s,next),null)
    assert.equal(s.lastRestart.kind,expected)
  }
})

test('C11 rejects direct throws, indirect goals, direct own goals and same-tick second touches',()=>{
  for (const [kind,x,outcome] of [['throw',53,'goalKick'],['indirect',53,'goalKick'],
    ['kickoff',-53,'corner'],['corner',53,'goal'],['direct',53,'goal'],['direct',0,'indirect']]) {
    const s = state(kind)
    const ctx = frame(s)
    input(s,ctx)
    executeRestart(s,ctx)
    stepBall(s,ctx)
    if (!x) ctx.touches.push({...s.lastTouch,t:0.6})
    assert.equal(confirmRestart(s,ctx),true)
    if (x) crossing(ctx,x)
    const ruling = decide(s,ctx)
    assert.equal(ruling.type === 'goal' ? 'goal' : ruling.restart.kind,outcome)
    if (!x) assert.equal(ruling.reason,'secondTouch')
  }
})

test('outfield AI covers a disconnected side without taking over a neutral human keeper',()=>{
  const s = state('goalKick')
  frame(s)
  for (const human of [true,false]) {
    s.tick += 60
    const ctx = frame(s)
    for (const p of s.players) {
      if (p.team === 0 && (human || p.position !== 'GK')) input(s,ctx,'none',{edge:'hold'},p.id)
    }
    executeRestart(s,ctx)
    assert.equal(ctx.contacts.length,human ? 0 : 1)
    stepBall(s,ctx)
    assert.equal(confirmRestart(s,ctx),!human)
  }
  assert.equal(s.lastTouch.kind,'loft')
  assert.equal(s.lastRestart.kind,'goalKick')
})

function keeperTurn(s,command) {
  const ctx = frame(s)
  for (const p of s.players) {
    if (p.team === s.restart.team && p.position !== 'GK') input(s,ctx,'none',{edge:'hold'},p.id)
  }
  if (command) input(s,ctx,command.action,command)
  executeRestart(s,ctx)
  assert.equal(executeRestart(s,ctx),null)
  stepBall(s,ctx)
  confirmRestart(s,ctx)
  stepMatch(s,decide(s,ctx,null,evaluateFouls(s,ctx)),ctx)
  return ctx.contacts
}

for (const team of [0,1]) {
  test('late keeper disconnect on team '+team+' takes the goal kick once before expiry',()=>{
    const pending = state('goalKick',team)
    const idle = {action:'none',edge:'hold',held:0,seq:0}
    keeperTurn(pending,idle)
    pending.tick = 480
    assert.deepEqual(keeperTurn(pending,idle),[])
    assert.equal(pending.discipline.delay.start,481)
    const id = pending.restart.takerId
    for (const tick of [482,780,781]) {
      const s = copy(pending)
      s.tick = tick-1
      const contacts = keeperTurn(s)
      assert.equal(s.discipline.countdown,null)
      assert.equal(s.discipline.delay,null)
      if (tick===781) {
        assert.deepEqual(contacts,[])
        assert.equal(s.restart.kind,'corner')
        assert.equal(s.restart.team,1-team)
        assert.equal(s.lastTouch,null)
      } else {
        assert.equal(contacts.length,1)
        assert.equal(s.lastTouch.playerId,id)
        assert.equal(s.lastTouch.kind,'loft')
        assert.equal(s.phase,'live')
        assert.equal(s.restart,null)
        assert.equal(executeRestart(s,frame(s)),null)
        assert.equal(s.events.filter(e=>e.type==='kick').length,1)
      }
    }
  })
}

test('a reconnected keeper keeps control through the delay signal and a sample gap',()=>{
  const s = state('goalKick')
  assert.deepEqual(keeperTurn(s),[])
  s.tick = 60
  const gap = {action:'none',edge:'hold',held:0,seq:0}
  assert.deepEqual(keeperTurn(s,gap),[])
  s.tick = 480
  assert.deepEqual(keeperTurn(s,{action:'pass',edge:'press',held:0.1}),[])
  assert.equal(s.discipline.delay.start,481)
  assert.deepEqual(keeperTurn(s,gap),[])
  assert.equal(s.restart.charge.held,0.1)
  const contacts = keeperTurn(s,{action:'pass',edge:'release',held:0.2})
  assert.equal(contacts.length,1)
  assert.equal(s.lastTouch.kind,'pass')
  assert.equal(s.phase,'live')
  assert.equal(s.discipline.countdown,null)
})

test('the drop receiver cannot offer C04 a strike during the fall',()=>{
  const s = state('drop')
  for (let i=0;i<60 && s.restart;i++) {
    const ctx = frame(s)
    input(s,ctx)
    const id = s.restart.takerId
    executeRestart(s,ctx)
    assert.equal(ctx.commands[id],undefined)
    assert.deepEqual(ctx.contacts,[])
    stepBall(s,ctx)
    confirmRestart(s,ctx)
    stepMatch(s,decide(s,ctx),ctx)
  }
  assert.equal(s.phase,'live')
  assert.equal(s.lastTouch,null)
})

test('C12 preserves pending advantage, and projection alone never reports encroachment',()=>{
  const s = state('penalty')
  const pending = {team:0,tick:0,t:0,shot:false}
  s.advantage = pending
  const ctx = frame(s)
  assert.equal(s.advantage,pending)
  const keeper = s.players.find(p=>p.id === s.restart.keeperId)
  keeper.pos = {...s.restart.pos}
  input(s,ctx,'shot')
  executeRestart(s,ctx)
  stepBall(s,ctx)
  assert.equal(confirmRestart(s,ctx),true)
  assert.deepEqual(ctx.evidence,[])
})

test('only one retake report for an early defender touch on a pending penalty',()=>{
  const s = state('penalty')
  s.lastRestart = {kind:'penalty',team:1,takerId:clubs[1].xi[9],pos:{x:-41.5,z:0},
    tick:0,t:0,otherTouched:false}
  const previous = copy(s.lastRestart)
  const ctx = frame(s)
  const {keeperId,takerId} = s.restart
  input(s,ctx,'shot')
  const c = executeRestart(s,ctx)
  ctx.contacts[0] = {...c,team:1,playerId:keeperId}
  stepBall(s,ctx)
  assert.equal(confirmRestart(s,ctx),false)
  assert.equal(confirmRestart(s,ctx),false)
  assert.equal(s.restart.takerId,takerId)
  assert.deepEqual(ctx.evidence,[{type:'penaltyRetake',reason:'encroachment',t:0,playerId:keeperId}])
  assert.deepEqual(s.lastRestart,previous)
  const decision = decide(s,ctx,null,evaluateFouls(s,ctx))
  assert.equal(decision?.restart?.kind,'penalty')
  assert.equal(decision.restart.team,0)
  assert.equal(decision.restart.takerId,takerId)
  stepMatch(s,decision,ctx)
  frame(s)
  assert.deepEqual(s.restart.pos,{x:41.5,z:0})
  assert.equal(s.restart.takerId,takerId)
  assert.deepEqual(s.score,[0,0])
})

test('a fresh same-side throw cannot inherit the last award’s delay',()=>{
  const s = state('throw')
  const ctx = frame(s)
  signalDelay(s,ctx)
  evaluateFouls(s,ctx)
  assert.ok(s.discipline.delay)
  s.restart = {kind:'throw',team:0,pos:{x:12,z:34}}
  const fresh = frame(s)
  executeRestart(s,fresh)
  assert.equal(evaluateFouls(s,fresh),null)
  assert.equal(s.discipline.delay,null)
  assert.equal(s.discipline.countdown,null)
})

test('delivery on the automatic signal tick wins before a delay is signalled',()=>{
  const s = state('throw')
  executeRestart(s,frame(s))
  s.tick += 479
  const ctx = frame(s)
  input(s,ctx)
  executeRestart(s,ctx)
  assert.equal(s.restart.taking,true)
  assert.equal(signalDelay(s,ctx),false)
  assert.deepEqual(ctx.evidence,[])
  stepBall(s,ctx)
  assert.equal(confirmRestart(s,ctx),true)
  assert.equal(evaluateFouls(s,ctx),null)
  assert.equal(s.discipline.countdown,null)
})
