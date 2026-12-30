import test from 'node:test'
import assert from 'node:assert/strict'
import { clubs } from '../roster/index.mjs'
import { create, step, lobbyMessage } from '../integration/simulation.mjs'
import { createPractice } from '../integration/practice.mjs'
import { createInput } from '../input/index.mjs'
import {openingDuel,preDuel} from '../sim-qa/pressure.mjs'

const options = {clubs:['CBA','VGR'],matchId:'integrated',seed:42,settings:{halfSeconds:15}}
function command(s,fields) {
  return {matchId:s.matchId,tick:s.tick+1,seq:s.tick+1,move:{x:0,z:0},aim:{x:1,z:0},
    action:'none',edge:'hold',held:0,sprint:false,shield:false,assist:.5,...fields}
}

test('all rosters populate two distinct XIs in team and registration order', () => {
  for (const [i,club] of clubs.entries()) {
    const other = clubs[(i+1)%clubs.length]
    const s = create({...options,clubs:[club.id,other.id]})
    assert.deepEqual(s.players.map(p => p.id),[...club.xi,...other.xi])
    assert.equal(new Set(s.players.map(p => p.id)).size,22)
    for (const p of s.players) {
      assert.equal(p.facing.x,s.attack[p.team])
      assert.ok(p.home.x*s.attack[p.team] < 0)
      assert.ok(p.attributes.pace > 0)
    }
  }
})

test('public lineup replaces a starter before the match without consuming a substitution', () => {
  const xi = [...clubs[0].xi]
  xi[9] = clubs[0].players.find(p => p.position==='FW' && !xi.includes(p.id)).id
  const room = {phase:'lobby',seats:options.clubs.map(clubId=>({clubId,connected:true,ready:true}))}
  const msg = {type:'tactics',v:1,matchId:null,seq:1,xi,width:'wide',formation:'4-3-3'}
  assert.equal(lobbyMessage(room,0,msg).ok,true)
  assert.ok(room.seats.every(p=>!p.ready))
  assert.equal(lobbyMessage(room,0,msg).ok,false)
  const s = create({...options,room})
  assert.equal(s.players[9].id,xi[9])
  assert.equal(s.selected[0],xi[9])
  assert.equal(s.personnel[0].used,0)
  assert.ok(!('room' in s))
})

test('offline runs the host pipeline, freezes 180 ticks, confirms one kick and resets stats', () => {
  const offline = createPractice({...options,mode:'offline'})
  const s = offline.getState()
  const fresh = structuredClone(s)
  const host = create({...options,matchId:s.matchId})
  const tick = c => {
    offline.step(c)
    step(host,[c,null],[true,false])
  }
  for (let i=0;i<180;i++) tick(null)
  assert.equal(s.phase,'kickoff')
  assert.equal(s.tick,180)
  assert.deepEqual(s.players,fresh.players)
  assert.deepEqual(s.ball,fresh.ball)
  assert.equal(s.clock,0)
  tick(command(s,{action:'pass',edge:'press'}))
  for (let i=0;i<9;i++) tick(command(s,{action:'pass',held:(i+1)/60}))
  tick(command(s,{action:'pass',edge:'release',held:.16}))
  assert.equal(s.phase,'live')
  assert.equal(s.events.filter(e=>e.type==='kick').length,1)
  assert.equal(s.stats[0].passes,1)
  assert.deepEqual(s,host)
  assert.deepEqual(offline.reset(),fresh)
  const rematch = create({...options,matchId:'rematch'})
  assert.deepEqual(rematch.stats,fresh.stats)
  assert.ok(rematch.stats.every(team=>Object.values(team).every(n=>n===0)))
})

