// A01 d882e6a, reference/README.md. Only the manual measurements are used.
// The bright fleck in the midfield preview cannot be identified as the ball.
const views = {
  midfield: {
    source: 'cgDlmvU2sA4 chapter preview, seek estimate 12:09.900',
    width: 336, height: 188,
    px: {
      spotX: [163, 167], spotY: [100, 104], circleWidth: [125, 133],
      circleHeight: [30, 38], grassY: [52, 56], nearHeight: [14, 18], farHeight: [8, 12]
    }
  },
  leftBox: {
    source: 'cgDlmvU2sA4 static thumbnail, active crop y=45, time unknown',
    width: 480, height: 270,
    px: { nearHeight: [21, 25], farHeight: [14, 17], ballX: [182.4, 182.4], ballY: [116.1, 116.1] }
  }
}

function coordinate(value, limit) {
  if (!Number.isFinite(value) || value < 0 || value > limit) throw new RangeError('Outside image')
  return value
}

function span(pair, limit) {
  const size = coordinate(pair[1], limit) - coordinate(pair[0], limit)
  if (size <= 0) throw new RangeError('Order endpoints left to right or top to bottom')
  return size
}

/**
 * Compare hand-read landmarks in an uncropped gameplay PNG with a static view.
 * Inputs are native pixels. Deltas are engine minus reference midpoint in preview
 * pixels. Omit unreadable cues. A null delta means no matched measurement.
 * @param {'midfield'|'leftBox'} view
 * @param {{width:number,height:number}} frame
 * @param {{spot?:number[],circleX?:number[],circleY?:number[],grassY?:number,
 *   near?:number[],far?:number[],ball?:number[]}} marks
 */
export function compareFrame(view, { width, height }, marks) {
  if (!Object.hasOwn(views, view)) throw new RangeError('Unknown reference view')
  const target = views[view]
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0) ||
      width * target.height !== height * target.width) {
    throw new RangeError(`Capture at a multiple of ${target.width} × ${target.height}`)
  }
  const scale = target.width / width
  const pixels = {}
  for (const [key, point] of [['spot', marks.spot], ['ball', marks.ball]]) {
    if (point == null) continue
    pixels[key + 'X'] = scale * coordinate(point[0], width)
    pixels[key + 'Y'] = scale * coordinate(point[1], height)
  }
  if (marks.grassY != null) pixels.grassY = scale * coordinate(marks.grassY, height)
  if (marks.circleX != null) pixels.circleWidth = scale * span(marks.circleX, width)
  if (marks.circleY != null) pixels.circleHeight = scale * span(marks.circleY, height)
  if (marks.near != null) pixels.nearHeight = scale * span(marks.near, height)
  if (marks.far != null) pixels.farHeight = scale * span(marks.far, height)

  const comparison = {}
  for (const [key, [min, max]] of Object.entries(target.px)) {
    const engine = pixels[key] ?? null
    comparison[key] = { min, max, engine, delta: engine == null ? null : engine - (min + max) / 2 }
  }
  // Estimate only for the halfway view, assuming negligible yaw and regulation markings.
  const coverageM = view === 'midfield' && pixels.circleWidth
    ? 18.3 * target.width / pixels.circleWidth : null
  return { source: target.source, comparison, coverageM }
}

/**
 * Use actual presentation times in seconds from continuous footage.
 * Pass runs from first ball movement to receiver contact. Turn runs from 10°
 * departure to within 10° of the new heading. Each sampled ball observation
 * is true (visible), false (lost) or null (cannot judge).
 * @param {{pass?:number[],turn?:number[],ball?:(boolean|null)[]}} samples
 */
export function measureSequence({ pass, turn, ball = [] }) {
  function elapsed(pair) {
    if (pair == null) return null
    if (pair.length !== 2 || !pair.every(Number.isFinite) || pair[1] <= pair[0]) {
      throw new RangeError('Expected increasing presentation times in seconds')
    }
    return pair[1] - pair[0]
  }
  if (!ball.every(value => value === null || typeof value === 'boolean')) {
    throw new TypeError('Expected true, false or null per sample')
  }
  const judged = ball.filter(value => value !== null).length
  const visible = ball.filter(Boolean).length
  return {
    passSeconds: elapsed(pass), turnSeconds: elapsed(turn),
    visible, judged, unknown: ball.length - judged, visibleFraction: judged ? visible / judged : null
  }
}

