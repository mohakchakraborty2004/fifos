import test from 'node:test'
import assert from 'node:assert/strict'
import {chargePower,sameControl} from '../integration/controls.mjs'
import {create,step} from '../integration/simulation.mjs'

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