test('offline passes build through midfield without awarding possession in free flight',()=>{
  const game = createPractice({...options,mode:'offline',settings:{halfSeconds:360}})
  const s = game.getState()
  const passes = new Set(['pass','through','driven','loft','oneTwo','cross','cutback'])
  let passer,completed=0,flightTicks=0,progressed=false
  // Count completed deliveries between teammates during one attack.
  // Stop when we see both a midfield combination and a shot in the first half.
  while (s.period===1 && s.tick<30000 && !(progressed && s.stats[1].shots)) {
    const before = s.stats[1].possessionTicks
    const restart = s.restart?.team===0
    const fields = restart ? {action:'pass',edge:'release',held:.1} : {}
    game.step(command(s,{aim:{x:0,z:0},...fields}))
    const touch = s.lastTouch
    if (s.phase!=='live' || touch?.team!==1) {
      passer=undefined
      completed=0
      continue
    }
    const depth = s.attack[1]*s.ball.pos.x
    if (touch.tick===s.tick && touch.deliberate) {
      if (passer && passer!==touch.playerId) {
        completed++
        if (completed>=2 && depth>12) progressed=true
      }
      passer=passes.has(touch.kind) && (completed>0 || depth<0) ? touch.playerId : undefined
    }
    if (passes.has(touch.kind) && s.possession===null &&
        s.players.every(p=>Math.hypot(p.pos.x-s.ball.pos.x,p.pos.z-s.ball.pos.z)>1)) {
      assert.equal(s.stats[1].possessionTicks,before)
      flightTicks++
    }
  }
  assert.ok(flightTicks>0)
  assert.ok(progressed,'expected two completed passes from the AI half into the opposing half')
  assert.ok(s.stats[1].shots>0,'expected an AI shot in the first half')
})

for (const release of [193,200,null,195,197]) {
  test('presser works around a shield after first contact — '+(release??'idle drill'),async()=>{
    const {s,tick,first,offender,carrier,connected} = await preDuel(release)
    const advance = () => tick({aim:{x:0,z:0}},{aim:{x:0,z:0}},connected)
    const team = offender.team
    const {x,z} = carrier.pos
    const dx = s.ball.pos.x-x, dz = s.ball.pos.z-z
    advance()
    assert.equal(s.tick,first)
    assert.equal(s.advantage.playerId,offender.id)
    assert.equal(s.advantage.decision.reason,'careless challenge')
    assert.ok(s.events.some(e=>e.tick===first && e.type==='tackle' && e.outcome==='playerFirst'))
    if (connected[1]) assert.notEqual(s.selected[team],offender.id)
    if (release===193) {
      while (s.tick<834) advance()
      assert.equal(s.lastTouch.playerId,'CBA-sul')
      assert.equal(s.lastTouch.tick,834)
    }
    const last = s.lastTouch.tick
    let lateral = 0
    while (s.tick<first+120 && s.lastTouch?.tick===last && s.phase==='live') {
      advance()
      // Perpendicular distance from the original carrier-to-ball line.
      const offset = (offender.pos.x-x)*dz - (offender.pos.z-z)*dx
      lateral = Math.max(lateral, Math.abs(offset)/Math.hypot(dx,dz))
    }
    assert.ok(lateral>.5)
    assert.equal(s.stats[team].fouls,1)
    assert.ok(s.lastTouch.tick>last)
    assert.equal(s.lastTouch.playerId,offender.id)
  })
}

for (const [first,id] of [[828,'VGR-ves'],[636,'VGR-nas'],[480,'VGR-kes'],[744,'CBA-orl']]) {
  test('offline opening preserves the original exit after '+id+' challenges at '+first,async()=>{
    const {game,s,offender} = await openingDuel(first)
    const incidents = []
    let ball
    while (s.tick<first+160) {
      game.step(command(s,{aim:{x:0,z:0},assist:0}))
      const event = s.events.find(e=>e.tick===s.tick && e.type==='tackle' && e.outcome==='playerFirst')
      if (event) incidents.push([event.tick,event.playerId])
      if (s.tick===first) {
        assert.equal(s.advantage.playerId,id)
        assert.equal(offender.recovery,.32)
      }
      if (first===828) {
        if (s.tick===848) {
          assert.deepEqual([s.lastTouch.tick,s.lastTouch.playerId],[834,'CBA-sul'])
          ball={...s.ball.pos}
        }
        if (s.tick===948) assert.deepEqual([s.lastTouch.kind,s.lastTouch.playerId],['tackle',id])
        if (s.tick===960) {
          assert.equal(s.phase,'live')
          assert.ok(Math.hypot(s.ball.pos.x-ball.x,s.ball.pos.z-ball.z)>1)
        }
      }
    }
    assert.deepEqual(incidents,[[first,id]])
    assert.equal(s.stats[1].fouls,1)
    if (first!==828) {
      assert.ok(s.lastTouch.tick>first && s.lastTouch.tick<=first+120)
      assert.deepEqual([s.phase,s.restart.kind,s.restart.team],['restart','direct',0])
    }
  })
}

