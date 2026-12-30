import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import {createStadium} from '../stadium/index.mjs'
import {matchFactory} from '../sim-qa/match.mjs'
import {place,launch,xy,xyz,radius} from '../sim-qa/support.mjs'
import {createSync,encodeSnapshot} from '../sync/index.mjs'
import {createReplay} from '../replay/index.mjs'
import {present} from '../hud/presentation.mjs'
import {clubs} from '../roster/index.mjs'
import {emitEvent,receiveEvent} from '../integration/events.mjs'

const wire = msg => JSON.parse(JSON.stringify(msg))
const packet = (s,base=null) => wire(encodeSnapshot(s,base,-1,1000+s.tick*1000/60))

function compareSeats(before,s) {
  const update = packet(s,before)
  for (const seat of [0,1]) {
    const client = createSync({seat,send:assert.fail})
    assert.ok(client.receive(packet(before)))
    assert.ok(client.receive(update))
    const sample = client.sample()
    assert.deepEqual(sample.events,wire(s.events))
    assert.deepEqual(sample.lastTouch,wire(s.lastTouch))
    assert.deepEqual(sample.ball.spin,wire(s.ball.spin))
    for (const [i,p] of s.players.entries()) {
      if (p.keeper) assert.deepEqual(sample.players[i].keeper,wire(p.keeper))
    }
    client.dispose()
  }
}

test('power strike continues through a single legal goal to the net on both seats',async t=>{
  const {s,runner,tick} = (await matchFactory(42))()
  place(runner,35,0)
  launch(s,xyz(35.62,radius,0))
  const before = structuredClone(s)
  tick({action:'power',edge:'release',held:.7})
  assert.equal(s.lastTouch.kind,'power')
  assert.ok(Math.hypot(...Object.values(s.ball.spin))>0)
  compareSeats(before,s)
  while (s.phase==='live' && s.tick<100) tick()
  const crossing = structuredClone(s)
  assert.equal(crossing.phase,'goal')
  assert.deepEqual(crossing.score,[1,0])
  while (!s.events.some(e=>e.type==='net') && s.tick<150) tick()
  const hits = s.events.filter(e=>e.type==='net')
  assert.equal(hits.length,1)
  const [hit] = hits
  assert.ok(hit.tick>crossing.tick && hit.t>=0 && hit.t<=1)
  assert.equal(hit.part,'back')
  assert.equal(hit.pos.x,54.44)
  assert.ok(hit.speed>0 && hit.normal.x<0)
  assert.ok(Math.abs(Math.hypot(...Object.values(hit.normal))-1)<1e-8)
  assert.equal(s.clock-s.added,crossing.clock-crossing.added)
  assert.deepEqual(s.score,[1,0])
  compareSeats(crossing,s)
  const sync = createSync({seat:0,send:assert.fail})
  const observed = []
  const cache = {recordEvent:e=>observed.push(e)}
  const envelope = wire({v:1,type:'event',event:hit})
  assert.equal(receiveEvent(sync,cache,envelope),false)
  assert.ok(sync.receive(packet(crossing)))
  assert.ok(receiveEvent(sync,cache,envelope))
  assert.equal(receiveEvent(sync,cache,envelope),false)
  assert.ok(sync.receive({type:'load',v:1,matchId:'next'}))
  assert.equal(receiveEvent(sync,cache,envelope),false)
  assert.deepEqual(observed,[wire(hit)])
  sync.dispose()
  assert.equal(s.events.filter(e=>e.type==='kick').length,1)
  t.diagnostic('Goal tick '+crossing.tick+', net tick '+hit.tick+', speed '+hit.speed.toFixed(2)+' m/s')
  while (s.tick<hit.tick+90) tick()
  assert.equal(s.events.filter(e=>e.type==='goal').length,1)
  // Stress the retention policy on a detached copy. No synthetic event
  // enters the simulation, and the hit is the real B02 result above.
  const history = structuredClone(s)
  for (let i=0;i<80;i++) emitEvent(history,'touch')
  assert.equal(history.events.length,64)
  assert.deepEqual(packet(history).state.events[0],wire(hit))
  history.tick++
  emitEvent(history,'touch')
  assert.equal(history.events.length,64)
  assert.ok(!history.events.some(e=>e.id===hit.id))
  while (s.phase==='goal' && s.tick<300) tick()
  assert.equal(s.tick-crossing.tick,180)
  assert.equal(s.phase,'kickoff')
  assert.deepEqual(s.score,[1,0])
})

