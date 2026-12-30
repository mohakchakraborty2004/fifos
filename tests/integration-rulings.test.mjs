import test from 'node:test'
import assert from 'node:assert/strict'
import {createMatch} from '../host/match.mjs'
import {createLoop} from '../runtime/index.mjs'
import {createInput} from '../input/index.mjs'
import {create,step,message} from '../integration/simulation.mjs'
import {createSync,encodeSnapshot} from '../sync/index.mjs'
import {emitEvent} from '../integration/events.mjs'
import {chargePower,createOnlineMeter} from '../integration/controls.mjs'
import {createReplay} from '../replay/index.mjs'
import {present} from '../hud/presentation.mjs'
import {effectiveKeeper} from '../contracts/keeper.mjs'
import {startShootout} from '../match/shootout.mjs'
import {recordInjury,substitute} from '../match/index.mjs'
import {clubs} from '../roster/index.mjs'
import {matchFactory} from '../sim-qa/match.mjs'
import {command,place,launch,xy,xyz} from '../sim-qa/support.mjs'

// Use the match host's real input queue, 20 Hz replication, phase changes
// and separate event envelopes. Give the two clients a common zero-jitter clock.
function paired(t,s,observe) {
  t.mock.timers.enable({apis:['Date'],now:100000})
  let loop
  const views = [0,1].map(seat=>({
    client:createSync({seat,send:assert.fail,now:Date.now}),
    replay:createReplay({seat,send:assert.fail}),events:[]
  }))
  // Some rulings start on the strike tick itself (including a first touch
  // immediately after a drop). Stage that one solver input explicitly.
  // Never send it as a client command or replace an actual queued sample.
  /** @type {{team:number,command:import('../contracts/index.mjs').Command}|undefined} */
  let staged
  /** @param {number} team @param {object} fields */
  function stageStrike(team,fields) {
    assert.equal(staged,undefined)
    staged={team,command:command(s,team,{...fields,edge:'release'})}
  }
  /** @type {typeof step} */
  function simulate(state,inputs=[],...args) {
    if (staged) {
      const fixture=staged
      staged=undefined
      assert.equal(inputs[fixture.team],null)
      assert.equal(state.tick+1,fixture.command.tick)
      inputs=inputs.slice()
      inputs[fixture.team]=fixture.command
    }
    return step(state,inputs,...args)
  }
  const seats=[{socket:1},{socket:2}]
  const host = createMatch({
    config:{},simulation:{create:()=>s,step:simulate,message},codec:{encodeSnapshot},
    // Keep fractional milliseconds for charge timing. Date still drives snapshots.
    monotonicNow:()=>s.tick*1000/60,seats,createLoop(options){return loop=createLoop(options)},
    send(socket,packet) {
      const view = views[socket-1]
      const {client,replay,events} = view
      const msg = JSON.parse(JSON.stringify(packet))
      observe?.(socket-1,msg)
      if (msg.type==='event') events.push(msg.event)
      const accepted = client.receive(msg)
      if (msg.type==='event') {
        if (accepted) replay.recordEvent(msg.event)
      } else {
        assert.ok(accepted)
        view.ack = msg.ack
        if (msg.type==='snapshot') view.inputSeq = msg.inputSeq
        view.state = msg.type==='snapshot' ? msg.state : {...view.state,...msg.patch,tick:msg.tick}
        replay.record(view.state)
      }
    },
    changed(){},failed:assert.fail
  })
  t.after(()=>{
    host.stop()
    for (const {client,replay} of views) {client.dispose();replay.dispose()}
  })
  for (const seat of [0,1]) host.restore(seat)
  function advance(to) {
    while (s.tick<to) {
      const before = s.tick
      t.mock.timers.tick(Math.round((before+1)*1000/60)-Math.round(before*1000/60))
      loop.advance(1/60)
      assert.equal(s.tick,before+1)
    }
  }
  return {host,stageStrike,views,advance,seats}
}

for (const [boundary,x,z,dx,dz] of [
  ['own goal',-52.08,0,-1,0],
  ['corner',-52.08,6,-1,0],
  ['throw-in',0,33.58,0,1]
]) test('failed advantage before an untouched '+boundary+' restores the original kick for both seats',async t=>{
  const {s,runner,marker} = (await matchFactory(42))()
  place(runner,x,z).facing = xy(dx,dz)
  place(marker,x-.65*dx,z-.65*dz).facing = xy(dx,dz)
  launch(s,xyz(x+.4*dx,.11,z+.4*dz),xyz(3*dx,0,3*dz))
  s.possession = 0
  s.lastTouch = {kind:'dribble',playerId:runner.id,tick:0,t:.5,team:0,pos:{...s.ball.pos},deliberate:true}
  const {host,views,advance} = paired(t,s)
  host.input(1,command(s,1,{action:'slide',edge:'press',aim:xy(dx,dz)}))
  advance(1)
  assert.equal(s.advantage.team,0)
  const original = structuredClone(s.advantage.decision.restart)
  assert.deepEqual(original,{kind:'direct',team:0,pos:xy(x,z)})
  advance(3)
  assert.equal(s.lastTouch.tick,0)
  assert.equal(s.phase,'stoppage')
  assert.deepEqual(s.restart,original)
  assert.equal(s.advantage,null)
  advance(6)
  for (const state of [s,...views.map(v=>v.client.sample())]) {
    assert.deepEqual(state.score,[0,0])
    assert.deepEqual(state.stats.map(p=>[p.goals,p.shots,p.shotsOnTarget,p.fouls,p.yellowCards]),
      [[0,0,0,0,0],[0,0,0,1,1]])
    assert.deepEqual(state.personnel[1].cautions.map(c=>c.playerId),[marker.id])
  }
  for (const {events,replay} of views) {
    assert.ok(!events.some(e=>e.type==='goal'))
    assert.deepEqual(events.filter(e=>e.type==='card').map(e=>[e.playerId,e.color]),[[marker.id,'yellow']])
    assert.deepEqual(events.filter(e=>e.type==='whistle').map(e=>e.restart),[original])
    assert.equal(replay.sample(Date.now()),null)
  }
})

async function powerChallenge(t,team,{challenge,x=38,action='slide',late=false,expiry,offside}) {
  const {s,teams} = (await matchFactory(42))()
  const sign = s.attack[team], other = 1-team
  const shooter = teams[team].find(p=>p.position==='FW')
  const marker = teams[other].find(p=>p.position==='DF')
  s.selected[team]=shooter.id
  s.selected[other]=marker.id
  s.nextSelected=[...s.selected]
  place(shooter,35*sign,0)
  // The area cases with offside use the same positions from kick through
  // involvement. Stage the other duels immediately before the input.
  const fromKick = offside && x===38
  function positionDuel() {
    place(marker,x*sign,5).facing=xy(sign)
    const gap = late ? (fromKick ? 1.31 : 1.4) : .65
    place(teams[team][7],(x+gap)*sign,5).facing=xy(sign)
  }
  if (fromKick) positionDuel()
  if (offside) place(teams[team][6],offside.x*sign,offside.z)
  launch(s,xyz(35.62*sign,.11))
  if (expiry) s.clock=2700-expiry/8
  const {host,stageStrike,views,advance}=paired(t,s)
  stageStrike(team,{action:'power',held:.7,aim:xy(sign)})
  advance(challenge-1)
  assert.equal(s.possession,null)
  assert.deepEqual([s.lastTouch.tick,s.lastTouch.kind,s.lastTouch.playerId],[1,'power',shooter.id])
  if (fromKick) assert.equal(s.selected[other],marker.id)
  else {
    positionDuel()
    s.selected[other]=marker.id
  }

  const clean = structuredClone(s)
  host.input(other,command(s,other,{action,edge:'press',aim:xy(sign)}))
  return {s,teams,clean,shooter,marker,sign,other,host,views,advance}
}

for (const team of [0,1]) for (const [action,when,x] of [
  ['tackle','crossing',32], ['slide','crossing',32], ['slide','in flight',32], ['slide','after crossing',32],
  ['tackle','crossing',38], ['slide','crossing',38], ['slide','in flight',38],
  ['slide','at expiry',38], ['slide','before expiry',38]
]) test('seat '+team+' scores through an off-ball '+action+' at x='+x+' — '+when,async t=>{
  const goalTick = 37-team
  const late = when==='after crossing'
  const challenge = when==='in flight' ? 19 : when==='before expiry' ? goalTick-1 : goalTick
  const expiry = when.endsWith('expiry') ? goalTick : undefined
  const {s,clean,shooter,marker,other,host,views,advance} =
    await powerChallenge(t,team,{challenge,x,action,late,expiry})

  // Compare every remaining flight tick against the same shot without the challenge.
  while (s.tick<goalTick) {
    step(clean,[null,null],[true,true])
    advance(s.tick+1)
    assert.deepEqual(s.ball,clean.ball)
    if (s.tick<goalTick) assert.equal(s.phase,'live')
  }
  assert.equal(clean.phase,'goal')
  assert.equal(s.phase,'goal')
  if (expiry) assert.equal(s.restart,null)
  assert.equal(s.advantage,null)
  const tackle = s.events.find(e=>e.type==='tackle' && e.playerId===marker.id)
  assert.equal(tackle.tick,challenge)
  assert.equal(tackle.outcome,'playerFirst')
  assert.equal(tackle.t>.5,late)
  const booked = action==='slide' && !late
  advance(45)
  for (const seat of [0,1]) host.restore(seat)
  for (const state of [s,...views.map(v=>v.client.sample())]) {
    const {goals,shots,shotsOnTarget}=state.stats[team]
    assert.deepEqual([state.score[team],state.score[other],goals,shots,shotsOnTarget],[1,0,1,1,1])
    assert.equal(state.stats[other].fouls,late?0:1)
    assert.equal(state.stats[other].yellowCards,booked?1:0)
    assert.deepEqual(state.personnel[other].cautions.map(c=>c.playerId),booked?[marker.id]:[])
  }
  for (const {events} of views) {
    assert.deepEqual(events.filter(e=>e.type==='goal').map(e=>[e.tick,e.playerId]),[[goalTick,shooter.id]])
    assert.deepEqual(events.filter(e=>e.type==='card').map(e=>[e.playerId,e.color]),booked?[[marker.id,'yellow']]:[])
    assert.ok(!events.some(e=>e.type==='whistle'))
  }
})

async function deflectedShot(t,team,{x=51.5,z=.3,keeperX,offside=false,soft=false}={}) {
  const {s,teams} = (await matchFactory(42))()
  const sign=s.attack[team], other=1-team
  const shooter=teams[team].find(p=>p.position==='FW')
  const marker=teams[other].find(p=>p.position==='DF')
  s.selected[team]=shooter.id
  s.selected[other]=marker.id
  s.nextSelected=[...s.selected]
  place(shooter,35*sign,0)
  place(marker,x*sign,z)
  if (keeperX) place(teams[other][0],keeperX*sign,0)
  if (offside) place(teams[team][6],52.25*sign,-1.3)
  launch(s,xyz(35.62*sign,.11))
  const {host,stageStrike,views,advance}=paired(t,s,(_,msg)=>{
    assert.equal(Object.hasOwn((msg.state ?? msg.patch)?.discipline ?? {},'flight'),false)
  })
  stageStrike(team,{action:soft ? 'shot' : 'power',held:soft ? .1 : .7,aim:xy(sign)})
  advance(1)
  const strike={tick:s.lastTouch.tick,t:s.lastTouch.t}
  function challenge(gap) {
    assert.equal(s.selected[other],marker.id)
    marker.facing=xy(0,1)
    place(teams[team][7],marker.pos.x,marker.pos.z+gap).facing=xy(0,1)
    return command(s,other,{action:'slide',edge:'press',aim:xy(0,1)})
  }
  return {s,other,marker,host,views,advance,strike,challenge}
}

for (const team of [0,1]) for (const [scenario,gap] of [
  ['block',.65], ['parry then block',.65], ['next tick',.65],
  ['before crossing',1.38], ['after crossing',1.42]
]) test('seat '+team+' resolves a slide after a deflection — '+scenario,async t=>{
  const parry=scenario==='parry then block', late=scenario==='after crossing'
  const setup=parry ? {keeperX:52,x:team ? 50.7 : 51,z:team ? -.5 : -.35} : {}
  const {s,other,marker,host,views,advance,strike,challenge}=await deflectedShot(t,team,setup)
  const blockTick=parry ? 35+2*team : 33
  const end=parry ? 85+team : 42-3*team
  const foulTick=scenario==='next tick' ? blockTick+1 : end
  if (parry) {
    advance(34-team)
    assert.equal(s.lastTouch.kind,'parry')
    assert.equal(s.lifecycle.shotTeam,null)
    assert.deepEqual(s.discipline.flight,strike)
    for (const seat of [0,1]) host.restore(seat)
  }
  advance(blockTick)
  assert.deepEqual([s.lastTouch.tick,s.lastTouch.kind,s.lastTouch.playerId,s.lastTouch.deliberate],
    [blockTick,'block',marker.id,false])
  const block=JSON.parse(JSON.stringify(s.lastTouch))
  for (const seat of [0,1]) {
    host.restore(seat)
    assert.deepEqual(views[seat].client.sample().lastTouch,block)
  }
  advance(foulTick-1)
  assert.equal(s.possession,null)
  const slide=challenge(gap)

  // The host's JSON checkpoint retains the shot time behind the last touch.
  // Neither client's snapshots or deltas should include it.
  const resumed=JSON.parse(JSON.stringify(s)), clean=structuredClone(s)
  const flight=resumed.discipline.flight
  host.input(other,slide)
  while (s.tick<end) {
    const input=s.tick+1===foulTick ? slide : null
    step(resumed,team ? [input,null] : [null,input],[true,true])
    step(clean,[null,null],[true,true])
    advance(s.tick+1)
    assert.deepEqual(s.ball,clean.ball)
  }
  assert.equal(clean.phase,'goal')
  assert.equal(s.phase,'goal')
  assert.deepEqual(flight,strike)
  assert.equal(s.discipline.flight,undefined)
  assert.deepEqual(resumed.ball,s.ball)
  const hit=s.events.find(e=>e.type==='tackle')
  assert.deepEqual([hit.tick,hit.playerId,hit.outcome],[foulTick,marker.id,'playerFirst'])
  if (gap>1) assert.equal(hit.t>.5,late)
  for (const seat of [0,1]) host.restore(seat)
  const states=[s,resumed]
  for (const {client,replay,events} of views) {
    states.push(client.sample())
    assert.deepEqual(events.filter(e=>e.type==='card').map(e=>[e.playerId,e.color]),late ? [] : [[marker.id,'yellow']])
    assert.equal(events.filter(e=>e.type==='whistle').length,0)
    const goals=events.filter(e=>e.type==='goal')
    assert.deepEqual(goals.map(e=>e.tick),[end])
    assert.ok(!Object.hasOwn(goals[0],'playerId'))
    const frames=[replay.sample(0)]
    const result=replay.sample(1000,frame=>frames.push(frame))
    assert.deepEqual(frames.find(frame=>frame.tick===blockTick).lastTouch,block)
    assert.ok(frames.every(frame=>!Object.hasOwn(frame.discipline ?? {},'flight')))
    states.push(result)
  }
  for (const state of states) {
    const attack=state.stats[team], defense=state.stats[other]
    assert.deepEqual([state.restart.kind,state.restart.team],['kickoff',other])
    assert.deepEqual(state.score,clean.score)
    assert.deepEqual([attack.goals,attack.shots,attack.shotsOnTarget],[1,1,1])
    assert.deepEqual([defense.saves,defense.fouls,defense.yellowCards],[Number(parry),Number(!late),Number(!late)])
    assert.deepEqual(state.personnel[other].cautions.map(c=>c.playerId),late ? [] : [marker.id])
    assert.deepEqual(JSON.parse(JSON.stringify(state.lastTouch)),block)
  }
})

for (const team of [0,1]) for (const [scenario,setup,tick,kind] of [
  ['deliberate play',{z:.37},49-4*team,'dribble'],
  ['caught',{keeperX:51.5,x:38,z:5,soft:true},52-team,'catch'],
  ['parried away',{keeperX:51.5,x:38,z:5},34,'parry'],
  ['wide',{z:team ? .23 : .26},40,'block'],
  ['offside first',{offside:true},38-team,'block'],
  ['foul first',{offside:true},38-team,'block']
]) test('seat '+team+' keeps the correct ruling after a shot — '+scenario,async t=>{
  const {s,other,host,views,advance,challenge}=await deflectedShot(t,team,setup)
  const caught=kind==='catch', earlyOffside=scenario==='offside first'
  advance(caught ? tick : tick-1)
  assert.equal(s.lastTouch.kind,kind)
  if (caught) {
    assert.equal(s.ball.heldBy,s.lastTouch.playerId)
    assert.equal(s.discipline.flight,undefined)
    advance(tick+1)
  } else {
    assert.equal(s.possession,null)
    if (kind==='dribble') {
      assert.equal(s.lastTouch.deliberate,true)
      assert.equal(s.discipline.flight,undefined)
    }
    const clean=scenario==='wide' ? structuredClone(s) : null
    host.input(other,challenge(earlyOffside ? 1.45 : .65))
    advance(tick)
    if (setup.offside) {
      const slide=s.events.find(e=>e.type==='tackle')
      assert.equal(s.lastTouch.tick,tick)
      assert.equal(s.lastTouch.t<slide.t,earlyOffside)
    }
    if (clean) {
      while (clean.phase==='live' && clean.tick<65) step(clean,[null,null],[true,true])
      assert.deepEqual([clean.restart.kind,clean.tick],['corner',59+2*team])
    }
  }
  assert.equal(s.discipline.flight,undefined)
  for (const seat of [0,1]) host.restore(seat)
  for (const state of [s,...views.map(v=>v.client.sample())]) {
    assert.deepEqual(state.score,[0,0])
    assert.equal(state.restart?.kind,caught ? undefined : earlyOffside ? 'indirect' : 'penalty')
    const count=Number(!caught && !earlyOffside)
    assert.deepEqual([state.stats[other].fouls,state.stats[other].yellowCards],[count,count])
  }
})

for (const team of [0,1]) for (const x of [32,38]) for (const [challenge,glance,late,extra] of [
  [19,false,false], [19,false,false,true], [19,true,false], [21,true,false], [21,true,true]
]) test('seat '+team+' offside on '+(glance?'glance':'block')+' with slide at x='+x+
    (late?' after involvement':' before involvement on tick '+challenge)+(extra?' and another slide after':''),async t=>{
  const offside = glance ? xy(45.7,-.3) : xy(46)
  const {s,other,marker,host,views,advance,teams} =
    await powerChallenge(t,team,{challenge,x,offside,late})
  advance(20)
  if (challenge===19) {
    assert.equal(s.advantage.decision.restart.kind,x===38?'penalty':'direct')
    assert.equal(s.advantage.delayed.playerId,marker.id)
  }
  assert.equal(s.stats[other].fouls,challenge===19?1:0)
  assert.equal(s.stats[other].yellowCards,0)
  for (const seat of [0,1]) host.restore(seat)
  if (extra) {
    const second=teams[other][4]
    place(second,38*s.attack[team],-2).facing=xy(s.attack[team])
    place(teams[team][8],39.4*s.attack[team],-2).facing=xy(s.attack[team])
    s.selected[other]=second.id
    host.input(other,command(s,other,{action:'slide',edge:'press',aim:xy(s.attack[team])}))
  }
  advance(21)
  assert.equal(s.lastTouch.kind,'block')
  assert.equal(s.lastTouch.playerId,teams[team][6].id)
  assert.equal(s.lastTouch.tick,21)
  const hit = s.events.find(e=>e.type==='tackle' && e.playerId===marker.id)
  assert.equal(hit.tick,challenge)
  assert.equal(hit.outcome,'playerFirst')
  assert.equal(hit.tick+hit.t > s.lastTouch.tick+s.lastTouch.t,late)
  if (extra) assert.ok(s.events.some(e=>e.tick===21 && e.type==='tackle' &&
    e.outcome==='playerFirst' && e.t>s.lastTouch.t))
  assert.equal(s.advantage,null)
  assert.equal(s.restart.kind,late?'indirect':x===38?'penalty':'direct')
  assert.equal(s.restart.team,late?other:team)
  if (!late) assert.deepEqual(s.restart.pos,x===38?xy(41.5*s.attack[team]):hit.pos)
  const whistle = s.events.find(e=>e.type==='whistle')
  assert.equal(whistle.tick,21)
  assert.equal(whistle.playerId,late?teams[team][6].id:marker.id)
  for (const seat of [0,1]) {
    host.restore(seat)
    assert.deepEqual(views[seat].state.restart,s.restart)
  }
  advance(24)
  for (const state of [s,...views.map(v=>v.client.sample())]) {
    assert.deepEqual(state.score,[0,0])
    assert.equal(state.stats[other].fouls,late?0:1)
    assert.equal(state.stats[other].yellowCards,late?0:1)
    assert.deepEqual(state.personnel[other].cautions.map(c=>c.playerId),late?[]:[marker.id])
  }
  for (const {events} of views) {
    assert.deepEqual(events.filter(e=>e.type==='whistle').map(e=>e.restart),[s.restart])
    assert.deepEqual(events.filter(e=>e.type==='card').map(e=>[e.playerId,e.color]),late?[]:[[marker.id,'yellow']])
  }
})