function pressuredGame(release) {
  const game = release ? createPractice({mode:'offline'}) : createPractice()
  const s = game.getState()
  function tick(fields) {
    game.step(command(s,{aim:{x:0,z:0},assist:0,...fields}))
  }
  function pass(end) {
    const start = s.tick+1
    for (let t=start;t<=end;t++) tick({action:'pass',held:(t-start)/60,
      edge:t===start?'press':t===end?'release':'hold'})
    assert.equal(s.lastTouch.kind,'pass')
    assert.equal(s.lastTouch.tick,end)
  }
  if (release) {
    while (s.tick<180) tick()
    pass(release)
  }
  return {s,tick,pass}
}

for (const release of [193,200]) {
  test('offline opening pass at '+release+' progresses without repeated tackles on a stationary ball',()=>{
    const {s,tick}=pressuredGame(release)
    const incidents=new Set()
    let last=release,changes=0
    while (s.tick<1716 && s.phase==='live') {
      tick()
      if (s.advantage?.tick===s.tick) {
        const key=s.advantage.playerId+' on touch '+s.lastTouch.tick
        assert.ok(!incidents.has(key),key)
        incidents.add(key)
      }
      if (s.lastTouch?.tick===s.tick) {
        last=s.tick
        changes++
      }
      assert.ok(s.tick-last<240,'four seconds of live play without a new contact')
    }
    assert.ok(changes>1)
    assert.ok(s.stats[1].passes>0)
  })
}

test('idle drill breaks the repeated tackle cycle',()=>{
  const {s,tick} = pressuredGame()
  while (s.tick<108) tick()
  assert.equal(s.advantage.playerId,'VGR-obu')
  assert.equal(s.advantage.decision.reason,'careless challenge')
  assert.equal(s.stats[1].fouls,1)
  assert.ok(s.events.some(e=>e.tick===108 && e.type==='tackle' && e.outcome==='playerFirst'))
  const last = s.lastTouch.tick
  while (s.tick<108+120 && s.lastTouch?.tick===last && s.phase==='live') tick()
  assert.equal(s.stats[1].fouls,1)
  assert.ok(s.lastTouch.tick>last)
  assert.equal(s.lastTouch.playerId,'VGR-obu')
})

test('the first foul still allows an immediate pass or dribble in the drill',()=>{
  for (const action of ['pass','dribble']) {
    const {s,tick,pass} = pressuredGame()
    while (s.tick<108) tick()
    assert.equal(s.advantage.team,0)
    if (action==='pass') pass(121)
    else tick({move:{x:1,z:0}})
    assert.equal(s.lastTouch.kind,action)
    assert.equal(s.lastTouch.playerId,'CBA-sar')
    assert.equal(s.lastTouch.tick,s.tick)
    assert.equal(s.stats[1].fouls,1)
  }
})

test('a change to sprint alone changes the actual first touch and subsequent challenge', t => {
  const drill = createPractice({seed:42})
  const initial = structuredClone(drill.getState())
  assert.equal(initial.phase,'live')
  assert.equal(initial.selected[0],'CBA-sar')
  assert.equal(initial.players.length,22)
  assert.ok(initial.players.find(p=>p.id==='CBA-orl').vel.x > 0)
  function receive(sprint) {
    const s = drill.reset()
    assert.deepEqual(s,initial)
    const p = s.players.find(p=>p.id===s.selected[0])
    let gap
    while (s.tick < 70) {
      const fields = s.tick < 18 ? {} : {move:{x:.25,z:.4},sprint}
      drill.step(command(s,fields))
      if (s.tick === 60) gap = Math.hypot(s.ball.pos.x-p.pos.x,s.ball.pos.z-p.pos.z)
    }
    return {gap,s}
  }
  const cushioned = receive(false)
  const sprint = receive(true)
  assert.deepEqual(receive(false),cushioned)
  assert.deepEqual(receive(true),sprint)
  assert.ok(cushioned.gap < sprint.gap)
  assert.equal(cushioned.s.lastTouch.playerId,initial.selected[0])
  assert.equal(sprint.s.lastTouch.team,1)
  t.diagnostic(JSON.stringify({gapMetresAt60:[cushioned.gap,sprint.gap],opponent:sprint.s.lastTouch}))
})