test('mirrored passes retain sub-tick ball centres and optional v1 fields across the wire and seek',async()=>{
  const make = await matchFactory(42)
  for (const z of [-.13,.13]) {
    const {s,runner,tick} = make()
    place(runner,0,0)
    launch(s,xyz(3.468,radius,z),xyz(-8))
    const move = xy(.36)
    while (s.tick<20) tick({move})
    const before = structuredClone(s)
    tick({move,action:'pass',edge:'release',held:.4})
    assert.equal(s.lastTouch.kind,'pass')
    assert.ok(s.lastTouch.t>0 && s.lastTouch.t<1)
    const kick = s.events.find(e=>e.type==='kick')
    assert.deepEqual(kick.pos,s.lastTouch.pos)
    assert.equal(kick.t,s.lastTouch.t)
    compareSeats(before,s)

    const extended = structuredClone(s)
    const touch = extended.lastTouch
    const event = extended.events.find(e=>e.id===kick.id)
    for (const item of [touch,event]) {
      assert.equal(item.foot,z<0?'L':'R')
      assert.deepEqual(item.contactPoint,touch.contactPoint)
      const delta = ['x','y','z'].map(k=>item.pos[k]-item.contactPoint[k])
      assert.ok(Math.abs(Math.hypot(...delta)-radius)<1e-6)
    }
    compareSeats(before,extended)
    const replay = createReplay({seat:1,send:assert.fail})
    replay.record(before)
    replay.record(extended)
    replay.record({...extended,tick:24,phase:'goal'})
    assert.deepEqual(replay.sample(0),before)
    assert.deepEqual(replay.sample(20),extended)
    assert.deepEqual(replay.sample(0),before)
    replay.dispose()
  }
})

test('overflow preserves chronological decisions, newest hits and a clean rematch',async()=>{
  const make = await matchFactory(42)
  const {s} = make()
  // Stress event storage independently of match outcomes.
  const official = ['goal','card','kick','restart','fulltime'].map(type=>emitEvent(s,type))
  const hits = []
  for (let i=0;i<100;i++) {
    s.tick = 1+Math.floor(i/3)
    const hit = emitEvent(s,'net',{t:(i%3)/3,part:'side',pos:xyz(53,1,3.72),normal:xyz(0,0,-1),speed:8})
    hits.push(hit)
    assert.equal(s.events.at(-1),hit)
    assert.ok(s.events.length<=64)
  }
  const retained = [...official,...hits.slice(-59)]
  assert.deepEqual(s.events,retained)
  const sync = createSync({seat:0,send:assert.fail})
  assert.ok(sync.receive(packet(s)))
  assert.deepEqual(sync.sample().events,retained)
  const again = make().s
  again.matchId = 'new-match'
  assert.ok(sync.receive({type:'load',v:1,matchId:again.matchId}))
  assert.equal(sync.receive({type:'event',v:1,event:hits.at(-1)}),false)
  assert.ok(sync.receive(packet(again)))
  assert.deepEqual(sync.sample().events,[])
  sync.dispose()
})

