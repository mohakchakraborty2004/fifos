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

test('seed 42 outside finish at 20 Hz plays the first net strike and no settling grazes', async t => {
  const contexts = installAudio(t)
  const sound = createSound()
  await sound.unlock()
  const [{ starts }] = contexts
  // B08 outside, goal at 237. B02 reports normal speeds, including two hits on tick 285.
  const hits = [
    [248, 0.085440102877641, 9.128972233509392, 1.7426153134123525],
    [283, 0.9847238186573651, 0.03238289957138538, 0.8015881019154091],
    [285, 0.5559044474381217, 0.0005915587355884645, 0.7939135312116354],
    [285, 0.9107471637254144, 0.000010699634870957413, 0.7935379596611443],
    [286, 0.2494851804242663, 9.117610522751573e-8, 0.7934867960697557]
  ].map(([tick, t, speed, z], i) => event(10 + i, 'net', {
    tick, t, speed, part: 'back', normal: { x: -1, y: 0, z: 0 },
    pos: { x: 54.44, y: i ? 0.11 : 0.11453762584027521, z }
  }))
  const goal = event(9, 'goal', { tick: 237, team: 0 })
  const frame = tick => ({ ...snapshot(goal, ...hits.filter(e => e.tick <= tick)), tick })
  for (let tick = 237; tick <= 321; tick += 3) {
    const state = frame(tick)
    const copy = structuredClone(state)
    sound.update(state, 0)
    assert.deepEqual(state, copy)
    sound.update(copy, 0)
    assert.equal(starts.length, tick < 249 ? 2 : 3, 'confirmed tick ' + tick)
  }
  const [bed, roar, net] = starts
  assert.ok(bed.loop && roar.when > net.when)
  assert.equal(net.buffer.data[0].length / net.buffer.sampleRate, 0.54)
  assert.equal(net.output.pan.value, 54.44 / 62)
  assert.equal(net.output.output.gain.value, 0.71 + 0.21 * hits[0].pos.z / 34)
  // A paused frame, a seek and the subsequent live snapshot cannot re-arm a hit.
  for (const tick of [285, 285, 246, 252, 288, 321, 330]) sound.update(frame(tick), 0)
  assert.equal(starts.length, 3)
  sound.dispose()
})

