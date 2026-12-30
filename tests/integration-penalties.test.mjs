import test from 'node:test'
import assert from 'node:assert/strict'
import {create,step} from '../integration/simulation.mjs'
import {stepMatch} from '../match/index.mjs'
import {createMatch as createHostMatch} from '../host/match.mjs'
import {createLoop} from '../runtime/index.mjs'
import {present} from '../hud/presentation.mjs'
import {createSync,encodeSnapshot} from '../sync/index.mjs'
import {createReplay} from '../replay/index.mjs'
import {clubs} from '../roster/index.mjs'
import {matchFactory} from '../sim-qa/match.mjs'
import {command,place,launch,xy,xyz,radius} from '../sim-qa/support.mjs'

async function slidePenalty({period=1,remaining,held=.5,z=.8}={}) {
  const {s,runner,marker,tick} = (await matchFactory(20260060))({knockout:period>2})
  place(runner,38.6,5)
  place(marker,40,5).vel = xy(-8)
  s.period = period
  if (remaining!=null) s.clock = (period<=2?2700:900)-(remaining+1)/8
  if (period%2===0) {
    s.attack = [-1,1]
    for (const p of s.players) for (const v of [p.pos,p.home,p.facing,p.vel]) v.x *= -1
  }
  launch(s,xyz(38.86*s.attack[0],radius,5))
  tick(undefined,{action:'slide',edge:'press'})
  assert.equal(marker.red,true)
  assert.equal(s.phase,'stoppage')
  assert.equal(s.restart.kind,'penalty')
  while (s.phase==='stoppage' && s.tick<90) tick()
  assert.equal(s.phase,'restart')
  tick({action:'shot',edge:'release',held,aim:xy(.6*s.attack[0],z)})
  assert.equal(s.phase,'live')
  assert.equal(s.lastRestart.kind,'penalty')
  assert.equal(s.lastTouch.playerId,s.lastRestart.takerId)
  assert.equal(s.lastTouch.kind,'shot')
  assert.equal(s.ball.applied.length,1)
  assert.equal(s.events.filter(e=>e.type==='kick').length,1)
  assert.ok(s.ball.vel.x*s.attack[0]>0)
  return {s,tick}
}

test('a dangerous slide in the area leads to a playable penalty and a single strike',async()=>{
  const {s,tick} = await slidePenalty()
  while (s.phase==='live' && s.tick<120) tick()
  assert.equal(s.phase,'goal')
  assert.deepEqual(s.score,[1,0])
  assert.equal(s.events.filter(e=>e.type==='goal').length,1)
})

test('the simulation probe reports a penalty recalled at the whistle, including the original caution',async()=>{
  const {s,runner,marker,teams,tick,context,stepBall,adjudicate,details} = (await matchFactory(42))()
  s.clock=2700-20/8
  place(runner,35,0)
  launch(s,xyz(35.62,radius))
  tick({action:'power',edge:'release',held:.7,aim:xy(1)})
  while (s.tick<18) tick()
  place(marker,38,5).facing=xy(1)
  place(teams[0][7],38.65,5).facing=xy(1)
  s.selected[1]=marker.id
  tick(undefined,{action:'slide',edge:'press',aim:xy(1)})
  assert.equal(s.advantage.decision.restart.kind,'penalty')
  const ctx=context()
  stepBall(s,ctx)
  const decision=adjudicate(ctx)
  assert.equal(decision.reason,'advantage recalled')
  assert.equal(decision.offenceTick,19)
  assert.deepEqual(decision.restart,s.restart)
  assert.deepEqual(decision.cards.map(c=>[c.playerId,c.color]),[[marker.id,'yellow']])
  assert.deepEqual(details().decision,decision)
  assert.equal(s.penaltyExtended,true)
  assert.equal(s.stats[1].fouls,1)
  assert.equal(s.stats[1].yellowCards,1)
})

