import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import {createPitchside} from '../camera/pitchside.mjs'
import {createPractice} from '../integration/practice.mjs'
import {createReplay} from '../replay/index.mjs'
import {createStadium} from '../stadium/index.mjs'
import {playOpening} from '../sim-qa/opening.mjs'

test('Pitchside keeps the cutback, goal and post-goal net reaction in frame',async t=>{
  const drill = createPractice({seed:20260054})
  const frames = []
  function record(s) {
    if (s.tick%3===0 || s.phase!==frames.at(-1)?.phase) frames.push(structuredClone(s))
  }
  await playOpening(drill,'cutback',(_,s)=>record(s))
  const state = drill.getState()
  assert.equal(state.phase,'goal')
  assert.equal(state.tick,415)
  assert.equal(state.events.at(-1).playerId,'CBA-sar')
  while (state.tick<504) record(drill.step(null))
  const net = state.events.find(e=>e.type==='net')
  assert.equal(net.tick,421)
  assert.equal(net.part,'back')
  const camera = new THREE.PerspectiveCamera(20,16/9,.2,300)
  const lens = createPitchside(THREE,camera)
  const scene = new THREE.Scene()
  const stadium = createStadium(THREE,scene,{quality:'low'})
  t.after(stadium.dispose)
  const east = scene.getObjectByName('East net').geometry.attributes.position.array
  const rest = east.slice()
  for (const hz of [30,60,120]) {
    const replay = createReplay({seat:0,send:assert.fail})
    lens.reset()
    for (const frame of frames) replay.record(frame)
    const observed = new Set()
    let count = 0,peakX = 0,peakY = 0
    for (let i=0;i<3*hz;i++) {
      const frame = replay.sample(i*1000/hz)
      if (!frame) break
      count++
      lens.update(frame,1/hz)
      stadium.update(frame,1/hz,camera)
      const point = new THREE.Vector3().copy(frame.ball.pos).project(camera)
      assert.equal(camera.fov,42)
      assert.equal(camera.position.y,1.44)
      assert.ok(Math.max(Math.abs(point.x),Math.abs(point.y),Math.abs(point.z))<1)
      peakX = Math.max(peakX,Math.abs(point.x))
      peakY = Math.max(peakY,Math.abs(point.y))
      if (frame.tick===306) {
        assert.ok(frame.events.some(e=>e.kind==='cutback' && e.tick===305))
        observed.add('cutback')
      }
      if (frame.tick===415) {
        assert.deepEqual(frame.score,[1,0])
        assert.deepEqual(east,rest)
        observed.add('goal')
      }
      if (frame.tick===432) {
        assert.deepEqual(frame.events.find(e=>e.type==='net'),net)
        assert.notDeepEqual(east,rest)
        observed.add('net')
      }
    }
    assert.deepEqual([...observed],['cutback','goal','net'])
    assert.ok(count<3*hz)
    t.diagnostic(JSON.stringify({hz,count,peakX,peakY}))
    replay.dispose()
  }
})