test('impact metadata survives both seats, detached deltas, resume and a replay seek', async () => {
  const {createSync,encodeSnapshot} = await import('../sync/index.mjs')
  const {createReplay} = await import('../replay/index.mjs')
  const drill = createPractice()
  const s = drill.getState()
  const before = structuredClone(s)
  drill.step(command(s,{action:'slide',edge:'press',move:{x:1,z:0},sprint:true}))
  drill.step(null)
  drill.step(null)
  const index = s.players.findIndex(p => p.id===before.selected[0])
  const player = s.players[index]
  const impact = structuredClone(player.impact)
  assert.equal(impact.kind,'slide')
  assert.equal(impact.tick,1)
  assert.ok(Math.abs(Math.hypot(impact.dx,impact.dz)-1)<1e-8)
  assert.ok(impact.strength>=0 && impact.strength<=1)
  const delta = encodeSnapshot(s,before,0,1050)
  assert.equal(delta.type,'delta')
  const resume = encodeSnapshot(s,null,0,1050)
  const replay = createReplay({seat:0,send:assert.fail})
  replay.record(before)
  replay.record(s)
  // Only the presentation probe receives a replay trigger. Continue live play
  // through the incoming pass on the unchanged simulation.
  replay.record({...s,tick:6,phase:'goal'})
  const end = impact.tick+impact.durationTicks
  while (s.tick<end-1) {
    drill.step(command(s,{action:'pass',edge:'release',held:.3}))
    assert.ok(player.recovery>0)
    assert.deepEqual(player.impact,impact)
  }
  assert.ok(!s.events.some(e=>e.type==='kick' && e.playerId===player.id))
  drill.step(null)
  assert.equal(player.impact,undefined)
  assert.equal(player.recovery,0)
  for (const seat of [0,1]) {
    const client = createSync({seat,send:assert.fail})
    assert.ok(client.receive(encodeSnapshot(before,null,0,1000)))
    assert.ok(client.receive(delta))
    assert.deepEqual(client.sample().players[index].impact,impact)
    assert.ok(client.receive({v:1,type:'welcome',seat,room:{matchId:s.matchId}}))
    assert.ok(client.receive(resume))
    assert.deepEqual(client.sample().players[index].impact,impact)
    client.dispose()
  }
  assert.equal(replay.sample(0).tick,0)
  assert.deepEqual(replay.sample(50).players[index].impact,impact)
  assert.equal(replay.sample(0).players[index].impact,undefined)
  replay.dispose()
  drill.reset()
  drill.step(command(drill.getState(),{action:'slide',edge:'press'}))
  assert.ok(drill.getState().players.some(p=>p.impact))
  assert.deepEqual(drill.reset(),before)
  assert.ok(create({...options,matchId:'again'}).players.every(p=>!p.impact))
})

test('changing ends clears contact state from reused players', () => {
  const s = create({...options,settings:{halfSeconds:1}})
  const advance = () => step(s,[null,null],[false,false])
  while (s.phase !== 'halftime' && s.tick < 600) advance()
  assert.equal(s.phase,'halftime')
  // One hit expires during the interval and a second survives until placement.
  const legal = s.players[0]
  const insideCircle = s.players.find(p=>p.team === 0 && Math.hypot(p.home.x,p.home.z)<9.15)
  const {x,z} = legal.home
  const expired = s.players[2]
  expired.impact = {tick:s.tick,kind:'slide',dx:1,dz:0,strength:.8,durationTicks:35}
  expired.recovery = .5
  for (let i=0;i<299;i++) advance()
  assert.equal(expired.impact,undefined)
  assert.equal(expired.recovery,0)
  for (const [p,kind] of [[legal,'fall'],[insideCircle,'slide']]) {
    p.impact = {tick:s.tick,kind,dx:1,dz:0,strength:.8,durationTicks:45}
    p.recovery = .75
  }
  const unaffected = s.players[1]
  unaffected.recovery = .2
  while (s.period === 1 && s.tick < 1000) advance()
  assert.equal(s.period,2)
  assert.ok(s.players.every(p=>!p.impact))
  assert.equal(legal.recovery,0)
  assert.equal(insideCircle.recovery,0)
  assert.equal(unaffected.recovery,.2)
  assert.deepEqual(legal.home,{x:-x,z:-z})
  step(s)
  assert.equal(Math.hypot(legal.pos.x-legal.home.x,legal.pos.z-legal.home.z),0)
  assert.ok(Math.hypot(insideCircle.pos.x,insideCircle.pos.z)>=9.15)
  for (const p of [legal,insideCircle]) {
    assert.equal(p.recovery,0)
    assert.equal(p.impact,undefined)
  }
})

