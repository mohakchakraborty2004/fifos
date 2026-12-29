import test from 'node:test'
import assert from 'node:assert/strict'
import {step} from '../integration/simulation.mjs'
import {matchFactory} from '../sim-qa/match.mjs'
import {command,place,xy} from '../sim-qa/support.mjs'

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
