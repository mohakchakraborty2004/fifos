import test from 'node:test'
import assert from 'node:assert/strict'
import {chargePower,createOnlineMeter,cursorProjector,sameControl} from '../integration/controls.mjs'
import {createPractice} from '../integration/practice.mjs'
import {create,step} from '../integration/simulation.mjs'
import {createSync,encodeSnapshot} from '../sync/index.mjs'
import {command,xy} from '../sim-qa/support.mjs'

for (const seat of /** @type {const} */ ([0,1])) {
  test('seat '+seat+' projects the selected head through a delayed movement ACK',()=>{
    /** @type {import('../contracts/index.mjs').State} */
    const state=createPractice().getState()
    state.tick=240
    const sign=state.attack[seat]
    const id=state.selected[seat]
    const actor=state.players.find(p=>p.id===id)
    if (!actor) throw Error('Missing selected player')
    actor.pos=xy(2.35*sign)
    actor.vel=xy(-8.6*sign)
    actor.facing=xy(-sign)
    /** @param {import('../contracts/index.mjs').V3} point */
    const project=({x,y,z})=>({x,y:y-z})
    let ms=0
    const sync=createSync({seat,now:()=>ms,send(){}})
    assert.ok(sync.receive(encodeSnapshot(state,null,0,ms)))
    for (let seq=1;seq<=11;seq++) {
      ms=seq*1000/60
      assert.ok(sync.input(command(state,seat,{seq,move:xy(-sign),sprint:true})))
    }
    const check=()=>{
      const drawn=sync.sample()
      const player=drawn?.players.find(p=>p.id===id)
      if (!drawn || !player) throw Error('Missing draw')
      const head=Object.freeze({...actor.pos,y:2.01})
      const before=structuredClone(state)
      assert.deepEqual(cursorProjector(state,drawn,seat,project)(head),project({...player.pos,y:head.y}))
      assert.deepEqual(state,before)
      return drawn
    }
    const sprint=check()
    assert.ok(sprint.players.some(p=>p.id===id && Math.abs(p.pos.x-actor.pos.x)>1))
    // ACK six samples. The next draw includes both correction and a turn.
    const prior=structuredClone(state)
    state.tick+=6
    actor.pos.x-=.8*sign
    assert.ok(sync.receive(encodeSnapshot(state,prior,6,ms)))
    ms+=20
    assert.ok(sync.input(command(state,seat,{seq:12,move:xy(0,1)})))
    const turn=check()
    // Missing, stale or mismatched draws retain the confirmed head.
    const head={...actor.pos,y:2.01}
    for (const frame of [null,sprint,{...turn,matchId:'other'},
      {...turn,players:turn.players.filter(p=>p.id!==id)}]) {
      assert.deepEqual(cursorProjector(state,frame,seat,project)(head),project(head))
    }
    state.selected[seat]=state.nextSelected[seat]
    assert.deepEqual(cursorProjector(state,turn,seat,project)(head),project(head))
    sync.dispose()
  })
}

function kickoff() {
  const s = create({clubs:['CBA','VGR'],matchId:'charge',settings:{},seed:42})
  while(s.tick<185) step(s,[null,null],[true,true])
  assert.equal(s.phase,'kickoff')
  return s
}

test('live charge and restart charge follow the respective planners on both seats',()=>{
  const s = kickoff()
  const hold = Object.freeze({action:'shot',edge:'hold',held:.35})
  const chip = {...hold,action:'chip'}
  const full = {...hold,held:.7}
  for (const phase of ['kickoff','restart','shootout']) {
    s.phase = phase
    if (phase === 'shootout') s.restart.kind='penalty'
    assert.equal(chargePower(s,0,hold),.35/.85)
    assert.equal(chargePower(s,0,chip),.35/.85)
    assert.equal(chargePower(s,0,full),.7/.85)
    assert.equal(chargePower(s,0,{...hold,held:3}),1)
    assert.equal(chargePower(s,1,hold),0)
    assert.equal(chargePower(s,0,{...hold,action:'rush'}),0)
  }
  s.phase = 'restart'
  s.restart.kind = 'drop'
  assert.equal(chargePower(s,0,hold),0)
  s.phase = 'stoppage'
  s.restart.kind = 'corner'
  assert.equal(chargePower(s,0,hold),0)
  s.restart = null
  s.phase = 'live'
  for (const seat of [0,1]) {
    assert.equal(chargePower(s,seat,hold),.4825)
    assert.equal(chargePower(s,seat,chip),.5)
    assert.equal(chargePower(s,seat,full),1)
    for (const action of ['cancel','none','slide','tackle','switch','run']) {
      assert.equal(chargePower(s,seat,{...hold,action}),0)
    }
    for (const edge of ['press','release']) assert.equal(chargePower(s,seat,{...hold,edge}),0)
  }
})