for (const team of [0,1]) for (const [challenge,expiry] of [[19,19],[19,20],[35-team,36-team],[36-team,36-team]]) {
  test('seat '+team+' keeps its unresolved penalty at expiry '+expiry+' after foul '+challenge,async t=>{
    const {s,other,marker,host,views,advance,sign} = await powerChallenge(t,team,{challenge,expiry})
    advance(expiry)
    assert.equal(s.phase,'stoppage')
    assert.equal(s.penaltyExtended,true)
    assert.equal(s.restart.kind,'penalty')
    assert.equal(s.restart.team,team)
    assert.deepEqual(s.score,[0,0])
    assert.equal(s.stats[team].shots,1)
    assert.equal(s.stats[team].shotsOnTarget,0)
    assert.equal(s.advantage,null)
    for (const seat of [0,1]) host.restore(seat)
    for (const {state} of views) assert.deepEqual(state.restart,s.restart)
    advance(expiry+30)
    assert.equal(s.phase,'restart')
    advance(expiry+31)
    host.input(team,command(s,team,{action:'shot',edge:'press',aim:xy(.6*sign,.8)}))
    advance(expiry+61)
    host.input(team,command(s,team,{action:'shot',edge:'release',held:.5,aim:xy(.6*sign,.8)}))
    advance(expiry+62)
    assert.equal(s.lastRestart.kind,'penalty')
    assert.equal(s.lastTouch.kind,'shot')
    advance(expiry+121)
    assert.equal(s.phase,'goal')
    assert.equal(s.restart,null)
    advance(expiry+277)
    for (const state of [s,...views.map(v=>v.state)]) {
      assert.equal(state.phase,'halftime')
      assert.equal(state.score[team],1)
      assert.equal(state.stats[team].shots,2)
      assert.equal(state.stats[team].shotsOnTarget,1)
      assert.equal(state.stats[other].fouls,1)
      assert.equal(state.stats[other].yellowCards,1)
    }
    for (const {events} of views) {
      assert.equal(events.filter(e=>e.type==='goal').length,1)
      assert.deepEqual(events.filter(e=>e.type==='card').map(e=>[e.playerId,e.color]),[[marker.id,'yellow']])
    }
  })
}

for (const team of [0,1]) for (const [scenario,x,gap,goalTick] of [
  ['same tick',52.18,.65,1], ['next tick',52.13,.65,2],
  ['at expiry',52.18,.65,1], ['challenge after goal',52.20,1.40,1]
]) test('successful advantage for seat '+team+' counts only an in-play foul — '+scenario,async t=>{
  const {s,teams} = (await matchFactory(42))()
  const sign = s.attack[team], offender = 1-team
  const runner = teams[team].find(p=>p.position==='FW')
  const marker = teams[offender].find(p=>p.position==='DF')
  s.selected[team]=runner.id
  s.selected[offender]=marker.id
  s.nextSelected=[...s.selected]
  place(runner,x*sign,0).facing=xy(sign)
  place(marker,32*sign,5*sign).facing=xy(sign)
  place(teams[team][7],(32+gap)*sign,5*sign).facing=xy(sign)
  launch(s,xyz((x+.4)*sign,.11),xyz(3*sign))
  s.possession=team
  s.lastTouch={kind:'dribble',playerId:runner.id,tick:0,t:0,team,pos:{...s.ball.pos},save:false,deliberate:true}
  if (scenario==='at expiry') s.clock=2700
  const {host,views,advance}=paired(t,s)
  host.input(offender,command(s,offender,{action:'slide',edge:'press',aim:xy(sign)}))
  advance(1)
  const late = scenario==='challenge after goal'
  const tackle = s.events.find(e=>e.type==='tackle')
  assert.equal(tackle.playerId,marker.id)
  assert.equal(tackle.t>.5,late)
  if (goalTick===2) {
    assert.equal(s.advantage.team,team)
    assert.equal(s.stats[offender].fouls,1)
    advance(2)
  }
  assert.equal(s.phase,'goal')
  assert.equal(s.advantage,null)
  assert.equal(s.stats[offender].fouls,late?0:1)
  if (scenario==='at expiry') assert.equal(s.restart,null)
  advance(6)
  for (const seat of [0,1]) host.restore(seat)
  if (scenario==='at expiry') {
    advance(183)
    assert.equal(s.phase,'halftime')
  }
  for (const state of [s,...views.map(v=>v.client.sample())]) {
    assert.equal(state.score[team],1)
    assert.equal(state.score[offender],0)
    assert.equal(state.stats[team].fouls,0)
    assert.equal(state.stats[offender].fouls,late?0:1)
    assert.equal(state.stats[offender].yellowCards,late?0:1)
    assert.deepEqual(state.personnel[offender].cautions.map(c=>c.playerId),late?[]:[marker.id])
    assert.ok(!JSON.stringify(state).includes('advantageFoulTeam'))
  }
  for (const {events} of views) {
    assert.deepEqual(events.filter(e=>e.type==='goal').map(e=>e.tick),[goalTick])
    assert.deepEqual(events.filter(e=>e.type==='card').map(e=>[e.playerId,e.color]),late?[]:[[marker.id,'yellow']])
    assert.ok(!events.some(e=>e.type==='whistle'))
  }
})

for (const team of [0,1]) for (const [scenario,x,gap] of [
  ['same tick',51.6,1], ['next tick',51.4,1], ['at expiry',51.6,1], ['challenge after crossing',51.7,1.44]
]) test('standing goal kick after a power shot by seat '+team+' — '+scenario,async t=>{
  const {s,teams} = (await matchFactory(20260011))()
  const sign=s.attack[team], offender=1-team
  const runner=teams[team].find(p=>p.position==='FW')
  const marker=teams[offender].find(p=>p.position==='DF')
  s.selected[team]=runner.id
  s.selected[offender]=marker.id
  s.nextSelected=[...s.selected]
  place(runner,x*sign,25*sign).facing=xy(sign)
  place(marker,(x-gap)*sign,25*sign).facing=xy(sign)
  launch(s,xyz((x+.6)*sign,.11,25*sign))
  const expiry=scenario==='at expiry'
  if (expiry) s.clock=2700
  const {host,stageStrike,views,advance}=paired(t,s)
  stageStrike(team,{action:'power',held:.7,aim:xy(sign)})
  host.input(offender,command(s,offender,{action:'slide',edge:'press',aim:xy(sign)}))
  advance(1)
  const late=scenario==='challenge after crossing'
  const tackle=s.events.find(e=>e.type==='tackle')
  assert.equal(tackle.playerId,marker.id)
  assert.equal(tackle.t>.75,late)
  if (scenario==='next tick') {
    assert.equal(s.advantage.team,team)
    assert.equal(s.stats[offender].fouls,1)
    advance(2)
  }
  if (expiry) {
    assert.equal(s.phase,'halftime')
    assert.equal(s.restart,null)
  } else {
    assert.equal(s.restart.kind,'goalKick')
    assert.equal(s.restart.team,offender)
  }
  assert.equal(s.advantage,null)
  const expected=late?0:1
  assert.equal(s.stats[offender].fouls,expected)
  advance(6)
  for (const seat of [0,1]) host.restore(seat)
  for (const state of [s,...views.map(v=>v.client.sample())]) {
    assert.deepEqual(state.score,[0,0])
    assert.equal(state.stats[team].fouls,0)
    assert.equal(state.stats[offender].fouls,expected)
    assert.equal(state.stats[offender].yellowCards,expected)
    assert.deepEqual(state.personnel[offender].cautions.map(c=>c.playerId),late?[]:[marker.id])
    assert.ok(!JSON.stringify(state).includes('advantageFoulTeam'))
  }
  for (const {events} of views) {
    assert.deepEqual(events.filter(e=>e.type==='card').map(e=>[e.playerId,e.color]),late?[]:[[marker.id,'yellow']])
    assert.deepEqual(events.filter(e=>e.type==='whistle').map(e=>[e.tick,e.restart.kind]),
      expiry?[]:[[scenario==='next tick'?2:1,'goalKick']])
  }
})

for (const team of [0,1]) for (const late of [false,true]) {
  test('seat '+team+' faces the reserve keeper substituted '+(late?'after':'before')+' penalty setup',t=>{
    const s = create({clubs:['CBA','VGR'],matchId:'keeper-change',seed:42})
    const sign = s.attack[team], defending = 1-team
    const reserve = team?'CBA-nor':'VGR-cor'
    const outId = team?'CBA-ban':'VGR-ves'
    const fallback = team?'CBA-dem':'VGR-blu'
    const dismissed = s.players.find(p=>p.team===defending && p.position==='GK')
    dismissed.red = true
    s.personnel[defending].dismissed.push(dismissed.id)
    s.lifecycle.started = true
    s.phase = 'restart'
    s.restart = {kind:'penalty',team,pos:xy(41.5*sign)}
    const {host,views,advance} = paired(t,s)
    const sub = () => {
      const result = host.message(defending,{v:1,type:'tactics',matchId:s.matchId,seq:1,outId,inId:reserve})
      assert.ok(result.ok)
    }
    if (!late) sub()
    advance(3)
    const taker = s.restart.takerId
    host.input(team,command(s,team,{action:'shot',edge:'press',held:.05,move:xy(0,.1),aim:xy(.6*sign,.3)}))
    advance(4)
    const charge = structuredClone(s.restart.charge)
    assert.equal(charge.action,'shot')
    if (late) {
      assert.equal(s.restart.keeperId,fallback)
      for (const {client} of views) assert.equal(client.sample().selected[defending],fallback)
      sub()
    }
    advance(6)
    // At 20 Hz the old interpolation interval would run from tick 3 to
    // tick 6. The former stand-in must leave the line immediately.
    function checkLine(state) {
      assert.equal(state.restart.keeperId,reserve)
      assert.equal(state.selected[defending],reserve)
      assert.equal(state.restart.preparedTick,1)
      assert.equal(state.restart.takerId,taker)
      assert.deepEqual(state.restart.charge,state===s?charge:undefined)
      assert.ok(!state.players.some(p=>p.id===outId))
      const defenders = state.players.filter(p=>p.team===defending && !p.red)
      assert.deepEqual(defenders.filter(p=>p.pos.x*sign>36).map(p=>p.id),[reserve])
      assert.deepEqual(defenders.find(p=>p.id===reserve).pos,xy(52.5*sign))
      assert.ok(defenders.some(p=>p.id===fallback))
    }
    checkLine(s)
    for (const {client} of views) for (const ms of [0,25]) checkLine(client.sample(Date.now()+ms))
    advance(9)
    for (const {client} of views) checkLine(client.sample())
    advance(15)
    host.input(team,command(s,team,{action:'shot',edge:'release',held:.1,aim:xy(.6*sign,.3)}))
    advance(54)
    for (const state of [s,...views.map(v=>v.client.sample())]) {
      assert.deepEqual(state.score,[0,0])
      assert.equal(state.stats[defending].saves,1)
      assert.equal(state.ball.heldBy,reserve)
      assert.equal(state.lastTouch.kind,'catch')
      assert.equal(state.lastTouch.playerId,reserve)
      assert.equal(state.personnel[defending].used,1)
    }
    for (const {events} of views) {
      assert.deepEqual(events.filter(e=>e.type==='restart' && e.reason==='ready').map(e=>e.tick),[1])
      assert.deepEqual(events.filter(e=>e.type==='kick').map(e=>e.tick),[16])
      assert.deepEqual(events.filter(e=>e.type==='save').map(e=>e.playerId),[reserve])
      assert.ok(!events.some(e=>e.type==='goal'))
    }
  })
}

test('a later slide cannot displace the earlier loss of advantage on a goal crossing',async()=>{
  const make = await matchFactory(42)
  for (const order of ['none','before','after']) {
    const {s,runner,marker,teams,tick} = make()
    // Moving the second victim 8 cm changes the order of the slide and
    // the dribble, without injecting any contacts or referee decisions.
    for (const [p,x,z,speed=0] of [
      [runner,51.79,-.47,2],[marker,32,5],[teams[0][7],33,5],[teams[1][2],49,5],
      [teams[0][9],order==='before'?50.22:50.30,5],[teams[1][3],51.585,.17,5]
    ]) {
      place(p,x,z).facing = xy(1)
      p.vel = xy(speed)
    }
    s.selected[1] = teams[1][2].id
    s.nextSelected = [...s.selected]
    launch(s,xyz(52.438,.11),xyz(3))
    s.possession = 0
    s.lastTouch = {team:0,playerId:runner.id,tick:0,t:0,kind:'dribble',
      pos:{...s.ball.pos},save:false,deliberate:true}
    const play = (action,sign=1) => tick({move:xy(.35)},action && {action,edge:'press',aim:xy(sign)})
    play('switch',-1)
    play('slide')
    assert.equal(s.advantage.team,0)
    const original = structuredClone(s.advantage.decision.restart)
    assert.equal(original.kind,'direct')
    assert.ok(Math.abs(original.pos.x-32.98622)<.00001)
    play('switch')
    play(order==='none'?undefined:'slide')
    const second = s.events.find(e=>e.tick===4 && e.type==='tackle')
    assert.equal(s.lastTouch.playerId,'VGR-rak')
    assert.equal(s.lastTouch.kind,'dribble')
    assert.ok(Math.abs(s.lastTouch.t-.34862)<.00001)
    if (order==='none') assert.equal(second,undefined)
    else assert.ok(order==='before'?second.t<s.lastTouch.t:second.t>s.lastTouch.t)
    const restart = order==='before' ? {kind:'penalty',team:0,pos:xy(41.5)} : original
    const cautions = order==='before' ? ['VGR-blu','VGR-yel'] : ['VGR-blu']
    assert.deepEqual(s.score,[0,0],order)
    assert.deepEqual(s.restart,restart)
    assert.deepEqual(s.events.filter(e=>e.type==='whistle').map(e=>e.restart),[restart])
    assert.ok(!s.events.some(e=>e.type==='goal'))
    assert.deepEqual(s.events.filter(e=>e.type==='card').map(e=>e.playerId),cautions)
    assert.deepEqual(s.personnel[1].cautions.map(c=>c.playerId),cautions)
    assert.deepEqual(s.stats.map(p=>[p.goals,p.shots,p.fouls,p.yellowCards]),
      [[0,0,0,0],[0,0,cautions.length,cautions.length]])
  }
})

test('only a shot through the fractional advantage deadline can keep play live',async()=>{
  const make = await matchFactory(42)
  for (const when of [null,.39,.4,.400001,.41,.9]) {
    const {s,runner,marker,context,adjudicate} = make()
    s.possession = 0
    const initial = context()
    initial.evidence.push({type:'challenge',kind:'slide',playerId:marker.id,victimId:runner.id,
      pos:xy(-20),t:.4,force:.35,reckless:true,speed:3,ballFirst:false})
    adjudicate(initial)
    const original = structuredClone(s.advantage.decision.restart)
    s.possession = null
    while (s.tick<120) adjudicate(context())
    const final = context()
    if (when!=null) {
      s.lastTouch = {kind:'shot',team:0,playerId:runner.id,tick:s.tick,t:when,pos:{...s.ball.pos}}
      final.touches.push(s.lastTouch)
    }
    const result = adjudicate(final)
    assert.equal(s.tick,121)
    assert.equal(s.advantage,null)
    assert.equal(s.stats[1].fouls,1)
    if (when!=null && when<=.4) {
      assert.equal(s.phase,'live')
      assert.equal(s.restart,null)
      assert.ok(!s.events.some(e=>e.type==='whistle'))
    } else {
      assert.equal(result.t,.4)
      assert.deepEqual(s.restart,original)
      assert.deepEqual(s.events.filter(e=>e.type==='whistle').map(e=>e.restart),[original])
      assert.deepEqual(s.events.filter(e=>e.type==='card').map(e=>e.playerId),[marker.id])
      assert.equal(s.stats[1].yellowCards,1)
    }
  }
})

for (const team of [0,1]) for (const change of ['keeper','outfielder','preview']) {
  test('seat '+team+' sees a same-tick restored penalty after replacing the '+change,t=>{
    const standIn = change!=='keeper'
    const s = create({clubs:['CBA','VGR'],matchId:'instant-change',seed:42})
    const sign = s.attack[team], defending = 1-team
    const natural = s.players.find(p=>p.team===defending && p.position==='GK')
    const reserve = team?'CBA-nor':'VGR-cor'
    if (standIn) {
      natural.red = true
      s.personnel[defending].dismissed.push(natural.id)
    }
    s.lifecycle.started = true
    s.phase = 'restart'
    s.restart = {kind:'penalty',team,pos:xy(41.5*sign)}
    const {host,views,advance} = paired(t,s)
    advance(3)
    const previous = s.restart.keeperId
    host.input(team,command(s,team,{action:'shot',edge:'press',held:.05,move:xy(0,.1),aim:xy(.6*sign,.3)}))
    host.input(defending,command(s,defending,{action:'rush',edge:'press',aim:xy(0,1)}))
    advance(6)
    const before = structuredClone(s.restart)
    assert.equal(before.dive,1)
    assert.equal(before.charge.action,'shot')
    const edit = (seq,data)=>host.message(defending,{v:1,type:'tactics',matchId:s.matchId,seq,...data})
    assert.equal(edit(1,{outId:previous,inId:previous}).ok,false)
    assert.ok(edit(2,{formation:'4-4-2',width:'wide'}).ok)
    assert.deepEqual(s.restart,before)
    const preview = s.nextSelected[defending]
    const outId = change==='keeper' ? natural.id : change==='preview' ? preview :
      s.players.find(p=>p.team===defending && !p.red && p.id!==previous && p.id!==preview).id
    assert.ok(outId && outId!==reserve)
    if (standIn) assert.notEqual(outId,previous)
    assert.ok(edit(3,{outId,inId:reserve}).ok)
    for (const seat of [0,1]) host.restore(seat)
    const expected = {...before,keeperId:reserve,keeperZ:0}
    delete expected.dive
    function check(state,tick) {
      assert.equal(state.tick,tick)
      const restart={...expected,executedTick:tick}
      if (state!==s) delete restart.charge
      assert.deepEqual(state.restart,restart)
      assert.equal(state.selected[defending],reserve)
      assert.notEqual(state.nextSelected[defending],reserve)
      if (tick===6 && preview!==outId && preview!==previous) assert.equal(state.nextSelected[defending],preview)
      const active = state.players.filter(p=>p.team===defending && !p.red)
      assert.deepEqual(active.filter(p=>p.pos.x*sign>36).map(p=>p.id),[reserve])
      assert.deepEqual(active.find(p=>p.id===reserve).pos,xy(52.5*sign))
      assert.ok(!active.some(p=>p.id===outId))
      assert.ok(active.some(p=>p.id===state.nextSelected[defending]))
      if (standIn) assert.equal(active.find(p=>p.id===previous).keeper,undefined)
    }
    check(s,6)
    for (const {state,client} of views) {
      check(state,6)
      check(client.sample(),6)
    }
    advance(7)
    check(s,7)
    advance(9)
    for (const {client} of views) check(client.sample(),9)
    advance(15)
    host.input(team,command(s,team,{action:'shot',edge:'release',held:.1,aim:xy(.6*sign,.3)}))
    advance(54)
    assert.equal(s.ball.heldBy,reserve)
    for (const {events} of views) {
      assert.deepEqual(events.filter(e=>e.type==='restart' && e.reason==='ready').map(e=>e.tick),[1])
      assert.deepEqual(events.filter(e=>e.type==='kick').map(e=>e.tick),[16])
      assert.deepEqual(events.filter(e=>e.type==='save').map(e=>e.playerId),[reserve])
    }
  })
}

for (const [release,first,team,offender] of [[195,1452,1,'VGR-mor'],[197,2088,0,'CBA-sar']]) {
  test('both connected seats restore during AI pressure after a pass on tick '+release,t=>{
    const s = create({clubs:['CBA','VGR'],matchId:'pressure',seed:42})
    const {host,views,advance} = paired(t,s)
    const targets = [new EventTarget(),new EventTarget()]
    const inputs = targets.map(target=>createInput({target}))
    t.after(()=>inputs.forEach(input=>input.dispose()))
    function next() {
      const tick = s.tick+1
      if (tick===181 || tick===release) {
        targets[0].dispatchEvent(Object.assign(new Event(tick===181?'keydown':'keyup'),{code:'KeyJ'}))
      }
      const side = s.restart?.team ?? s.possession ?? s.lastTouch?.team ?? 0
      for (const seat of [0,1]) {
        host.input(seat,inputs[seat].sample({matchId:s.matchId,tick,attacking:side===seat}))
      }
      advance(tick)
    }
    function checkViews() {
      const confirmed = encodeSnapshot(s,null,0,Date.now()).state
      for (const {state} of views) assert.deepEqual(state,confirmed)
    }
    while (s.tick<first) next()
    assert.equal(s.advantage.playerId,offender)
    assert.notEqual(s.selected[team],offender)
    assert.equal(s.stats[team].fouls,1)
    const touch = s.lastTouch.tick
    next()
    for (const seat of [0,1]) host.restore(seat)
    checkViews()
    // A restore must not restart the challenge or lose the match's progress.
    while (s.tick<first+180 && s.lastTouch?.tick===touch && s.phase==='live') next()
    assert.equal(s.stats[team].fouls,1)
    assert.ok(s.lastTouch.tick>touch)
    assert.equal(s.lastTouch.playerId,offender)
    while (s.tick%3) next()
    checkViews()
  })
}

async function expiringAdvantage(team=0) {
  const match = (await matchFactory(42))()
  const {s,runner,marker,context,adjudicate} = match
  s.possession = team
  const initial = context()
  const [victim,offender] = team ? [marker,runner] : [runner,marker]
  initial.evidence.push({type:'challenge',kind:'slide',playerId:offender.id,victimId:victim.id,
    pos:xy(-20),t:.4,force:.35,reckless:true,speed:3,ballFirst:false})
  adjudicate(initial)
  s.possession = null
  while (s.tick<119) adjudicate(context())
  return match
}

test('simulation QA requests the expiry sample only on the last tick, including 0 and 1',async()=>{
  for (const fraction of [0,.4,1]) {
    const {s,context,adjudicate,stepBall} = await expiringAdvantage()
    const before = context()
    assert.equal(before.ballSampleAt,undefined)
    adjudicate(before)
    // Inject the endpoint after tick 120 so zero is still pending at tick 121.
    s.advantage.t = fraction
    launch(s,xyz(0,.11),xyz(3))
    const ctx = context()
    assert.equal(ctx.prevPossession,null)
    assert.equal(ctx.ballSampleAt,fraction)
    stepBall(s,ctx)
    assert.equal(ctx.ballSample.t,fraction)
    assert.equal(ctx.ballSample.heldBy,null)
    if (fraction===0) {
      assert.deepEqual(ctx.ballSample.pos,ctx.prevBall)
      assert.deepEqual(ctx.ballSample.vel,xyz(3))
    } else if (fraction===1) {
      assert.deepEqual(ctx.ballSample.pos,s.ball.pos)
      assert.deepEqual(ctx.ballSample.vel,s.ball.vel)
    } else {
      assert.ok(ctx.ballSample.pos.x>0 && ctx.ballSample.pos.x<s.ball.pos.x)
      assert.ok(ctx.ballSample.vel.x<3 && ctx.ballSample.vel.x>s.ball.vel.x)
    }
    adjudicate(ctx)
    assert.equal(s.restart.kind,'direct')
    assert.equal(context().ballSampleAt,undefined)
  }
})

