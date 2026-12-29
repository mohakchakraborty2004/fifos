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

for (const team of [0,1]) for (const standIn of [false,true]) {
  test('seat '+team+' sees a same-tick restored penalty after replacing '+(standIn?'a stand-in':'the keeper'),t=>{
    const s = create({clubs:['CBA','VGR'],matchId:'instant-change',seed:42})
    const sign = s.attack[team], defending = 1-team
    const natural = s.players.find(p=>p.team===defending && p.position==='GK')
    const reserve = team?'CBA-nor':'VGR-cor'
    const outId = standIn ? (team?'CBA-ban':'VGR-ves') : natural.id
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
    assert.ok(edit(3,{outId,inId:reserve}).ok)
    for (const seat of [0,1]) host.restore(seat)
    const expected = {...before,keeperId:reserve,keeperZ:0}
    delete expected.dive
    function check(state,tick) {
      assert.equal(state.tick,tick)
      assert.deepEqual(state.restart,{...expected,executedTick:tick})
      assert.equal(state.selected[defending],reserve)
      assert.notEqual(state.nextSelected[defending],reserve)
      const active = state.players.filter(p=>p.team===defending && !p.red)
      assert.deepEqual(active.filter(p=>p.pos.x*sign>36).map(p=>p.id),[reserve])
      assert.deepEqual(active.find(p=>p.id===reserve).pos,xy(52.5*sign))
      assert.ok(!active.some(p=>p.id===outId))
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
