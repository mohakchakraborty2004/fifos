import test from 'node:test'
import assert from 'node:assert/strict'
import {step} from '../integration/simulation.mjs'
import {createMatch} from '../host/match.mjs'
import {createLoop} from '../runtime/index.mjs'
import {encodeSnapshot} from '../sync/index.mjs'
import {matchFactory} from '../sim-qa/match.mjs'
import {command,place,xy} from '../sim-qa/support.mjs'

test('paired movement samples preserve both sprints and acknowledge only real inputs',async t=>{
  t.mock.timers.enable({apis:['Date'],now:100000})
  const make = await matchFactory(42)
  function run(batch) {
    const {s,runner,marker} = make()
    // Both players have open space and remain the nearest on their teams.
    place(runner,-4,0).facing = xy(-1)
    place(marker,4,0).facing = xy(1)
    const ack = []
    let loop
    const host = createMatch({
      config:{},simulation:{create:()=>s,step},codec:{encodeSnapshot},
      seats:[{socket:1},{socket:2}],createLoop(options){return loop=createLoop(options)},
      send(socket,packet) { ack[socket-1]=packet.ack },
      changed:assert.fail,failed:assert.fail
    })
    for (let i=0;i<120;i++) {
      if (i%batch===0) {
        for (let seq=i+1;seq<=i+batch;seq++) for (const seat of [0,1]) {
          host.input(seat,command(s,seat,{seq,tick:seq,move:xy(seat?1:-1),sprint:true}))
        }
      }
      loop.advance(1/60)
      t.mock.timers.tick(17)
      assert.deepEqual(s.selected,[runner.id,marker.id])
      if (s.tick%3===0) {
        const consumed = Math.ceil(s.tick/batch)*batch
        assert.deepEqual(ack,[consumed,consumed])
      }
    }
    assert.deepEqual(s.events,[])
    assert.ok(-runner.pos.x-4>11 && marker.pos.x-4>11)
    t.diagnostic(`Batch ${batch}: home ${(-runner.pos.x-4).toFixed(4)} m, away ${(marker.pos.x-4).toFixed(4)} m`)
    host.stop()
    return s
  }
  assert.deepEqual(run(1),run(2))
})

test('only an unchanged live selection can use a movement gap, without affecting selection or actions',async()=>{
  const make = await matchFactory(42)
  for (const seat of [0,1]) {
    const {s,teams} = make()
    const id = s.selected[seat]
    const carry = [null,null]
    const move = xy(seat?1:-1)
    carry[seat] = {playerId:id,move,sprint:true}
    const idle = [null,null]
    const connected = [true,true]
    const run = (input=idle,online=connected,gap=undefined) => {
      const state = structuredClone(s)
      step(state,input,online,gap)
      return state
    }
    const p = state => state.players.find(player=>player.id===id)
    const real = action => {
      const inputs = [null,null]
      inputs[seat] = command(s,seat,action)
      return inputs
    }
    const held = run(idle,connected,carry)
    assert.deepEqual(p(held),p(run(real({move,sprint:true}))))
    assert.notDeepEqual(p(held).vel,p(run()).vel)
    assert.deepEqual(held.nextSelected,run().nextSelected)
    assert.deepEqual(held.events,[])
    for (const input of [real({}),real({action:'switch',edge:'press'})]) {
      assert.deepEqual(run(input,connected,carry),run(input))
    }
    const offline = [...connected]
    offline[seat] = false
    assert.deepEqual(run(idle,offline,carry),run(idle,offline))
    // Host saw the old ID at tick start, then C13 selects a closer player.
    const nearer = teams[seat][5]
    place(nearer,seat?3:-3,0)
    const switched = run(idle,connected,carry)
    assert.equal(switched.selected[seat],nearer.id)
    assert.deepEqual(switched,run())
  }
})
