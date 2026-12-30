/** Playwright init script, self-contained for serialization into the page.
 * Track rAF callbacks that actually submit WebGL2 draws on a visible canvas.
 * Never save messages, inputs, room codes or credentials.
 */
export function installClientProbe({ quality = 'auto', replay = false } = {}) {
  const frames = []
  let latest
  let previous
  let gpu
  let active
  const gl2 = WebGL2RenderingContext.prototype
  const getExtension = gl2.getExtension
  if (quality !== 'auto') {
    // Exercise the product's native DPR path even on a software renderer.
    // The true renderer remains available to the measuring code below.
    gl2.getExtension = function (name) {
      if (name === 'WEBGL_debug_renderer_info') return null
      return getExtension.call(this, name)
    }
  }
  const errors = {}
  for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) {
    const draw = gl2[name]
    gl2[name] = function (...args) {
      if (active && this.canvas.isConnected) {
        active.calls++
        const vertices = name.startsWith('drawArrays') ? args[2] : args[1]
        const instances = name.endsWith('Instanced') ? args.at(-1) : 1
        if (args[0] === this.TRIANGLES) {
          active.triangles += vertices / 3 * instances
          if (instances > 1) active.instancedTriangles += vertices / 3 * instances
        }
        active.gl = this
      }
      return draw.apply(this, args)
    }
  }
  const Socket = window.WebSocket
  window.WebSocket = class extends Socket {
    constructor(...args) {
      super(...args)
      if (new URL(this.url).pathname !== '/ws') return
      this.addEventListener('message', event => {
        if (typeof event.data !== 'string') return
        let msg
        try { msg = JSON.parse(event.data) } catch { return }
        if (msg.v !== 1) return
        if (msg.type === 'error') errors[msg.code] = (errors[msg.code] ?? 0) + 1
        const state = msg.type === 'snapshot' ? msg.state : msg.type === 'delta' ? msg : null
        if (state) latest = { tick: state.tick, matchId: state.matchId }
      })
      this.addEventListener('close', () => { latest = previous = undefined })
    }
  }
  document.addEventListener('visibilitychange', () => { previous = undefined })
  const schedule = window.requestAnimationFrame.bind(window)
  window.requestAnimationFrame = callback => schedule(time => {
    const start = performance.now()
    const sample = { calls: 0, triangles: 0, instancedTriangles: 0 }
    active = sample
    try {
      callback(time)
    } finally {
      active = undefined
    }
    const callbackMs = performance.now() - start
    const { gl, calls } = sample
    if (!latest || document.hidden) return
    // A02 repeatedly schedules the same function. Count only its own callbacks
    // between WebGL submissions, excluding unrelated rAF users and replays.
    const sameLoop = !replay && previous?.callback === callback && previous.matchId === latest.matchId
    if (!gl) {
      if (sameLoop) {
        previous.firstEmpty ??= start
        previous.empty++
      }
      return
    }
    if (gl.isContextLost()) return
    if (!gpu) {
      const ext = getExtension.call(gl, 'WEBGL_debug_renderer_info')
      gpu = gl.getParameter(ext?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)
    }
    if (previous?.matchId === latest.matchId && time > previous.time) {
      frames.push({ ...latest, intervalMs: time - previous.time, callbackMs, calls,
        previousCallbackMs: previous.callbackMs,
        ...(sameLoop && { emptyCallbacks: previous.empty,
          afterEmptyMs: previous.empty ? start - previous.firstEmpty : 0 }),
        triangles: sample.triangles, instancedTriangles: sample.instancedTriangles,
        width: gl.drawingBufferWidth, height: gl.drawingBufferHeight })
    }
    previous = { time, callbackMs, callback, empty: 0, matchId: latest.matchId }
  })
  if (replay) window.d04ReplayTick = (matchId, tick) => { latest = { matchId, tick } }
  window.d04Capture = () => ({
    frames, errors, quality, hardware: {
      gpu, userAgent: navigator.userAgent, logicalCpus: navigator.hardwareConcurrency,
      viewport: [innerWidth, innerHeight], dpr: devicePixelRatio
    }
  })
}

async function pair(home, away) {
  async function enter(page, button, nickname, code) {
    const action = page.getByRole('button', { name: button, exact: true })
    await action.click()
    await page.getByLabel('Nickname').fill(nickname)
    if (code) await page.getByLabel('Room code').fill(code)
    await action.click()
    await page.locator('[data-room-code]').waitFor()
  }
  await enter(home, 'Create Room', 'Home')
  const room = home.locator('[data-room-code]')
  const code = await room.getAttribute('data-room-code') || (await room.innerText()).trim()
  await enter(away, 'Join Room', 'Away', code)
  for (const [page, club] of [[home, 'CBA'], [away, 'VGR']]) {
    const select = page.getByLabel('Your club')
    if (await select.inputValue() !== club) await select.selectOption(club)
    await page.getByRole('button', { name: 'Ready', exact: true }).click()
  }
}

/** Run two independent clients. Inject Playwright's chromium and optionally
 * the integration team's exact lobby / input replay callbacks.
 * @param {object} chromium
 * @param {object} options
 */
export async function captureClient(chromium, {
  url, launch = {}, join = pair, durationMs = 60000, quality = 'auto',
  drive = home => home.waitForTimeout(durationMs)
}) {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) {
    throw new Error('Run D04 against a loopback QA URL')
  }
  if (!['auto', 'low', 'high'].includes(quality)) throw new Error('Unsupported quality')
  const browser = await chromium.launch(launch)
  try {
    const pages = await Promise.all([0, 1].map(() => browser.newPage({
      viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1
    })))
    const [home, away] = pages
    // Quality is selected once at scene creation. Only the profiled Home changes.
    if (quality === 'low') await home.setViewportSize({ width: 768, height: 432 })
    await home.addInitScript(installClientProbe, { quality })
    const errors = []
    for (const page of pages) page.on('pageerror', err => errors.push(err.message))
    await Promise.all(pages.map(page => page.goto(url)))
    if (quality === 'low') await home.setViewportSize({ width: 1920, height: 1080 })
    await join(home, away)
    await home.bringToFront()
    try {
      await home.waitForFunction(() => window.d04Capture().frames.length >= 2)
    } catch (error) {
      if (errors.length) throw new Error(errors.join('\n'), { cause: error })
      throw error
    }
    await drive(home, away)
    if (errors.length) throw new Error(errors.join('\n'))
    const capture = await home.evaluate(() => window.d04Capture())
    capture.hardware.browser = browser.version()
    capture.hardware.headless = launch.headless ?? true
    return capture
  } finally {
    await browser.close()
  }
}
