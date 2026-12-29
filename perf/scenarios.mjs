import { installClientProbe } from './browser.mjs'
import { createSceneTracker, summarize } from './metrics.mjs'

// Two seats, full precision v1 commands. Neither positions nor outcomes are set.
function command(s, team) {
  const player = s.players.find(p => p.id === s.selected[team])
  const ball = s.ball.pos
  const sign = s.attack[team]
  const ours = (s.restart?.team ?? s.possession) === team
  const goal = { x: 52.5 * sign, z: 0 }
  const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
  const direction = (a, b) => {
    const length = distance(a, b) || 1
    return { x: (b.x - a.x) / length, z: (b.z - a.z) / length }
  }
  const near = distance(player.pos, ball) < 1.9
  const move = direction(player.pos, ours && near ? goal : ball)
  let aim = direction(ball, goal)
  let action = 'none'
  if (s.phase === 'kickoff' && team === 0 && s.tick >= 189) {
    action = 'pass'
    // Keep the exact six-step aiming input for deterministic playback.
    aim = { x: -1, z: -6 * 0.15 }
  } else if (s.phase === 'restart' && ours && s.tick - s.restart.preparedTick > 70) {
    action = 'cross'
    aim = direction(ball, { x: sign * 42, z: 0 })
  } else if (s.phase === 'live' && near && s.tick % 30 < 3) {
    if (!ours && s.possession != null) action = 'tackle'
    else if (distance(ball, goal) < 24) action = 'shot'
    else if (sign * ball.x < -25) {
      action = 'power'
      aim = direction(ball, { x: -sign * 52.5, z: 11 })
    } else if (s.tick % 120 < 3) action = 'through'
  }
  return {
    tick: s.tick + 1, seq: s.tick + 1, matchId: s.matchId, move, aim, action,
    held: action === 'pass' ? 0.18 : 0.65, sprint: true, shield: false, assist: 0.5,
    edge: action === 'none' ? 'hold' : 'release'
  }
}

/** Generate contiguous sequences from the actual integrated simulation.
 * @param {object} simulation Namespace of integration/simulation.mjs.
 */
export function scenarioClips(simulation) {
  const state = simulation.create({ matchId: 'd04', seed: 42, clubs: ['CBA', 'VGR'],
    settings: { halfSeconds: 360, knockout: false, weather: 'dry', stadium: 'Harbour' } })
  const track = createSceneTracker()
  const clips = { fastCounter: [], crowdedCorner: [] }
  // 10 lead-in and 40 measured frames at 20 Hz per sequence.
  const history = []
  // Later movement and duel revisions can put the first sustained counter
  // beyond minute two. Keep the original inputs and stop at first coverage.
  for (let i = 0; i < 180 * 60; i++) {
    const inputs = [command(state, 0), command(state, 1)]
    const start = performance.now()
    simulation.step(state, inputs, [true, true])
    const simMs = performance.now() - start
    const evidence = track(state)
    if (state.tick % 3) continue
    history.push({ state: structuredClone(state), simMs, evidence })
    if (history.length > 50) history.shift()
    if (history.length !== 50) continue
    for (const tag of Object.keys(clips)) {
      if (!clips[tag].length && history.slice(10).every(row => row.evidence[tag])) {
        clips[tag] = [...history]
      }
    }
    if (Object.values(clips).every(rows => rows.length)) return clips
  }
  throw new Error('Insufficient contiguous scenario coverage on this build')
}

/** Isolated render replay, separate from the two live clients.
 * @param {object} chromium Playwright browser type
 * @param {object} options
 * @param {boolean} [options.bounded] Honor the app's scene.ready() before each draw.
 * @param {Function} [options.afterCapture] Optional inspection after timing has finished.
 */
export async function replayScenarios(chromium, { url, launch, quality, clips, bounded = false, afterCapture }) {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) {
    throw new Error('Use a loopback QA URL')
  }
  if (!['auto', 'low', 'high'].includes(quality)) throw new Error('Unsupported quality')
  const browser = await chromium.launch(launch)
  const results = {}
  try {
    for (const [name, rows] of Object.entries(clips)) {
      const viewport = { width: 1920, height: 1080 }
      const page = await browser.newPage({
        viewport: quality === 'low' ? { width: 768, height: 432 } : viewport,
        deviceScaleFactor: 1
      })
      await page.addInitScript(installClientProbe, { quality, replay: true })
      await page.goto(url)
      await page.evaluate(async () => {
        const { createScene } = await import('/integration/scene.mjs')
        const canvas = document.createElement('canvas')
        canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:9999'
        document.body.append(canvas)
        window.d04Scene = createScene(canvas)
      })
      await page.setViewportSize(viewport)
      const capture = await page.evaluate(async ({ states, bounded }) => {
        const scene = window.d04Scene
        scene.resize()
        const pacing = []
        for (const state of states) {
          let firstSkip, skips = 0
          await new Promise((resolve, reject) => {
            function submit() {
              try {
                if (bounded && !scene.ready()) {
                  firstSkip ??= performance.now()
                  if (++skips > 300) throw new Error('Scene stopped accepting frames')
                  requestAnimationFrame(submit)
                  return
                }
                pacing.push({ skips, deferredMs: skips ? performance.now() - firstSkip : 0 })
                window.d04ReplayTick(state.matchId, state.tick)
                scene.draw(state, 3 / 60, 0)
                resolve()
              } catch (error) { reject(error) }
            }
            requestAnimationFrame(submit)
          })
        }
        // The wrapper records each frame after the callback returns.
        await new Promise(resolve => requestAnimationFrame(resolve))
        return { ...window.d04Capture(), bounded, pacing: pacing.slice(10) }
      }, { states: rows.map(r => r.state), bounded })
      const measured = rows.slice(10)
      const frames = capture.frames.filter(f => f.tick >= measured[0].state.tick)
      if (frames.length !== measured.length || frames.some((f, i) => f.tick !== measured[i].state.tick)) {
        throw new Error('Incomplete render replay')
      }
      const metrics = {}
      for (const field of ['intervalMs', 'callbackMs', 'calls', 'triangles', 'instancedTriangles']) {
        metrics[field] = summarize(frames.map(f => f[field]))
      }
      metrics.deferredMs = summarize(capture.pacing.map(p => p.deferredMs))
      metrics.deferredFrames = capture.pacing.filter(p => p.skips).length
      results[name] = { ...capture, frames, metrics, evidence: measured.map(r => r.evidence),
        stepOnlyMs: summarize(measured.map(r => r.simMs)) }
      await afterCapture?.(page, name)
      await page.close()
    }
    return results
  } finally {
    await browser.close()
  }
}