for (const period of [1,2,3,4]) {
  test('period '+period+' waits for a goal or catch when time expires during a penalty',async()=>{
    for (const [held,z,outcome] of [[.5,.8,'goal'],[.1,.45,'catch']]) {
      const {s,tick} = await slidePenalty({period,remaining:6,held,z})
      while (s.tick<37) tick()
      assert.equal(s.clock-s.added,period<=2?2700:900)
      assert.equal(s.phase,'live')
      assert.equal(s.penaltyExtended,true)
      assert.equal(s.lastTouch.kind,'shot')
      while (s.phase==='live' && s.tick<90) tick()
      assert.equal(s.penaltyExtended,false)
      if (outcome==='goal') {
        assert.equal(s.phase,'goal')
        assert.equal(s.tick,60)
        while (s.phase==='goal' && s.tick<250) tick()
      } else {
        assert.equal(s.tick,69)
        assert.equal(s.lastTouch.kind,'catch')
        assert.equal(s.lastTouch.playerId,'VGR-ave')
      }
      const goals = Number(outcome==='goal')
      const shootout = period===4 && !goals
      assert.equal(s.phase,shootout?'shootout':period%2?'halftime':'fulltime')
      if (shootout) {
        assert.equal(s.shootout.attempt,1)
        assert.deepEqual(s.shootout.score,[0,0])
      } else assert.equal(s.restart,null)
      assert.equal(s.lifecycle.pendingPenalty,null)
      assert.deepEqual(s.score,[goals,0])
      assert.equal(s.stats[0].shots,1)
      assert.equal(s.stats[0].shotsOnTarget,1)
      assert.equal(s.stats[0].goals,goals)
      assert.equal(s.stats[1].saves,1-goals)
      assert.deepEqual(s.events.filter(e=>['kick','goal','save','half','fulltime'].includes(e.type) ||
        e.reason==='shootout').map(e=>e.type),
        ['kick',goals?'goal':'save',shootout?'restart':period%2?'half':'fulltime'])
    }
  })
}

test('expiry at the award, release or crossing counts one goal and suppresses only the final kickoff',async()=>{
  // The foul is at tick 1. After 30 stopped ticks the release is the first
  // live tick and the goal crosses on the 29th.
  for (const remaining of [0,1,29,30]) {
    const {s,tick} = await slidePenalty({remaining})
    assert.equal(s.tick,32)
    assert.equal(s.penaltyExtended,remaining<=1)
    while (s.tick<60) tick()
    assert.equal(s.phase,'goal')
    assert.deepEqual(s.score,[1,0])
    assert.equal(s.lifecycle.pendingPenalty,null)
    assert.equal(s.restart?.kind,remaining===30?'kickoff':undefined)
    while (s.tick<240) tick()
    assert.equal(s.phase,remaining===30?'kickoff':'halftime')
    assert.equal(s.events.filter(e=>e.type==='goal').length,1)
  }
})

test('a moving parry before expiry keeps the penalty active until the first outfield play',async()=>{
  const {s,tick} = await slidePenalty({remaining:30,z:0})
  while (s.tick<57) tick()
  assert.equal(s.lastTouch.kind,'parry')
  assert.equal(s.penaltyExtended,false)
  while (s.phase==='live' && s.tick<240) tick()
  assert.equal(s.phase,'halftime')
  assert.equal(s.tick,206)
  assert.equal(s.lastTouch.tick,s.tick)
  assert.equal(s.lastTouch.kind,'dribble')
  assert.equal(s.stats[1].saves,1)
  assert.deepEqual(s.score,[0,0])
})

test('a completed catch cannot extend a later whistle from the old penalty origin',async()=>{
  const {s,tick} = await slidePenalty({remaining:50,held:.1,z:.45})
  while (s.tick<69) tick()
  assert.equal(s.lastTouch.kind,'catch')
  assert.equal(s.phase,'live')
  assert.equal(s.lifecycle.pendingPenalty,null)
  while (s.tick<81) tick()
  assert.equal(s.phase,'halftime')
  assert.equal(s.penaltyExtended,false)
})

