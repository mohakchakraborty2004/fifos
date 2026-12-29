import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRenderBudget,createLowBudget} from '../integration/render-budget.mjs'

test('sustained 300–433 ms online High adapts even after resolution reduction',()=>{
  const observe = createRenderBudget()
  const repeated = [300,433,350,417]
  assert.deepEqual(repeated.map(observe),[undefined,undefined,undefined,'reduce'])
  assert.deepEqual(repeated.map(observe),[undefined,undefined,undefined,'low'])
  for (const gap of [16,17,17,350,417,300,433,900,900]) assert.equal(observe(gap),undefined)
})

test('interleaved fast callbacks cannot hide long frames, a single stall does not demote',()=>{
  const observe = createRenderBudget()
  for (const ms of [2400,17,40,90,25,120,117,185,170,155]) assert.equal(observe(ms),undefined)
  assert.equal([300,16,433,16,350,17,417].map(observe).at(-1),'reduce')
  assert.equal([350,17,433,17,300,17,300].map(observe).at(-1),'low')
  const newRoom = createRenderBudget()
  assert.equal(newRoom(5200),undefined)
  assert.equal(newRoom(17),undefined)
  assert.equal(newRoom(1200),'reduce')
})

test('software Low requires two slow windows and excludes unsampled pacing time',()=>{
  let t = 0
  const b = createLowBudget()
  function frame(ms) {
    b.submitted(t)
    const switched = b.sample(t+=ms)
    assert.equal(b.sample(t+=700),false)
    return switched
  }
  for (const ms of [301,235,397,210,251,300,305]) assert.equal(frame(ms),false)
  assert.equal(b.direct,false)
  assert.equal(frame(310),true)
  b.interrupt()
  for (const ms of [15,14,16,910,721,802,900]) assert.equal(frame(ms),false)
  assert.equal(b.direct,true)
  assert.equal(createLowBudget().direct,false)
})

test('interrupted live samples discard the gap and partial software windows',()=>{
  const b = createLowBudget()
  function slow() {
    b.submitted(5000)
    return b.sample(5900)
  }
  for (let i=0;i<5;i++) {
    assert.deepEqual([slow(),slow(),slow()],[false,false,false])
    b.submitted(6000)
    b.interrupt()
    assert.equal(b.sample(10000),false)
  }
  assert.deepEqual([slow(),slow(),slow(),slow()],[false,false,false,true])
})