test('keeper hand, intercept and confirmed parry survive the next 20 Hz frame from either side',async t=>{
  const make = await matchFactory(20260064)
  for (const z of [-1.5,1.5,-3.25,3.25]) {
    const {s,tick} = make()
    const keeper = s.players.find(p=>p.id==='VGR-ave')
    place(keeper,51,0)
    launch(s,xyz(40,1,z),xyz(27,2))
    let previous
    while (s.tick<60 && !s.lastTouch && s.phase==='live') {
      if (s.tick%3===0) previous = structuredClone(s)
      tick()
    }
    t.diagnostic('z='+z+' '+(s.lastTouch?.kind??s.phase)+' tick '+s.tick)
    if (Math.abs(z)>3) {
      assert.equal(s.phase,'goal')
      assert.equal(s.lastTouch,null)
      continue
    }
    const prior = previous.players.find(p=>p.id===keeper.id).keeper.target
    assert.ok(prior.t>0 && prior.t<.1)
    assert.equal(prior.z,z)
    assert.equal(s.lastTouch.kind,'parry')
    const hit = structuredClone(s.lastTouch)
    assert.equal(hit.playerId,keeper.id)
    assert.ok(hit.save && hit.t>=0 && hit.t<=1)
    assert.equal(hit.foot,undefined)
    assert.equal(hit.contactPoint,undefined)
    assert.ok(keeper.keeper.hand)
    assert.equal(keeper.keeper.mode,'dive')
    while (s.tick%3) tick()
    const save = s.events.find(e=>e.type==='save')
    for (const key of ['tick','pos','t','playerId','kind']) assert.deepEqual(save[key],hit[key])
    compareSeats(previous,s)
    assert.equal(s.phase,'live')
    assert.equal(s.ball.heldBy,null)
    assert.ok(Math.hypot(s.ball.vel.x,s.ball.vel.z)>0)
  }
})

test('Sarlo uses his left foot on a central pass with a distinct ball surface point',async()=>{
  const {s,tick} = (await matchFactory(42))()
  const player = s.players.find(p=>p.id==='CBA-sar')
  place(player,0,0)
  s.selected[0]=player.id
  launch(s,xyz(.58,radius,0))
  const before = structuredClone(s)
  tick({action:'pass',edge:'release',held:.4})
  const touch = s.lastTouch
  assert.equal(touch.playerId,player.id)
  assert.equal(touch.foot,'L')
  assert.deepEqual(touch.pos,xyz(.58,radius,0))
  assert.ok(Math.abs(touch.pos.x-touch.contactPoint.x-radius)<1e-8)
  const kick = s.events.find(e=>e.type==='kick')
  assert.equal(kick.foot,'L')
  assert.deepEqual(kick.contactPoint,touch.contactPoint)
  compareSeats(before,s)
})

test('confirmed goal tail can seek back across net impact without leaking or duplicating it',async t=>{
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(20,16/9,.2,300)
  const stadium = createStadium(THREE,scene,{quality:'low'})
  t.after(stadium.dispose)
  const positions = scene.getObjectByName('East net').geometry.attributes.position
  const rest = positions.array.slice()
  function cloth(frame) {
    stadium.update(frame,1/60,camera)
    return positions.array.slice()
  }
  const {s,runner,tick} = (await matchFactory(42))()
  place(runner,35,0)
  launch(s,xyz(35.62,radius,0))
  const replay = createReplay({seat:0,send:assert.fail})
  const client = createSync({seat:0,send:assert.fail})
  const frames = []
  let previous,hit,goal
  const record = () => {
    const envelope = packet(s,previous)
    assert.ok(client.receive(envelope))
    previous = envelope.state ?? {...previous,...envelope.patch,tick:envelope.tick}
    replay.record(previous)
    frames.push(previous)
  }
  record()
  while (s.tick<250 && s.phase!=='kickoff') {
    const phase = s.phase
    tick(s.tick ? undefined : {action:'power',edge:'release',held:.7})
    for (const event of s.events.filter(e=>e.tick===s.tick)) {
      const msg = wire({v:1,type:'event',event})
      assert.ok(receiveEvent(client,replay,msg))
      assert.equal(receiveEvent(client,replay,msg),false)
      if (event.type==='net') hit ??= msg.event
    }
    if (s.tick%3===0 || s.phase!==phase) record()
    if (!goal && s.phase==='goal') {
      goal = s.tick
      assert.equal(replay.sample(0).tick,0)
    }
    if (goal && s.tick===goal+90) {
      assert.ok(hit && hit.tick>goal)
      const frame = frames.find(f=>f.tick>=hit.tick)
      // The short approach is played at real speed, preceded by 2x lead-in.
      const at = n => (n-Math.max(0,goal-30)/2)*1000/60+.01
      const after = replay.sample(at(frame.tick))
      assert.deepEqual(after,frame)
      assert.deepEqual(after.events.filter(e=>e.type==='net'),[hit])
      after.events.length=0
      assert.ok(replay.sample(at(goal)).events.every(e=>e.type!=='net'))
      assert.deepEqual(replay.sample(at(frame.tick)),frame)
      const reaction = cloth(replay.sample(at(hit.tick+10)))
      assert.notDeepEqual(reaction,rest)
      assert.deepEqual(cloth(replay.sample(at(goal))),rest)
      assert.deepEqual(cloth(replay.sample(at(hit.tick+10))),reaction)
      assert.ok(replay.sample(at(goal+84)).tick>goal)
      assert.equal(replay.sample(3000),null)
    }
  }
  assert.ok(goal && hit)
  assert.equal(s.phase,'kickoff')
  assert.equal(s.tick-goal,180)
  assert.deepEqual(cloth(s),rest)
  assert.equal(replay.sample(0),null)
  assert.deepEqual(s.score,[1,0])
  replay.dispose()
  client.dispose()
})