test('in-flight penalty survives authority cloning without leaking its tracker to either seat',async()=>{
  const {s} = await slidePenalty({remaining:6})
  const restored = structuredClone(s)
  assert.deepEqual(restored.lifecycle.pendingPenalty,{tick:s.lastRestart.tick})
  let loop
  const packets = [[],[]]
  const host = createHostMatch({
    config:{},simulation:{create:()=>s,step},codec:{encodeSnapshot},
    seats:[{socket:1},{socket:2}],createLoop(options){return loop=createLoop(options)},
    send(socket,packet){packets[socket-1].push(packet)},changed(){},failed:assert.fail
  })
  for (const seat of [0,1]) host.restore(seat)
  while (s.tick<60) {
    loop.advance(1/60)
    step(restored)
    // Request a full restore during the extension as well as regular deltas.
    if (s.tick===38) for (const seat of [0,1]) host.restore(seat)
    assert.deepEqual(s,restored)
  }
  host.stop()
  assert.equal(s.lifecycle.pendingPenalty,null)
  assert.deepEqual(s.score,[1,0])
  for (const [seat,stream] of packets.entries()) {
    const client = createSync({seat,send:assert.fail})
    assert.ok(stream.some(m=>m.type==='delta'))
    assert.ok(stream.some(m=>m.type==='snapshot' && m.state.tick===38 && m.state.penaltyExtended))
    assert.equal(stream.filter(m=>m.type==='event' && m.event.type==='goal').length,1)
    for (const packet of stream) {
      // Host event envelopes bypass the snapshot codec.
      assert.doesNotMatch(JSON.stringify(packet),/"(?:pendingPenalty|penaltyComplete)"\s*:/)
      if (packet.type==='event') client.receive(packet)
      else assert.ok(client.receive(packet))
    }
    const view = client.sample()
    assert.equal(view.tick,s.tick)
    assert.deepEqual(view.score,s.score)
    assert.equal(view.events.filter(e=>e.type==='goal').length,1)
    client.dispose()
  }
})

for (const mode of ['manual','AI']) {
  test(mode+' shootout uses both sides, a shared goal and an actual winner',t=>{
    const s = create({clubs:['CBA','VGR'],matchId:'shot',seed:42,settings:{halfSeconds:1,knockout:true}})
    const roster = new Map(clubs.flatMap(c=>c.players.map(p=>[p.id,p])))
    const strikes = []
    let scores = 0
    // This guard only bounds the test. The simulation always plays until
    // full time and has no special tie breaker or synthetic outcome.
    while (s.phase!=='fulltime' && s.tick<18000) {
      const turn = s.phase==='shootout' && s.restart
      const team = s.shootout?.team
      const inputs = [null,null]
      const manual = mode==='manual' && s.phase==='shootout'
      if (turn && manual) inputs[team] = command(s,team,{
        action:'shot',edge:'release',held:.5,aim:team?xy(1):xy(.6,.8)
      })
      step(s,inputs,[manual,manual])
      if (s.shootout?.kicks.at(-1)?.tick===s.tick) {
        scores++
        for (const seat of [0,1]) {
          const {broadcast} = present(s,roster,seat,{})
          assert.deepEqual(broadcast.score,[0,0])
          assert.equal(broadcast.period,'Shootout')
          assert.equal(broadcast.penalties,'Penalties '+s.shootout.score.join(' – '))
          const result = s.shootout.kicks.at(-1)
          const line = broadcast.summary?.events[0] ?? broadcast.lines[0]
          assert.ok(line.startsWith('Shootout '+result.decision+' · '+s.clubs[result.team]),line)
        }
      }
      if (s.shootout && s.lastTouch?.tick===s.tick && s.lastTouch.kind==='shot') {
        assert.equal(s.lastTouch.team,team)
        assert.equal(s.lastTouch.playerId,s.shootout.takerId)
        assert.equal(s.lastTouch.pos.x,41.5)
        assert.ok(s.ball.vel.x>0)
        assert.equal(s.events.filter(e=>e.tick===s.tick && e.type==='kick').length,1)
        strikes.push(s.lastTouch.playerId)
      }
    }
    const so = s.shootout
    assert.ok(so)
    assert.equal(scores,so.kicks.length)
    t.diagnostic('tick '+s.tick+', '+so.kicks.length+' attempts, '+so.score.join('–'))
    assert.equal(s.phase,'fulltime','did not finish before test timeout')
    assert.equal(s.endReason,'shootout')
    assert.deepEqual(s.score,[0,0])
    assert.notEqual(so.score[0],so.score[1])
    assert.equal(s.winner,Number(so.score[1]>so.score[0]))
    assert.ok(so.taken.every(n=>n>0))
    assert.deepEqual(so.kicks.map(k=>k.playerId),strikes)
    const goals = [0,0]
    for (const [i,kick] of so.kicks.entries()) {
      assert.equal(kick.team,i%2)
      assert.equal(kick.attempt,i+1)
      if (kick.decision==='goal') goals[kick.team]++
    }
    assert.deepEqual(so.score,goals)
  })
}

