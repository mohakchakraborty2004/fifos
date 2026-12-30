import { test } from 'node:test'
import assert from 'node:assert/strict'
import { samples } from '../contracts/samples.mjs'
import { VERSION, PROTOCOL_VERSION, RECONNECT_MS, TICK_HZ, REPLICATION_HZ } from '../contracts/index.mjs'
import { clubs, rosterVersion } from '../roster/index.mjs'

const { lobby, load, live, command, goal, restart, reconnect } = samples()

test('lobby and load agree with the roster and protocol', () => {
  assert.equal(VERSION,'1.0')
  assert.equal(lobby.v,PROTOCOL_VERSION)
  assert.equal(lobby.room.paired,true)
  assert.equal(load.room.paired,true)
  assert.deepEqual(lobby.room.seats.map(s => s.clubId), ['CBA','VGR'])
  assert.equal(load.rosterVersion,rosterVersion)
  assert.equal(load.room.matchId,live.matchId)
  assert.equal(load.seed,live.seed)
})

test('live has two full starting lineups, stable selections and a matching input', () => {
  assert.equal(TICK_HZ/REPLICATION_HZ,3)
  assert.equal(new Set(live.players.map(p => p.id)).size,22)
  for (const team of [0,1]) {
    const ids = live.players.filter(p => p.team === team).map(p => p.id)
    assert.equal(ids.length,11)
    assert.deepEqual(ids,clubs[team].xi)
    assert.ok(ids.includes(live.selected[team]) && ids.includes(live.nextSelected[team]))
  }
  assert.equal(command.matchId,live.matchId)
  assert.equal(command.tick,live.tick+1)
})

test('goal attributes a single score and event to the scorer', () => {
  const [event] = goal.events
  assert.equal(event.type,'goal')
  assert.equal(event.team,goal.players.find(p => p.id === event.playerId).team)
  assert.equal(goal.score[event.team],live.score[event.team]+1)
  assert.equal(goal.score[1-event.team],live.score[1-event.team])
})

test('restart gives kickoff to the conceding side and retains unique events', () => {
  assert.deepEqual(restart.score,goal.score)
  assert.equal(restart.restart.kind,'kickoff')
  assert.equal(restart.restart.team,1-goal.events[0].team)
  assert.equal(restart.players.find(p => p.id === restart.restart.takerId).team,restart.restart.team)
  assert.equal(new Set(restart.events.map(e => e.id)).size,2)
})

test('reconnect uses private envelopes and resumes from a known acknowledgement', () => {
  const [lost,resume,welcome,snap] = reconnect
  assert.equal(lost.until-lost.serverTime,RECONNECT_MS)
  assert.equal(snap.serverTime-lost.serverTime,500)
  assert.equal(welcome.seat,lost.seat)
  assert.notEqual(welcome.token,resume.token)
  assert.equal(snap.state.matchId,welcome.room.matchId)
  assert.equal(snap.ack,command.seq-1)
  for (const msg of [lobby,load,...reconnect]) {
    const {token,...publicData} = msg
    assert.equal(!!token,['resume','welcome'].includes(msg.type))
    assert.doesNotMatch(JSON.stringify(publicData),/"token":/)
  }
})

test('fixtures are plain JSON and independent across runs', () => {
  const copy = samples()
  assert.deepEqual(JSON.parse(JSON.stringify(copy)),copy)
  copy.live.players[0].attributes.control = -1
  assert.deepEqual(samples().live,live)
})