test('the opening shot, cutback and curling strike retain their independent outcomes',async()=>{
  const {createPractice} = await import('../integration/practice.mjs')
  const {playOpening,playCurvedShot} = await import('../sim-qa/opening.mjs')
  for (const [seed,route,tick,scorer] of [[20260056,'shot',189,'CBA-orl'],[42,'cutback',415,'CBA-sar']]) {
    const drill = createPractice({seed})
    await playOpening(drill,route)
    const s = drill.getState()
    assert.deepEqual(s.events.filter(e=>e.type==='goal').map(e=>[e.tick,e.playerId]),[[tick,scorer]])
    assert.deepEqual(s.score,[1,0])
  }
  const curl = await playCurvedShot(42)
  assert.equal(curl.save.kind,'parry')
  assert.equal(curl.save.tick,183)
  assert.deepEqual(curl.score,[0,0])
})

test('keeper intercept targets survive two-seat replication and a goal replay seek',async()=>{
  const {s,tick} = (await matchFactory(20260064))()
  const keeper = s.players.find(p=>p.id==='VGR-ave')
  place(keeper,51,0)
  launch(s,xyz(40,1,3.25),xyz(27,2))
  const replay = createReplay({seat:1,send:assert.fail})
  const frames = [structuredClone(s)]
  replay.record(s)
  while (s.phase==='live' && s.tick<60) {
    tick()
    if (s.tick%3===0 || s.phase==='goal') {
      compareSeats(frames.at(-1),s)
      frames.push(structuredClone(s))
      replay.record(s)
    }
  }
  assert.equal(s.phase,'goal')
  const targetFrame = frames.find(f=>f.players.find(p=>p.id===keeper.id).keeper?.target)
  assert.ok(targetFrame)
  const at = tick=>(tick-Math.min(tick,Math.max(0,s.tick-30))/2)*1000/60+.01
  assert.deepEqual(replay.sample(0),frames[0])
  assert.deepEqual(replay.sample(at(s.tick)),s)
  assert.deepEqual(replay.sample(at(targetFrame.tick)),targetFrame)
  replay.dispose()
})

test('a late receiver cannot reverse a throw on either touchline',async()=>{
  const make = await matchFactory(42)
  for (const sign of [-1,1]) for (const team of [0,1]) {
    for (const distance of [36,34.9]) {
      const {s,runner,marker,tick} = make()
      const [passer,receiver] = team ? [marker,runner] : [runner,marker]
      place(passer,0,33.2*sign).facing = xy(0,sign)
      place(receiver,0,distance*sign).facing = xy(0,-sign)
      launch(s,xyz(0,radius,33.8*sign))
      const pass = {action:'pass',edge:'release',held:.6,aim:xy(0,sign)}
      tick(team ? null : pass,team ? pass : null)
      assert.equal(s.lastTouch.kind,'pass')
      assert.equal(s.lastTouch.team,team)
      assert.ok(Math.abs(s.ball.pos.z)<34.11)
      tick()
      if (distance===34.9) {
        assert.equal(s.lastTouch.playerId,receiver.id)
        assert.ok(Math.abs(s.lastTouch.pos.z)>34.11)
      } else assert.equal(s.lastTouch.playerId,passer.id)
      assert.equal(s.phase,'stoppage')
      assert.equal(s.restart.kind,'throw')
      assert.equal(s.restart.team,1-team)
      assert.equal(s.restart.pos.z,34*sign)
      assert.equal(s.events.filter(e=>e.type==='whistle').length,1)
    }
  }
})

