import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRenderBudget} from '../integration/render-budget.mjs'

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