test('an impact pre-empting a bounce after expiry cannot change the earlier sample',async()=>{
  let reference
  for (const at of [null,.41,.44,.45]) {
    const {s,marker,context,adjudicate,stepBall} = await expiringAdvantage()
    adjudicate(context())
    launch(s,xyz(0,.118),xyz(3,-1))
    const ctx = context()
    if (at!=null) ctx.contacts.push({id:'late',playerId:marker.id,team:1,kind:'dribble',
      pos:xyz(0,.11),vel:xyz(),radius:.1,t:at,impulse:xyz(-1,2)})
    stepBall(s,ctx)
    if (at==null) {
      const bounce = ctx.path.find(p=>p.pos.y===.11)
      assert.ok(bounce.t>.45 && bounce.t<.5)
      assert.equal(ctx.ballSample.t,.4)
      assert.ok(ctx.ballSample.pos.y>.11 && ctx.ballSample.vel.y<0)
      reference = ctx.ballSample
    } else {
      assert.equal(ctx.touches[0].t,at)
      assert.deepEqual(ctx.ballSample,reference)
    }
    adjudicate(ctx)
    assert.equal(s.restart.kind,'direct')
  }
})

for (const retained of [false,true]) for (const [x,contact,by=1] of [
  [.7695,.39],[.77,.4],[.7705,.41],[.78,.6],[.81,null],[.7695,.39,0],[.78,.6,0]
]) test('advantage expires with '+(retained?'home control':'a loose ball')+
    (contact==null?' without a trap':' and seat '+by+' trap at '+contact),async t=>{
  const {s,runner,marker,teams,tick} = await expiringAdvantage()
  const original = structuredClone(s.advantage.decision.restart)
  // Let the simulation determine who controls the ball going into tick 121.
  place(runner,retained?-.9:-20,0)
  launch(s,xyz(0,.11),xyz(3))
  s.lastTouch = {team:0,playerId:runner.id,tick:119,t:0,kind:'block',
    pos:{...s.ball.pos},save:false,deliberate:false}
  tick()
  assert.equal(s.possession,retained?0:null)
  assert.equal(s.advantage.t,.4)
  const trap = teams[by][1]
  trap.stride = 0 // same stationary reach on both teams
  place(trap,x,0).facing = xy(-1)
  s.selected[by] = trap.id
  launch(s,xyz(0,.11),xyz(3))
  const {host,views,advance} = paired(t,s)
  advance(121)
  if (contact==null) assert.ok(s.lastTouch.tick<121)
  else {
    assert.equal(s.lastTouch.playerId,trap.id)
    assert.equal(s.lastTouch.kind,'dribble')
    assert.ok(Math.abs(s.lastTouch.t-contact)<1e-12)
  }
  const recall = contact!=null && contact<=.4 ? by===1 : !retained
  assert.equal(s.phase,recall?'stoppage':'live')
  assert.equal(s.advantage,null)
  for (const seat of [0,1]) {
    host.restore(seat)
    const {state} = views[seat]
    assert.deepEqual(state.restart,recall?original:null)
    assert.equal(state.stats[1].yellowCards,Number(recall))
    for (const key of ['prevPossession','ballSampleAt','ballSample']) assert.ok(!Object.hasOwn(state,key))
  }

  // A realised advantage defers the booking until the next stoppage.
  if (!recall) launch(s,xyz(0,.11,33.99),xyz(0,0,20))
  advance(123)
  for (const {state,events} of views) {
    assert.equal(state.stats[1].fouls,1)
    assert.equal(state.stats[1].yellowCards,1)
    assert.deepEqual(events.filter(e=>e.type==='card').map(e=>[e.playerId,e.tick]),
      [[marker.id,recall?121:122]])
    assert.deepEqual(events.filter(e=>e.type==='whistle').map(e=>e.restart.kind),
      [recall?'direct':'throw'])
  }
})

async function rollingAdvantage(team,x,by=team) {
  const match = await expiringAdvantage(team)
  const {s,runner,marker} = match
  const player = place(by ? marker : runner,x,0)
  player.stride = 0
  player.balance = 1
  launch(s,xyz(0,.11),xyz(3))
  s.lastTouch = {team:by,playerId:player.id,tick:119,t:.9,kind:'block',
    pos:{...s.ball.pos},save:false,deliberate:false}
  return match
}

for (const team of [0,1]) test('opposition rolling into control is observed at expiry for seat '+team,async()=>{
  const {s,tick,context,stepBall,adjudicate} = await rollingAdvantage(team,1.01,1-team)
  tick()
  assert.equal(s.possession,null)
  const ctx = context()
  assert.deepEqual(ctx.prevLastTouch,s.lastTouch)
  assert.notEqual(ctx.prevLastTouch,s.lastTouch)
  stepBall(s,ctx)
  assert.equal(ctx.touches.length,0)
  assert.equal(ctx.ballSample.t,.4)
  assert.ok(1.01-ctx.ballSample.pos.x<.95)
  const ruling = adjudicate(ctx)
  assert.equal(ruling.restart.kind,'direct')
  assert.equal(ruling.team,team)
  assert.equal(ruling.t,.4)
})

// The same ball rolls through both ticks without a new contact. At .4 of
// tick 121 it has moved about .069 m, with a stationary control radius of .95 m.
for (const team of [0,1]) for (const [x,entering,inReach] of [
  [-.895,true,false],[-.87,true,true],[1.01,false,true],[1.03,false,false]
]) test('advantage samples the rolling ball against seat '+team+' at x='+x,async t=>{
  const {s,runner,marker} = await rollingAdvantage(team,x)
  const original = structuredClone(s.advantage.decision.restart)
  const previous = structuredClone(s.lastTouch)
  const {host,views,advance} = paired(t,s)
  advance(120)
  assert.equal(s.possession,entering?team:null)
  assert.equal(s.advantage.team,team)
  advance(121)
  const recall = !inReach
  assert.deepEqual(s.lastTouch,previous)
  assert.equal(s.advantage,null)
  assert.equal(s.phase,recall?'stoppage':'live')
  for (const seat of [0,1]) {
    host.restore(seat)
    const {state} = views[seat]
    assert.deepEqual(state.restart,recall?original:null)
    assert.equal(state.stats[1-team].fouls,1)
    assert.equal(state.stats[1-team].yellowCards,Number(recall))
    assert.ok(!Object.hasOwn(state,'prevLastTouch'))
  }
  if (!recall) launch(s,xyz(0,.11,33.99),xyz(0,0,20))
  advance(123)
  for (const {state,events} of views) {
    assert.equal(state.stats[1-team].fouls,1)
    assert.equal(state.stats[1-team].yellowCards,1)
    assert.deepEqual(events.filter(e=>e.type==='card').map(e=>[e.playerId,e.tick]),
      [[team?runner.id:marker.id,recall?121:122]])
  }
})

// Confirm both collision orders through physics. At the .4 deadline the
// last two blocks leave relative speeds of ~3.502 and ~3.499 m/s.
// Using the slope between path endpoints would reverse both decisions.
for (const trapping of [0,1]) for (const [first,x,z,controls] of [
  ['dribble',0,.43,true],['block',-.2,.29,false],['block',-.08,.36,true],
  ['block',-.09,.338,true],['block',-.084,.36,false],['block',-.08,.37,true]
]) test('advantage at .4 after '+first+' with blocker at '+x+','+z+' and trap by seat '+trapping,async t=>{
  const dribbleFirst = first==='dribble'
  const firstTeam = dribbleFirst?trapping:1-trapping
  const recall = !controls || firstTeam!==0
  for (const late of [false,true]) await t.test(late?'second touch after expiry':'first touch only',async t=>{
    const {s,teams,context,adjudicate} = await expiringAdvantage()
    // A confirmed turnover before expiry must also end retained advantage.
    if (dribbleFirst && firstTeam===1) s.possession = 0
    adjudicate(context())
    const trap = teams[trapping][1], blocker = teams[1-trapping][1]
    s.selected = teams.map(players=>players[1].id)
    if (dribbleFirst || late) place(trap,dribbleFirst ? .76 : .78,0).facing = xy(-1)
    if (!dribbleFirst || late) {
      place(blocker,x,z).facing = xy(0,-1)
      blocker.vel = xy(0,-8)
    }
    launch(s,xyz(0,.11),xyz(3))
    const {host,views,advance} = paired(t,s)
    advance(121)
    for (const seat of [0,1]) {
      host.restore(seat)
      const {state,events} = views[seat]
      const hits = events.filter(e=>e.tick===121 && ['block','dribble'].includes(e.kind))
      assert.deepEqual(hits.map(e=>e.kind),late?[first,dribbleFirst?'block':'dribble']:[first])
      assert.ok(hits[0].t<.4)
      if (late) assert.ok(hits[1].t>.4)
      assert.equal(state.phase,recall?'stoppage':'live')
      assert.equal(state.restart?.kind,recall?'direct':undefined)
      assert.equal(state.stats[1].fouls,1)
      assert.equal(state.stats[1].yellowCards,Number(recall))
    }
  })
})

// Sweep two real contacts across the 1e-12 tie tolerance. The trap lands
// on the deadline and the moving ankle reaches the ball just afterwards.
for (const [team,z] of [[0,.4069583333890461],[1,.4069565401547455]]) {
  for (const tied of [true,false]) test('seat '+team+' traps at expiry, block is '+
    (tied?'simultaneous':'late'),async t=>{
    const {s,teams,context,adjudicate} = await expiringAdvantage()
    adjudicate(context())
    s.selected = teams.map(players=>players[1].id)
    place(teams[team][1],.77,0).facing = xy(-1)
    const blocker = place(teams[1-team][1],0,tied?z-2.2e-13:z)
    blocker.facing = xy(0,-1)
    blocker.vel = xy(0,-8)
    launch(s,xyz(0,.11),xyz(3))
    const {views,advance} = paired(t,s)
    advance(123)
    const owner = tied ? 1-team : team
    for (const {state,events} of views) {
      const hits = events.filter(e=>e.tick===121 && ['block','dribble'].includes(e.kind))
      assert.deepEqual(hits.map(e=>e.kind),['dribble','block'])
      assert.ok(Math.abs(hits[0].t-.4)<1e-12)
      assert.ok(hits[1].t>hits[0].t)
      assert.equal(hits[1].t<=.4+1e-12,tied)
      assert.equal(state.restart?.kind,owner===1?'direct':undefined)
      assert.equal(state.stats[1].fouls,1)
    }
  })
}

test('a live strike on the last tick of advantage counts only through the foul fraction',async()=>{
  const make = await matchFactory(42)
  // Vary boot phase alone to release before, at and after the same cutoff.
  for (const [stride,contact,counts] of [[.5,.241908,true],[.916984246515049,.4,true],[0,.508092,false]]) {
    const {s,runner,marker,tick} = make()
    place(runner,0,0).facing = xy(1)
    place(marker,-1.369112,0).facing = xy(1)
    runner.stride = stride
    launch(s,xyz(.86,.11),xyz(3))
    s.possession = 0
    s.lastTouch = {team:0,playerId:runner.id,tick:0,t:0,kind:'dribble',
      pos:{...s.ball.pos},save:false,deliberate:true}
    tick(null,{action:'slide',edge:'press',aim:xy(1)})
    assert.ok(Math.abs(s.advantage.t-.4)<1e-12)
    const original = structuredClone(s.advantage.decision.restart)
    for (let i=2;i<=120;i++) {
      tick(i<79 ? null : {move:xy(1)})
      assert.equal(s.possession,null)
    }
    tick({move:xy(1),action:'shot',edge:'release',held:.5,aim:xy(1)})
    assert.equal(s.lastTouch.tick,121)
    assert.equal(s.lastTouch.kind,'shot')
    assert.ok(Math.abs(s.lastTouch.t-contact)<1e-6)
    assert.equal(s.phase,counts?'live':'stoppage')
    assert.equal(s.stats[0].shots,Number(counts))
    assert.equal(s.stats[1].fouls,1)
    assert.deepEqual(s.events.filter(e=>e.type==='whistle').map(e=>e.restart),counts?[]:[original])
    if (!counts) {
      tick()
      assert.equal(s.stats[1].yellowCards,1)
      assert.deepEqual(s.personnel[1].cautions.map(c=>c.playerId),[marker.id])
      assert.deepEqual(s.restart,original)
    }
  }
})

test('keeper eligibility survives the loss of the restart record without inventing a vacancy',()=>{
  const s = create({clubs:['CBA','VGR'],matchId:'roles',seed:42})
  const team = 1
  const [gk,a,b,c] = s.players.filter(p=>p.team===team)
  assert.equal(effectiveKeeper(s,team),gk)
  s.players = [a,b,c]
  assert.equal(effectiveKeeper(s,team),undefined)
  // Late entry is the one substitution path that removes a keeper without
  // immediately inserting another one. The waiting list survives release.
  s.personnel[team].waiting.push({player:gk})
  s.restart = {kind:'penalty',team:0,keeperId:a.id}
  assert.equal(effectiveKeeper(s,team),a)
  s.restart = null
  assert.equal(effectiveKeeper(structuredClone(s),team)?.id,a.id)
  s.personnel[team].waiting = []
  s.players.push(gk)
  assert.equal(effectiveKeeper(s,team),gk)
  gk.red = true
  s.personnel[team].injuries.push({playerId:a.id,clearedTick:null})
  assert.equal(effectiveKeeper(s,team),b)
  s.phase = 'shootout'
  s.shootout = {eligible:[[],[a.id,c.id]]}
  const before = structuredClone(s)
  assert.equal(effectiveKeeper(s,team),c)
  assert.deepEqual(s,before)
  s.personnel[team].injuries[0].clearedTick = 0
  assert.equal(effectiveKeeper(s,team),a)
  a.red = c.red = true
  assert.equal(effectiveKeeper(s,team),undefined)
})

for (const team of [0,1]) for (const shootout of [false,true]) for (const key of ['KeyI','KeyK']) {
  test('neutral '+key+' tap leaves penalty keeper free to move against seat '+team+
      (shootout?' in a shootout':' in regulation'),t=>{
    const s = create({clubs:['CBA','VGR'],matchId:'neutral-tap',seed:42})
    s.lifecycle.started = true
    if (shootout) {
      s.period = 4
      s.competition.shootoutKick = team
      startShootout(s,{emit(){}})
    } else {
      s.phase = 'restart'
      s.restart = {kind:'penalty',team,pos:xy(41.5*s.attack[team])}
    }
    const {host,views,advance} = paired(t,s)
    const target = new EventTarget()
    const input = createInput({target})
    t.after(()=>input.dispose())
    const fire = (type,code)=>target.dispatchEvent(Object.assign(new Event(type),{code}))
    const side = team ? -1 : 1
    const direction = side>0?'KeyS':'KeyW'
    for (let tick=1;tick<=35;tick++) {
      if (tick===4) fire('keydown',key)
      if (tick===5) fire('keyup',key)
      if (tick===6) fire('keydown',direction)
      const c = input.sample({tick,matchId:s.matchId,attacking:false})
      if (tick===4 || tick===5) {
        assert.equal(c.action,key==='KeyI'?'rush':'tackle')
        assert.equal(c.edge,tick===4?'press':'release')
        assert.equal(c.aim.z,0)
      }
      if (tick>=6) assert.equal(c.move.z,side)
      host.input(1-team,c)
      advance(tick)
    }
    const check = (state,ticks)=>{
      const r = state.restart
      const keeper = state.players.find(p=>p.id===r.keeperId)
      assert.ok(!r.dive)
      assert.ok(Math.abs(r.keeperZ-side*ticks*4/60)<1e-10)
      assert.equal(keeper.pos.z,r.keeperZ)
    }
    check(s,30)
    for (const seat of [0,1]) {
      check(views[seat].state,28) // last regular frame at tick 33
      host.restore(seat)
      check(views[seat].state,30)
    }
    // A later directional commitment still latches across key-up and reverse movement.
    fire('keydown',key)
    for (let tick=36;tick<=39;tick++) {
      if (tick===37) {
        fire('keyup',key)
        fire('keyup',direction)
      }
      if (tick===38) fire('keydown',side>0?'KeyW':'KeyS')
      host.input(1-team,input.sample({tick,matchId:s.matchId,attacking:false}))
      advance(tick)
    }
    for (const {state} of views) {
      assert.equal(state.restart.dive,side)
      assert.ok(Math.abs(state.restart.keeperZ-side*2.4)<1e-10)
    }
  })
}

for (const team of [0,1]) for (const shootout of [false,true]) {
  for (const dive of (shootout ? [0,1,-1] : [1,-1])) {
    const scenario = dive===0 ? 'central' : dive>0 ? 'matched' : 'opposite'
    test('emergency keeper against seat '+team+' in '+(shootout?'shootout':'regulation')+' — '+scenario,t=>{
      const s = create({clubs:['CBA','VGR'],matchId:'stand-in',settings:{knockout:true},seed:42})
      const defending = 1-team, sign = shootout ? 1 : s.attack[team]
      const dismissed = s.players.find(p=>p.team===defending && p.position==='GK')
      dismissed.red = true
      s.personnel[defending].dismissed.push(dismissed.id)
      s.personnel[defending].used = s.competition.subs
      s.lifecycle.started = true
      if (shootout) {
        s.period = 4
        s.competition.shootoutKick = team
        startShootout(s,{emit(){}})
      } else {
        s.phase = 'restart'
        s.restart = {kind:'penalty',team,pos:xy(41.5*sign)}
      }
      const {host,stageStrike,views,advance} = paired(t,s)
      const id = team?'CBA-dem':'VGR-blu'
      advance(3)
      assert.equal(s.restart.keeperId,id)
      assert.equal(s.selected[defending],id)
      assert.deepEqual(effectiveKeeper(s,defending).pos,xy(52.5*sign))
      if (dive) {
        advance(10)
        host.input(defending,command(s,defending,{action:'rush',edge:'press',aim:xy(0,dive)}))
      }
      advance(15)
      stageStrike(team,{action:'shot',
        held:dive ? .5 : .1,aim:dive ? xy(.6*sign,.45) : xy(sign)})
      advance(18)
      for (const state of [s,...views.map(v=>v.client.sample())]) {
        assert.equal(state.restart,null)
        const g = effectiveKeeper(state,defending)
        assert.equal(g.id,id)
        assert.equal(g.position,'DF')
        assert.notEqual(state.selected[defending],id)
        assert.deepEqual(state.players.filter(p=>p.team===defending && p.keeper).map(p=>p.id),[id])
        if (dive) assert.equal(g.keeper.penaltySide,dive)
      }
      const scored = dive<0
      const contact = dive ? 41 : 53
      if (!scored) {
        advance(contact)
        assert.equal(s.lastTouch.playerId,id)
        assert.equal(s.lastTouch.kind,'parry')
        assert.equal(s.lastTouch.tick,contact)
        assert.equal(s.lastTouch.save,true)
      }
      if (shootout) {
        // A parry is still moving. Let the official settle it, then wait
        // for both clients to receive the new attempt.
        while (!s.shootout.kicks.length && s.tick<400) advance(s.tick+1)
        assert.equal(s.shootout.kicks.length,1)
        advance(s.tick+3)
      } else advance(45)
      const result = [0,0]
      if (scored) result[team]++
      for (const state of [s,...views.map(v=>v.client.sample())]) {
        assert.deepEqual(state.score,shootout?[0,0]:result)
        if (shootout) {
          assert.deepEqual(state.shootout.score,result)
          assert.deepEqual(state.shootout.kicks.map(k=>[k.team,k.decision]),[[team,scored?'goal':'miss']])
          assert.equal(state.shootout.team,defending)
          assert.equal(state.shootout.attempt,2)
        } else assert.equal(state.stats[defending].saves,Number(!scored))
      }
      for (const {events} of views) {
        assert.deepEqual(events.filter(e=>e.type==='save').map(e=>[e.tick,e.playerId]),scored?[]:[[contact,id]])
        assert.equal(events.filter(e=>e.type==='whistle' && e.shootout).length,Number(shootout))
        assert.equal(events.filter(e=>e.type==='goal').length,Number(!shootout && scored))
      }
    })
  }
}

test('the AI can take a goal kick or a shootout turn after losing its natural keeper',()=>{
  for (const team of [0,1]) for (const kind of ['goalKick','nominated','shootout']) {
    const s = create({clubs:['CBA','VGR'],matchId:'stand-in-taker',settings:{knockout:true},seed:42})
    const dismissed = effectiveKeeper(s,team)
    dismissed.red = true
    s.personnel[team].dismissed.push(dismissed.id)
    s.personnel[team].used = s.competition.subs
    s.lifecycle.started = true
    const id = effectiveKeeper(s,team).id
    const shootout = kind==='shootout'
    if (shootout) {
      s.period = 4
      s.competition.shootoutKick = team
      startShootout(s,{emit(){}})
      assert.equal(s.restart.takerId,id)
    } else {
      s.phase = 'restart'
      s.restart = {kind:'goalKick',team,pos:xy(-47*s.attack[team],7)}
      if (kind==='nominated') s.restart.takerId = id
    }
    const connected = [team!==0,team!==1]
    step(s,[null,null],connected)
    const taker = s.selected[team]
    if (kind!=='goalKick') assert.equal(taker,id)
    if (shootout) {
      while (s.tick<48) step(s,[null,null],connected)
      assert.equal(s.lastTouch,null)
      step(s,[null,null],connected)
    }
    assert.equal(s.restart,null)
    assert.equal(s.lastTouch.kind,shootout?'shot':'loft')
    assert.equal(s.lastTouch.playerId,taker)
    assert.equal(s.lastTouch.team,team)
    step(s,[null,null],connected)
    assert.deepEqual(s.events.filter(e=>e.type==='kick').map(e=>e.playerId),[taker])
  }
})

test('an injury before the shootout excludes the keeper through equalisation and assignment',()=>{
  for (const team of [0,1]) {
    const s = create({clubs:['CBA','VGR'],matchId:'injured',seed:42,settings:{halfSeconds:1,knockout:true}})
    const advance = ()=>step(s,[null,null],[false,false])
    s.competition.shootoutKick = 1-team
    while (s.tick<1221) advance()
    assert.equal(s.period,4)
    assert.equal(s.phase,'live')
    const old = effectiveKeeper(s,team)
    assert.ok(recordInjury(s,{playerId:old.id,reason:'injury'}))
    while (s.tick<1241) advance()
    const id = team?'VGR-blu':'CBA-dem'
    assert.deepEqual(s.shootout.eligible.map(side=>side.length),[10,10])
    assert.ok(!s.shootout.eligible[team].includes(old.id))
    assert.equal(s.restart.keeperId,id)
    assert.equal(s.selected[team],id)
    assert.deepEqual(s.players.filter(p=>p.keeper).map(p=>p.id),[id])
  }
})