for (const team of [0,1]) {
  test('penalty keeper follows a human commitment through the dive for attacking seat '+team,()=>{
    // At .45 the keeper can parry if they choose the right side. At .8
    // verify the original wide shot against the opposite commitment too.
    for (const side of [-1,1]) for (const [dive,width] of [[null,.45],[side,.45],[-side,.45],[-side,.8]]) {
      const s = create({clubs:['CBA','VGR'],matchId:'penalty',seed:42})
      const dir = s.attack[team]
      s.phase = 'restart'
      s.restart = {kind:'penalty',team,pos:xy(41.5*dir)}
      const keeper = s.players.find(p=>p.team!==team && p.position==='GK')
      while (s.tick<16) {
        const input = [null,null]
        if (dive && s.tick===10) input[1-team] = command(s,1-team,{
          action:'rush',edge:'press',aim:xy(0,dive)
        })
        if (s.tick===15) input[team] = command(s,team,{
          action:'shot',edge:'release',held:.5,aim:xy(.6*dir,width*side)
        })
        step(s,input)
      }
      assert.equal(s.phase,'live')
      assert.equal(Math.sign(s.ball.vel.z),side)
      if (dive) assert.equal(s.lastRestart.dive,dive)
      const directions = new Set()
      while (s.tick<60 && s.phase==='live' && s.lastTouch.playerId!==keeper.id) {
        step(s)
        if (keeper.keeper?.mode==='dive') directions.add(keeper.keeper.side)
      }
      assert.deepEqual([...directions],[dive ?? side])
      if (dive===-side) assert.equal(s.phase,'goal')
      else {
        assert.equal(s.lastTouch.playerId,keeper.id)
        assert.equal(s.lastTouch.save,true)
        assert.equal(Math.sign(s.lastTouch.pos.z),side)
      }
    }
  })
}

test('both seats and a replay seek preserve the penalty choice on deltas and full frames',()=>{
  const s = create({clubs:['CBA','VGR'],matchId:'penalty-sync',seed:42})
  s.phase = 'restart'
  s.restart = {kind:'penalty',team:0,pos:xy(41.5)}
  const sync = [0,1].map(seat=>createSync({seat,send:assert.fail,now:()=>s.tick*1000/60}))
  const replay = createReplay({seat:0,send:assert.fail})
  const keeper = state=>state.players.find(p=>p.team===1 && p.position==='GK').keeper
  let confirmed
  while (s.phase!=='goal' && s.tick<60) {
    const home = s.tick===15 ? command(s,0,{action:'shot',edge:'release',held:.5,aim:xy(.6,-.45)}) : null
    const away = s.tick===10 ? command(s,1,{action:'rush',edge:'press',aim:xy(0,1)}) : null
    step(s,[home,away])
    if (s.tick%3 && s.phase===confirmed?.phase) continue
    const now = s.tick*1000/60
    const msg = encodeSnapshot(s,confirmed,-1,now)
    confirmed = msg.type==='snapshot' ? msg.state : {...confirmed,...msg.patch,tick:msg.tick}
    replay.record(confirmed)
    for (const client of sync) {
      assert.ok(client.receive(msg))
      assert.deepEqual(keeper(client.sample(now)),keeper(confirmed))
    }
    if (s.tick===27 || s.tick===30) {
      assert.equal(msg.type,s.tick===27 ? 'delta' : 'snapshot')
      assert.equal(keeper(confirmed).penaltySide,1)
      assert.equal(keeper(confirmed).side,1)
    }
  }
  assert.equal(s.phase,'goal')
  const start = replay.sample(0).tick
  for (const tick of [27,30,27]) {
    const frame = replay.sample((tick-start)*1000/60+.001)
    assert.equal(frame.tick,tick)
    assert.equal(keeper(frame).penaltySide,1)
    assert.equal(keeper(frame).side,1)
  }
  replay.dispose()
  for (const client of sync) client.dispose()
})

