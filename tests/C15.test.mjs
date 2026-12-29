import test from 'node:test'
import assert from 'node:assert/strict'
import { createSound } from '../sound/index.mjs'

// Record actual scheduled sources. Buffer generation runs unchanged in Node.
function installAudio(t) {
  const previous = globalThis.AudioContext
  const contexts = []
  t.after(() => {
    if (previous === undefined) delete globalThis.AudioContext
    else globalThis.AudioContext = previous
  })
  function node(fields) {
    return { ...fields, connect(to) { this.output = to }, disconnect() { this.output = null } }
  }
  globalThis.AudioContext = class {
    state = 'suspended'
    currentTime = 3
    destination = {}
    starts = []
    closes = 0
    constructor() { contexts.push(this) }
    async resume() { this.state = 'running' }
    async close() { this.state = 'closed'; this.closes++ }
    createGain() {
      return node({ gain: { value: 1, setTargetAtTime(value) { this.value = value } } })
    }
    createStereoPanner() { return node({ pan: { value: 0 } }) }
    createBuffer(channels, length, sampleRate) {
      const data = Array.from({ length: channels }, () => new Float32Array(length))
      return { data, sampleRate, getChannelData: i => data[i] }
    }
    createBufferSource() {
      const starts = this.starts
      return node({
        loop: false, playbackRate: { value: 1 },
        start(when = 0) { this.when = when; starts.push(this) },
        stop() { this.stopped = true }
      })
    }
  }
  return contexts
}

// Only the read-only slice of a v1 snapshot used by the mixer.
function snapshot(...events) {
  return {
    matchId: 'm', tick: 600, attack: [1, -1], phase: 'live', score: [0, 0],
    players: [{ id: 'a', team: 0, pos: { x: -30, z: 15 } }],
    ball: { pos: { x: 2, y: 0.11, z: 0 } }, restart: null, events
  }
}

function event(n, type, fields) {
  return { id: 'm:' + n, type, tick: 600, ...fields }
}

test('each field sound and crowd cue plays once through duplicates, rewind and retry', async t => {
  const contexts = installAudio(t)
  const sound = createSound()
  assert.equal(await sound.unlock(), true)
  const [{ starts, currentTime }] = contexts
  const events = [
    event(1, 'kick', { kind: 'shot' }), event(2, 'touch'), event(3, 'tackle'),
    event(4, 'save'), event(5, 'net'), event(6, 'post'), event(7, 'whistle'),
    event(8, 'goal', { team: 0 }), event(9, 'restart', { kind: 'goalKick' })
  ]
  const state = snapshot(...events, ...structuredClone(events))
  const copy = structuredClone(state)
  sound.update(state, 0)
  assert.deepEqual(state, copy)
  const [bed, kick, rise, touch, tackle, save, gasp, net, post, gasp2, whistle, roar, miss] = starts
  assert.equal(starts.length, 13)
  assert.ok(bed.loop)
  assert.equal(bed.buffer.data.length, 2)
  assert.notDeepEqual(...bed.buffer.data)
  const field = [kick, touch, tackle, save, net, post, whistle]
  const crowd = [rise, gasp, gasp2, roar, miss]
  assert.equal(new Set([...field, rise, gasp, roar].map(s => s.buffer)).size, 10)
  assert.equal(gasp.buffer, gasp2.buffer)
  assert.equal(miss.buffer, gasp.buffer)
  for (const s of field) assert.equal(s.when, currentTime)
  for (const s of crowd) assert.ok(s.when > currentTime && s.when < currentTime + 0.25)
  assert.ok(new Set(crowd.map(s => s.when)).size > 1)
  for (const s of starts) {
    for (const data of s.buffer.data) {
      assert.ok(data.every(Number.isFinite))
      assert.ok(data.some(x => Math.abs(x) > 0.01))
    }
  }
  sound.update({ ...snapshot(), tick: 300 }, 1)
  sound.update(copy, 1)
  sound.update(snapshot(...events.toReversed()), 0)
  assert.equal(starts.length, 13)
  sound.dispose()
})

test('same-tick IDs and late arrivals remain audible with broadcast pan and depth', async t => {
  const contexts = installAudio(t)
  const sound = createSound()
  await sound.unlock()
  const [{ starts }] = contexts
  const near = event(2, 'touch', { playerId: 'a' })
  const far = event(3, 'touch', { pos: { x: 30, y: 1, z: -15 } })
  sound.update(snapshot(near, far), 0)
  sound.update(snapshot(near, far, event(1, 'touch', { tick: 590 })), 1)
  const [, left, right, ball] = starts
  assert.equal(starts.length, 4)
  assert.ok(left.output.pan.value < 0 && right.output.pan.value > 0)
  assert.ok(left.output.output.gain.value > right.output.output.gain.value)
  assert.ok(ball.output.pan.value > 0 && ball.output.pan.value < right.output.pan.value)
  assert.notEqual(left.playbackRate.value, right.playbackRate.value)
  sound.dispose()
})

