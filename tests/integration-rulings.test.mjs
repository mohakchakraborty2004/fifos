import test from 'node:test'
import assert from 'node:assert/strict'
import {createMatch} from '../host/match.mjs'
import {createLoop} from '../runtime/index.mjs'
import {create,step,message} from '../integration/simulation.mjs'
import {createSync,encodeSnapshot} from '../sync/index.mjs'
import {createReplay} from '../replay/index.mjs'
import {matchFactory} from '../sim-qa/match.mjs'
import {command,place,launch,xy,xyz} from '../sim-qa/support.mjs'

// Use the match host's real input queue, 20 Hz replication, phase changes
// and separate event envelopes. Give the two clients a common zero-jitter clock.
function paired(t,s) {
  t.mock.timers.enable({apis:['Date'],now:100000})
  let loop
  const views = [0,1].map(seat=>({
    client:createSync({seat,send:assert.fail,now:Date.now}),
    replay:createReplay({seat,send:assert.fail}),events:[]
  }))
  const host = createMatch({
    config:{},simulation:{create:()=>s,step,message},codec:{encodeSnapshot},
    seats:[{socket:1},{socket:2}],createLoop(options){return loop=createLoop(options)},
    send(socket,packet) {
      const view = views[socket-1]
      const {client,replay,events} = view
      const msg = JSON.parse(JSON.stringify(packet))
      if (msg.type==='event') events.push(msg.event)
      const accepted = client.receive(msg)
      if (msg.type==='event') {
        if (accepted) replay.recordEvent(msg.event)
      } else {
        assert.ok(accepted)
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
  return {host,views,advance}
}

test('an untouched own goal during failed advantage recalls the original free kick for both seats',async t=>{
  const {s,runner,marker} = (await matchFactory(42))()
  place(runner,-52.08,0).facing = xy(-1)
  place(marker,-51.43,0).facing = xy(-1)
  launch(s,xyz(-52.48,.11,0),xyz(-3))
  s.possession = 0
  s.lastTouch = {kind:'dribble',playerId:runner.id,tick:0,t:.5,team:0,pos:{...s.ball.pos},deliberate:true}
  const {host,views,advance} = paired(t,s)
  host.input(1,command(s,1,{action:'slide',edge:'press',aim:xy(-1)}))
  advance(1)
  assert.equal(s.advantage.team,0)
  const original = structuredClone(s.advantage.decision.restart)
  assert.deepEqual(original,{kind:'direct',team:0,pos:xy(-52.08)})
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
      assert.deepEqual(state.restart.charge,charge)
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
