import test from 'node:test'
import assert from 'node:assert/strict'
import {matchFactory} from '../sim-qa/match.mjs'
import {place,launch,xy,xyz,radius} from '../sim-qa/support.mjs'
import {createSync,encodeSnapshot} from '../sync/index.mjs'
import {createReplay} from '../replay/index.mjs'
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

    // Exercise optional fields on older publishers too. This is a codec
    // and replay compatibility check, separate from the real pass above.
    const extended = structuredClone(s)
    const touch = extended.lastTouch
    const event = extended.events.find(e=>e.id===kick.id)
    const foot = z<0?'L':'R'
    const contactPoint = touch.contactPoint ?? {...touch.pos,x:touch.pos.x-radius}
    for (const item of [touch,event]) {
      item.foot ??= foot
      item.contactPoint ??= contactPoint
      assert.equal(item.foot,foot)
      assert.deepEqual(item.contactPoint,contactPoint)
      const delta = ['x','y','z'].map(k=>item.pos[k]-item.contactPoint[k])
      assert.ok(Math.abs(Math.hypot(...delta)-radius)<1e-6)
    }
    const keeper = extended.players.find(p=>p.position==='GK')
    keeper.keeper = {...keeper.keeper,target:xyz(48,.78,-1)}
    keeper.keeper.target.t = .21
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