test('confirmed events drive reactions, including second-half openings and misses', async t => {
  const contexts = installAudio(t)
  const sound = createSound()
  await sound.unlock()
  const [{ starts }] = contexts
  const state = { ...snapshot(), attack: [-1, 1], phase: 'goal', score: [2, 1] }
  state.ball.pos.x = -51
  sound.update(state, 1)
  assert.equal(starts.length, 1) // no inferred goal from ball, score or phase
  state.events.push(event(1, 'net'))
  sound.update(state, 1)
  assert.equal(starts.length, 2)
  state.events.push(event(2, 'kick', { team: 0, pos: { x: -38, z: 2 } }))
  sound.update(state, 1)
  assert.equal(starts.length, 4)
  state.restart = { kind: 'goalKick', team: 1, pos: { x: -47, z: 1 } }
  state.events.push(event(3, 'restart'))
  sound.update(state, 1)
  assert.equal(starts.length, 5)
  state.events.push(event(4, 'goal', { team: 1 }))
  sound.update(state, 1)
  sound.update(structuredClone(state), 1)
  assert.equal(starts.length, 6)
  assert.ok(starts[5].output.output.gain.value > starts[4].output.output.gain.value)
  sound.dispose()
})

test('one missed shot produces one gasp across award, ready, delivery and retries', async t => {
  const contexts = installAudio(t)
  const sound = createSound()
  await sound.unlock()
  const [{ starts }] = contexts
  const restart = { kind: 'goalKick', team: 1, pos: { x: 47, z: 1 } }
  const state = snapshot(event(1, 'whistle', { reason: 'goalLine', restart }))
  sound.update(state, 0)
  assert.equal(starts.length, 2) // ambience and whistle
  state.events.push(event(2, 'restart', { reason: 'goalKick', restart }),
    event(3, 'restart', { reason: 'ready', restart }))
  sound.update(state, 0)
  assert.equal(starts.length, 3)
  assert.ok(starts[2].when > contexts[0].currentTime)
  state.events.push(event(4, 'kick'), event(5, 'restart', { reason: 'taken', restart }))
  sound.update(state, 0)
  sound.update(structuredClone(state), 0)
  assert.equal(starts.length, 4)
  assert.equal(starts[3].when, contexts[0].currentTime)
  sound.dispose()
})

test('shootout decisions arrive on the whistle and trigger a single reaction', async t => {
  const contexts = installAudio(t)
  const sound = createSound()
  await sound.unlock()
  const [{ starts, currentTime }] = contexts
  const state = snapshot(event(1, 'whistle', { reason: 'penalty' }),
    event(2, 'whistle', { shootout: true, decision: 'goal', team: 0 }),
    event(3, 'whistle', { shootout: true, decision: 'miss', team: 1 }))
  sound.update(state, 0)
  sound.update(structuredClone(state), 0)
  assert.equal(starts.length, 6)
  const [, signal, goal, roar, miss, gasp] = starts
  assert.equal(signal.buffer, goal.buffer)
  assert.equal(goal.buffer, miss.buffer)
  assert.ok(roar.when > currentTime && gasp.when > currentTime)
  assert.ok(roar.output.output.gain.value > gasp.output.output.gain.value)
  sound.dispose()
})

test('unlock is lazy, handles unsupported browsers, and volume and disposal affect the whole mix', async t => {
  const contexts = installAudio(t)
  const sound = createSound()
  const Audio = globalThis.AudioContext
  delete globalThis.AudioContext
  assert.equal(await sound.unlock(), false)
  globalThis.AudioContext = Audio
  const old = event(1, 'whistle')
  sound.update(snapshot(old), 0)
  sound.setVolume(2)
  assert.equal(contexts.length, 0)
  assert.deepEqual(await Promise.all([sound.unlock(), sound.unlock()]), [true, true])
  assert.equal(contexts.length, 1)
  const [context] = contexts
  sound.update(snapshot(old, event(2, 'kick')), 0)
  const [bed, kick] = context.starts
  assert.equal(context.starts.length, 2)
  const master = bed.output.output
  assert.equal(kick.output.output.output, master)
  assert.equal(master.output, context.destination)
  assert.equal(master.gain.value, 1)
  sound.setVolume(-1)
  assert.equal(master.gain.value, 0)
  sound.setVolume(0.35)
  assert.equal(master.gain.value, 0.35)
  sound.dispose()
  sound.dispose()
  assert.equal(master.output, null)
  assert.ok(bed.stopped)
  assert.equal(context.closes, 1)
  assert.equal(await sound.unlock(), false)
  sound.update(snapshot(event(3, 'goal')), 0)
  assert.equal(context.starts.length, 2)
})