for (const first of [0,1]) {
  test('the assigned keeper defends a retake and the next kick with seat '+first+' starting',()=>{
    const s = create({clubs:['CBA','VGR'],matchId:'order',seed:42,settings:{halfSeconds:1,knockout:true}})
    s.competition.shootoutKick = first
    while (s.phase!=='shootout' && s.tick<1800) step(s,[null,null],[false,false])
    assert.equal(s.phase,'shootout')
    const keeper = s.players.find(p=>p.team!==first && p.position==='GK')
    const connected = [first===1,first===0]
    const side = first ? -1 : 1
    // Respond to a prepared AI penalty after 400 ms. A keeper remains
    // connected even on ticks without a new command.
    for (let elapsed=0;elapsed<=48;elapsed++) {
      const inputs = [null,null]
      if (elapsed===24) inputs[1-first] = command(s,1-first,{
        action:'rush',edge:'press',aim:xy(0,side)
      })
      step(s,inputs,connected)
      if (elapsed<48) assert.equal(s.restart?.keeperId,keeper.id)
    }
    assert.equal(s.lastTouch.kind,'shot')
    assert.equal(s.lastRestart.dive,side)
    for (let i=0;i<20 && !keeper.keeper?.dive;i++) step(s,[null,null],connected)
    assert.equal(keeper.keeper?.mode,'dive')
    assert.equal(keeper.keeper.side,side)

    // A referee-ordered retake must clear the old choice without rotating
    // the taker. Play both central shots through an actual save and ruling.
    s.tick++
    stepMatch(s,{type:'restart',team:first,reason:'encroachment',restart:{kind:'penalty',team:first}},
      {dt:1/60,clubs,emit(){}})
    assert.equal(s.shootout.kicks.length,0)
    for (const team of [first,1-first]) {
      step(s)
      const id = s.restart.keeperId
      assert.equal(s.restart.team,team)
      assert.equal(s.shootout.attempt,team===first ? 1 : 2)
      assert.equal(s.players.find(p=>p.id===id).team,1-team)
      assert.deepEqual(s.players.filter(p=>p.keeper).map(p=>p.id),[id])
      assert.equal(s.restart.dive,undefined)
      assert.equal(s.players.find(p=>p.id===id).keeper.penaltySide,0)
      const inputs = [null,null]
      inputs[team] = command(s,team,{action:'shot',edge:'release',held:.01,aim:xy(1)})
      step(s,inputs)
      assert.equal(s.lastTouch.kind,'shot')
      const end = s.tick+90
      while (s.shootout.team===team && s.tick<end) step(s)
      assert.equal(s.lastTouch.playerId,id)
      assert.equal(s.lastTouch.save,true)
      assert.equal(s.shootout.kicks.at(-1)?.decision,'miss')
      assert.deepEqual(s.shootout.score,[0,0])
    }
  })
}

test('keyboard penalties place both sides symmetrically in broadcast and overhead at either end',async()=>{
  const {createInput} = await import('../input/index.mjs')
  const {createCamera} = await import('../camera/index.mjs')
  const THREE = await import('three')
  for (const team of [0,1]) for (const broadcast of [false,true]) for (const side of [-1,1]) {
    const s = create({clubs:['CBA','VGR'],matchId:'penalty-keys',seed:42})
    s.phase = 'restart'
    s.restart = {kind:'penalty',team,pos:xy(41.5*s.attack[team])}
    step(s)
    assert.equal(s.selected[team],s.restart.takerId)
    let forward = xy(0,-1)
    if (broadcast) {
      const camera = new THREE.PerspectiveCamera(20,16/9,.2,300)
      const rig = createCamera(THREE,camera)
      rig.update(s,1/60,team)
      const {x,z} = camera.getWorldDirection(new THREE.Vector3())
      forward = xy(x/Math.hypot(x,z),z/Math.hypot(x,z))
      assert.ok(Math.abs(forward.x)>.01)
      rig.dispose()
    }
    const target = new EventTarget()
    const keyboard = createInput({target})
    const key = (type,code)=>target.dispatchEvent(Object.assign(new Event(type),{code}))
    key('keydown',team?'ArrowLeft':'ArrowRight')
    key('keydown',side>0?'ArrowDown':'ArrowUp')
    key('keydown','KeyK')
    for (let i=0;i<=30;i++) {
      if (i===30) key('keyup','KeyK')
      const c = keyboard.sample({matchId:s.matchId,tick:s.tick+1,dt:1/60,
        attacking:true,penaltyTaker:true,forward})
      assert.equal(c.aim.z,side*Math.SQRT1_2)
      if (i===30) {
        assert.equal(c.edge,'release')
        assert.ok(Math.abs(c.held-.5)<1e-8)
      }
      const inputs = [null,null]
      inputs[team] = c
      step(s,inputs)
    }
    keyboard.dispose()
    while (s.phase==='live' && s.tick<110) step(s)
    assert.equal(s.phase,'goal')
    assert.equal(s.score[team],1)
  }
})
