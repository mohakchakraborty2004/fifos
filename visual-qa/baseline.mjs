// Fixed world views. Do not follow a changed trajectory on the second build.
// Each row holds eye XYZ, target XYZ and vertical FOV in degrees.
const views = {
  stands: [0, 3, -19, 0, 4.5, -42, 24],
  grass: [-1.1, .24, 1, 0, .13, 0, 24],
  grazing: [1.1, .24, 1, 0, .13, 0, 24],
  kit: [-3, 1.4, 1.7, -.5, 1, 0, 39],
  save: [41, 1.7, 5, 46, 1, 0, 29],
  slide: [31, 1.1, 1, 32.5, .85, -4.4, 30],
  receive: [16, 1.2, 5, 18.3, .92, 1.3, 32],
  boot: [17.6, .36, 2.8, 18.1, .26, 1.3, 28],
  duel: [32.5, 1.25, 24, 32, .94, 18.3, 34],
  collision: [16, 1.2, 8, 20, .9, 4, 33],
  recovery: [17, 1.35, 1.6, 14.3, .9, -2.3, 32],
  shot: [41, 1.1, 12, 39, .88, 8, 33],
  net: [48, 1, 8, 52.3, 1, 2.4, 34]
}

const scripts = {
  offline: {
    seed: 42, windows: [[414, 425], [587, 623]],
    shots: {
      185: ['broadcast', 'stands', 'kit', 'grass', 'grazing'], 245: ['broadcast'],
      416: ['save'], 420: ['broadcast', 'save'], 425: ['save'],
      590: ['slide'], 593: ['slide'], 594: ['broadcast', 'slide'],
      595: ['slide'], 600: ['slide'], 608: ['slide'], 620: ['slide']
    }
  },
  recovery: {
    seed: 20260052, windows: [[74, 112], [157, 168]],
    shots: {
      74: ['collision'], 78: ['collision'], 79: ['broadcast', 'collision'],
      80: ['collision'], 86: ['collision'], 96: ['collision'], 109: ['collision'],
      110: ['broadcast', 'recovery'], 125: ['recovery'], 145: ['recovery'],
      160: ['recovery'], 166: ['recovery'], 170: ['recovery']
    }
  },
  drill: {
    seed: 20260054, windows: [[29, 49], [114, 160], [374, 385]],
    shots: {
      0: ['broadcast'], 32: ['receive'], 33: ['receive'], 41: ['receive'],
      44: ['boot'], 45: ['broadcast', 'boot', 'receive'], 46: ['boot'],
      116: ['duel'], 128: ['duel'], 131: ['duel'], 132: ['broadcast', 'duel'],
      133: ['duel'], 139: ['duel'], 150: ['duel'], 158: ['duel'],
      305: ['broadcast'], 376: ['shot'], 378: ['shot'], 379: ['broadcast', 'shot'],
      380: ['shot'], 384: ['shot'], 415: ['net'], 422: ['broadcast', 'net']
    }
  }
}

/** Virtual stick input to production createInput. +X right, +Z down.
 * Practice uses the D02 cutback route. No required outcome or pose.
 * @param {'drill'|'offline'|'recovery'} mode @param {number} tick
 */
export function baselinePad(mode, tick) {
  const buttons = []
  const axes = [0, 0, 0, 0]
  function press(id) { buttons[id] = { pressed: true } }
  if (mode === 'offline') {
    if (tick >= 190 && tick < 245) press(2)
    if (tick >= 475) {
      axes[0] = Math.sqrt(1 - .26 ** 2)
      axes[1] = -.26
      press(7)
      if (tick === 594) press(2)
    }
    if ((tick >= 190 && tick <= 245) || tick >= 475) axes[2] = 1
  } else if (mode === 'drill' || mode === 'recovery') {
    if (tick >= 19 && tick <= (mode === 'drill' ? 45 : 67)) {
      const gain = .85 + .15 / Math.hypot(.25, .4)
      axes[0] = gain * .25
      axes[1] = gain * .4
    }
    if (mode === 'recovery') {
      if (tick >= 19) press(7)
      if (tick > 67) {
        axes[0] = Math.cos(.7)
        axes[1] = Math.sin(.7)
      }
      if (tick === 79) press(2)
      return { buttons, axes }
    }
    if (tick >= 112 && tick <= 305) axes[0] = 1
    for (const [release, angle, ids] of [[45, 60, [3]], [305, -135, [5, 2]], [379, -20, [1]]]) {
      if (tick < release - 42 || tick > release) continue
      if (tick < release) ids.forEach(press)
      axes[2] = Math.cos(angle * Math.PI / 180)
      axes[3] = Math.sin(angle * Math.PI / 180)
    }
  } else throw new RangeError('Unknown practice mode')
  return { buttons, axes }
}