for (const team of [0,1]) {
  test('a direct keeper exit on team '+team+' leaves one defender in goal until a reserve enters',t=>{
    const s = create({clubs:['CBA','VGR'],matchId:'keeper-exit',seed:42})
    const old = effectiveKeeper(s,team)
    const defender = team?'VGR-dun':'CBA-fel'
    const reserve = team?'VGR-cor':'CBA-nor'
    const sign = s.attack[1-team]
    s.lifecycle.started = true
    s.phase = 'restart'
    s.restart = {kind:'penalty',team:1-team,pos:xy(41.5*sign)}
    const edit = {v:1,type:'tactics',matchId:s.matchId,seq:1,outId:old.id,inId:defender}
    assert.deepEqual(message(s,team,edit),{ok:false,reason:'invalid-pair'})
    assert.equal(effectiveKeeper(s,team),old)
    // The personnel API also serves callers outside the tactics editor.
    assert.ok(substitute(s,team,old.id,defender,{dt:1/60,clubs,emit:emitEvent.bind(null,s)}).ok)
    const {host,views,advance} = paired(t,s)
    advance(3)
    assert.equal(s.restart.keeperId,defender)
    const continuing = structuredClone(s)
    const inputs = [null,null]
    inputs[1-team] = command(continuing,1-team,{action:'shot',edge:'release',held:.1,aim:xy(sign)})
    step(continuing,inputs,[true,true])
    assert.equal(continuing.restart,null)
    assert.equal(effectiveKeeper(continuing,team).id,defender)
    assert.equal(effectiveKeeper(continuing,team).position,'DF')
    assert.ok(continuing.events.some(e=>e.type==='sub'))
    for (let i=0;i<65;i++) emitEvent(continuing,'kick',{playerId:defender})
    assert.equal(continuing.events.length,64)
    assert.ok(!continuing.events.some(e=>e.type==='sub'))
    assert.equal(effectiveKeeper(structuredClone(continuing),team).id,defender)
    const partial = structuredClone(continuing)
    const removed = partial.players.find(p=>p.team===team && p.id!==defender)
    partial.players.splice(partial.players.indexOf(removed),1)
    partial.personnel[team].replaced = [removed.id]
    const duplicate = effectiveKeeper(continuing,team)
    partial.personnel[team].waiting = [{player:duplicate}]
    assert.equal(effectiveKeeper(partial,team),undefined)
    assert.ok(host.message(team,{...edit,outId:defender,inId:reserve}).ok)
    for (const seat of [0,1]) host.restore(seat)
    for (const state of [s,...views.map(v=>v.client.sample())]) {
      assert.equal(state.tick,3)
      assert.equal(state.selected[team],reserve)
      assert.equal(state.restart.keeperId,reserve)
      assert.equal(effectiveKeeper(state,team).id,reserve)
    }
  })
}

for (const team of /** @type {const} */ ([0,1])) {
  const defending = team===0 ? 1 : 0
  for (const action of ['tackle','slide']) for (const timing of ['extended','expires now','ordinary']) {
    const title = 'seat '+team+' penalty rebound before a missed '+action+' — '+timing
    test(title,/** @param {object} t */ async t=>{
      const {s:state,teams} = (await matchFactory(42))()
      const s = /** @type {ReturnType<typeof create> & KeeperState} */ (state)
      const keeper = teams[defending][0]
      keeper.red = true
      s.personnel[defending].dismissed.push(keeper.id)
      s.personnel[defending].used = s.competition.subs
      s.lifecycle.started = true
      s.phase = 'restart'
      s.restart = {kind:'penalty',team,pos:xy(41.5*s.attack[team])}
      // Reproduce C11's moving parry with a full 30-tick host charge.
      // Release on tick 32 shifts the same rebound 16 ticks later.
      const rebound = team===0 ? 229 : 329
      const remaining = rebound-32+1+Number(timing==='ordinary')
      s.clock = timing==='extended' ? 2699 : 2700-remaining/8
      const {host,views,advance} = /** @type {KeeperPair} */ (paired(t,s,undefined))
      advance(1)
      for (let age=0;age<=30;age++) {
        if (age===25) host.input(defending,command(s,defending,{action:'rush',edge:'press',aim:xy(0,1)}))
        const edge = age===0 ? 'press' : age===30 ? 'release' : 'hold'
        host.input(team,command(s,team,{action:'shot',edge,held:age/60,aim:xy(.6*s.attack[team],.45)}))
        advance(age+2)
      }
      advance(57)
      assert.equal(s.lastTouch?.kind,'parry')
      assert.equal(s.lastTouch?.playerId,effectiveKeeper(s,defending)?.id)
      for (const seat of [0,1]) host.restore(seat)
      advance(rebound-1)
      assert.equal(s.penaltyExtended,timing==='extended')
      assert.equal(s.lifecycle.pendingPenalty.tick,32)
      assert.equal(s.stats[defending].tackles,0)
      host.input(defending,command(s,defending,{action,edge:'press'}))
      advance(rebound)
      assert.equal(s.lastTouch?.tick,rebound)
      assert.equal(s.lastTouch?.kind,'dribble')
      assert.ok(s.lastTouch && s.lastTouch.t<1)
      assert.equal(s.lifecycle.pendingPenalty,null)
      const attempts = s.events.filter(e=>e.tick===rebound && e.type==='tackle')
      assert.deepEqual(attempts.map(e=>[e.team,e.kind,e.outcome,e.t]),[[defending,action,'miss',1]])
      // Even if the miss was outside official play, its physical event is
      // delivered once. A same-tick snapshot must preserve the ruling.
      for (const seat of [0,1]) host.restore(seat)
      for (const state of [s,...views.map(v=>v.state)]) {
        assert.equal(state.tick,rebound)
        assert.equal(state.phase,timing==='ordinary'?'live':'halftime')
        assert.equal(state.stats[defending].tackles,Number(timing==='ordinary'))
        assert.equal(state.stats[defending].saves,1)
        assert.equal(state.stats[team].shotsOnTarget,1)
      }
      advance(rebound+1)
      for (const {state,events} of views) {
        assert.equal(state.phase,'halftime')
        assert.equal(state.stats[defending].tackles,Number(timing==='ordinary'))
        assert.deepEqual(events.filter(e=>e.type==='tackle'),attempts)
        assert.equal(events.filter(e=>e.type==='half').length,1)
      }
    })
  }
}

for (const team of [0,1]) {
  const defending = 1-team
  for (const standIn of [true,false]) {
    const save = standIn ? 'moving parry by a stand-in' : 'catch by a natural keeper'
    test('extended penalty for seat '+team+' respects a '+save,t=>{
      const s = create({clubs:['CBA','VGR'],matchId:'extended-save',seed:42})
      const sign = s.attack[team]
      if (standIn) {
        const dismissed = effectiveKeeper(s,defending)
        dismissed.red = true
        s.personnel[defending].dismissed.push(dismissed.id)
        s.personnel[defending].used = s.competition.subs
      }
      s.phase = 'restart'
      s.lifecycle.started = true
      s.clock = 2700
      s.penaltyExtended = true
      s.restart = {kind:'penalty',team,pos:xy(41.5*sign)}
      const {host,stageStrike,views,advance} = paired(t,s)
      advance(10)
      const id = s.restart.keeperId
      assert.equal(id,effectiveKeeper(s,defending).id)
      if (standIn) host.input(defending,command(s,defending,{action:'rush',edge:'press',aim:xy(0,1)}))
      advance(15)
      stageStrike(team,{action:'shot',
        held:standIn ? .5 : .1,aim:xy(.6*sign,standIn || team===0 ? .45 : .3)})
      const contact = standIn ? 41 : 53
      advance(contact)
      assert.equal(s.lastTouch.playerId,id)
      assert.equal(s.lastTouch.kind,standIn?'parry':'catch')
      assert.equal(s.lastTouch.tick,contact)
      if (standIn) {
        assert.ok(Math.hypot(...Object.values(s.ball.vel))>9)
        assert.equal(s.phase,'live')
        assert.equal(s.lifecycle.pendingPenalty.tick,16)
        advance(42)
        for (const {client} of views) {
          const state = client.sample()
          assert.equal(state.phase,'live')
          assert.equal(state.penaltyExtended,true)
          assert.equal(state.lastTouch.playerId,id)
        }
        while (s.phase==='live' && s.tick<400) advance(s.tick+1)
        assert.ok(s.lastTouch.tick>contact)
        assert.notEqual(s.lastTouch.playerId,id)
      }
      assert.equal(s.phase,'halftime')
      assert.equal(s.lifecycle.pendingPenalty,null)
      for (const state of [s,...views.map(v=>v.client.sample())]) {
        assert.equal(state.phase,'halftime')
        assert.equal(state.penaltyExtended,false)
        assert.deepEqual(state.score,[0,0])
        assert.equal(state.stats[defending].saves,1)
      }
      for (const {events} of views) {
        assert.deepEqual(events.filter(e=>e.type==='save').map(e=>[e.tick,e.playerId]),[[contact,id]])
        assert.ok(!events.some(e=>e.type==='goal'))
      }
    })
  }

  for (const kind of ['direct','indirect']) {
    test(kind+' free kick for seat '+team+' keeps the emergency keeper out of the wall',t=>{
      const s = create({clubs:['CBA','VGR'],matchId:'wall',seed:42})
      const sign = s.attack[team]
      const dismissed = effectiveKeeper(s,defending)
      dismissed.red = true
      s.personnel[defending].dismissed.push(dismissed.id)
      const keeper = effectiveKeeper(s,defending)
      const spot = xy(51*sign)
      keeper.pos = {...spot}
      s.phase = 'restart'
      s.lifecycle.started = true
      s.restart = {kind,team,pos:xy(35*sign)}
      const {host,views,advance} = paired(t,s)
      advance(1)
      assert.deepEqual(keeper.pos,spot)
      for (const seat of [0,1]) host.restore(seat)
      advance(3)
      for (const state of [s,...views.map(v=>v.client.sample())]) {
        const wall = state.restart.wall
        assert.equal(new Set(wall.map(w=>w.id)).size,3)
        assert.ok(wall.every(w=>w.id!==keeper.id && w.id!==dismissed.id))
        assert.deepEqual(effectiveKeeper(state,defending).pos,spot)
      }
    })
  }
}

for (const team of [0,1]) for (const kind of ['direct','indirect']) {
  for (const change of ['wall','preview','other','stand-in']) {
    test(kind+' kick for seat '+team+' keeps its charge when a reserve replaces '+change,t=>{
      const s = create({clubs:['CBA','VGR'],matchId:'prepared-wall',seed:42})
      const sign = s.attack[team], defending = 1-team
      const dismissed = effectiveKeeper(s,defending)
      dismissed.red = true
      s.personnel[defending].dismissed.push(dismissed.id)
      const former = effectiveKeeper(s,defending)
      const spot = xy(51*sign)
      former.pos = {...spot}
      s.phase = 'restart'
      s.lifecycle.started = true
      s.restart = {kind,team,pos:xy(35*sign)}
      const {host,views,advance} = paired(t,s)
      advance(3)
      const aim = xy(sign,.1)
      host.input(team,command(s,team,{action:'pass',edge:'press',held:.05,aim,move:xy(0,.1)}))
      advance(6)
      // A wall player can be selected or queued for the next switch.
      if (change==='wall' || change==='preview') {
        const [first,second] = s.restart.wall
        s.selected[defending] = change==='wall' ? first.id : second.id
        s.nextSelected[defending] = change==='preview' ? first.id : second.id
      }
      const before = structuredClone(s)
      const {wall,takerId,charge,preparedTick} = before.restart
      assert.equal(charge.action,'pass')
      const other = s.players.find(p=>p.team===defending && !p.red &&
        p.id!==former.id && !wall.some(w=>w.id===p.id))
      const outId = change==='wall' || change==='preview' ? wall[0].id : change==='other' ? other.id : former.id
      const reserve = team?'CBA-nor':'VGR-cor'
      const sub = (seq,inId)=>host.message(defending,{v:1,type:'tactics',matchId:s.matchId,seq,outId,inId})
      assert.equal(sub(1,outId).ok,false)
      assert.deepEqual(s,before)
      assert.ok(sub(2,reserve).ok)
      const position = id=>s.players.find(p=>p.id===id)?.pos
      const formerSpot = structuredClone(position(former.id))
      function check(state) {
        const r = state.restart
        if (state.tick===6 && (change==='wall' || change==='preview')) {
          for (const key of ['selected','nextSelected']) {
            const previous = before[key][defending]
            assert.equal(state[key][defending],previous===outId ? former.id : previous)
          }
        }
        assert.equal(r.preparedTick,preparedTick)
        assert.equal(r.takerId,takerId)
        assert.deepEqual(r.charge,charge)
        const defenders = state.players.filter(p=>p.team===defending && !p.red)
        assert.ok(!defenders.some(p=>p.id===outId))
        assert.deepEqual(defenders.filter(p=>p.position==='GK').map(p=>p.id),[reserve])
        assert.deepEqual(effectiveKeeper(state,defending).pos,spot)
        assert.deepEqual(defenders.filter(p=>p.pos.x===spot.x && p.pos.z===spot.z).map(p=>p.id),[reserve])
        assert.deepEqual(defenders.find(p=>p.id===former.id)?.pos,formerSpot)
        assert.equal(new Set(r.wall.map(w=>w.id)).size,3)
        for (const w of r.wall) {
          assert.notEqual(w.id,reserve)
          assert.deepEqual(defenders.find(p=>p.id===w.id)?.pos,w.pos)
          assert.ok(Math.hypot(w.pos.x-r.pos.x,w.pos.z-r.pos.z)>=9.15)
        }
      }
      check(s)
      for (const seat of [0,1]) host.restore(seat)
      for (const {client} of views) check(client.sample())
      advance(7)
      check(s)
      advance(9)
      check(s)
      for (const [seat,{client}] of views.entries()) {
        check(client.sample())
        // A connected peer receives a delta directly from pre-edit tick 6.
        // Test that path separately from a full same-tick restore.
        let now = 100
        const live = createSync({seat,send:assert.fail,now:()=>now})
        t.after(()=>live.dispose())
        assert.ok(live.receive(encodeSnapshot(before,null,0,now)))
        now = 150
        assert.ok(live.receive(encodeSnapshot(s,before,0,now)))
        for (const ms of [150,175,200]) check(live.sample(ms))
      }
      host.input(team,command(s,team,{action:'pass',edge:'release',held:.1,aim}))
      advance(12)
      for (const {client,events} of views) {
        const frame = client.sample()
        assert.equal(frame.phase,'live')
        assert.equal(effectiveKeeper(frame,defending).id,reserve)
        assert.deepEqual(events.filter(e=>e.type==='kick').map(e=>e.playerId),[takerId])
      }
    })
  }
}

for (const team of [0,1]) for (const role of ['reserve','stand-in','injured','cleared','waiting','admitted']) {
  test('changing ends places the '+role+' keeper for seat '+team+' throughout kickoff',t=>{
    const s = create({clubs:['CBA','VGR'],matchId:'period-keeper',seed:42})
    s.competition.firstKick = team
    const keeper = effectiveKeeper(s,team)
    const reserve = team?'VGR-cor':'CBA-nor'
    const fallback = team?'VGR-blu':'CBA-dem'
    s.lifecycle.started = true
    s.restart = null
    s.phase = 'halftime'
    if (role==='injured' || role==='cleared') {
      assert.ok(recordInjury(s,{playerId:keeper.id,reason:'injury'}))
      if (role==='cleared') assert.ok(recordInjury(s,{playerId:keeper.id,cleared:true}))
      s.period = 2
      s.phase = 'extra'
      s.attack.reverse()
      for (const p of s.players) p.home.x *= -1
    } else if (role==='waiting' || role==='admitted') {
      // A late exit leaves no player in the original slot. Only a new
      // stoppage after 60 seconds can admit the waiting replacement.
      s.phase = 'restart'
      s.tick = 602
      assert.ok(substitute(s,team,keeper.id,reserve,{
        clubs,dt:1/60,substitutionSignal:{tick:1},emit:assert.fail
      }).ok)
      s.personnel[team].waiting[0].elapsed = role==='waiting'?30:60
      s.phase = 'live'
      s.clock = 2700
      const previous = effectiveKeeper(s,team)
      assert.equal(previous.id,fallback)
      step(s)
      assert.equal(s.phase,'halftime')
      assert.equal(!!previous.keeper,role==='waiting')
      if (role==='admitted') assert.deepEqual(effectiveKeeper(s,team).pos,effectiveKeeper(s,team).home)
    } else {
      keeper.red = true
      s.personnel[team].dismissed.push(keeper.id)
      if (role==='stand-in') s.personnel[team].used = 5
      const result = message(s,team,{v:1,type:'tactics',matchId:s.matchId,seq:1,
        outId:team?'VGR-ves':'CBA-ban',inId:reserve})
      assert.deepEqual(result,role==='reserve'?{ok:true}:{ok:false,reason:'subLimit'})
    }
    const expected = ['reserve','admitted'].includes(role)?reserve:role==='cleared'?keeper.id:fallback
    const order = s.players.map(p=>[p.id,p.position,-p.home.x,-p.home.z])
    const anchor = xy(49*s.attack[team])
    const next = s.period+1
    s.lifecycle.elapsed = 4.96
    const {advance,views,host} = paired(t,s)
    advance(s.tick+3)
    assert.equal(s.period,next)
    assert.deepEqual(s.players.map(p=>[p.id,p.position,p.home.x,p.home.z]),order)
    if (role==='injured') assert.deepEqual(keeper.pos,effectiveKeeper(s,team).home)
    function check() {
      for (const seat of [0,1]) host.restore(seat)
      for (const state of [s,...views.map(v=>v.state)]) {
        assert.equal(state.phase,'kickoff')
        assert.equal(effectiveKeeper(state,team)?.id,expected)
        assert.deepEqual(state.players.filter(p=>!p.red && p.pos.x===anchor.x && p.pos.z===0).map(p=>p.id),[expected])
        assert.equal(state.personnel[team].waiting.length,role==='waiting'?1:0)
      }
    }
    check()
    advance(s.tick+69)
    if (role==='stand-in' || role==='reserve') {
      const striker = 1-team
      host.input(striker,command(s,striker,{action:'power',edge:'press',aim:xy(.998*s.attack[striker],.04)}))
    }
    advance(s.tick+51)
    check()
    if (role==='stand-in' || role==='reserve') {
      // The unguarded goal used to concede directly from this kickoff.
      const striker = 1-team
      host.input(striker,command(s,striker,{action:'power',edge:'release',held:.85,
        aim:xy(.998*s.attack[striker],.04)}))
      advance(s.tick+201)
      for (const state of [s,...views.map(v=>v.state)]) {
        assert.deepEqual(state.score,[0,0])
        assert.equal(state.lastTouch.playerId,expected)
        assert.equal(state.lastTouch.kind,role==='reserve'?'catch':'parry')
      }
    }
  })
}

