/** D04 offline analysis. All durations in milliseconds. */
import { summarize, createSceneTracker } from './metrics.mjs'

export { captureClient, installClientProbe } from './browser.mjs'
export { scenarioClips, replayScenarios } from './scenarios.mjs'
export { captureWithPeer } from './peer.mjs'
export const budgetMs = 1000 / 60
export const scenes = ['all', 'crowdedCorner', 'fastCounter']

export { summarize, createSceneTracker }

/** Wrap B05 dependencies at construction. Preserve the host's onStepMs callback.
 * @param {() => number} [now] Monotonic milliseconds.
 */
export function createServerProbe(now = () => performance.now()) {
  const ticks = []
  const trackers = new Map()
  const matches = []
  let active
  function wrap({ simulation, codec, createLoop, options, ...rest }) {
    return {
      ...rest,
      options: { ...options, onStepMs(durationMs) {
        if (active) active.simMs = durationMs
        options?.onStepMs?.(durationMs)
      } },
      createLoop(options) {
        return createLoop({ ...options, step(...args) {
          const start = now()
          active = { start, encodeMs: 0, encodes: 0 }
          try {
            const result = options.step(...args)
            const totalMs = now() - start
            if (active.state) {
              const { state, ...row } = active
              if (!trackers.has(state.matchId)) {
                trackers.set(state.matchId, createSceneTracker())
                const { matchId, settings, clubs } = state
                matches.push(structuredClone({ matchId, settings, clubs }))
              }
              ticks.push({ ...row, totalMs, ...trackers.get(state.matchId)(state) })
            }
            return result
          } finally {
            active = undefined
          }
        } })
      },
      simulation: { ...simulation, step(state, ...args) {
        if (active) active.state = state
        return simulation.step(state, ...args)
      } },
      codec: { ...codec, encodeSnapshot(...args) {
        const start = now()
        const result = codec.encodeSnapshot(...args)
        if (active) {
          active.encodeMs += now() - start
          active.encodes++
        }
        return result
      } }
    }
  }
  return { wrap, ticks, matches }
}

function timing(rows, key) {
  const values = rows.map(r => r[key])
  const stats = summarize(values)
  return stats && { ...stats, overBudget: values.filter(x => x > budgetMs).length }
}

/** Join rendered frames to their latest received authoritative tick. The two
 * distributions are sampled independently, never weighted by one another.
 * @param {object} server
 * @param {object} client
 * @param {number} [warmupTicks] Per-match warm-up from first measured frame.
 */
export function analyze(server, client, warmupTicks = 180) {
  const first = client.frames[0]
  if (!first || client.frames.some(f => f.matchId !== first.matchId)) {
    throw new Error('Capture one rendered match per run')
  }
  const last = client.frames.at(-1)
  const ticks = server.ticks.filter(t => t.matchId === first.matchId &&
    t.tick >= first.tick + warmupTicks && t.tick <= last.tick)
  if (ticks.some(t => !Number.isFinite(t.simMs))) throw new Error('Missing B05 onStepMs timing')
  const byTick = new Map(ticks.map(t => [t.tick, t]))
  const frames = client.frames.filter(f => byTick.has(f.tick))
  if (!frames.length || ticks.length < 2) throw new Error('No matching ticks after warm-up')
  const results = {}
  for (const scene of scenes) {
    const include = t => scene === 'all' || t[scene]
    const work = ticks.filter(include)
    const draws = frames.filter(f => include(byTick.get(f.tick)))
    const intervalMs = timing(draws, 'intervalMs')
    const totalMs = timing(work, 'totalMs')
    const slow = work.filter(t => t.totalMs > budgetMs)
    const majority = slow.map(t => {
      if (t.simMs > t.totalMs / 2) return 'simulation'
      if (t.encodeMs > t.totalMs / 2) return 'encoding'
      return 'otherOrMixed'
    })
    results[scene] = {
      client: {
        intervalMs, fps: intervalMs ? 1000 / intervalMs.mean : null,
        callbackMs: summarize(draws.map(f => f.callbackMs)),
        calls: summarize(draws.map(f => f.calls)),
        triangles: summarize(draws.flatMap(f => f.triangles ?? [])),
        instancedTriangles: summarize(draws.flatMap(f => f.instancedTriangles ?? [])),
        slowFramesWithLongCallback: draws.filter(f =>
          f.intervalMs > budgetMs && f.previousCallbackMs > budgetMs).length
      },
      server: {
        slowTicksByMajorityCost: {
          simulation: majority.filter(c => c === 'simulation').length,
          encoding: majority.filter(c => c === 'encoding').length,
          otherOrMixed: majority.filter(c => c === 'otherOrMixed').length
        },
        replicationMs: timing(work.filter(t => t.encodes), 'totalMs'),
        nonReplicationMs: timing(work.filter(t => !t.encodes), 'totalMs'),
        totalMs, simulationMs: summarize(work.map(t => t.simMs)),
        encodeMsPerReplicationTick: summarize(work.filter(t => t.encodes).map(t => t.encodeMs)),
        otherMs: summarize(work.map(t => Math.max(0, t.totalMs - t.simMs - t.encodeMs)))
      }
    }
  }
  const match = server.matches?.find(m => m.matchId === first.matchId)
  return {
    settings: match?.settings, clubs: match?.clubs,
    revision: server.revision, matchId: first.matchId, seed: ticks[0].seed,
    budgetMs, warmupTicks, firstTick: ticks[0].tick, lastTick: ticks.at(-1).tick,
    serverHz: 1000 * (ticks.length - 1) / (ticks.at(-1).start - ticks[0].start),
    quality: client.quality, protocolErrors: client.errors,
    buffers: [...new Set(frames.map(f => f.width + 'x' + f.height))],
    phases: Object.fromEntries(Object.entries(Object.groupBy(ticks, t => t.phase))
      .map(([phase, rows]) => [phase, rows.length])),
    clientHardware: client.hardware, serverHardware: server.hardware,
    resolution1080p: frames.every(f => f.width === 1920 && f.height === 1080),
    fullSides: ticks.every(t => t.players === 22),
    unmatchedFrames: client.frames.filter(f => f.tick >= first.tick + warmupTicks).length - frames.length,
    results
  }
}