// Only this pinned version predates createScene's optional QA hook. Instrument
// its quality branch and observe the completed draw in this browser context.
const original = '4fb2fa4f2b894f92d6bcc135fa506d2441ce57d1'
async function observeOriginal(route) {
  const response = await route.fetch()
  let code = await response.text()
  for (const [source, replacement] of [
    ['createScene(canvas)', 'createScene(canvas,{quality:requested,onFrame})'],
    ["software || innerWidth < 800 ? 'low' : 'high'", "requested ?? (software || innerWidth < 800 ? 'low' : 'high')"],
    ['software ? Math.min(1,960/innerWidth)', "software && quality === 'low' ? Math.min(1,960/innerWidth)"],
    ['renderer.render(scene,camera)', 'renderer.render(scene,camera)\n    onFrame({renderer,scene,camera,models,ball})']
  ]) {
    if (code.split(source).length !== 2) throw new Error('Unexpected 4fb2fa4 scene source')
    code = code.replace(source, replacement)
  }
  await route.fulfill({ response, body: code })
}

// Runs inside an isolated Playwright document with the production import map.
async function openStudy({ mode, seed, quality, pads, windows, views }) {
  const { createPractice } = await import('/integration/practice.mjs')
  const { createScene } = await import('/integration/scene.mjs')
  const { createInput } = await import('/input/index.mjs')
  const game = createPractice({ mode: mode === 'recovery' ? 'drill' : mode, seed, clubs: ['CBA', 'VGR'] })
  let state = game.getState()
  let pad, observed, previous, attacking = true
  const target = Object.assign(new EventTarget(), { navigator: { getGamepads: () => [pad] } })
  const input = createInput({ target })
  const canvas = document.querySelector('canvas')
  const app = createScene(canvas, { quality, onFrame: frame => { observed = frame } })
  const xyz = object => object.matrixWorld.elements.slice(12, 15)
  return ({ tick, labels }) => {
    const events = []
    const poses = []
    const png = {}
    function draw() {
      observed = null
      app.draw(state, previous == null ? 1 / 60 : (state.tick - previous) / 60, 0)
      previous = state.tick
      if (!observed) throw new Error('Missing Three onFrame callback')
      const actors = {}
      for (const [id, { athlete }] of observed.models) {
        const player = state.players.find(p => p.id === id)
        if (!player) continue
        const { pos, vel, facing, stride, balance, recovery } = player
        const joints = {}
        const rotations = { root: athlete.root.quaternion.toArray() }
        for (const [name, bone] of Object.entries(athlete.joints)) {
          joints[name] = xyz(bone)
          rotations[name] = bone.quaternion.toArray()
        }
        actors[id] = { pos, vel, facing, stride, balance, recovery, joints, rotations }
      }
      poses.push(structuredClone({ tick: state.tick, actors, ball: state.ball, phase: state.phase }))
    }
    if (previous == null) draw()
    while (state.tick < tick) {
      const next = state.tick + 1
      pad = pads[next]
      state = game.step(input.sample({ tick: next, matchId: state.matchId, attacking }))
      if (state.tick !== next) throw new Error('Match stopped before requested sample')
      events.push(...state.events.filter(e => e.tick === next))
      if (next % 3 === 0) {
        const side = state.restart?.team ?? state.possession ?? state.lastTouch?.team
        if (side != null) attacking = side === 0
      }
      if (next === tick || next % 6 === 0 || windows.some(([a, b]) => next >= a && next <= b)) draw()
    }
    const { renderer, camera, scene, ball } = observed
    const grass = scene.getObjectByName('grass')
    const gl = renderer.getContext()
    const debug = gl.getExtension('WEBGL_debug_renderer_info')
    const material = m => m && ({
      type: m.type, roughness: m.roughness, metalness: m.metalness,
      texture: !!m.map, normalMap: !!m.normalMap, envMap: !!m.envMap
    })
    const lights = []
    scene.traverse(object => {
      if (object.isLight) lights.push({ type: object.type, intensity: object.intensity,
        color: object.color.getHexString(), position: xyz(object), mapSize: object.shadow?.mapSize.toArray() })
    })
    const graphics = {
      lights,
      renderer: debug && gl.getParameter(debug.UNMASKED_RENDERER_WEBGL),
      size: [canvas.width, canvas.height], antialias: gl.getContextAttributes().antialias,
      exposure: renderer.toneMappingExposure, toneMapping: renderer.toneMapping,
      shadows: renderer.shadowMap.enabled, environment: !!scene.environment,
      grass: material(grass?.material), ball: material(ball?.material)
    }
    if (labels.includes('broadcast')) png.broadcast = canvas.toDataURL('image/png').split(',')[1]
    for (const label of labels) {
      if (label === 'broadcast') continue
      const [x,y,z, tx,ty,tz, fov] = views[label]
      const close = camera.clone()
      close.position.set(x,y,z)
      close.lookAt(tx,ty,tz)
      close.fov = fov
      close.zoom = 1
      close.near = .025
      close.updateProjectionMatrix()
      renderer.render(scene, close)
      png[label] = canvas.toDataURL('image/png').split(',')[1]
    }
    return { tick, events, poses, graphics, png, settings: state.settings, score: state.score,
      camera: { eye: xyz(camera), rotation: camera.quaternion.toArray(), fov: camera.fov } }
  }
}

