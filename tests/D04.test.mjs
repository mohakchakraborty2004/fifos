import test from 'node:test'
import assert from 'node:assert/strict'
import { analyze, budgetMs, captureClient, captureWithPeer, replayScenarios, createSceneTracker, createServerProbe, summarize } from '../perf/index.mjs'

test('D04 median, nearest-rank p95 and empty/invalid samples', () => {
  const values = Array.from({ length: 20 }, (_, i) => 20 - i)
  assert.deepEqual(summarize(values), { n: 20, median: 10.5, p95: 19, max: 20, mean: 10.5 })
  assert.equal(values[0], 20)
  assert.equal(summarize([2, 0, 9]).median, 2)
  assert.equal(summarize([]), null)
  for (const bad of [NaN, -1, Infinity]) assert.throws(() => summarize([bad]), RangeError)
})

function state(overrides = {}) {
  const players = Array.from({ length: 22 }, (_, i) => ({
    team: i % 2, pos: { x: 41, z: i - 11 }, vel: { x: -6, z: 0 }
  }))
  return { matchId: 'm', seed: 2, players, tick: 1, attack: [1, -1], period: 1,
    phase: 'live', possession: 0, ball: { vel: { x: -7 } }, ...overrides }
}

test('D04 corner needs a crowded box at the correct end and expires after 3s', () => {
  const track = createSceneTracker()
  const restart = { kind: 'corner', pos: { x: 52.5, z: 34 } }
  assert.equal(track(state({ phase: 'restart', restart })).crowdedCorner, true)
  assert.equal(track(state({ tick: 181 })).crowdedCorner, true)
  assert.equal(track(state({ tick: 182 })).crowdedCorner, false)
  restart.pos.x *= -1
  assert.equal(track(state({ tick: 183, phase: 'restart', restart })).crowdedCorner, false)
})

test('D04 counter needs a live turnover, runners and forward ball movement', () => {
  const track = createSceneTracker()
  track(state())
  track(state({ tick: 2, possession: null }))
  const s = state({ tick: 3, possession: 1 })
  const before = structuredClone(s)
  assert.equal(track(s).fastCounter, true)
  assert.deepEqual(s, before)
  assert.equal(track({ ...s, tick: 4, ball: { vel: { x: 9 } } }).fastCounter, false)
  assert.equal(track({ ...s, tick: 5, players: s.players.slice(0, 2) }).fastCounter, false)
  assert.equal(track({ ...s, tick: 304 }).fastCounter, false)
  assert.equal(track(state({ period: 2, tick: 305, attack: [-1, 1] })).fastCounter, false)
})

test('D04 times the whole loop tick and both encodes without changing B05 calls', () => {
  let ms = 0
  const probe = createServerProbe(() => ms)
  const s = state()
  const inputs = [null, null]
  const connected = [true, true]
  const forwarded = []
  const options = { testMode: true, onStepMs(ms) { forwarded.push(ms) } }
  const deps = probe.wrap({
    createLoop: opts => opts, options,
    simulation: { step(...args) {
      assert.deepEqual(args, [s, inputs, connected])
      ms += 4
      return s
    } },
    codec: { encodeSnapshot(...args) {
      assert.deepEqual(args, [s, null, 2, 123])
      ms += 1
      return 'encoded'
    } }
  })
  assert.equal(deps.options.testMode, true)
  const loop = deps.createLoop({ step(dt, tick) {
    assert.equal(dt, 1 / 60)
    assert.equal(tick, 1)
    assert.equal(deps.simulation.step(s, inputs, connected), s)
    deps.options.onStepMs(4)
    for (let i = 0; i < 2; i++) {
      assert.equal(deps.codec.encodeSnapshot(s, null, 2, 123), 'encoded')
    }
    ms += 3
    return 7
  } })
  assert.equal(loop.step(1 / 60, 1), 7)
  assert.deepEqual(forwarded, [4])
  const [sample] = probe.ticks
  assert.equal(sample.totalMs, 9)
  assert.equal(sample.simMs, 4)
  assert.equal(sample.encodeMs, 2)
  assert.equal(sample.encodes, 2)
  assert.equal(sample.players, 22)
  assert.equal('state' in sample, false)
  const fail = deps.createLoop({ step() { throw new Error('test step') } })
  assert.throws(() => fail.step(), /test step/)
  assert.equal(probe.ticks.length, 1)
})

test('D04 separates 60 Hz ticks from frame intervals, excludes warm-up and other rooms', () => {
  const ticks = Array.from({ length: 185 }, (_, i) => ({
    matchId: 'm', tick: i, players: 22, start: i * budgetMs,
    totalMs: 6, simMs: 3, encodeMs: 0, encodes: 0, fastCounter: i >= 183
  }))
  Object.assign(ticks[181], { totalMs: 21, simMs: 18 })
  Object.assign(ticks[183], { totalMs: 25, encodes: 2, encodeMs: 17 })
  ticks.push({ matchId: 'x', tick: 181 })
  const frames = [0, 180, 180, 183].map((tick, i) => ({
    matchId: 'm', tick, intervalMs: [99, 10, 10, 30][i], callbackMs: 5, previousCallbackMs: 20, calls: 42,
    width: 1920, height: 1080, triangles: 500, instancedTriangles: 200
  }))
  const report = analyze({ ticks }, { frames, quality: 'low', errors: { RATE_LIMITED: 4 } })
  assert.equal(report.quality, 'low')
  assert.deepEqual(report.buffers, ['1920x1080'])
  assert.deepEqual(report.protocolErrors, { RATE_LIMITED: 4 })
  assert.ok(Math.abs(report.serverHz - 60) < 1e-8)
  const { all, fastCounter, crowdedCorner } = report.results
  assert.equal(all.server.totalMs.n, 4)
  assert.equal(all.server.replicationMs.n, 1)
  assert.equal(all.server.nonReplicationMs.n, 3)
  assert.equal(all.client.triangles.median, 500)
  assert.equal(all.client.instancedTriangles.median, 200)
  assert.deepEqual(all.server.slowTicksByMajorityCost, { simulation: 1, encoding: 1, otherOrMixed: 0 })
  assert.equal(all.client.slowFramesWithLongCallback, 1)
  assert.equal(all.client.intervalMs.overBudget, 1)
  assert.equal(all.client.intervalMs.n, 3)
  assert.ok(Math.abs(all.client.fps - 60) < 1e-8)
  assert.equal(fastCounter.client.intervalMs.p95, 30)
  assert.equal(crowdedCorner.client.intervalMs, null)
  assert.equal(crowdedCorner.server.totalMs, null)
  delete ticks[181].simMs
  assert.throws(() => analyze({ ticks }, { frames }), /onStepMs/)
  assert.throws(() => analyze({ ticks: [] }, { frames }), /No matching/)
  assert.throws(() => analyze({ ticks }, { frames: [] }), /one rendered/)
})

test('D04 browser automation is local only', async () => {
  for (const run of [captureClient, captureWithPeer, replayScenarios]) {
    await assert.rejects(run({}, { url: 'https://example.com' }), /loopback/)
  }
  await assert.rejects(captureClient({}, { url: 'http://localhost', quality: 'invalid' }), /quality/)
})
