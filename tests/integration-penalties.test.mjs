import test from 'node:test'
import assert from 'node:assert/strict'
import {create,step} from '../integration/simulation.mjs'
import {present} from '../hud/presentation.mjs'
import {clubs} from '../roster/index.mjs'
import {matchFactory} from '../sim-qa/match.mjs'
import {command,place,launch,xy,xyz,radius} from '../sim-qa/support.mjs'

test('a dangerous slide in the area leads to a playable penalty and a single strike',async()=>{
  const {s,runner,marker,tick} = (await matchFactory(20260060))()
  place(runner,38.6,5)
  place(marker,40,5).vel = xy(-8)
  launch(s,xyz(38.86,radius,5))
  tick(undefined,{action:'slide',edge:'press'})
  assert.equal(marker.red,true)
  assert.equal(s.phase,'stoppage')
  assert.equal(s.restart.kind,'penalty')
  while (s.phase==='stoppage' && s.tick<90) tick()
  assert.equal(s.phase,'restart')
  tick({action:'shot',edge:'release',held:.5,aim:xy(.6,.8)})
  assert.equal(s.phase,'live')
  assert.equal(s.lastRestart.kind,'penalty')
  assert.equal(s.lastTouch.playerId,s.lastRestart.takerId)
  assert.equal(s.lastTouch.kind,'shot')
  assert.equal(s.ball.applied.length,1)
  assert.equal(s.events.filter(e=>e.type==='kick').length,1)
  assert.ok(s.ball.vel.x>0)
  while (s.phase==='live' && s.tick<120) tick()
  assert.equal(s.phase,'goal')
  assert.deepEqual(s.score,[1,0])
  assert.equal(s.events.filter(e=>e.type==='goal').length,1)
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