for (const team of [0,1]) for (const kind of ['corner','throw']) {
  for (const [wait,short] of [[0,false],[60,false],[3,true]]) test(
    kind+' for seat '+team+' keeps a reserve in goal for '+wait+' ticks before release',t=>{
    const s = create({clubs:['CBA','VGR'],matchId:'quick-restart',seed:42})
    const sign = s.attack[team], defending = 1-team
    const dismissed = effectiveKeeper(s,defending)
    dismissed.red = true
    const former = effectiveKeeper(s,defending)
    former.pos = xy(51*sign)
    s.phase = 'restart'
    s.lifecycle.started = true
    s.restart = {kind,team,pos:xy((kind==='corner'?52:20)*sign,34)}
    const {host,views,advance} = paired(t,s)
    advance(3)
    const aim = xy(-sign*.5,-1)
    host.input(team,command(s,team,{action:'pass',edge:'press',held:.05,aim,move:xy(0,.1)}))
    advance(6)
    const outId = team?'CBA-ban':'VGR-ves'
    if (short) {
      // This swap is below the per-player interpolation distance threshold.
      place(former,51*sign,3*sign)
      place(s.players.find(p=>p.id===outId),51*sign,4.5*sign)
    }
    const before = structuredClone(s)
    const {takerId,charge,preparedTick} = before.restart
    assert.equal(charge.action,'pass')
    const reserve = team?'CBA-nor':'VGR-cor'
    const sub = (seq,inId)=>host.message(defending,{v:1,type:'tactics',matchId:s.matchId,seq,outId,inId})
    assert.equal(sub(1,outId).ok,false)
    assert.deepEqual(s,before)
    const spot = {...former.pos}
    const vacated = {...s.players.find(p=>p.id===outId).pos}
    assert.ok(sub(2,reserve).ok)
    function check(state) {
      const keeper = effectiveKeeper(state,defending)
      assert.equal(keeper.id,reserve)
      assert.deepEqual(keeper.pos,spot)
      const displaced = state.players.find(p=>p.id===former.id)
      assert.ok(!displaced.keeper)
      if (state.tick===6) assert.deepEqual(displaced.pos,vacated)
      assert.ok(Math.hypot(displaced.pos.x-spot.x,displaced.pos.z-spot.z)>(short?1:20))
      assert.equal(state.restart.preparedTick,preparedTick)
      assert.equal(state.restart.takerId,takerId)
      assert.deepEqual(state.restart.charge,charge)
    }
    check(s)
    for (const seat of [0,1]) host.restore(seat)
    for (const {client} of views) check(client.sample())
    if (wait) {
      advance(9)
      for (const seat of [0,1]) {
        let now=100
        const client=createSync({seat,send:assert.fail,now:()=>now})
        t.after(()=>client.dispose())
        assert.ok(client.receive(encodeSnapshot(before,null,0,now)))
        now=150
        assert.ok(client.receive(encodeSnapshot(s,before,0,now)))
        for (const ms of [150,175,200]) {
          const timing = {}
          const shown = client.sample(ms,timing)
          check(shown)
          for (const id of [former.id,reserve]) {
            assert.equal(timing.playerTicks[id],s.tick)
            assert.deepEqual(shown.players.find(p=>p.id===id).pos,s.players.find(p=>p.id===id).pos)
          }
        }
      }
      advance(6+wait)
      check(s)
    }
    host.input(team,command(s,team,{action:'pass',edge:'release',held:.25,aim}))
    advance(9+wait)
    assert.equal(s.phase,'live')
    for (const {events,client} of views) {
      assert.equal(effectiveKeeper(client.sample(),defending).id,reserve)
      assert.deepEqual(events.filter(e=>e.type==='restart' && e.reason==='taken').map(e=>e.tick),[7+wait])
    }
  })

  for (const side of ['taking','defending']) for (const late of [false,true]) test(
    kind+' '+side+' keeper change for seat '+team+
    (late?' on actual admission':' during the stoppage')+' survives preparation and delivery',t=>{
    const s = create({clubs:['CBA','VGR'],matchId:'late-entry',seed:42})
    const sign = s.attack[team], changing = side==='taking'?team:1-team
    const goal = -51*s.attack[changing]
    const dismissed = effectiveKeeper(s,changing)
    dismissed.red = true
    const former = effectiveKeeper(s,changing)
    const reserve = changing?'VGR-cor':'CBA-nor'
    const outId = changing?'VGR-ves':'CBA-ban'
    s.phase='restart'
    s.lifecycle.started=true
    s.tick=602
    if (late) {
      const result=substitute(s,changing,outId,reserve,{
        clubs,dt:1/60,substitutionSignal:{tick:1},emit:assert.fail
      })
      assert.ok(result.ok)
      assert.equal(effectiveKeeper(s,changing),former)
      s.personnel[changing].waiting[0].elapsed=60-1/60
    }
    s.phase='live'
    s.restart=null
    former.pos=xy(goal)
    if (kind==='corner') launch(s,xyz(52.59*sign,.2,12),xyz(5*sign))
    else launch(s,xyz(20*sign,.2,34.09),xyz(0,0,5))
    s.lastTouch={kind:'dribble',playerId:effectiveKeeper(s,1-team).id,tick:601,team:1-team,pos:{...s.ball.pos},deliberate:true}
    const {host,views,advance}=paired(t,s)
    advance(603)
    assert.equal(s.phase,'stoppage')
    assert.equal(s.restart.kind,kind)
    assert.equal(s.restart.team,team)
    const before = structuredClone(s)
    if (!late) {
      assert.equal(effectiveKeeper(s,changing),former)
      assert.ok(host.message(changing,{v:1,type:'tactics',matchId:s.matchId,seq:1,outId,inId:reserve}).ok)
    }
    assert.equal(s.personnel[changing].waiting.length,0)
    assert.deepEqual(s.restart,before.restart)
    assert.equal(s.restart.preparedTick,undefined)
    function check(state) {
      const keeper = effectiveKeeper(state,changing)
      assert.equal(keeper.id,reserve)
      assert.ok(Math.hypot(keeper.pos.x-goal,keeper.pos.z)<.1)
      const displaced=state.players.find(p=>p.id===former.id)
      assert.ok(Math.hypot(displaced.pos.x-keeper.pos.x,displaced.pos.z-keeper.pos.z)>20)
    }
    for (const seat of [0,1]) host.restore(seat)
    for (const state of [s,...views.map(v=>v.state)]) check(state)
    advance(606)
    if (!late) for (const seat of [0,1]) {
      let now=100
      const client=createSync({seat,send:assert.fail,now:()=>now})
      t.after(()=>client.dispose())
      assert.ok(client.receive(encodeSnapshot(before,null,0,now)))
      now=150
      assert.ok(client.receive(encodeSnapshot(s,before,0,now)))
      for (const ms of [150,175,200]) check(client.sample(ms))
    }
    advance(636)
    assert.equal(s.phase,'restart')
    for (const {client,events} of views) {
      check(client.sample())
      assert.equal(events.filter(e=>e.type==='sub' && e.playerId===reserve).length,1)
    }
    host.input(team,command(s,team,{action:'pass',edge:'release',aim:xy(-sign*.5,-1)}))
    advance(639)
    assert.equal(s.phase,'live')
    for (const {client,events} of views) {
      assert.equal(effectiveKeeper(client.sample(),changing).id,reserve)
      assert.deepEqual(events.filter(e=>e.type==='restart' && e.reason==='taken').map(e=>e.tick),[637])
    }
  })
}

for (const scoring of [0,1]) {
  const subs = [
    {team:0,outId:'CBA-orl',inId:'CBA-nor'},
    {team:1,outId:'VGR-ven',inId:'VGR-cor'}
  ]
  function score(s) {
    const sign = s.attack[scoring]
    s.phase='live'
    s.restart=null
    launch(s,xyz(52.59*sign,.6,2),xyz(6*sign))
    s.lastTouch={kind:'dribble',playerId:s.players.find(p=>p.team===scoring && !p.red).id,
      tick:s.tick,team:scoring,pos:{...s.ball.pos},deliberate:true}
  }

  for (const timing of ['scorer','conceder','both','interval']) {
    test('goal for seat '+scoring+' admits waiting keepers once for '+timing,t=>{
      const s=create({clubs:['CBA','VGR'],matchId:'goal-entry',seed:42})
      s.lifecycle.started=true
      s.phase='restart'
      s.tick=602
      const changes = subs.filter(({team})=>timing==='scorer'?team===scoring:
        timing==='conceder'?team!==scoring:true)
      const former = []
      for (const {team,outId,inId} of changes) {
        effectiveKeeper(s,team).red=true
        former[team]=effectiveKeeper(s,team)
        former[team].pos=xy(-51*s.attack[team])
        assert.ok(substitute(s,team,outId,inId,{clubs,dt:1/60,
          substitutionSignal:{tick:1},emit:assert.fail}).ok)
        s.personnel[team].waiting[0].elapsed=60-1/60
        assert.equal(effectiveKeeper(s,team),former[team])
      }
      score(s)
      if (timing==='interval') s.clock=2700
      const {host,views,advance}=paired(t,s)
      advance(603)
      assert.equal(s.phase,'goal')
      assert.equal(s.score[scoring],1)
      if (timing==='interval') assert.equal(s.restart,null)
      else assert.equal(s.restart.team,1-scoring)
      for (const seat of [0,1]) host.restore(seat)
      for (const state of [s,...views.map(v=>v.state)]) for (const {team,inId} of changes) {
        assert.equal(state.personnel[team].waiting.length,0)
        const keeper=effectiveKeeper(state,team)
        assert.equal(keeper.id,inId)
        if (timing==='interval') assert.deepEqual(keeper.pos,keeper.home)
        else assert.ok(Math.hypot(keeper.pos.x+51*s.attack[team],keeper.pos.z)<.1)
      }
      if (timing==='interval') {
        function checkInterval() {
          for (const state of [s,...views.map(v=>v.state)]) {
            for (const {team,inId} of changes) {
              assert.equal(effectiveKeeper(state,team).id,inId)
              assert.ok(!state.players.find(p=>p.id===former[team].id).keeper)
            }
            assert.deepEqual(state.lastTouch,s.lastTouch)
            assert.equal(state.events.filter(e=>e.type==='goal').length,1)
          }
        }
        checkInterval()
        advance(606)
        checkInterval()
        advance(783)
        assert.equal(s.phase,'halftime')
        assert.equal(s.restart,null)
        checkInterval()
        advance(1083)
        assert.equal(s.phase,'kickoff')
        for (const seat of [0,1]) host.restore(seat)
        checkInterval()
      }
      advance(timing==='interval'?1086:786)
      assert.equal(s.phase,'kickoff')
      for (const {client,events} of views) for (const {team,inId} of changes) {
        const state=client.sample()
        const keeper=effectiveKeeper(state,team)
        assert.equal(keeper.id,inId)
        assert.ok(Math.hypot(keeper.pos.x+(timing==='interval'?49:51)*state.attack[team],keeper.pos.z)<.1)
        assert.equal(events.filter(e=>e.type==='sub' && e.playerId===inId).length,1)
      }
    })
  }

  for (const {team,outId,inId} of subs) for (const prepared of [false,true]) {
    test('goal for seat '+scoring+' and reserve for seat '+team+' during '+(prepared?'kickoff charge':'goal hold'),t=>{
      const s=create({clubs:['CBA','VGR'],matchId:'post-goal',seed:42})
      s.lifecycle.started=true
      effectiveKeeper(s,team).red=true
      const former=effectiveKeeper(s,team)
      score(s)
      const {host,views,advance}=paired(t,s)
      const takers=1-scoring
      const aim=xy(-s.attack[takers],.25)
      advance(3)
      assert.equal(s.phase,'goal')
      if (prepared) {
        advance(183)
        host.input(takers,command(s,takers,{action:'pass',edge:'press',held:.1,aim,move:xy(0,.1)}))
        advance(186)
        assert.equal(s.restart.charge.action,'pass')
        assert.notEqual(s.restart.takerId,outId)
      }
      const sign=-s.attack[team]
      place(former,51*sign,3*sign)
      place(s.players.find(p=>p.id===outId),51*sign,4.5*sign)
      const before=structuredClone(s)
      assert.ok(host.message(team,{type:'tactics',v:1,matchId:s.matchId,seq:1,outId,inId}).ok)
      assert.deepEqual(s.restart,before.restart)
      function check(state) {
        const keeper=effectiveKeeper(state,team)
        assert.equal(keeper.id,inId)
        assert.deepEqual(keeper.pos,xy(51*sign,3*sign))
        const player=state.players.find(p=>p.id===former.id)
        assert.deepEqual(player.pos,s.players.find(p=>p.id===former.id).pos)
        assert.ok(Math.abs(player.pos.z-keeper.pos.z)>1)
        assert.equal(state.restart.takerId,before.restart.takerId)
        assert.deepEqual(state.restart.charge,before.restart.charge)
      }
      for(const seat of [0,1]) host.restore(seat)
      for(const state of [s,...views.map(v=>v.state)]) check(state)
      advance(s.tick+3)
      for(const seat of [0,1]) {
        let now=100
        const client=createSync({seat,send:assert.fail,now:()=>now})
        t.after(()=>client.dispose())
        assert.ok(client.receive(encodeSnapshot(before,null,0,now)))
        now=150
        assert.ok(client.receive(encodeSnapshot(s,before,0,now)))
        for (const ms of [150,175,200]) check(client.sample(ms))
      }
      advance(189)
      assert.equal(s.phase,'kickoff')
      host.input(takers,command(s,takers,{action:'pass',edge:'release',held:.25,aim}))
      advance(192)
      assert.equal(s.phase,'live')
      for (const {events} of views) {
        assert.equal(events.filter(e=>e.type==='sub' && e.playerId===inId).length,1)
        assert.deepEqual(events.filter(e=>e.type==='restart' && e.reason==='taken').map(e=>e.tick),[190])
      }
    })
  }
}

for (const team of [0,1]) for (const kind of ['corner','throw','direct']) {
  for (const change of ['forward','taker','short swap']) {
    test('taking side '+team+' brings on a keeper at a prepared '+kind+' — '+change,t=>{
      const s=create({clubs:['CBA','VGR'],matchId:'own-award',seed:42})
      const sign=s.attack[team]
      const reserve=team?'VGR-cor':'CBA-nor'
      const original=team?'VGR-ves':'CBA-ban'
      const outId=change==='taker'?original:team?'VGR-ven':'CBA-orl'
      const formerId=team?'VGR-blu':'CBA-dem'
      effectiveKeeper(s,team).red=true
      const former=effectiveKeeper(s,team)
      assert.equal(former.id,formerId)
      former.pos=xy(-51*sign)
      s.phase='restart'
      s.lifecycle.started=true
      const pos=kind==='corner'?xy(52*sign,34):kind==='throw'?xy(20*sign,34):xy(35*sign)
      s.restart={kind,team,pos,takerId:original}
      const {host,views,advance}=paired(t,s)
      advance(3)
      const aim=xy(-.5*sign,-1)
      host.input(team,command(s,team,{action:'pass',edge:'press',held:.05,aim,move:xy(0,.1)}))
      advance(6)
      const outgoing=s.players.find(p=>p.id===outId)
      if (change==='forward') outgoing.pos=xy(39*sign,7)
      if (change==='short swap') {
        former.pos=xy(-51*sign,3)
        outgoing.pos=xy(-51*sign,4.5)
      }
      const before=structuredClone(s)
      const spot={...former.pos}
      const vacated={...outgoing.pos}
      assert.equal(s.restart.takerId,original)
      assert.equal(s.restart.charge.action,'pass')
      if (kind==='direct') assert.equal(s.restart.wall.length,3)
      assert.ok(host.message(team,{type:'tactics',v:1,matchId:s.matchId,seq:1,outId,inId:reserve}).ok)
      const taker=s.restart.takerId
      function check(state) {
        const keeper=effectiveKeeper(state,team)
        assert.equal(keeper.id,reserve)
        assert.deepEqual(keeper.pos,spot)
        const displaced=state.players.find(p=>p.id===formerId)
        assert.ok(!displaced.keeper)
        assert.ok(!state.players.some(p=>p.id===outId))
        assert.deepEqual(state.restart.wall,before.restart.wall)
        assert.equal(state.restart.preparedTick,before.restart.preparedTick)
        assert.equal(state.selected[team],taker)
        assert.equal(state.restart.takerId,taker)
        if (change==='taker') {
          assert.ok(!state.restart.charge)
          assert.notEqual(taker,reserve)
          assert.ok(state.players.some(p=>p.id===taker && !p.red && p.team===team))
        } else {
          assert.equal(taker,original)
          assert.deepEqual(state.restart.charge,before.restart.charge)
          if (state.tick===6) assert.deepEqual(displaced.pos,vacated)
        }
      }
      for (const seat of [0,1]) host.restore(seat)
      for (const state of [s,...views.map(v=>v.state)]) check(state)
      const wait=change==='forward'?60:change==='taker'?0:3
      if (wait) {
        advance(9)
        for (const seat of [0,1]) {
          let now=100
          const client=createSync({seat,send:assert.fail,now:()=>now})
          t.after(()=>client.dispose())
          assert.ok(client.receive(encodeSnapshot(before,null,0,now)))
          now=150
          assert.ok(client.receive(encodeSnapshot(s,before,0,now)))
          for (const ms of [150,175,200]) {
            const frame=client.sample(ms)
            check(frame)
            const position=state=>state.players.find(p=>p.id===formerId).pos
            assert.deepEqual(position(frame),position(s))
          }
        }
        advance(6+wait)
        check(s)
      }
      host.input(team,command(s,team,{action:'pass',edge:'release',held:.25,aim}))
      advance(9+wait)
      assert.equal(s.phase,'live')
      if (wait===60) advance(127+wait)
      for (const state of [s,...views.map(v=>v.client.sample())]) {
        const keeper=effectiveKeeper(state,team)
        assert.equal(keeper.id,reserve)
        assert.ok(keeper.pos.x*sign < -36)
      }
      for (const {events} of views) {
        assert.deepEqual(events.filter(e=>e.type==='restart' && e.reason==='taken').map(e=>[e.tick,e.playerId]),[[7+wait,taker]])
        assert.deepEqual(events.filter(e=>e.type==='sub').map(e=>e.playerId),[reserve])
      }
    })
  }
}

for (const team of [0,1]) for (const change of ['departed','same tick','rejected','unrelated']) {
  test('seat '+team+' queued corner release after substitution — '+change,t=>{
    const s=create({clubs:['CBA','VGR'],matchId:'queued-corner',seed:42})
    const sign=s.attack[team],other=1-team
    const taker=team?'VGR-ves':'CBA-ban'
    const reserve=team?'VGR-cor':'CBA-nor'
    const replaced=change==='departed'||change==='same tick'
    effectiveKeeper(s,team).red=true
    effectiveKeeper(s,team).pos=xy(-51*sign)
    s.phase='restart'
    s.lifecycle.started=true
    s.restart={kind:'corner',team,pos:xy(52*sign,34),takerId:taker}
    const {host,views,advance}=paired(t,s)
    const pass=(seq,edge)=>host.input(team,command(s,team,{
      action:'pass',edge,seq,aim:xy(-sign*.5,-1),held:edge==='release'?.25:.05}))
    advance(3)
    pass(4,'press')
    advance(6)
    assert.equal(s.restart.charge.action,'pass')
    pass(7,'release')
    host.input(other,command(s,other,{move:xy(0,.5)}))
    const outId=change==='unrelated'?(team?'VGR-ven':'CBA-orl'):taker
    const result=host.message(team,{type:'tactics',v:1,matchId:s.matchId,seq:1,
      outId,inId:change==='rejected'?outId:reserve})
    assert.equal(result.ok,change!=='rejected')
    const current=s.restart.takerId
    assert.equal(current!==taker,replaced)
    assert.equal(!!s.restart.charge,!replaced)
    host.restore(team)
    assert.equal(views[team].ack,4)
    assert.equal(views[team].inputSeq,7)
    if (replaced) {
      if (change==='departed') {
        advance(9)
        assert.equal(s.phase,'restart')
        assert.ok(!s.restart.charge)
        assert.equal(views[team].ack,4)
      }
      pass(10,'press')
      advance(s.tick+1)
      assert.equal(s.phase,'restart')
      assert.equal(s.restart.charge.action,'pass')
      pass(11,'release')
    }
    const delivery=s.tick+1
    advance(delivery)
    assert.equal(s.phase,'live')
    for (const seat of [0,1]) host.restore(seat)
    assert.equal(views[team].ack,replaced?11:7)
    assert.equal(views[other].ack,7)
    for (const {events} of views) {
      assert.deepEqual(events.filter(e=>e.type==='restart' && e.reason==='taken')
        .map(e=>[e.tick,e.playerId]),[[delivery,current]])
    }
  })
}

for (const team of [0,1]) for (const shootout of [false,true]) {
  test('private penalty wind-up for seat '+team+' in '+(shootout?'shootout':'regulation'),async t=>{
    let reference
    for (const run of [false,true]) for (const side of [0,-1,1]) {
      await t.test('side '+side+(run?' with Q':' without Q'),t=>{
        const s=create({clubs:['CBA','VGR'],matchId:'private',seed:42})
        s.lifecycle.started=true
        const sign=shootout ? 1 : s.attack[team]
        if (shootout) {
          s.period=4
          s.competition.shootoutKick=team
          startShootout(s,{emit(){}})
        } else {
          s.phase='restart'
          s.restart={kind:'penalty',team,pos:xy(41.5*sign)}
        }

        // Include events, full snapshots, deltas and reconnects. Compare the
        // whole wire history to catch indirect signals like the next marker.
        const frames=[[],[]]
        const {host,views,advance}=paired(t,s,(seat,msg)=>{
          if (s.tick<=30) frames[seat].push(msg)
        })
        const aim=z=>z ? xy(-.6*sign,.8*z) : xy(sign)
        const play=(tick,fields)=>{
          host.input(team,command(s,team,fields))
          advance(tick)
        }
        const diagonal=side ? xy(-.6*sign,.8*side) : xy()
        for (let tick=1;tick<=3;tick++) play(tick,{aim:aim(side),move:diagonal})
        for (let tick=4;tick<=6;tick++) play(tick,{action:'shot',edge:tick===4?'press':'hold',
          held:.05,aim:aim(side),move:xy(0,side)})
        const first=structuredClone(s.restart.charge)
        assert.equal(Math.sign(first.aim.z),side)
        for (const seat of [0,1]) host.restore(seat)
        assert.deepEqual(s.restart.charge,first)
        play(7,{action:'cancel',edge:'press',aim:xy()})
        assert.equal(s.restart.charge,undefined)
        play(10,{action:run?'run':'none',edge:run?'press':'hold',aim:aim(side)})
        advance(21)
        assert.equal(s.restart.run,undefined)
        play(22,{action:'shot',edge:'press',aim:aim(side)})
        const hold={action:'shot',edge:'hold',held:.05,aim:aim(-side),move:xy(0,-side)}
        play(23,hold)
        play(25,run?{action:'run',edge:'press',aim:aim(side)}:hold)
        // Q may cancel a charge on the host. Start the scoring wind-up
        // explicitly and give it the full half second before release.
        advance(26)
        play(27,{...hold,edge:'press',held:0})
        advance(29)
        play(30,hold)
        assert.equal(s.restart.run,undefined)
        assert.equal(s.restart.charge.aim.z+first.aim.z,0)
        assert.equal(s.restart.charge.curl+first.curl,0)
        assert.equal(chargePower(views[team].state,team,hold),s.restart.charge.power)
        for (const [seat,packets] of frames.entries()) {
          assert.ok(packets.some(m=>m.type==='delta' && m.tick===6))
          assert.deepEqual(packets.filter(m=>m.type==='snapshot').map(m=>m.state.tick),[0,6,30])
          for (const m of packets) {
            const restart=(m.state??m.patch??m.event).restart
            assert.equal(restart?.charge,undefined)
            assert.equal(restart?.run,undefined)
          }
          assert.equal(views[seat].client.sample().restart.charge,undefined)
          assert.equal(views[seat].replay.sample(0),null)
          if (reference) assert.deepEqual(packets,reference[seat])
        }
        reference??=frames

        for (let tick=33;tick<=54;tick+=3) {
          advance(tick-1)
          play(tick,{...hold,held:(tick-27)/60})
        }
        advance(56)
        const direction=side||1
        play(57,{action:'shot',edge:'release',held:.5,aim:aim(-direction),move:xy(0,-direction)})
        assert.equal(s.lastTouch.kind,'shot')
        assert.ok(-direction*s.ball.vel.z>7)
        assert.equal(Math.sign(s.ball.spin.y),-direction*sign)
        advance(60)
        for (const {state} of views) {
          assert.equal(state.restart,null)
          assert.deepEqual(state.ball,s.ball)
        }
        advance(87)
        for (const {state,replay,events} of views) {
          assert.equal((shootout?state.shootout.score:state.score)[team],1)
          assert.equal(events.filter(e=>e.type==='kick').length,1)
          if (shootout) assert.equal(replay.sample(0),null)
          else {
            assert.equal(replay.sample(0).tick,57)
            assert.equal(replay.sample(0).restart,null)
          }
        }
      })
    }
  })
}