// Keep only the public fields needed to identify the scene. Server ticks
// bracket capture on the wire and do not identify the interpolated video frame.
function observeMatch(page) {
  let latest = null
  let active
  page.on('websocket', socket => {
    if (new URL(socket.url()).pathname !== '/ws') return
    active = socket
    latest = null
    socket.on('close', () => { if (active === socket) latest = null })
    socket.on('framereceived', ({ payload }) => {
      if (active !== socket) return
      let message
      try { message = JSON.parse(payload) } catch { return }
      if (message?.v !== 1) return
      if (message.type === 'closed' || message.type === 'load') latest = null
      let state
      if (message.type === 'snapshot') {
        state = message.state
        if (!state?.matchId || !Number.isInteger(state.tick)) return
        if (latest?.matchId === state.matchId && state.tick < latest.tick) return
      } else if (message.type === 'delta' && latest && message.matchId === latest.matchId) {
        if (!Number.isInteger(message.tick) || message.tick <= latest.tick) return
        if (message.baseTick !== latest.tick) {
          latest = null
          return
        }
        state = { ...latest, ...message.patch, tick: message.tick }
      } else return
      const { matchId, seed, tick, phase, period, clock, clubs } = state
      latest = { matchId, seed, tick, phase, period, clock, clubs }
    })
  })
  return () => latest
}

/**
 * Run the integrated client in a fresh Playwright context. The caller drives
 * the real lobby and controls. Use a separate context for the opponent.
 * @param {import('playwright').Browser} browser
 * @param {{directory:string,build:string,scenario:string,viewport?:{width:number,height:number},
 *   video?:boolean}} options
 * @param {(page:import('playwright').Page, capture:(label:string)=>Promise<void>)=>Promise<void>} drive
 */
export async function captureRun(browser, {
  directory, build, scenario, viewport = { width: 1344, height: 752 }, video = false
}, drive) {
  const { mkdir, writeFile } = await import('node:fs/promises')
  const { join } = await import('node:path')
  if (!build || !scenario) throw new Error('Identify the build and scenario')
  await mkdir(directory) // Preserve the first run. A recheck needs its own directory.
  const context = await browser.newContext({
    viewport, deviceScaleFactor: 1,
    recordVideo: video ? { dir: directory, size: viewport } : undefined
  })
  const frames = []
  let recording
  const startedAt = new Date().toISOString()
  const start = performance.now()
  try {
    const page = await context.newPage()
    recording = page.video()
    const sample = observeMatch(page)
    await drive(page, async label => {
      if (typeof label !== 'string' || !/^[a-z0-9_-]+$/i.test(label) ||
          frames.some(frame => frame.label === label)) {
        throw new Error('Use unique filename labels')
      }
      const file = label + '.png'
      const before = sample()
      if (!before) throw new Error('Missing synchronized /ws match state')
      const startMs = performance.now() - start
      const png = await page.screenshot({ type: 'png', path: join(directory, file) })
      const endMs = performance.now() - start
      const after = sample()
      if (before.matchId !== after?.matchId) throw new Error('Match changed during capture')
      frames.push({
        label, file, width: png.readUInt32BE(16), height: png.readUInt32BE(20),
        startMs, endMs, before, after
      })
    })
  } finally {
    await context.close()
  }
  if (!frames.some(({ before, after }) => before.phase === 'live' && after.phase === 'live')) {
    throw new Error('No live gameplay capture')
  }
  const run = { build, scenario, startedAt, viewport, frames }
  if (recording) {
    run.video = 'run.webm'
    await recording.saveAs(join(directory, run.video))
    await recording.delete()
  }
  await writeFile(join(directory, 'run.json'), JSON.stringify(run, null, 2) + '\n')
  return run
}

export { baselinePad, captureBaseline } from './baseline.mjs'