/**
 * Capture dry 11v11 and practice in isolated WebGL scenes. Each run keeps its
 * own frames, events, per-joint world positions and camera/material readings.
 * @param {import('playwright').Browser} browser
 * @param {{url:string,build:string,directory:string,tier:'high'|'default',mode:'offline'|'drill'|'recovery'}} options
 */
export async function captureBaseline(browser, { url, build, directory, tier, mode }) {
  const { mkdir, writeFile } = await import('node:fs/promises')
  const { join } = await import('node:path')
  if (!build || !Object.hasOwn(scripts, mode) || !['high', 'default'].includes(tier)) {
    throw new Error('Specify build, mode and graphics tier')
  }
  const { seed, windows, shots } = scripts[mode]
  const viewport = { width: 1344, height: 752 }
  const pads = Array.from({ length: Math.max(...Object.keys(shots)) + 1 }, (_, t) => baselinePad(mode, t))
  const meta = { build, browser: browser.version(), mode, tier, seed, viewport, views, windows, shots, pads }
  await mkdir(directory)
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 })
  try {
    if (build === original) await page.route('**/integration/scene.mjs', observeOriginal)
    await page.route('**/d03.html', route => route.fulfill({ contentType: 'text/html',
      body: '<script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script><canvas></canvas>' }))
    await page.goto(new URL('/d03.html', url).href)
    const advance = await page.evaluateHandle(openStudy, {
      mode, seed, quality: tier === 'high' ? 'high' : undefined, pads, windows, views
    })
    const frames = []
    for (const [key, labels] of Object.entries(shots)) {
      const tick = Number(key)
      const { png, poses, ...frame } = await advance.evaluate((draw, request) => draw(request), { tick, labels })
      if (build === original && tier === 'high' && !frame.graphics.shadows) throw new Error('High tier unavailable')
      for (const label of labels) {
        await writeFile(join(directory, tick + '-' + label + '.png'), Buffer.from(png[label], 'base64'))
      }
      await writeFile(join(directory, tick + '-poses.json'), JSON.stringify(poses))
      frames.push(frame)
    }
    await writeFile(join(directory, 'run.json'), JSON.stringify({ ...meta, frames }, null, 2))
    return frames
  } finally {
    await page.close()
  }
}