for (const team of [0,1]) for (const [change,fresh] of [
  ['natural',false],['natural',true],['stand-in',false],['stand-in',true],
  ['unrelated',false],['rejected',false]
]) test('seat '+team+' queued penalty rush — '+change+(fresh?' with fresh rush':''),t=>{
  const s=create({clubs:['CBA','VGR'],matchId:'queued-rush',seed:42})
  const taking=1-team, sign=s.attack[taking]
  const natural=effectiveKeeper(s,team)
  if (change==='stand-in') {
    natural.red=true
    s.personnel[team].dismissed.push(natural.id)
  }
  s.phase='restart'
  s.lifecycle.started=true
  s.restart={kind:'penalty',team:taking,pos:xy(41.5*sign)}
  const {host,views,advance}=paired(t,s)
  advance(3)
  host.input(team,command(s,team))
  host.input(taking,command(s,taking,{action:'shot',edge:'press',aim:xy(sign,.45)}))
  advance(6)
  const {keeperId,charge,preparedTick,takerId}=structuredClone(s.restart)
  assert.equal(charge.action,'shot')
  assert.equal(keeperId!==natural.id,change==='stand-in')
  const rush=(seq,z)=>host.input(team,command(s,team,{seq,action:'rush',edge:'press',aim:xy(0,z)}))
  rush(7,1)
  host.input(taking,command(s,taking,{action:'shot',edge:'hold',aim:xy(sign,.45),held:.05}))
  const reserve=team?'VGR-cor':'CBA-nor'
  const outId=change==='natural'||change==='rejected'?natural.id:(team?'VGR-ves':'CBA-ban')
  const inId=change==='unrelated'?(team?'VGR-dun':'CBA-fel'):change==='rejected'?outId:reserve
  const result=host.message(team,{type:'tactics',v:1,matchId:s.matchId,seq:1,outId,inId})
  assert.equal(result.ok,change!=='rejected')
  const changed=change==='natural'||change==='stand-in'
  for (const seat of [0,1]) host.restore(seat)
  assert.equal(views[team].ack,4)
  assert.equal(views[team].inputSeq,7)
  assert.deepEqual(s.restart.charge,charge)
  for (const {state} of views) {
    assert.equal(state.restart.keeperId,changed?reserve:keeperId)
    assert.equal(state.restart.keeperZ,0)
    assert.equal(state.restart.dive,undefined)
    assert.equal(state.restart.charge,undefined)
  }
  if (fresh) rush(8,-1)
  advance(7)
  const direction=fresh?-1:changed?0:1
  assert.equal(s.restart.dive??0,direction)
  assert.equal(s.restart.keeperZ,direction*.1)
  advance(9)
  assert.equal(views[team].ack,fresh?8:changed?4:7)
  assert.equal(views[taking].ack,7)
  assert.equal(s.restart.charge.held,.05)
  assert.equal(s.restart.charge.action,'shot')
  for (const {client} of views) {
    const r=client.sample().restart
    assert.equal(r.dive??0,direction)
    assert.equal(r.keeperId,changed?reserve:keeperId)
    assert.equal(r.takerId,takerId)
    assert.equal(r.preparedTick,preparedTick)
    assert.equal(r.charge,undefined)
  }
})

for (const team of [0,1]) for (const shootout of [false,true]) {
  for (const scored of [false,true]) test('seat '+team+' J and K '+(shootout?'shootout':'penalty')+
    (scored?' goal':' save')+' agreed by both clients',async t=>{
    let reference
    for (const key of ['KeyK','KeyJ']) await t.test(key,t=>{
      const s=create({clubs:['CBA','VGR'],matchId:'penalty-stats',seed:42})
      s.lifecycle.started=true
      const sign=shootout ? 1 : s.attack[team]
      if (shootout) {
        s.period=4
        s.competition.shootoutKick=team
        startShootout(s,{emit(){}})
      } else {
        s.phase='restart'
        s.restart={kind:'penalty',team,pos:xy(41.5*sign)}
      }
      const frames=[[],[]]
      const {host,views,advance}=paired(t,s,(seat,msg)=>frames[seat].push(msg))
      const target=new EventTarget()
      const input=createInput({target})
      t.after(()=>input.dispose())
      const fire=(type,code)=>target.dispatchEvent(Object.assign(new Event(type),{code}))
      fire('keydown',sign>0?'ArrowRight':'ArrowLeft')
      if (scored) fire('keydown','ArrowDown')
      fire('keydown',key)
      for (let tick=1;tick<=31;tick++) {
        if (tick===31) fire('keyup',key)
        const c=input.sample({tick,matchId:s.matchId,attacking:true,penaltyTaker:true})
        assert.equal(c.action,key==='KeyJ'?'pass':'shot')
        if (tick===31) {
          assert.equal(c.edge,'release')
          assert.ok(Math.abs(c.held-.5)<1e-10)
          for (const seat of [0,1]) {
            host.restore(seat)
            assert.equal(views[seat].state.restart.charge,undefined)
          }
        }
        host.input(team,c)
        advance(tick)
      }
      assert.equal(s.lastTouch.tick,31)
      assert.equal(s.lastTouch.kind,'shot')
      assert.ok(s.ball.vel.x*sign>0)
      const launch=structuredClone(s.ball)
      advance(66)
      for (const seat of [0,1]) {
        const {state,events}=views[seat]
        assert.deepEqual(events.filter(e=>e.type==='kick').map(e=>[e.tick,e.kind]),[[31,'shot']])
        assert.equal(events.filter(e=>e.type==='save').length,Number(!scored))
        assert.equal((shootout?state.shootout.score:state.score)[team],Number(scored))
        if (shootout) assert.deepEqual(state.score,[0,0])
        const {passes,shots,shotsOnTarget,goals}=state.stats[team]
        assert.deepEqual([passes,shots,shotsOnTarget,goals],shootout?[0,0,0,0]:[0,1,1,Number(scored)])
        assert.equal(state.stats[1-team].saves,Number(!shootout && !scored))
        assert.deepEqual(state.stats,s.stats)
        host.restore(seat)
        assert.deepEqual(views[seat].state.stats,s.stats)
      }
      // Neither the private wind-up nor the physical delivery should
      // distinguish the two keys in snapshots, deltas or event packets.
      reference??={launch,frames}
      assert.deepEqual({launch,frames},reference)
    })
  })
}

for (const team of [0,1]) for (const shootout of [false,true]) {
  test('seat '+team+' keeps '+(shootout?'shootout':'penalty')+' aim when keyups share a poll',async t=>{
    let reference
    for (const late of [false,true]) await t.test(late?'poll after all keyups':'poll on K up',t=>{
      const s=create({clubs:['CBA','VGR'],matchId:'penalty-release',seed:42})
      s.lifecycle.started=true
      const sign=shootout ? 1 : s.attack[team]
      if (shootout) {
        s.period=4
        s.competition.shootoutKick=team
        startShootout(s,{emit(){}})
      } else {
        s.phase='restart'
        s.restart={kind:'penalty',team,pos:xy(41.5*sign)}
      }
      const frames=[[],[]]
      const {host,views,advance}=paired(t,s,(seat,msg)=>frames[seat].push(msg))
      advance(1)
      const target=new EventTarget()
      const input=createInput({target})
      t.after(()=>input.dispose())
      const arrows=[sign>0?'ArrowRight':'ArrowLeft','ArrowDown']
      const fire=(type,code)=>target.dispatchEvent(Object.assign(new Event(type),{code}))
      for (const code of [...arrows,'KeyK']) fire('keydown',code)
      for (let tick=2;tick<=32;tick++) {
        if (tick===32) {
          fire('keyup','KeyK')
          if (late) for (const code of arrows) fire('keyup',code)
        }
        const c=input.sample({tick,matchId:s.matchId,attacking:true,penaltyTaker:true})
        if (tick===32) {
          if (!late) for (const code of arrows) fire('keyup',code)
          assert.equal(c.edge,'release')
          assert.equal(c.aim.z,Math.SQRT1_2)
          assert.ok(Math.abs(c.held-.5)<1e-10)
        }
        host.input(team,c)
        advance(tick)
      }
      assert.equal(s.lastTouch.tick,32)
      assert.equal(s.lastTouch.kind,'shot')
      const launch=structuredClone(s.ball)
      if (!team && !shootout) assert.ok(Math.abs(launch.vel.z-6.81436)<1e-5)
      advance(66)
      for (const {state,events} of views) {
        assert.equal((shootout?state.shootout.score:state.score)[team],1)
        if (!team && !shootout) assert.deepEqual(events.filter(e=>e.type==='goal').map(e=>e.tick),[60])
      }
      reference??={launch,frames}
      assert.deepEqual({launch,frames},reference)
    })
  })
}

function pairedBackPass(t,team,{standIn=false,angle=0,assist=.5,held=.5,offset=.2}={}) {
  const s=create({clubs:['CBA','VGR'],matchId:'ground-return',seed:42})
  Object.assign(s,{phase:'live',tick:301,countdown:0,restart:null,possession:team})
  s.lifecycle.started=true
  const sign=s.attack[team]
  if (standIn) {
    const dismissed=effectiveKeeper(s,team)
    dismissed.red=true
    s.personnel[team].dismissed.push(dismissed.id)
    effectiveKeeper(s,team).pos={...dismissed.pos}
  }
  const keeper=effectiveKeeper(s,team)
  const z=offset*sign
  const passer=s.players.find(p=>p.id===(team?'VGR-rak':'CBA-sul'))
  s.selected[team]=passer.id
  passer.pos=xy(-39.5*sign,z)
  passer.facing=xy(-sign)
  launch(s,xyz(-40*sign,.11,z))
  const {host,stageStrike,views,advance}=paired(t,s)
  const aim=xy(-sign*Math.cos(angle),-sign*Math.sin(angle))
  stageStrike(team,{action:'pass',held,assist,aim})
  return {s,sign,passer,keeper,host,views,advance}
}

for (const team of [0,1]) for (const standIn of [false,true]) {
  test('seat '+team+(standIn?' stand-in':' keeper')+' plays out a ground back-pass with both humans idle',t=>{
    const {s,sign,passer,keeper,host,views,advance}=pairedBackPass(t,team,
      standIn ? {standIn,offset:.4,held:.2} : {})
    const trap=standIn?350:339
    advance(trap)
    assert.equal(s.lastTouch.tick,trap)
    assert.equal(s.lastTouch.kind,'dribble')
    assert.equal(s.lastTouch.playerId,keeper.id)
    assert.equal(s.possession,team)
    assert.equal(s.stats[team].passes,1)
    for (const seat of [0,1]) {
      host.restore(seat)
      assert.deepEqual(views[seat].state.lastTouch,s.lastTouch)
    }

    const release=keeper.nextDribbleTick
    advance(release)
    assert.equal(s.lastTouch.tick,release)
    assert.equal(s.lastTouch.playerId,keeper.id)
    assert.equal(s.lastTouch.kind,'pass')
    assert.ok(s.ball.vel.x*sign>0)
    // Continue past the original own goals at ticks 439 (Nal), 491 and 512 (stand-ins).
    advance(516)
    for (const {state,events} of views) {
      assert.equal(state.phase,'live')
      assert.deepEqual(state.score,[0,0])
      assert.equal(state.stats[team].passes,2)
      assert.equal(state.stats[team].saves,0)
      assert.equal(state.ball.heldBy,null)
      assert.deepEqual(state.ball,JSON.parse(JSON.stringify(s.ball)))
      assert.equal(state.lastTouch.team,team)
      assert.equal(state.lastTouch.kind,'dribble')
      assert.equal(state.lastTouch.playerId,state.selected[team])
      assert.notEqual(state.selected[team],keeper.id)
      assert.deepEqual(events.filter(e=>e.type==='kick' && e.kind==='pass').map(e=>[e.tick,e.playerId]),
        [[302,passer.id],[release,keeper.id]])
    }
  })
}

for (const [team,hit,options] of [
  [0,338,{assist:0}],
  [0,334,{offset:0,held:.7}],
  [0,340,{angle:Math.PI/15}],
  [1,340,{angle:Math.PI/15}],
  [0,359,{assist:0,held:.2,angle:-Math.PI/15}],
  [1,358,{assist:0,held:.2,angle:-Math.PI/15}]
]) test('seat '+team+' keeps hands off a back-pass deflected by the keeper at '+hit,t=>{
  const {s,passer,keeper,host,views,advance}=pairedBackPass(t,team,options)
  advance(hit)
  assert.equal(s.lastTouch.tick,hit)
  assert.equal(s.lastTouch.playerId,keeper.id)
  assert.equal(s.lastTouch.kind,'interception')
  assert.equal(s.lastTouch.deliberate,false)
  assert.equal(s.discipline.delivery.playerId,passer.id)
  for (const seat of [0,1]) host.restore(seat)
  advance(360)
  for (const {state,events} of views) {
    assert.equal(state.phase,'live')
    assert.equal(state.ball.heldBy,null)
    assert.equal(state.stats[team].saves,0)
    assert.equal(events.some(e=>e.type==='save' || e.reason==='back-pass'),false)
  }
})

for (const team of [0,1]) test('seat '+team+' can catch a blocked clearance after a back-pass',t=>{
  const {s,sign,passer,keeper,host,views,advance}=pairedBackPass(t,team)
  advance(339)
  assert.equal(s.lastTouch.kind,'dribble')
  assert.equal(s.discipline.delivery.playerId,passer.id)
  const rival=s.players.find(p=>p.team!==team && p.position==='FW')
  place(rival,s.ball.pos.x+.7*sign,s.ball.pos.z+.3*sign)
  advance(350)
  assert.equal(s.lastTouch.kind,'loft')
  assert.equal(s.lastTouch.playerId,keeper.id)
  assert.equal(s.discipline.delivery.playerId,keeper.id)
  advance(352)
  assert.equal(s.lastTouch.kind,'block')
  assert.equal(s.lastTouch.playerId,rival.id)
  assert.equal(s.discipline.delivery,null)
  for (const seat of [0,1]) host.restore(seat)
  advance(375)
  for (const {state,events} of views) {
    assert.equal(state.phase,'live')
    assert.equal(state.ball.heldBy,keeper.id)
    assert.equal(state.stats[team].saves,1)
    assert.deepEqual(events.filter(e=>e.type==='save').map(e=>[e.playerId,e.kind]),[[keeper.id,'catch']])
  }
})

for (const team of [0,1]) test('seat '+team+' cannot rehandle its own throw after a post and foot deflection',t=>{
  const s=create({clubs:['CBA','VGR'],matchId:'rehandling',seed:42})
  Object.assign(s,{phase:'live',tick:301,countdown:0,restart:null,possession:team})
  s.lifecycle.started=true
  const keeper=effectiveKeeper(s,team)
  const sign=s.attack[team], z=team?1:2
  keeper.pos=xy(-47*sign,z*sign)
  launch(s,xyz(-46.64*sign,1.1,z*sign))
  s.ball.heldBy=keeper.id
  const {host,views,advance}=paired(t,s)
  advance(302)
  const angle=Math.atan2(3.66-z+.09,5.86)
  host.input(team,command(s,team,{action:'pass',edge:'release',
    aim:xy(-sign*Math.cos(angle),sign*Math.sin(angle))}))
  advance(team?384:377)
  assert.equal(s.lastTouch.kind,'block')
  assert.equal(s.lastTouch.playerId,keeper.id)
  assert.equal(s.discipline.released,keeper.id)
  for (const seat of [0,1]) host.restore(seat)
  advance(396)
  for (const {state,events} of views) {
    assert.equal(state.phase,'live')
    assert.equal(state.ball.heldBy,null)
    assert.equal(events.filter(e=>e.kind==='throw').length,1)
    assert.equal(events.filter(e=>e.type==='post').length,1)
    assert.equal(events.some(e=>e.type==='save' || e.reason==='keeper rehandling'),false)
  }
})

for (const team of [0,1]) for (const [change,at] of [
  ['stand-in',3],['forward',3],['injury',3],['injury',27],['unchanged',0]
]) {
  test('area drop on both restored seats, team '+team+', '+change+' at '+at,t=>{
    const s = create({clubs:['CBA','VGR'],matchId:'area-drop',seed:42})
    const sign = s.attack[team]
    effectiveKeeper(s,team).red = true
    const keeper = effectiveKeeper(s,team)
    let taker = keeper.id
    const mark = xy(-45*sign,3)
    keeper.pos = xy(-51*sign)
    const forward = team?'VGR-ves':'CBA-kav'
    s.players.find(p=>p.id===forward).pos = {...mark}
    Object.assign(s,{phase:'restart',countdown:0,restart:{kind:'drop',team,pos:mark}})
    s.lifecycle.started = true
    const {host,views,advance} = paired(t,s)
    function check(state) {
      assert.equal(state.restart.takerId,taker)
      assert.equal(state.selected[team],taker)
      assert.deepEqual(effectiveKeeper(state,team).pos,xy(-44.3*sign,3))
      for (const p of state.players) if (!p.red && p.id!==taker) {
        assert.ok(Math.hypot(p.pos.x-mark.x,p.pos.z-mark.z)>=4,p.id)
      }
    }
    advance(1)
    check(s)
    for (const seat of [0,1]) host.restore(seat)
    for (const {client} of views) check(client.sample())
    if (change==='injury') {
      advance(at)
      assert.ok(recordInjury(s,{playerId:keeper.id,reason:'knock'}))
      taker = effectiveKeeper(s,team).id
      assert.notEqual(taker,keeper.id)
      advance(at+1)
      for (const seat of [0,1]) host.restore(seat)
      for (const {state} of views) {
        const former = state.players.find(p=>p.id===keeper.id)
        assert.ok(Math.hypot(former.pos.x-mark.x,former.pos.z-mark.z)>=4)
        if (at===3) check(state)
      }
    } else if (at) {
      advance(at)
      const before = structuredClone(s)
      const outId = change==='stand-in'?keeper.id:forward
      taker = team?'VGR-cor':'CBA-nor'
      assert.ok(host.message(team,{type:'tactics',v:1,matchId:s.matchId,seq:1,outId,inId:taker}).ok)
      assert.deepEqual(s.ball,before.ball)
      assert.equal(s.restart.preparedTick,1)
      for (const seat of [0,1]) host.restore(seat)
      for (const {client} of views) check(client.sample())
      advance(6)
      // Clients that stayed connected see the outgoing keeper move clear
      // immediately, even while the ball interpolates between the two frames.
      for (const seat of [0,1]) {
        let now = 50
        const client = createSync({seat,send:assert.fail,now:()=>now})
        t.after(()=>client.dispose())
        assert.ok(client.receive(encodeSnapshot(before,null,0,now)))
        now = 100
        assert.ok(client.receive(encodeSnapshot(s,before,0,now)))
        const timing = {}
        check(client.sample(125,timing))
        assert.ok(timing.ballTick>3 && timing.ballTick<6)
      }
    }
    if (s.tick<28) {
      advance(27)
      for (const {state} of views) check(state)
    }
    advance(28)
    for (const seat of [0,1]) host.restore(seat)
    for (const {state} of views) {
      assert.equal(state.phase,'live')
      assert.equal(state.lastTouch,null)
      assert.equal(state.lastRestart.tick,28)
      assert.equal(state.lastRestart.takerId,taker)
      assert.equal(state.lastRestart.dropFirstPlayerId,undefined)
      assert.equal(state.lastRestart.otherTouched,false)
    }
    // A non-nominee is still free to be the first actual player on the ball.
    const first = s.players.find(p=>p.id===(team?'VGR-mor':'CBA-yul'))
    effectiveKeeper(s,team).pos = xy(-51*sign)
    first.pos = xy(mark.x-.5*sign,mark.z)
    first.facing = xy(sign)
    s.selected[team] = first.id
    host.input(team,command(s,team,{action:'power',edge:'release',aim:xy(sign,.08)}))
    advance(29)
    for (const seat of [0,1]) host.restore(seat)
    for (const {state} of views) {
      assert.equal(state.lastTouch.playerId,first.id)
      assert.equal(state.lastRestart.dropFirstPlayerId,first.id)
      assert.equal(state.lastRestart.otherTouched,false)
    }
  })
}

for (const team of [0,1]) for (const touches of ['single','repeated','distinct']) {
  test('drop after a non-nominee gets there first, '+touches+' player contact, seat '+team,async t=>{
    const {s} = (await matchFactory(42))()
    const sign = s.attack[team]
    const nominee = s.players.find(p=>p.id===(team?'VGR-ves':'CBA-ban'))
    const first = s.players.find(p=>p.id===(team?'VGR-nas':'CBA-yul'))
    Object.assign(s,{phase:'restart',tick:250,countdown:0,
      restart:{kind:'drop',team,takerId:nominee.id,pos:xy(31*sign)}})
    s.lifecycle.started = true
    const {host,stageStrike,views,advance} = paired(t,s)
    advance(278)
    assert.equal(s.phase,'live')
    assert.equal(s.lastTouch,null)
    assert.equal(s.lastRestart.tick,278)
    assert.equal(s.lastRestart.dropFirstPlayerId,undefined)

    // Once the drop has landed, only the non-nominee reaches it.
    place(nominee,0,20)
    place(first,30.5*sign,0).facing = xy(sign)
    s.selected[team] = first.id
    if (touches!=='single') {
      for (const tick of [309,320]) {
        advance(tick)
        assert.equal(s.lastTouch.tick,tick)
        assert.equal(s.lastTouch.playerId,first.id)
        assert.equal(s.lastTouch.kind,'dribble')
        assert.equal(s.lastRestart.otherTouched,false)
      }
    }
    const distinct = touches==='distinct'
    if (distinct) {
      place(first,0,20)
      place(nominee,30.5*sign,0).facing = xy(sign)
      s.selected[team] = nominee.id
    }
    stageStrike(team,{action:'power',held:.85,aim:xy(sign,.08)})
    const shot = s.tick+1
    advance(shot)
    assert.equal(s.lastTouch.tick,shot)
    assert.equal(s.lastTouch.kind,'power')
    assert.equal(s.lastTouch.playerId,distinct?nominee.id:first.id)
    for (const seat of [0,1]) {
      const check = state=>{
        assert.equal(state.lastRestart.takerId,nominee.id)
        assert.equal(state.lastRestart.dropFirstPlayerId,first.id)
        assert.equal(state.lastRestart.otherTouched,distinct)
      }
      check(views[seat].state)
      host.restore(seat)
      check(views[seat].state)
    }
    while (s.phase==='live' && s.tick<400) advance(s.tick+1)
    if (!team && touches==='single') assert.equal(s.tick,328)
    assert.equal(s.lastTouch.tick,shot)
    for (const {state,events} of views) {
      assert.equal(state.restart.kind,distinct?'kickoff':'goalKick')
      assert.equal(state.restart.team,1-team)
      assert.equal(state.score[team],Number(distinct))
      assert.equal(events.filter(e=>e.type==='goal').length,Number(distinct))
    }
  })
}

