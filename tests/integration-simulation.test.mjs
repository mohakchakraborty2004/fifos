import test from 'node:test'
import assert from 'node:assert/strict'
import { clubs } from '../roster/index.mjs'
import { create, step, lobbyMessage } from '../integration/simulation.mjs'
import { createPractice } from '../integration/practice.mjs'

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