test('one light rustle per patch preserves distinct net strikes, pan, depth and volume', async t => {
  const contexts = installAudio(t)
  const sound = createSound()
  await sound.unlock()
  const [{ starts }] = contexts
  const hit = (id, speed, x = 54.44, z = 0, part = 'back') =>
    event(id, 'net', { speed, part, pos: { x, y: 1, z } })
  const roll = hit(1, 0.4762710915818156)
  sound.update(snapshot(hit(2, 0.2), roll, hit(3, 0.007960729462386976), hit(4, 0.3)), 0)
  assert.equal(starts.length, 2)
  const light = starts[1].output.output.gain.value
  assert.ok(light > 0 && light < 0.15)
  sound.update(snapshot(hit(4, 0.3), hit(2, 0.2), roll), 0)
  assert.equal(starts.length, 2)
  const strong = hit(5, 41.12216809955784, -54.44, 2.4190697674418593)
  const side = hit(6, 4.778522232496929, -54.10995703075002, 3.72, 'side')
  sound.update(snapshot(strong, side, hit(7, 12), hit(8, 12)), 0)
  assert.equal(starts.length, 6)
  const [bed, rustle, back, panel, east, second] = starts
  const level = source => source.output.output.gain.value
  assert.ok(light < level(panel) && level(panel) < level(back))
  assert.ok(level(back) > level(east))
  assert.equal(level(east), level(second))
  assert.ok(back.output.pan.value < 0 && east.output.pan.value > 0)
  const master = bed.output.output
  assert.equal(east.output.output.output, master)
  sound.setVolume(0)
  assert.equal(master.gain.value, 0)
  sound.setVolume(0.6)
  assert.equal(master.gain.value, 0.6)
  // The cluster has the gain of its strongest rustle alone.
  sound.update(snapshot(hit(9, roll.speed)), 0)
  assert.equal(level(starts.at(-1)), level(rustle))
  // Separate patches and older late arrivals keep their own light rustles.
  sound.update(snapshot(hit(10, 0.4), hit(11, 0.4, 54.44, 1), { ...hit(12, 0.4), tick: 596 }), 0)
  assert.equal(starts.length, 10)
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

// Seed 42, confirmed right-foot pass. Only the live view's timing is variable.
const split = { playerId: 'CBA-osk', tick: 960, t: 0.2939966751800226 }
function passFrame(tick = 960, marker = split) {
  const pos = { x: 2.41839, y: 0.11, z: 0.4874 }
  const lastTouch = tick < marker.tick ? null : {
    ...marker, pos, team: 0, foot: 'R', kind: 'pass', deliberate: true, save: false
  }
  return {
    ...snapshot(), tick, period: 1, selected: ['CBA-sul', 'VGR-ves'], lastTouch,
    ball: { pos, vel: { x: -6, y: 0, z: 7.74 } },
    events: lastTouch ? [event(marker.tick, 'kick', lastTouch)] : []
  }
}

async function liveSound(t) {
  const contexts = installAudio(t)
  const sound = createSound()
  t.after(sound.dispose)
  await sound.unlock()
  const [ctx] = contexts
  t.mock.method(performance, 'now', () => ctx.currentTime * 1000)
  const at = ms => { ctx.currentTime = ms / 1000 }
  at(0)
  const confirm = (state, mode = 'online') => sound.update(state, 1, mode)
  confirm(passFrame(957), 'restore')
  assert.ok(ctx.starts[0].loop)
  at(50)
  return { sound, confirm, at, effects: () => ctx.starts.slice(1) }
}

test('paired 120 Hz pass waits through repeated draws and confirmed retries until the crossing', async t => {
  const { sound, confirm, at, effects } = await liveSound(t)
  const state = passFrame()
  const before = structuredClone(state)
  const timing = { splitTouch: { ...split }, ballTick: 951 }
  confirm(state)
  confirm(structuredClone(state))
  sound.present(passFrame(957), {})
  sound.present(state, timing)
  sound.present(state, timing)
  assert.deepEqual(state, before)
  const newer = passFrame(966)
  at(150)
  confirm(newer)
  sound.present(state, {}) // Older sampled tick must not release on marker loss.
  timing.ballTick = 959.0
  sound.present(newer, timing)
  assert.deepEqual(effects(), [])
  sound.setVolume(0.35)
  at(192)
  timing.ballTick = 959.5
  sound.present(newer, timing)
  sound.present(newer, timing)
  confirm(structuredClone(newer))
  assert.equal(effects().length, 1)
  const [kick] = effects()
  assert.equal(kick.when, 0.192)
  assert.equal(kick.output.pan.value, state.lastTouch.pos.x / 62)
  assert.equal(kick.output.output.output.gain.value, 0.35)
})

test('legacy/offline, selected on either endpoint, and airborne kicks stay immediate', async t => {
  const { sound, confirm, effects } = await liveSound(t)
  for (const kind of ['offline', 'selected', 'handoff', 'air']) {
    const prev = passFrame(957)
    const s = passFrame()
    s.events[0].id += kind
    if (kind === 'selected') prev.selected[0] = s.selected[0] = split.playerId
    if (kind === 'handoff') prev.selected[0] = split.playerId
    if (kind === 'air') s.ball.vel.y = 1
    confirm(prev)
    if (kind === 'offline') sound.update(s, 1)
    else confirm(s)
    sound.present(s, { splitTouch: split, ballTick: 951 })
  }
  assert.deepEqual(effects().map(s => s.when), [0.05, 0.05, 0.05, 0.05])
})

for (const kind of ['unsplit', 'selection cut', 'sparse draw']) {
  test(kind + ' releases once on the first applicable draw', async t => {
    const { sound, confirm, at, effects } = await liveSound(t)
    confirm(passFrame())
    const timing = { splitTouch: split, ballTick: 951 }
    const next = passFrame(963)
    if (kind === 'selection cut') {
      sound.present(passFrame(), timing)
      next.selected[0] = split.playerId
    }
    confirm(next)
    if (kind === 'sparse draw') timing.ballTick = 962
    else delete timing.splitTouch
    assert.deepEqual(effects(), [])
    at(90)
    sound.present(next, timing)
    sound.present(next, timing)
    assert.deepEqual(effects().map(s => s.when), [0.09])
  })
}

for (const kind of ['pause/replay', 'reconnect', 'missing draws', 'different marker', 'new touch']) {
  test(kind + ' cancels the pass without rearming its ID', async t => {
    const { sound, confirm, at, effects } = await liveSound(t)
    const s = passFrame()
    confirm(s)
    if (kind !== 'missing draws') sound.present(s, { splitTouch: split, ballTick: 951 })
    if (kind === 'pause/replay') sound.present()
    if (kind === 'reconnect') {
      const restored = passFrame()
      restored.events[0].id += '-unseen'
      confirm(restored, 'restore')
      confirm(restored)
    }
    if (kind === 'different marker') {
      sound.present(s, { splitTouch: { ...split, t: 0.6 }, ballTick: 960 })
    }
    if (kind === 'new touch') {
      const next = passFrame(963)
      next.lastTouch = { ...next.lastTouch, tick: 963, kind: 'tackle' }
      confirm(next)
    }
    at(kind === 'missing draws' ? 301 : 100)
    confirm(s)
    sound.present(s, { splitTouch: split, ballTick: 960 })
    sound.present(s, {})
    assert.deepEqual(effects(), [])
  })
}

test('rapid second pass replaces a held impact without delaying the whistle or crowd', async t => {
  const { sound, confirm, at, effects } = await liveSound(t)
  const s = passFrame()
  s.lastTouch.pos.x = 40
  s.events.push(event(42, 'whistle', { tick: 960 }))
  confirm(s)
  assert.equal(effects().length, 2)
  const [rise, whistle] = effects()
  assert.ok(rise.when > 0.05 && rise.when < 0.28)
  assert.equal(whistle.when, 0.05)
  const second = { ...split, tick: 963, t: 0.2 }
  const next = passFrame(963, second)
  at(80)
  confirm(next)
  sound.present(next, { splitTouch: second, ballTick: 961 })
  assert.equal(effects().length, 2)
  at(100)
  sound.present(next, { splitTouch: second, ballTick: 962.2 })
  confirm(s)
  sound.present(s, {})
  assert.equal(effects().length, 3)
  assert.equal(effects()[2].when, 0.1)
  assert.equal(effects()[2].output.pan.value, next.lastTouch.pos.x / 62)
})

test('late pass history consumes the kick ID and keeps its crowd response on confirmation', async t => {
  const { sound, confirm, effects } = await liveSound(t)
  const late = passFrame(966)
  late.lastTouch.pos.x = 40
  confirm(late)
  confirm(passFrame())
  sound.present(late, {})
  assert.equal(effects().length, 1)
  assert.ok(effects()[0].when > 0.05 && effects()[0].when < 0.28)
})