for (const [team,outId,inId] of [[0,'CBA-dem','CBA-fel'],[1,'VGR-blu','VGR-dun']]) {
  test('late '+inId+' enters on the mirrored flank after halftime on both seats',t=>{
    const s = create({clubs:['CBA','VGR'],matchId:'flank',seed:42})
    Object.assign(s,{tick:602,phase:'restart',restart:null,countdown:0})
    s.lifecycle.started = true
    const out = s.players.find(p=>p.id===outId)
    const expected = xy(-out.home.x,-out.home.z)
    assert.ok(substitute(s,team,outId,inId,{
      clubs,dt:1/60,substitutionSignal:{tick:1},emit:assert.fail
    }).ok)
    s.phase = 'live'
    s.clock = 2700
    const {advance,views,host} = paired(t,s)
    advance(603)
    assert.equal(s.phase,'halftime')
    advance(903)
    assert.equal(s.phase,'kickoff')
    assert.equal(s.period,2)
    const [waiting] = s.personnel[team].waiting
    assert.equal(waiting.elapsed,1/60)
    // Skip to the last running tick of the wait and force a real touchline exit.
    waiting.elapsed = 60-1/60
    s.phase = 'live'
    s.restart = null
    launch(s,xyz(0,.11,33.99),xyz(0,0,20))
    advance(906)
    function check(state) {
      assert.equal(state.personnel[team].waiting.length,0)
      const player = state.players.find(p=>p.id===inId)
      assert.deepEqual(player.home,expected)
      assert.deepEqual(player.pos,expected)
      assert.equal(player.facing.x,state.attack[team])
      assert.equal(state.players.filter(p=>p.pos.x===expected.x && p.pos.z===expected.z).length,1)
    }
    check(s)
    for (const seat of [0,1]) {
      const view = views[seat]
      check(view.state)
      host.restore(seat)
      check(view.state)
      assert.deepEqual(view.events.filter(e=>e.type==='sub').map(e=>[e.tick,e.playerId,e.pos]),
        [[904,inId,expected]])
    }
  })
}

for (const [side,receiver,receipt] of [[1,'CBA-dem',570],[-1,'CBA-pav',514]]) {
  test('both seats see the settled post rebound and the new contact by '+receiver,t=>{
    const {s,keeper,views,host,advance} = pairedBackPass(t,0,{
      angle:side*17.25*Math.PI/180,offset:side*.2,assist:0
    })
    advance(475)
    assert.equal(s.lastTouch.kind,'dribble')
    assert.equal(s.lastTouch.playerId,keeper.id)
    assert.deepEqual(s.ball.vel,xyz())
    for (const seat of [0,1]) host.restore(seat)
    advance(500)
    assert.equal(s.lastTouch.tick,475)
    advance(570)
    for (const {state,events} of views) {
      assert.equal(state.phase,'live')
      assert.deepEqual(state.score,[0,0])
      assert.equal(state.ball.heldBy,null)
      assert.deepEqual(events.filter(e=>e.type==='post').map(e=>e.tick),[361])
      assert.deepEqual(events.filter(e=>e.type==='kick' && e.tick>361).map(e=>[e.tick,e.playerId,e.kind]),[
        [475,keeper.id,'dribble'],[501,keeper.id,'pass'],[receipt,receiver,'dribble']
      ])
    }
  })
}

/**
 * @import {State, Team, Event, V2, Restart} from '../contracts/index.mjs'
 * @typedef {ReturnType<typeof import('../match/stats.mjs').createStats>} MatchStats
 * @typedef {State & {stats:[MatchStats,MatchStats], restart:(Restart & {preparedTick?:number})|null}} KeeperState
 * @typedef {{state:KeeperState,events:Event[],ack:number} & ReturnType<typeof paired>['views'][number]} KeeperView
 * @typedef {Omit<ReturnType<typeof paired>,'views'> & {views:KeeperView[]}} KeeperPair
 */

/** @param {State} s @param {Team} team */
function chaseHolder(s,team,strength=1) {
  const pos = s.players.find(p=>p.id===s.selected[team])?.pos
  if (!pos) throw new Error('Missing selected chaser')
  const x = s.ball.pos.x-pos.x, z = s.ball.pos.z-pos.z
  const gap = Math.hypot(x,z)
  return {move:gap>.1 ? xy(strength*x/gap,strength*z/gap) : xy(),sprint:gap>3}
}

/**
 * @param {State} s
 * @param {ReturnType<typeof createMatch>} host
 * @param {KeeperView[]} views
 * @param {Team} team
 * @param {string} offender
 * @param {V2} spot
 * @param {number} prior
 */
function checkKeeperCharge(s,host,views,team,offender,spot,prior) {
  const tick = s.tick
  assert.equal(s.phase,'stoppage')
  assert.equal(s.advantage,null)
  if (!s.restart) throw new Error('Missing restart after charge')
  assert.deepEqual([s.restart.kind,s.restart.team],['direct',team])
  assert.ok(Math.hypot(s.restart.pos.x-spot.x,s.restart.pos.z-spot.z)<1e-6)
  for (const seat of /** @type {const} */ ([0,1])) {
    const {events,state} = views[seat]
    const whistles = events.filter(e=>e.tick===tick && e.type==='whistle')
    assert.deepEqual(whistles.map(e=>[e.playerId,e.restart]),[[offender,s.restart]])
    assert.equal(events.some(e=>e.tick===tick && e.type==='card'),false)
    host.restore(seat)
    for (const frame of [state,views[seat].state]) {
      assert.equal(frame.tick,tick)
      assert.deepEqual(frame.restart,s.restart)
      assert.equal(frame.stats[1-team].fouls,prior+1)
      assert.equal(frame.stats[1-team].yellowCards,0)
      assert.ok(!('recoveryLocked' in frame))
      const {broadcast} = present(frame,new Map(),seat,{})
      assert.equal(broadcast.countingDown,false)
      assert.equal(broadcast.lines[0],'Free kick · '+s.clubs[team])
    }
  }
}

/**
 * @param {KeeperState} s
 * @param {KeeperPair} pair
 * @param {Team} team
 */
function deliverAfterHold(s,{host,views,advance},team) {
  const start = s.tick
  const taker = team===0?'CBA-dem':'VGR-blu'
  const keeper = team===0?'CBA-nal':'VGR-ave'
  /** @param {State|null} frame */
  function clear(frame) {
    const a = frame?.players.find(p=>p.id===taker)
    const b = frame?.players.find(p=>p.id===keeper)
    if (!a || !b) throw new Error('Missing keeper or taker')
    const gap = Math.hypot(a.pos.x-b.pos.x,a.pos.z-b.pos.z)
    assert.ok(gap>=.56-1e-9,team+' at '+frame?.tick+' has '+gap+' m between keeper and taker')
  }
  // Withhold the pass for a second. Check placement before live separation
  // can disguise a taker and keeper stacked on the same spot.
  for (let age=0;age<60;age++) {
    advance(start+age)
    if (age===53) host.input(team,command(s,team,{action:'pass',edge:'press',assist:.5}))
    assert.deepEqual([s.phase,s.restart?.takerId,s.restart?.preparedTick],['restart',taker,start])
    clear(s)
    for (const seat of [0,1]) {
      if (age===0 || age===59) host.restore(seat)
      clear(views[seat].client.sample())
    }
  }
  const delivery=command(s,team,{action:'pass',edge:'release',held:.1,assist:.5})
  const expected=structuredClone(s)
  step(expected,team?[null,delivery]:[delivery,null])
  host.input(team,delivery)
  advance(start+60)
  assert.deepEqual(s.ball.vel,expected.ball.vel)
  assert.equal(s.phase,'live')
  clear(s)
  for (const {events,client} of views) {
    clear(client.sample())
    assert.deepEqual(events.filter(e=>e.tick>=start && e.type==='kick').map(e=>[e.tick,e.kind,e.playerId]),
      [[start+60,'pass',taker]])
  }
}

for (const mode of ['charge','idle','late block']) test('keeper hand control with paired inputs and '+mode,/** @param {object} t */ t=>{
  const s = /** @type {KeeperState} */ (create({matchId:'live',seed:4035697360,clubs:['CBA','VGR'],
    settings:{halfSeconds:360,knockout:false,weather:'dry',stadium:'Harbour'},room:undefined,lineups:undefined}))
  const pair = /** @type {KeeperPair} */ (paired(t,s))
  const {host,views,advance} = pair
  advance(183)
  let pursuit
  const heldFrames = []
  for (let tick=184;tick<=723;tick++) {
    const home = command(s,0,{aim:xy(),assist:.5})
    const away = command(s,1,{aim:xy(),assist:.5})
    if (tick<=292) away.move.z=1
    if (tick>=238 && tick<=292) Object.assign(home,{action:'shot',aim:xy(1),
      edge:tick===238?'press':tick===292?'release':'hold',held:(tick-238)/60})
    // Keep sending the original release even when an earlier whistle won.
    if (tick>=709 && tick<=721) Object.assign(away,{action:'pass',aim:xy(-1),
      edge:tick===709?'press':tick===721?'release':'hold',held:(tick-709)/60})
    if (mode!=='idle' && tick>=430 && tick<=721 && (mode==='charge' || tick<660)) {
      if (tick%3===1) pursuit=chaseHolder(s,0)
      Object.assign(home,pursuit)
    }
    if (tick===692 && mode==='charge') {
      // Same collision and command, but B03 consumes the last locked tick.
      // Both players still make contact. Only the unlocked run is voluntary.
      const locked = structuredClone(s)
      const yul = locked.players.find(p=>p.id==='CBA-yul')
      if (!yul) throw new Error('Missing chaser')
      yul.recovery=1/60
      step(locked,[home,away])
      assert.deepEqual([yul.impact?.tick,yul.impact?.kind],[692,'stumble'])
      assert.deepEqual([locked.phase,locked.ball.heldBy,locked.stats[0].fouls],['live','VGR-ave',0])
      assert.ok(!('recoveryLocked' in locked))
    }
    host.input(0,home)
    host.input(1,away)
    advance(tick)
    if (tick===292) assert.deepEqual([s.lastTouch?.kind,s.lastTouch?.playerId],['shot','CBA-ban'])
    if (tick===428 || tick===691) {
      assert.deepEqual([s.phase,s.ball.heldBy,s.lastTouch?.tick],['live','VGR-ave',428])
      for (const seat of /** @type {const} */ ([0,1])) {
        host.restore(seat)
        const {state} = views[seat]
        assert.equal(state.ball.heldBy,'VGR-ave')
        if (tick===691) heldFrames.push({seat,state})
      }
    }
    if (tick===692 && mode==='charge') {
      checkKeeperCharge(s,host,views,1,'CBA-yul',xy(47.08047496,-.02820734),0)
    }
  }
  // The whistle replaces the countdown on both seats, without rewriting
  // the retained frame just before contact.
  for (const {seat,state} of heldFrames) {
    assert.equal(state.tick,691)
    assert.equal(state.ball.heldBy,'VGR-ave')
    assert.equal(present(state,new Map(),seat,{}).broadcast.lines[0],'4s · Keeper hold · VGR')
  }
  for (const {state,events} of views) {
    const after = events.filter(e=>e.tick>428)
    assert.deepEqual(after.filter(e=>e.type==='whistle').map(e=>e.tick),mode==='charge'?[692]:[])
    assert.equal(state.ball.heldBy,null)
    if (mode==='charge') {
      assert.deepEqual([state.phase,state.restart?.preparedTick,state.stats[0].fouls],['restart',723,1])
      assert.ok(state.restart && !('charge' in state.restart) && !('released' in state.restart))
      assert.equal(state.lastTouch?.tick,428)
      assert.ok(!after.some(e=>e.type==='kick' || e.type==='touch'))
    } else {
      assert.deepEqual([state.phase,state.stats[0].fouls],['live',0])
      assert.deepEqual(after.filter(e=>e.type==='kick').map(e=>[e.tick,e.kind,e.playerId]),[[721,'throw','VGR-ave']])
      if (mode==='idle') assert.equal(state.lastTouch?.kind,'throw')
      else {
        assert.deepEqual([state.lastTouch?.tick,state.lastTouch?.kind,state.lastTouch?.playerId],[721,'body','CBA-yul'])
        assert.ok(state.lastTouch && Math.abs(state.lastTouch.t-.21490444)<1e-6)
      }
    }
  }
  if (mode==='charge') deliverAfterHold(s,pair,1)
})

for (const [strength,contact,spot] of /** @type {const} */ ([
  [1,2584,xy(-48.86821063,-1.38199988)],
  [.7,2624,xy(-48.80013317,-1.43893883)]
])) test('keeper hand control after a home catch and away chase at strength '+strength,/** @param {object} t */ t=>{
  const s = /** @type {KeeperState} */ (create({matchId:'local-offline',seed:42,clubs:['CBA','VGR'],
    settings:{halfSeconds:360},room:undefined,lineups:undefined}))
  const home = ()=>command(s,0,{aim:xy(1),assist:.5,
    ...(s.restart?.team===0 ? {action:'pass',edge:'release',held:.1} : {})})
  while (s.tick<2473) step(s,[home(),null],[true,false])
  assert.deepEqual([s.ball.heldBy,s.lastTouch?.tick],['CBA-nal',2473])
  const prior = s.stats[1].fouls
  const pair = /** @type {KeeperPair} */ (paired(t,s))
  const {host,views,advance} = pair
  while (s.tick<contact) {
    assert.equal(s.phase,'live')
    assert.equal(s.selected[1],'VGR-ves')
    host.input(0,home())
    host.input(1,command(s,1,{aim:xy(),assist:.5,...chaseHolder(s,1,strength)}))
    advance(s.tick+1)
  }
  checkKeeperCharge(s,host,views,0,'VGR-ves',spot,prior)
  advance(contact+31)
  deliverAfterHold(s,pair,0)
  for (const {events,state} of views) {
    assert.equal(state.stats[1].fouls,prior+1)
    assert.deepEqual(events.filter(e=>e.type==='whistle' && e.tick>2473).map(e=>e.tick),[contact])
  }
})

for (const team of /** @type {const} */ ([0,1])) test('keeper hand control survives a third player pushing an opponent into keeper '+team,async()=>{
  const {s,teams} = (await matchFactory(42))()
  const [keeper,pusher] = teams[team], opponent = teams[1-team][9], sign = s.attack[team]
  place(keeper,-48*sign,0)
  place(opponent,-47.34*sign,0)
  place(pusher,-46.74*sign,0).facing=xy(-sign)
  pusher.vel=xy(-8.5*sign)
  s.tick=600
  s.selected[team]=keeper.id
  s.selected[1-team]=opponent.id
  s.nextSelected=[...s.selected]
  s.possession=team
  s.ball.heldBy=keeper.id
  s.ball.pos=xyz(-47.64*sign,1.1)
  s.lastTouch={kind:'catch',playerId:keeper.id,team,tick:600,t:0,pos:{...s.ball.pos},save:true,deliberate:false}
  step(s)
  assert.deepEqual([opponent.impact?.tick,opponent.impact?.kind],[601,'stumble'])
  step(s)
  assert.deepEqual([keeper.impact?.tick,keeper.impact?.kind],[602,'pressure'])
  assert.deepEqual([s.phase,s.ball.heldBy],['live',keeper.id])
  assert.equal(/** @type {MatchStats} */ (s.stats[1-team]).fouls,0)
})

for (const [gap,strength,contact,charged] of /** @type {const} */ ([
  [.80,.053,612,false], [.80,.15,612,true], [.80,.20,612,true], [.66,.525,603,true]
])) test('keeper approach after external pressure at gap '+gap+' and input '+strength,/** @param {object} t */ async t=>{
  const {s:state,teams} = (await matchFactory(42))()
  /** @typedef {{control:{id:string,start:number},cards:object[],shove?:{tick:number,ids:string[]}}} Memory */
  const s=/** @type {typeof state & {discipline:Memory}} */ (state)
  const [keeper,first,second] = teams[0], runner = teams[1][9]
  place(keeper,-48,0)
  place(runner,-48+gap,0)
  if (gap===.80) {
    // The impact animation expires before the runner reaches the keeper.
    place(first,runner.pos.x+.652,0).vel=xy(-4)
  } else {
    // Two angled impulses. The runner reaches commanded speed while braking.
    const c=Math.cos(Math.PI/6), z=Math.sin(Math.PI/6)
    place(first,runner.pos.x+.56*c,-.56*z).vel=xy(-3*c,3*z)
    place(second,runner.pos.x+.655*c,.655*z).vel=xy(-6*c,-6*z)
    second.facing=xy(-1)
  }
  first.facing=xy(-1)
  s.tick=600
  s.selected=[keeper.id,runner.id]
  s.nextSelected=[...s.selected]
  launch(s,xyz(-47.64,1.1))
  s.ball.heldBy=keeper.id
  s.possession=0
  s.lastTouch={kind:'catch',playerId:keeper.id,team:0,tick:580,t:.4,pos:{...s.ball.pos},save:true,deliberate:false}
  s.discipline={cards:[],control:{id:keeper.id,start:579.4}}
  /** @param {number} _seat @param {unknown} packet */
  function privateHistory(_seat,packet) {
    assert.doesNotMatch(JSON.stringify(packet),/"(?:shove|keeperTargets|keeperApproach)":/)
  }
  const {host,views,advance}=/** @type {KeeperPair} */ (paired(t,s,privateHistory))
  const start=gap===.80 ? 603 : 602
  while (s.tick<contact) {
    const move=xy(s.tick+1>=start ? -strength : 0)
    const inputs=[command(s,0),command(s,1,{move})]
    const restored=JSON.parse(JSON.stringify(s))
    step(restored,inputs)
    host.input(0,inputs[0])
    host.input(1,inputs[1])
    advance(s.tick+1)
    assert.deepEqual(JSON.parse(JSON.stringify(s)),JSON.parse(JSON.stringify(restored)))
    if (s.tick===start-1) {
      assert.deepEqual(s.discipline.shove,{tick:s.tick,ids:[runner.id]})
      for (const seat of [0,1]) host.restore(seat)
    }
    if (s.tick<contact) assert.equal(s.phase,'live')
  }
  assert.equal(keeper.impact?.tick,contact)
  for (const {state,events} of views) {
    assert.equal(state.tick,contact)
    assert.equal(state.stats[1].fouls,Number(charged))
    assert.deepEqual(events.filter(e=>e.type==='whistle').map(e=>e.tick),charged?[contact]:[])
    if (charged) assert.deepEqual([state.restart?.kind,state.restart?.team],['direct',0])
    else assert.deepEqual([state.phase,state.ball.heldBy],['live',keeper.id])
  }
})

for (const team of /** @type {const} */ ([0,1])) for (const action of ['shot','pass']) {
  for (const mode of ['unmatched','burst','tap','charged','cancel','cleared','pause','zero']) {
    test('host timing through both restores, seat '+team+' kickoff '+action+' — '+mode,
      /** @param {object} t */ t=>{
        const s=/** @type {State & {restart:Restart & {charge?:{held:number}}}} */ (
          create({clubs:['CBA','VGR'],matchId:'charge',seed:42,settings:{},room:undefined,lineups:undefined}))
        s.restart.team=team
        const {host,views,advance}=/** @type {KeeperPair} */ (paired(t,s,undefined))
        advance(181)
        assert.equal(s.restart.charge,undefined)
        const held=action==='shot' ? .85 : .1
        const ticks=Math.round(held*60)
        // 'zero' releases a genuine wind-up at zero. 'tap' starts from idle.
        const pressing=!['unmatched','tap'].includes(mode)
        let seq=0
        const send=(/** @type {object} */ fields)=>{
          const c=Object.freeze(command(s,team,{seq:seq++,action,held,...fields}))
          host.input(team,c)
        }
        if (pressing) send({edge:'press',held:0})
        if (pressing && mode!=='burst') {
          for (let age=3;age<ticks;age+=3) {
            advance(181+age)
            send({edge:'hold',held:age/60})
          }
          advance(181+ticks)
          if (mode!=='charged') {
            send({edge:'hold'})
            send({edge:'hold'})
            advance(182+ticks)
            assert.equal(s.restart.charge?.held,held)
          }
          if (mode==='pause') {
            host.pause(true)
            host.pause(false)
          }
          if (mode==='cleared') host.clear(team)
          if (mode==='cancel') {
            send({action:'cancel',edge:'press',held:0})
            advance(s.tick+1)
            assert.equal(s.restart.charge,undefined)
          }
        }
        const expected=structuredClone(s)
        const release=command(expected,team,{action,edge:'release',held:mode==='charged'?held:0})
        // A tap on the offline solver starts without any previous charge.
        delete expected.restart.charge
        if (mode==='burst') step(expected)
        step(expected,team?[null,release]:[release,null])
        send({edge:'release',held:mode==='tap'||mode==='zero'?0:held})
        for (const seat of [0,1]) host.restore(seat)
        advance(s.tick+(mode==='burst'?2:1))
        assert.equal(s.lastTouch?.kind,action)
        assert.deepEqual(s.ball.vel,expected.ball.vel)
        for (const seat of [0,1]) {
          host.restore(seat)
          assert.equal(views[seat].state.lastTouch?.kind,action)
          assert.deepEqual(views[seat].state.ball.vel,JSON.parse(JSON.stringify(expected.ball.vel)))
          assert.equal(views[seat].events.filter(/** @param {{type:string}} e */ e=>e.type==='kick').length,1)
        }
        assert.equal(views[team].ack,seq-1)
      })
  }
}

