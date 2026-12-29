import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { baselinePad, captureBaseline, captureRun, compareFrame, measureSequence } from '../visual-qa/index.mjs'

// Arithmetic and evidence handling only. No visual acceptance result.
const frame = { width: 1344, height: 752 }

test('midfield measurements scale into preview pixels and retain signed errors', () => {
  const { comparison, coverageM } = compareFrame('midfield', frame, {
    spot: [640, 420], circleX: [400, 880], circleY: [360, 500],
    grassY: 224, near: [560, 640], ball: [200, 200]
  })
  assert.equal(comparison.spotX.delta, -5)
  assert.equal(comparison.spotY.delta, 3)
  assert.equal(comparison.circleWidth.delta, -9)
  assert.equal(comparison.circleHeight.delta, 1)
  assert.equal(comparison.grassY.delta, 2)
  assert.deepEqual(comparison.nearHeight, { min: 14, max: 18, engine: 20, delta: 4 })
  assert.equal(comparison.farHeight.delta, null)
  assert.equal(comparison.ballX, undefined)
  assert.ok(Math.abs(coverageM - 51.24) < 1e-8)
})

test('left box uses active content coordinates and has no inferred seek time', () => {
  const result = compareFrame('leftBox', { width: 1920, height: 1080 }, {
    ball: [768, 432], far: [240, 304]
  })
  assert.match(result.source, /time unknown/)
  assert.equal(result.comparison.ballX.engine, 192)
  assert.equal(result.comparison.ballY.engine, 108)
  assert.equal(result.comparison.farHeight.delta, 0.5)
  assert.equal(result.coverageM, null)
})

test('rejects mismatched crops, offscreen readings and reversed spans', () => {
  assert.throws(() => compareFrame('leftBox', frame, {}), /multiple/)
  assert.throws(() => compareFrame('midfield', frame, { spot: [-1, 200] }), /Outside/)
  assert.throws(() => compareFrame('midfield', frame, { far: [440, 300] }), /Order/)
  assert.throws(() => compareFrame('heldOut', frame, {}), /Unknown/)
})

test('sequence readings separate obscured samples from unjudged frames', () => {
  assert.deepEqual(measureSequence({
    pass: [10, 11.25], turn: [30, 30.5], ball: [null, true, true, false]
  }), {
    passSeconds: 1.25, turnSeconds: 0.5, visible: 2, judged: 3, unknown: 1, visibleFraction: 2 / 3
  })
  const unknown = measureSequence({ ball: [null] })
  assert.equal(unknown.passSeconds, null)
  assert.equal(unknown.turnSeconds, null)
  assert.equal(unknown.visibleFraction, null)
  assert.throws(() => measureSequence({ turn: [1, 1] }), /increasing/)
  assert.throws(() => measureSequence({ ball: ['lost'] }), /sample/)
})

test('a missed delta invalidates capture and preserves the original directory', async t => {
  const root = await mkdtemp(join(tmpdir(), 'd03-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const options = { directory: join(root, 'first'), build: 'unit', scenario: 'lost update' }
  const page = Object.assign(new EventEmitter(), { video: () => null })
  let closed = false
  const browser = { newContext: async () => ({ newPage: () => page, close: () => { closed = true } }) }
  await assert.rejects(captureRun(browser, options, async (page, capture) => {
    const socket = Object.assign(new EventEmitter(), { url: () => 'ws://localhost/ws' })
    page.emit('websocket', socket)
    const send = msg => socket.emit('framereceived', { payload: JSON.stringify({ v: 1, ...msg }) })
    send({ type: 'snapshot', state: { matchId: 'm', tick: 3, phase: 'live' } })
    send({ type: 'delta', matchId: 'm', baseTick: 6, tick: 9, patch: {} })
    await capture('midfield')
  }), /synchronized/)
  assert.ok(closed)
  assert.deepEqual(await readdir(options.directory), [])
  await assert.rejects(captureRun(browser, options, async () => {}), { code: 'EEXIST' })
})

test('fixed pad routes preserve release timing, full analog range and input isolation', () => {
  for (const [mode, button, press, release] of [
    ['drill', 3, 3, 45], ['drill', 2, 263, 305], ['drill', 1, 337, 379],
    ['offline', 2, 190, 245], ['offline', 2, 594, 595], ['recovery', 2, 79, 80]
  ]) {
    assert.equal(baselinePad(mode, press - 1).buttons[button], undefined)
    for (let tick = press; tick < release; tick++) {
      const pad = baselinePad(mode, tick)
      assert.ok(pad.buttons[button].pressed)
      assert.ok(Math.hypot(...pad.axes.slice(0, 2)) <= 1 + 1e-12)
    }
    assert.equal(baselinePad(mode, release).buttons[button], undefined)
  }
  const pad = baselinePad('drill', 304)
  assert.ok(pad.buttons[5].pressed)
  pad.axes.fill(0)
  assert.deepEqual(baselinePad('drill', 304).axes, baselinePad('drill', 305).axes)
  assert.ok(baselinePad('drill', 305).axes[3] < 0)
  assert.throws(() => baselinePad('unknown', 0), /Unknown/)
})

test('baseline requires a recorded revision and an explicit quality choice', async () => {
  await assert.rejects(captureBaseline(null, { mode: 'drill', tier: 'high' }), /Specify build/)
  await assert.rejects(captureBaseline(null, { mode: 'offline', build: 'unit' }), /graphics tier/)
})