test('a dismissed player loses the impact on its exact expiry tick, including in the delta', async () => {
  const {matchFactory} = await import('../sim-qa/match.mjs')
  const {place,launch,xy,xyz,radius} = await import('../sim-qa/support.mjs')
  const {encodeSnapshot} = await import('../sync/index.mjs')
  const {s,runner,marker,tick} = (await matchFactory(20260060))()
  place(runner,8.6,5)
  place(marker,10,5).vel = xy(-8)
  launch(s,xyz(8.86,radius,5))
  tick(undefined,{action:'slide',edge:'press'})
  assert.equal(marker.red,true)
  const {impact,recovery} = marker
  assert.equal(impact.kind,'slide')
  const until = impact.tick+impact.durationTicks
  assert.equal(until,58)
  while (s.tick<until-1) tick()
  const index = s.players.indexOf(marker)
  const last = structuredClone(s)
  assert.deepEqual(last.players[index].impact,impact)
  tick()
  const delta = encodeSnapshot(s,last,-1,1000)
  assert.equal(delta.type,'delta')
  assert.equal(marker.impact,undefined)
  assert.equal(marker.recovery,recovery)
  assert.ok(!Object.hasOwn(delta.patch.players[index],'impact'))
  assert.deepEqual(last.players[index].impact,impact)
  while (s.tick<150) tick()
  assert.equal(marker.impact,undefined)
})

test('both local modes use the implemented ground and reject unsupported stadiums',()=>{
  for (const mode of ['drill','offline']) {
    assert.equal(createPractice({mode}).getState().settings.stadium,'Harbour')
    assert.equal(createPractice({mode,settings:{stadium:'Harbour'}}).reset().settings.stadium,'Harbour')
    assert.throws(()=>createPractice({mode,settings:{stadium:'Elsewhere'}}),/Unsupported stadium/)
  }
})

for (const team of [0,1]) {
  test('a throw entering and crossing the goal line in one tick awards the opponents a goal kick, seat '+team,()=>{
    const s = create(options)
    const x = s.attack[team]
    s.phase = 'restart'
    s.restart = {kind:'throw',team,pos:{x:52.4*x,z:-34}}
    const inputs = [null,null]
    inputs[team] = command(s,{action:'pass',edge:'release',held:.85,aim:{x,z:0}})
    step(s,inputs)
    assert.equal(s.lastRestart?.kind,'throw')
    assert.equal(s.lastRestart.tick,1)
    assert.equal(s.restart.kind,'goalKick')
    assert.equal(s.restart.team,1-team)
    while (s.tick<102) step(s)
    assert.equal(s.restart.kind,'goalKick')
    assert.equal(s.events.some(e=>e.reason==='throwOutside'),false)
  })
}

test('offline kickoff aerial shortcuts cannot turn a back-pass into a legal catch',()=>{
  function play(action,modifiers) {
    const game=createPractice({mode:'offline',seed:42})
    const s=game.getState()
    const target=new EventTarget()
    const pad={connected:true,axes:[0,0,-.99955,.03],buttons:[]}
    target.navigator={getGamepads:()=>[pad]}
    const input=createInput({target})
    while (s.tick<180) game.step(null)
    for (let tick=181;tick<=233;tick++) {
      if (tick===181 || tick===233) for (const code of [...modifiers,'KeyK']) {
        target.dispatchEvent(Object.assign(new Event(tick===181?'keydown':'keyup'),{code}))
      }
      const c=input.sample({matchId:s.matchId,tick,attacking:true})
      assert.equal(c.action,action)
      game.step(c)
    }
    input.dispose()
    const launch=structuredClone(s.ball)
    while (s.tick<373) game.step(null)
    assert.equal(s.lastTouch.tick,373)
    assert.equal(s.lastTouch.playerId,'CBA-nal')
    assert.equal(s.lastTouch.kind,'dribble')
    assert.equal(s.ball.heldBy,null)
    assert.deepEqual(s.events.filter(e=>e.type==='kick').map(e=>[e.tick,e.kind]),[[233,'shot'],[373,'dribble']])
    return {launch,ball:s.ball,stats:s.stats}
  }
  const shot=play('shot',[])
  assert.deepEqual(play('header',['KeyR','KeyF']),shot)
  assert.deepEqual(play('volley',['KeyF']),shot)
})