test('continuity requires an unbroken run of frames with the same control and restart',()=>{
  const s = kickoff()
  const a = structuredClone(s)
  for(let i=0;i<3;i++) step(s,[null,null],[true,true])
  assert.ok(sameControl(a,s,0))
  for (const change of [
    {matchId:'other'}, {tick:a.tick+4}, {period:2}, {phase:'live'}, {possession:1},
    {selected:a.selected.toReversed()}, {restart:null},
    {restart:{...a.restart,preparedTick:a.tick}}, {restart:{...a.restart,takerId:'other'}}
  ]) assert.equal(sameControl(a,{...s,...change},0),false)
  const live = {...s,phase:'live',possession:0,restart:null}
  assert.ok(sameControl(live,live,0))
  assert.equal(sameControl(live,{...live,possession:1},0),false)
  assert.equal(sameControl(live,{...live,ball:{...live.ball,heldBy:'keeper'}},0),false)
})

test('online restart power requires an acknowledgement of this gesture on this award',()=>{
  const s=kickoff()
  if (!s.restart) throw new Error('Missing kickoff')
  const restart={...s.restart,preparedTick:181,charge:{action:'pass',power:.6,held:.51,aim:xy(1),curl:0}}
  const frame={...s,restart}
  const meter=createOnlineMeter()
  const tap=(seq=0,edge='hold',action='pass')=>Object.freeze(command(s,0,{seq,edge,action,held:1}))
  assert.equal(meter.sample(frame,0,tap(),0),0)
  assert.equal(meter.confirm(frame,0,-1),0)
  assert.equal(meter.confirm(frame,0,0),.6)
  // Releasing or cancelling hides the meter before any new snapshot.
  for (const end of [tap(1,'release'),tap(1,'press','cancel'),tap(1,'hold','none')]) {
    assert.equal(meter.sample(frame,0,end,100),0)
    assert.equal(meter.confirm(frame,0,0),0)
    assert.equal(meter.sample(frame,0,tap(2,'press'),120),0)
    assert.equal(meter.confirm(frame,0,1),0)
    assert.equal(meter.sample(frame,0,tap(3),200),0)
    assert.equal(meter.confirm(frame,0,3),.6)
  }
  meter.reset()
  assert.equal(meter.confirm(frame,0,3),0)
  assert.equal(meter.sample(frame,0,tap(4),300),0)
  assert.equal(meter.confirm(frame,0,3),0)
  assert.equal(meter.confirm(frame,0,4),.6)
  assert.equal(meter.sample(frame,0,tap(5,'press','shot'),310),0)
  assert.equal(meter.confirm(frame,0,5),0)
  for (const change of /** @type {const} */ ([{preparedTick:185},{takerId:'other'},{released:true},{team:1}])) {
    meter.sample(frame,0,tap(6,'press'),330)
    assert.equal(meter.confirm(frame,0,6),.6)
    assert.equal(meter.confirm({...frame,restart:{...restart,...change}},0,6),0)
    assert.equal(meter.confirm(frame,0,6),0)
  }
  assert.equal(chargePower(frame,0,tap()),1) // offline still uses physical time
})

test('live and private penalty estimates start anew on handoff or interruption',()=>{
  const s=kickoff()
  const meter=createOnlineMeter()
  const held=Object.freeze(command(s,0,{action:'shot',edge:'hold',held:2}))
  s.phase='live'
  s.restart=null
  s.possession=0
  for (const change of [{phase:'stoppage'},{period:2},{possession:null},
    {selected:['other',s.selected[1]]},{ball:{...s.ball,heldBy:s.selected[0]}}]) {
    assert.equal(meter.sample(s,0,held,0),0)
    assert.equal(meter.sample(s,0,held,350),chargePower(s,0,{...held,held:.35}))
    assert.equal(meter.confirm(/** @type {typeof s} */ ({...s,...change}),0,1),0)
    assert.equal(meter.confirm(s,0,1),0)
  }
  for (const phase of /** @type {const} */ (['restart','shootout'])) {
    s.phase=phase
    s.restart={kind:'penalty',team:0,takerId:s.selected[0],pos:xy(41.5)}
    assert.equal(meter.sample(s,0,held,500),0)
    assert.equal(meter.sample(s,0,held,670),.17/.85)
    assert.equal(meter.confirm(structuredClone(s),0,1),.17/.85)
    assert.equal(meter.sample(s,0,{...held,edge:'release'},700),0)
    assert.equal(held.held,2)
  }
})
