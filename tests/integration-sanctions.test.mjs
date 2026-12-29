import test from 'node:test'
import assert from 'node:assert/strict'
import { DT } from '../contracts/index.mjs'
import { evaluateFouls, finalizeSanctions } from '../discipline/index.mjs'
import { decide } from '../referee/index.mjs'
import { stepMatch } from '../match/index.mjs'
import { create, step } from '../integration/simulation.mjs'
import { emitEvent } from '../integration/events.mjs'

// Hold possession uninterrupted. Feed challenge evidence and ball paths
// through the actual discipline, arbitration, personnel and stats pipeline.
function closingPeriod(period, ticksLeft) {
  const s = create({clubs:['CBA','VGR'],matchId:'discipline',seed:42,settings:{halfSeconds:45}})
  const added = 13
  Object.assign(s,{period,phase:'live',restart:null,possession:0,added,clock:2700+added-ticksLeft})
  if (period === 2) s.attack = [-1,1]
  const offender = s.players[12]
  const challenge = {type:'challenge',playerId:offender.id,team:1,victimId:s.players[8].id,
    pos:{x:0,z:0},t:.4,ballFirst:false,speed:3,force:.35,reckless:true}
  function tick(evidence=[],end=s.ball.pos) {
    const prevBall = s.ball.pos
    s.ball.pos = end
    const ctx = {tick:++s.tick,dt:DT,prevBall,evidence,touches:[],contacts:[],disciplineEnabled:true,
      path:[{t:0,pos:prevBall},{t:1,pos:end}],emit:(type,data)=>emitEvent(s,type,data)}
    const ruling = decide(s,ctx,null,evaluateFouls(s,ctx))
    stepMatch(s,finalizeSanctions(s,ruling,ctx),ctx)
    return ruling
  }
  return {s,offender,challenge,tick}
}

for (const [period,phase] of [[1,'halftime'],[2,'fulltime']]) {
  for (const remaining of [1,180]) {
    const timing = remaining === 1 ? 'the last tick' : '180 ticks remaining'
    test(`${phase} settles uninterrupted advantage once with ${timing}`,()=>{
      const {s,offender,challenge,tick} = closingPeriod(period,remaining)
      assert.equal(tick([challenge]).type,'advantage')
      if (remaining > 1) {
        while (s.tick < remaining-1) tick()
        assert.equal(s.phase,'live')
        assert.equal(s.advantage,null)
        assert.equal(s.discipline.cards.length,1)
        assert.equal(offender.yellow,0)
        tick()
      }
      assert.equal(s.phase,phase)
      assert.equal(s.restart,null)
      assert.equal(s.advantage,null)
      assert.equal(offender.yellow,1)
      assert.deepEqual(s.discipline.cards,[])
      assert.equal(offender.red,false)
      assert.equal(s.stats[1].fouls,1)
      assert.equal(s.stats[1].yellowCards,1)
      const cards = () => s.events.filter(e=>e.type==='card')
      assert.deepEqual(cards().map(e=>[e.tick,e.playerId,e.color]),[[remaining,offender.id,'yellow']])
      assert.ok(s.events.indexOf(cards()[0]) < s.events.findIndex(e=>e.type===(period===1?'half':'fulltime')))
      step(s)
      assert.equal(cards().length,1)
      assert.equal(s.personnel[1].cautions.length,1)
      if (period===1) {
        for (let i=1;i<300;i++) step(s)
        assert.equal(s.phase,'kickoff')
        Object.assign(s,{phase:'live',restart:null,possession:0})
        tick([challenge])
        assert.equal(offender.yellow,2)
        assert.equal(offender.red,true)
        assert.deepEqual(cards().map(e=>e.color),['yellow','yellow','red'])
        assert.deepEqual(s.personnel[1].dismissed,[offender.id])
        assert.equal(s.stats[1].yellowCards,2)
        assert.equal(s.stats[1].redCards,1)
      }
    })
  }
}

test('last-tick goal and penalty take precedence over period end with an outstanding caution',()=>{
  for (const outcome of ['goal','penalty']) {
    const {s,challenge,tick} = closingPeriod(1,2)
    assert.equal(tick([challenge]).type,'advantage')
    if (outcome==='goal') {
      s.ball.pos = {x:52.55,y:.4,z:0}
      assert.equal(tick([],{x:52.8,y:.4,z:0}).type,'goal')
      assert.equal(s.phase,'goal')
      assert.deepEqual(s.score,[1,0])
      assert.equal(s.stats[0].goals,1)
      for (let i=0;i<180;i++) step(s)
      assert.equal(s.phase,'halftime')
    } else {
      const penalty = {...challenge,playerId:s.players[13].id,pos:{x:42,z:0},reckless:false,careless:true}
      assert.equal(tick([penalty]).restart.kind,'penalty')
      assert.equal(s.phase,'stoppage')
      assert.equal(s.penaltyExtended,true)
      assert.equal(s.restart.kind,'penalty')
    }
    assert.equal(s.stats[1].yellowCards,1)
    assert.deepEqual(s.events.filter(e=>e.type==='card').map(e=>e.playerId),[challenge.playerId])
  }
})

test('recall keeps the original free kick and sanctions independent misconduct at the cutoff',async()=>{
  const {matchFactory} = await import('../sim-qa/match.mjs')
  const make = await matchFactory(20260060)
  for (const t of [0,.25]) {
    const {s,runner,marker,context,adjudicate,tick} = make()
    s.possession = 0
    const original = {type:'challenge',kind:'slide',playerId:marker.id,victimId:runner.id,
      pos:{x:1,z:2},t:.4,force:.35,speed:3,ballFirst:false,reckless:true}
    const first = context()
    first.evidence.push(original)
    assert.equal(adjudicate(first).type,'advantage')
    s.possession = 1
    const second = context()
    second.evidence.push({...original,playerId:runner.id,victimId:marker.id,
      pos:{x:-3,z:1},t,force:1,reckless:false})
    const ruling = adjudicate(second)
    assert.equal(ruling.reason,'advantage recalled')
    assert.equal(ruling.t,0)
    assert.deepEqual(s.restart,{kind:'direct',team:0,pos:original.pos})
    assert.equal(s.advantage,null)
    const expected = [[marker.id,'yellow','reckless challenge']]
    if (t===0) expected.push([runner.id,'red','serious foul play'])
    for (const elapsed of [0,1,30]) {
      while (s.tick<2+elapsed) tick()
      assert.deepEqual(s.events.filter(e=>e.type==='card').map(e=>[e.playerId,e.color,e.reason]),expected)
      assert.equal(s.events.filter(e=>e.type==='whistle').length,1)
      assert.equal(marker.yellow,1)
      assert.equal(runner.red,t===0)
      assert.deepEqual(s.personnel[0].dismissed,t===0?[runner.id]:[])
      assert.deepEqual(s.personnel[1].cautions.map(c=>c.playerId),[marker.id])
      assert.deepEqual(s.stats.map(side=>[side.yellowCards,side.redCards]),[[0,Number(t===0)],[1,0]])
      assert.equal(s.stats[1].fouls,1)
      assert.deepEqual(s.discipline.cards,[])
    }
  }
})