test('a confirmed header completes advantage and keeps the delayed caution for the next stop',async()=>{
  const {s,runner,marker,tick,context,adjudicate} = (await matchFactory(42))()
  place(runner,0,0)
  place(marker,-2,0)
  s.possession = 0
  const ctx = context()
  ctx.evidence.push({type:'challenge',playerId:marker.id,team:1,victimId:runner.id,
    pos:xy(),t:.35,ballFirst:false,speed:3,force:.35,reckless:true})
  assert.equal(adjudicate(ctx).type,'advantage')
  launch(s,xyz(.45,1.9,0),xyz(-1,-1,0))
  tick({action:'header',edge:'release',held:.3})
  assert.equal(s.lastTouch.kind,'header')
  assert.equal(s.stats[0].shots,1)
  // Place the loose ball within reach of the defender for a real turnover.
  launch(s,xyz(-2.6,radius,0))
  tick(undefined,{move:xy(-1)})
  assert.equal(s.lastTouch.team,1)
  assert.equal(s.phase,'live')
  assert.equal(s.possession,1)
  assert.equal(marker.yellow,0)
  launch(s,xyz(0,radius,34.04),xyz(0,0,16))
  tick()
  assert.equal(s.restart.kind,'throw')
  assert.equal(s.restart.team,0)
  assert.equal(marker.yellow,1)
  assert.equal(s.stats[1].yellowCards,1)
  assert.equal(s.events.filter(e=>e.type==='card').length,1)
})

test('both HUDs keep the scoring team but omit a defender from own-goal callouts and results',async()=>{
  const roster=new Map(clubs.flatMap(c=>c.players.map(p=>[p.id,p])))
  const make=await matchFactory(42)
  for (const team of [0,1]) for (const own of [true,false]) {
    const {s,teams,tick}=make()
    const sign=s.attack[team], player=teams[own?1-team:team][1]
    place(player,52.08*sign,0).facing=xy(sign)
    launch(s,xyz(52.48*sign,radius),xyz(3*sign))
    s.possession=player.team
    s.lastTouch={kind:'dribble',playerId:player.id,team:player.team,tick:0,t:.5,
      pos:{...s.ball.pos},deliberate:true,save:false}
    const before=structuredClone(s)
    while (s.tick<3) tick()
    assert.equal(s.phase,'goal')
    assert.deepEqual(s.lastTouch,before.lastTouch)
    assert.deepEqual(s.score,team?[0,1]:[1,0])
    assert.deepEqual(s.stats.map(p=>p.goals),s.score)
    const goals=s.events.filter(e=>e.type==='goal')
    assert.equal(goals.length,1)
    assert.equal(goals[0].team,team)
    assert.equal(Object.hasOwn(goals[0],'playerId'),!own)
    if (!own) assert.equal(goals[0].playerId,player.id)
    const text='Goal · '+s.clubs[team]+(own?'':' · '+roster.get(player.id).shortName)
    for (const seat of [0,1]) {
      const client=createSync({seat,send:assert.fail})
      assert.ok(client.receive(packet(before)))
      assert.ok(client.receive(packet(s,before)))
      const state=client.sample()
      assert.deepEqual(present(state,roster,seat,{}).broadcast.lines,[text])
      const result=present({...state,phase:'fulltime'},roster,seat,{}).broadcast.summary
      assert.deepEqual(result.events,[text])
      client.dispose()
    }
  }
})