for (const team of /** @type {const} */ ([0,1])) for (const charged of [false,true]) {
  test('seat '+team+' live strike uses '+(charged?'observed time':'tap power without a press'),/** @param {object} t */ async t=>{
    const {s,teams}= (await matchFactory(42))()
    const sign=s.attack[team], shooter=teams[team][8]
    s.selected[team]=shooter.id
    place(shooter,35*sign,0).facing=xy(sign)
    launch(s,xyz(35.62*sign,.11))
    const {host,views,advance}=/** @type {KeeperPair} */ (paired(t,s,undefined))
    const fields={action:'power',aim:xy(sign)}
    if (charged) {
      // Stabilize possession before beginning a timed shot.
      advance(1)
      for (let age=0;age<42;age+=3) {
        assert.equal(s.selected[team],shooter.id)
        host.input(team,command(s,team,{...fields,edge:age?'hold':'press',held:age/60}))
        advance(s.tick+3)
      }
    }
    const expected=structuredClone(s)
    const release=command(expected,team,{...fields,edge:'release',held:charged ? .7 : 0})
    step(expected,team?[null,release]:[release,null])
    host.input(team,command(s,team,{...fields,edge:'release',held:.85}))
    advance(s.tick+1)
    assert.equal(s.lastTouch?.kind,'power')
    assert.equal(s.lastTouch?.playerId,shooter.id)
    assert.deepEqual(s.ball.vel,expected.ball.vel)
    for (const seat of [0,1]) {
      host.restore(seat)
      assert.deepEqual(views[seat].state.ball.vel,JSON.parse(JSON.stringify(expected.ball.vel)))
    }
  })
}

for (const team of /** @type {const} */ ([0,1])) {
  for (const [age,claim] of /** @type {const} */ ([[6,.1],[9,.15],[10,10/60],[12,.2],[9,.2],[0,.2]])) {
    test('seat '+team+' incoming pass, '+age+' observed ticks and '+claim+' claimed seconds',
      /** @param {object} t */ async t=>{
        const {s,teams}=(await matchFactory(42))()
        const sign=s.attack[team]
        const receiver=teams[team][8]
        s.selected[team]=receiver.id
        place(receiver,0,0).facing=xy(sign)
        launch(s,xyz(2.35*sign,.11),xyz(-5*sign))
        const {host,views,advance}=/** @type {KeeperPair} */ (paired(t,s,undefined))
        // Same incoming ball on every run. Vary when the press reaches the
        // host, including a delayed press and a release without a press.
        advance(12-age)
        for (let elapsed=0;elapsed<age;elapsed++) {
          host.input(team,command(s,team,{action:'pass',edge:elapsed?'hold':'press',
            held:Math.max(0,claim-(age-elapsed)/60)}))
          advance(s.tick+1)
        }
        host.input(team,command(s,team,{action:'pass',edge:'release',held:claim}))
        advance(13)
        const pending=/** @type {{pendingStrike?:{command:{held:number}}}} */ (receiver).pendingStrike
        if (age<=9) assert.equal(pending?.command.held,age/60)
        else assert.equal(pending,undefined)
        advance(21)
        for (const state of [s,...views.map(v=>v.state)]) {
          if (age<=9) assert.deepEqual([state.lastTouch?.kind,state.lastTouch?.tick,state.lastTouch?.playerId],
            ['pass',20,receiver.id])
          else assert.equal(state.lastTouch,null)
        }
      })
  }

  for (const mode of ['snapshot','cleared','cleared zero']) {
    test('seat '+team+' direct kick after a same-tick '+mode+' restore',/** @param {object} t */ async t=>{
      const {s}=(await matchFactory(42))()
      s.phase='restart'
      s.restart={kind:'direct',team,pos:xy(30*s.attack[team])}
      const {host,views,advance,seats}=/** @type {KeeperPair} */ (paired(t,s,undefined))
      advance(1)
      for (let age=0;age<=4;age++) {
        host.input(team,command(s,team,{seq:age,action:'pass',edge:age?'hold':'press',held:age/60}))
        advance(age+2)
      }
      const restart=/** @type {Restart & {charge?:{held:number}}} */ (s.restart)
      assert.ok(Math.abs((restart.charge?.held??0)-4/60)<1e-12)
      if (mode!=='snapshot') {
        const socket=seats[team].socket
        seats[team].socket=0
        host.clear(team)
        seats[team].socket=socket
      }
      for (const seat of [0,1]) host.restore(seat)
      const release=command(s,team,{seq:5,action:'pass',edge:'release',held:mode==='cleared zero'?0:5/60})
      host.input(team,release)
      advance(7)
      const speed=Math.hypot(s.ball.vel.x,s.ball.vel.z)
      // Five ticks retained across a passive snapshot, zero after handoff.
      assert.ok(Math.abs(speed-(mode==='snapshot'?8.448:6.984))<.001,String(speed))
      for (const seat of [0,1]) {
        host.restore(seat)
        assert.deepEqual(views[seat].state.ball.vel,JSON.parse(JSON.stringify(s.ball.vel)))
      }
    })
  }
}

for (const team of /** @type {const} */ ([0,1])) {
  for (const source of ['teammate','first time','loose','opponent','switch','lost again','queued','queued interception']) {
    test('seat '+team+' winds up during an incoming ball — '+source,/** @param {object} t */ async t=>{
      const {s,teams}=(await matchFactory(42))()
      const sign=s.attack[team], receiver=teams[team][8]
      s.selected[team]=receiver.id
      place(receiver,0,0).facing=xy(sign)
      launch(s,xyz(2.35*sign,.11),xyz(-5*sign))
      const opposing=source==='opponent'||source==='queued interception'
      const passer=opposing?teams[1-team][7]:teams[team][7]
      if (source!=='loose') s.lastTouch={kind:'pass',playerId:passer.id,team:passer.team,
        tick:0,t:.2,pos:{...s.ball.pos},deliberate:true,save:false}
      const {host,views,advance}=/** @type {KeeperPair} */ (paired(t,s,undefined))
      const meter=createOnlineMeter()
      const queued=source.startsWith('queued')
      const release=queued?25:source==='first time'?21:45
      while (s.tick<release-1) {
        const c=command(s,team,{action:'shot',edge:s.tick?'hold':'press',held:s.tick/60})
        host.input(team,c)
        const frame=views[team].state
        meter.confirm(frame,team,views[team].ack)
        const display=meter.sample(frame,team,c,s.tick*1000/60)
        if (s.tick===24) {
          const retained=!opposing && source!=='loose'
          assert.ok(Math.abs(display-(retained?chargePower(frame,team,c):0))<1e-10)
        }
        if (queued && s.tick===23) {
          // The hold is consumed on the receiving touch. The release was
          // admitted at the same instant, so it cannot earn a 24th tick.
          host.input(team,command(s,team,{seq:25,action:'shot',edge:'release',held:.7}))
        }
        advance(s.tick+1)
        assert.equal(s.selected[team],receiver.id)
        if (s.tick===24) {
          assert.deepEqual([s.lastTouch?.kind,s.lastTouch?.playerId,s.possession],['dribble',receiver.id,team])
          for (const seat of [0,1]) host.restore(seat)
        }
      }
      if (source==='first time') assert.equal(s.possession,null)
      if (source==='lost again') {
        // Lose control without an opposing touch or selection change.
        s.possession=null
      }
      if (source==='switch') {
        // C13 reselects in this very step, after the host validates the release.
        place(receiver,10*sign,10)
        place(teams[team][7],s.ball.pos.x-.62*sign,s.ball.pos.z).facing=xy(sign)
      }
      let held=20/60
      if (source==='teammate') held=.7
      // The simulated receipt clock reads milliseconds. Converting that
      // reading to seconds rounds one ULP below the tick duration here.
      if (source==='queued') held=(23*1000/60)/1000
      if (source==='switch'||source==='lost again'||source==='queued interception') held=0
      const expected=structuredClone(s)
      const reference=command(s,team,{action:'shot',edge:'release',held})
      step(expected,team?[null,reference]:[reference,null])
      if (!queued) host.input(team,{...reference,held:(release-1)/60})
      advance(release)
      assert.equal(s.lastTouch?.kind,'shot')
      assert.equal(s.lastTouch?.playerId,source==='switch'?teams[team][7].id:receiver.id)
      assert.deepEqual(s.ball.vel,expected.ball.vel)
      for (const seat of [0,1]) {
        host.restore(seat)
        assert.deepEqual(views[seat].state.ball.vel,JSON.parse(JSON.stringify(expected.ball.vel)))
      }
    })
  }
}

for (const team of /** @type {const} */ ([0,1])) {
  test('seat '+team+' first real sequence-zero neutral differs from a host gap',/** @param {object} t */ async t=>{
    const {s}=(await matchFactory(42))()
    s.phase='restart'
    s.restart={kind:'direct',team,pos:xy(30*s.attack[team])}
    step(s)
    const hold=command(s,team,{action:'pass',edge:'hold',held:.4})
    step(s,team?[null,hold]:[hold,null])
    // A fresh input stream starts with an existing prepared restart.
    const {host,views,advance}=/** @type {KeeperPair} */ (paired(t,s,undefined))
    const pending=/** @type {Restart & {charge?:{held:number}}} */ (s.restart)
    advance(3)
    assert.equal(pending.charge?.held,.4)
    host.input(team,command(s,team,{seq:0}))
    advance(4)
    assert.equal(pending.charge,undefined)
    for (const seat of [0,1]) {
      host.restore(seat)
      assert.equal(views[seat].ack,seat===team?0:-1)
      assert.deepEqual(views[seat].state.restart,s.restart)
    }
  })
}

for (const team of /** @type {const} */ ([0,1])) {
  for (const mode of ['initial','assignment','goal hold','fresh','sustained']) {
    test('seat '+team+' online J meter follows kickoff charge — '+mode,/** @param {test.TestContext} t */ async t=>{
      const {s}=(await matchFactory(42))()
      const initial=mode==='initial'||mode==='assignment'
      if (initial) {
        s.phase='countdown'
        s.restart={kind:'kickoff',team,pos:xy()}
      } else {
        const sign=-s.attack[team]
        launch(s,xyz(52.58*sign,.5),xyz(5*sign))
        step(s)
        assert.equal(s.phase,'goal')
        assert.equal(s.restart?.team,team)
      }
      // Separate a change at first placement from the phase change alone.
      const assignment=mode==='assignment'
      const taker=assignment?s.players.find(p=>p.team===team && p.position==='FW' &&
        p.id!==s.selected[team]):s.players.find(p=>p.id===s.selected[team])
      if (!taker) throw new Error('Missing kickoff taker')
      place(taker,0,1)
      const {host,views,advance}=/** @type {KeeperPair} */ (paired(t,s,undefined))
      const target=new EventTarget()
      const input=createInput({target:/** @type {Window} */ (target)})
      t.after(()=>input.dispose())
      const meter=createOnlineMeter()
      const kickoff=initial?180:181
      const start=mode==='fresh'?kickoff:kickoff-90
      const release=kickoff+(mode==='sustained'?60:6)
      advance(start)
      input.confirmContext(true)
      input.sample({matchId:s.matchId,tick:start,attacking:true,dt:1/60,forward:xy(0,-1)})
      for (let tick=start;tick<=release;tick++) {
        const frame=views[team].state
        assert.equal(frame.restart?.team,team)
        input.confirmContext(true)
        meter.confirm(frame,team,views[team].ack)
        if (tick===start || tick===release) {
          target.dispatchEvent(Object.assign(new Event(tick===start?'keydown':'keyup'),{code:'KeyJ'}))
        }
        const c=input.sample({matchId:s.matchId,tick:frame.tick+1,attacking:true,dt:1/60,forward:xy(0,-1)})
        assert.equal(c.action,'pass')
        if (tick===kickoff && tick!==start) assert.ok(c.held>1.49)
        host.input(team,c)
        const display=meter.sample(frame,team,c,tick*1000/60)
        const hud=present(frame,new Map(),team,{power:display})
        assert.equal(hud.local?.power,display)
        advance(tick+1)
        if (tick<kickoff || tick===release) {
          assert.equal(display,0)
          continue
        }
        const restart=/** @type {Restart & {charge:{power:number}}} */ (s.restart)
        assert.equal(restart.takerId,taker.id)
        // The HUD shows the last accepted 20 Hz frame between snapshots.
        const award=/** @type {import('../restarts/index.mjs').PendingRestart} */ (frame.restart)
        assert.equal(display,award.charge?.power??0)
        if (!assignment && (tick===kickoff+3 || tick===release-1)) host.restore(team)
        if (views[team].state.tick===s.tick) {
          const confirmed=meter.confirm(views[team].state,team,views[team].ack)
          assert.equal(confirmed,restart.charge.power)
          // A different actor loses the first pending sample at assignment.
          const earned=tick-kickoff-Number(assignment)
          if (tick===release-1) assert.ok(Math.abs(confirmed-Math.min(1,earned/51))<1e-10)
        }
      }
      assert.equal(s.phase,'live')
      assert.equal(s.lastTouch?.playerId,taker.id)
      if (mode!=='sustained') {
        const speed=Math.hypot(s.ball.vel.x,s.ball.vel.z)
        assert.ok(Math.abs(speed-(assignment?8.448:8.740))<.001,String(speed))
      }
    })
  }

  for (const reset of ['pause','disconnect','snapshot','other seat']) {
    test('seat '+team+' buffered receiving pass across '+reset,/** @param {test.TestContext} t */ async t=>{
      const {s,teams}=(await matchFactory(42))()
      const sign=s.attack[team],receiver=teams[team][8]
      s.selected[team]=receiver.id
      place(receiver,0,0).facing=xy(sign)
      launch(s,xyz(2.35*sign,.11),xyz(-5*sign))
      const {host,views,advance,seats}=/** @type {KeeperPair} */ (paired(t,s,undefined))
      advance(6)
      host.input(team,command(s,team,{action:'pass',edge:'press'}))
      advance(12)
      host.input(team,command(s,team,{action:'pass',edge:'release',held:.1}))
      advance(13)
      assert.ok(Object.hasOwn(receiver,'pendingStrike'))
      if (reset==='pause') {
        host.pause(true)
        t.mock.timers.tick(3000)
        host.pause(false)
      } else if (reset!=='snapshot') {
        const side=reset==='disconnect'?team:1-team
        const socket=seats[side].socket
        seats[side].socket=0
        host.clear(side)
        seats[side].socket=socket
      }
      for (const seat of [0,1]) host.restore(seat)
      assert.equal(s.tick,13)
      assert.equal(views[team].ack,13)
      const retained=reset==='snapshot'||reset==='other seat'
      assert.equal(Object.hasOwn(receiver,'pendingStrike'),retained)
      advance(21)
      for (const state of [s,...views.map(v=>v.state)]) {
        if (retained) assert.deepEqual([state.lastTouch?.kind,state.lastTouch?.tick,state.lastTouch?.playerId],
          ['pass',20,receiver.id])
        else assert.equal(state.lastTouch,null)
      }
    })
  }
}


async function challengeLane(/** @type {Team} */ team) {
  const {s,teams}=(await matchFactory(42))()
  const other=1-team
  const runner=teams[team].find(p=>p.position==='FW')
  const marker=teams[other].find(p=>p.position==='DF')
  if (!runner || !marker) throw Error('Missing duel participants')
  s.selected[team]=runner.id
  s.selected[other]=marker.id
  s.nextSelected=[...s.selected]
  s.possession=team
  return {s,runner,marker,other,sign:s.attack[team]}
}

for (const team of /** @type {const} */ ([0,1])) {
  for (const [action,gap,offset,charge,result] of /** @type {const} */ ([
    ['tackle',.95,.5,30,'diverted'],['tackle',1.05,.5,30,'out of reach'],['tackle',.95,.5,0,'won'],
    ['tackle',.95,.12,30,'player only'],['tackle',.95,.12,0,'ball then player'],
    ['tackle',.95,.102,0,'player then ball'],['slide',1.29,.102,0,'player then ball']
  ])) {
    test('seat '+team+' counts one '+action+' attempt after a pass — '+result,
      /** @param {object} t */ async t=>{
        const {s,runner,marker,other,sign}=await challengeLane(team)
        const boot=result==='won' || result==='ball then player' || result==='player then ball'
        const foul=result==='player only' || result==='player then ball'
        place(runner,-offset*sign,0)
        place(marker,gap*sign,0)
        const {host,views,advance}=/** @type {KeeperPair} */ (paired(t,s,undefined))
        // At .95 m the boot can reach a tap, but the charged pass escapes
        // after planning. At 1.05 m the planner already expects a miss.
        const pass={action:'pass',aim:xy(0,1)}
        for (let age=0;age<charge;age++) {
          host.input(team,command(s,team,{...pass,edge:age?'hold':'press',held:age/60}))
          advance(age+1)
        }
        host.input(team,command(s,team,{...pass,edge:'release',held:charge/60}))
        host.input(other,command(s,other,{action,edge:'press'}))
        advance(charge+1)
        const kick=s.events.find(e=>e.type==='kick')
        assert.equal(kick?.t,.15)
        assert.equal(marker.recovery,action==='slide' ? .95 : boot || foul ? .32 : .48)
        // Physics retains a late touch at its actual fraction. Only the
        // earlier attempt can count when player contact stops play first.
        assert.equal(s.lastTouch?.playerId,boot?marker.id:runner.id)
        assert.equal(s.lastTouch?.kind,boot?action:'pass')
        const attempts=s.events.filter(e=>e.type==='tackle')
        assert.equal(attempts.length,1)
        const [attempt]=attempts
        assert.equal(attempt.playerId,marker.id)
        assert.equal(attempt.kind,action)
        if (foul) {
          assert.equal(s.phase,'stoppage')
          assert.equal(s.restart?.kind,'direct')
          assert.equal(s.restart?.team,team)
          assert.deepEqual(s.events.map(e=>e.type),['kick','tackle','whistle'])
        } else assert.equal(s.phase,'live')
        assert.equal(attempt.outcome,boot ? undefined : foul ? 'playerFirst' : 'miss')
        assert.ok(Number(attempt.t)>Number(kick?.t))
        if (boot) assert.equal(attempt.t,s.lastTouch?.t)
        else if (foul) assert.ok(Math.abs(Number(attempt.t)-(team ? .558297 : .583291))<1e-6)
        else assert.equal(attempt.t,1)
        if (result==='player then ball') {
          // Original body and ball fractions from the same unaltered sweeps.
          const [whistle,touch]=action==='slide'
            ? [[.537328,.567763],[.512056,.536890]][team]
            : [[.429006,.444900],[.404011,.414766]][team]
          assert.ok(Number(attempt.t)>whistle)
          assert.ok(Math.abs(Number(attempt.t)-touch)<1e-6)
        }
        for (const seat of [0,1]) host.restore(seat)
        for (const {state} of views) {
          assert.equal(state.stats[other].tackles,1)
          assert.deepEqual(state.lastTouch,s.lastTouch)
        }
        advance(charge+6)
        for (const {state,events} of views) {
          assert.equal(state.stats[other].tackles,1)
          assert.equal(state.stats[other].fouls,Number(foul))
          assert.equal(state.stats[team].passes,1)
          assert.deepEqual(state.restart,s.restart)
          assert.deepEqual(events.filter(e=>e.type==='tackle'),attempts)
          assert.deepEqual(state.events.filter(e=>e.type==='tackle'),attempts)
        }
      })
  }

  test('seat '+team+' goal precedes both player and ball contact in the challenge',
    /** @param {object} t */ async t=>{
      const {s,runner,marker,other,sign}=await challengeLane(team)
      const x=52.58*sign
      // Rotate the player-first tap onto the line. The whole ball crosses
      // before either contact, so neither the attempt nor a foul counts.
      place(runner,x,-.102).facing=xy(0,1)
      place(marker,x,.95).facing=xy(0,-1)
      launch(s,xyz(x,.11))
      const {host,views,advance}=/** @type {KeeperPair} */ (paired(t,s,undefined))
      host.input(team,command(s,team,{action:'pass',edge:'release',aim:xy(sign)}))
      host.input(other,command(s,other,{action:'tackle',edge:'press',aim:xy(0,-1)}))
      advance(1)
      assert.equal(s.phase,'goal')
      assert.equal(s.score[team],1)
      assert.equal(s.lastTouch?.kind,'tackle')
      const attempts=s.events.filter(e=>e.type==='tackle')
      assert.equal(attempts.length,1)
      for (const seat of [0,1]) {
        host.restore(seat)
        const {state,replay}=views[seat]
        assert.equal(state.stats[other].tackles,0)
        assert.equal(state.stats[other].fouls,0)
        assert.equal(replay.sample(0)?.tick,0)
        const clip=replay.sample(50)
        assert.deepEqual(clip?.score,s.score)
        assert.deepEqual(clip?.stats,state.stats)
        assert.deepEqual(clip?.events.filter(e=>e.type==='tackle'),attempts)
      }
    })

  for (const mode of ['dismissed','promoted','outfield']) {
    test('seat '+team+' restart run with receiver '+mode,/** @param {object} t */ t=>{
      const s=/** @type {import('../restarts/index.mjs').State} */ (create({
        matchId:'runner',clubs:['CBA','VGR'],seed:42,settings:{},room:null,lineups:null
      }))
      const [keeper,runner,taker]=s.players.filter(p=>p.team===team)
      const x=-50*s.attack[team]
      keeper.red=mode==='dismissed'
      place(runner,x,0)
      place(taker,x+s.attack[team],6)
      s.phase='restart'
      s.restart={kind:'direct',team,pos:xy(x,7)}
      const {host,views,advance}=/** @type {KeeperPair} */ (paired(t,s,undefined))
      host.input(team,command(s,team,{action:'run',edge:'press',aim:xy(0,-1)}))
      advance(1)
      assert.equal(s.restart.takerId,taker.id)
      const target=s.restart.run?.playerId
      assert.ok(target && target!==taker.id && target!==keeper.id)
      assert.equal(s.nextSelected[team],target)
      assert.equal(target===runner.id,mode!=='dismissed')
      // The order was valid when issued, but the role can change before movement.
      if (mode==='promoted') keeper.red=true
      advance(2)
      if (mode==='promoted') assert.equal(s.restart.run,undefined)
      for (const seat of [0,1]) host.restore(seat)
      for (const {state} of views) assert.deepEqual(state.restart,s.restart)
      advance(90)
      for (const state of [s,...views.map(v=>v.state)]) {
        assert.equal(state.selected[team],taker.id)
        assert.equal(effectiveKeeper(state,team)?.id,mode==='outfield'?keeper.id:runner.id)
        const player=state.players.find(p=>p.id===runner.id)
        if (!player) throw Error('Missing receiver')
        if (mode==='outfield') assert.ok(player.pos.z < -7)
        else assert.deepEqual(player.pos,xy(x,0))
      }
    })
  }
}
