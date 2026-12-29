import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as T from 'three'
import { createFilm } from '../camera/film.mjs'

// B08's world-space layout. No renderer lights or Vector3 instances required.
function banks() {
  const sources = []
  function add(x, z, tx, tz) {
    const n = Math.hypot(tx - x, 13.55, tz - z)
    sources.push({ position: { x, y: 13.55, z },
      direction: { x: (tx - x) / n, y: -13.55 / n, z: (tz - z) / n } })
  }
  for (const sign of [-1, 1]) {
    for (const x of [-42.4, -21.2, 0, 21.2, 42.4]) add(x, sign * 39.6, 0.75 * x, sign * 14.256)
    for (const z of [-23, 0, 23]) add(sign * 58.1, z, sign * 34, 0.45 * z)
  }
  return sources
}

function fixture(options = {}, supportsFloat = true) {
  const draws = [], scene = new T.Scene()
  const camera = new T.PerspectiveCamera(16, 16 / 9, 0.2, 300)
  camera.position.set(0, 25, 92)
  camera.lookAt(0, 0, -4.5)
  camera.updateMatrixWorld()
  const gl = { getContextAttributes: () => ({}), checkFramebufferStatus: () => 1, FRAMEBUFFER_COMPLETE: 1 }
  let target = null
  const renderer = {
    getContext: () => gl, capabilities: { isWebGL2: true, maxTextureSize: 4096 },
    extensions: { has: () => supportsFloat }, xr: {}, debug: {}, info: { autoReset: true },
    toneMapping: T.ACESFilmicToneMapping, toneMappingExposure: 1.07,
    getScissorTest: () => false, getRenderTarget: () => target,
    setRenderTarget: rt => { target = rt },
    getDrawingBufferSize: size => size.set(960, 540),
    render(object) { draws.push({ object, target }) }
  }
  const film = createFilm(T, renderer, options)
  return { draws, renderer, camera, scene, film, draw: () => film.render(scene, camera, 1 / 60) }
}

test('direct rendering on low and unsupported devices, no allocations or double draw', () => {
  for (const quality of ['low', 'high']) {
    const { renderer, film, draw, draws, scene } = fixture({ quality }, quality === 'low')
    let contextChecks = 0
    renderer.getContext = () => { contextChecks++ }
    draw()
    film.dispose()
    draw()
    assert.equal(contextChecks, 0)
    assert.deepEqual(draws, [{ object: scene, target: null }])
  }
})

test('HDR, scaled passes, resizing, bank aliases and one final display transform', () => {
  const floodlights = banks()
  for (const options of [{ floodlights }, { emitters: floodlights }, { floodlights, emitters: [] }]) {
    const { draws, draw, renderer, film } = fixture(options)
    draw()
    assert.deepEqual(draws.map(d => d.target?.width), [960, 480, 240, 120, 240, undefined])
    const hdr = draws[0].target
    assert.equal(hdr.texture.type, T.HalfFloatType)
    assert.equal(hdr.texture.colorSpace, T.LinearSRGBColorSpace)
    assert.ok(hdr.depthTexture.isDepthTexture)
    const air = draws[4].object.material.uniforms
    assert.equal(air.zBuffer.value, hdr.depthTexture)
    assert.ok(air.count.value > 0 && air.count.value <= 16)
    const release = []
    for (const { target, object } of draws) {
      if (target) target.addEventListener('dispose', () => release.push(target))
      if (object.material) assert.equal(object.material.toneMapped, !target)
    }
    assert.equal(renderer.getRenderTarget(), null)
    assert.equal(renderer.toneMapping, T.ACESFilmicToneMapping)
    assert.equal(renderer.toneMappingExposure, 1.07)
    assert.equal(renderer.info.autoReset, true)
    renderer.getDrawingBufferSize = size => size.set(701, 403)
    draw()
    assert.equal(hdr.width, 701)
    assert.equal(draws[4].target.height, 101)
    release.length = 0
    film.dispose()
    film.dispose()
    assert.equal(new Set(release).size, 5)
    assert.equal(release.length, 5)
  }
})

test('offscreen banks are culled by their beams and disabled banks stay dark', () => {
  const floodlights = [
    { position: { x: 500, y: 13, z: 0 }, direction: { x: 0, y: -1, z: 0 } },
    { ...banks()[2], intensity: 0 },
    { ...banks()[2], intensity: 0.5, color: { r: 1, g: 0.8, b: 0.6 } }
  ]
  const { draw, draws, camera, film } = fixture({ floodlights })
  assert.ok(new T.Vector3().copy(floodlights[2].position).project(camera).y > 1)
  draw()
  const u = draws[4].object.material.uniforms
  assert.equal(u.count.value, 1)
  assert.deepEqual(u.power.value[0].toArray(), [0.5, 0.4, 0.3])
  film.dispose()
})

test('failed post shader restores renderer and switches to direct output', t => {
  const { renderer, scene, draw } = fixture()
  t.mock.method(console, 'warn', () => {})
  const onError = () => {}
  renderer.debug.onShaderError = onError
  renderer.debug.checkShaderErrors = false
  let direct = 0
  renderer.render = object => {
    if (object === scene && !renderer.getRenderTarget()) direct++
    if (object.material?.name === 'FilmOutput') {
      renderer.debug.onShaderError({ getProgramInfoLog: () => 'link error', getShaderInfoLog: () => '' })
    }
  }
  draw()
  draw()
  assert.equal(direct, 2)
  assert.equal(renderer.getRenderTarget(), null)
  assert.equal(renderer.debug.onShaderError, onError)
  assert.equal(renderer.debug.checkShaderErrors, false)
  assert.equal(renderer.toneMapping, T.ACESFilmicToneMapping)
})

// Optional real r180 / WebGL2 pixel regression. All imports resolve to local files.
function pixels(T, createFilm, createPitch, createLighting, stadium, descriptors) {
  const floodlights = stadium.floodlights ?? descriptors
  const r = new T.WebGLRenderer({ antialias: true })
  const gl = r.getContext()
  const w = 640, h = 360
  r.setSize(w, h)
  const scene = new T.Scene()
  scene.background = new T.Color(0x263645)
  const camera = new T.PerspectiveCamera(21.3, w / h, 0.2, 300)
  camera.position.set(0, 25, 92)
  camera.lookAt(0, 0, -4.5)
  const field = createPitch(T, scene)
  createLighting(T, scene, { renderer: r, grass: field.grass, quality: 'high', floodlights })
  const lines = scene.getObjectByName('lines')
  if (stadium.floodlights) {
    camera.updateMatrixWorld()
    const venue = stadium.createStadium(T, scene, { quality: 'high', renderer: r })
    venue.update({ matchId: 'film', tick: 1, events: [], ball: { pos: { x: -2, y: 0.11, z: 0 } } }, 1 / 60, camera)
  } else {
    const panel = new T.Mesh(new T.BoxGeometry(6, 0.42, 0.1),
      new T.MeshBasicMaterial({ color: new T.Color(5, 5.5, 6) }))
    panel.position.set(0, 13.55, -39.6)
    scene.add(panel)
  }
  const ball = new T.Mesh(new T.SphereGeometry(0.11, 24, 16), new T.MeshStandardMaterial())
  ball.position.set(-2, 0.11, 0)
  scene.add(ball)

  let row
  const draw = r.render.bind(r)
  r.render = (object, c) => {
    draw(object, c)
    const rt = r.getRenderTarget()
    if (object === scene && rt) {
      const buf = new Uint16Array(32 * 4)
      r.readRenderTargetPixels(rt, w / 2 - 16, 85, 32, 1, buf)
      row = Array.from(buf, T.DataUtils.fromHalfFloat)
    }
  }
  function frame(options) {
    const film = createFilm(T, r, options)
    film.render(scene, camera, 1 / 60)
    const data = new Uint8Array(w * h * 4)
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data)
    if (gl.getError()) throw new Error('WebGL error')
    film.dispose()
    return data
  }
  function delta(a, b, limit = h) {
    let peak = 0
    for (let i = 0; i < w * limit * 4; i++) peak = Math.max(peak, Math.abs(a[i] - b[i]))
    return peak
  }

  const full = frame({ floodlights }), white = row
  const alias = frame({ emitters: floodlights })
  const both = frame({ floodlights, emitters: [] })
  const dry = frame({ floodlights, volume: false })
  const noBloom = frame({ floodlights, bloom: false })
  const noGrade = frame({ floodlights, grade: false })
  lines.material.opacity = 0
  frame({})
  const grass = row
  lines.material.opacity = 0.5
  frame({})
  const half = row
  const card = new T.Mesh(new T.PlaneGeometry(10, 10),
    new T.MeshBasicMaterial({ color: new T.Color(0.18, 0.18, 0.18) }))
  card.position.copy(camera.position).addScaledVector(camera.getWorldDirection(new T.Vector3()), 2)
  card.quaternion.copy(camera.quaternion)
  scene.add(card)
  const blocked = frame({ floodlights, grade: false })
  const direct = frame({ quality: 'low' })
  r.dispose()
  return {
    alias: delta(full, alias), precedence: delta(full, both),
    air: delta(full, dry), glow: delta(full, noBloom),
    turfGlow: delta(full, noBloom, 240), grade: delta(full, noGrade),
    occluded: delta(blocked, direct), grey: blocked[0],
    paintContrast: Math.max(...white.map((c, i) => c - grass[i])),
    blendError: Math.max(...white.map((c, i) => Math.abs(half[i] - (c + grass[i]) / 2)))
  }
}

test('local WebGL2 shader, paint, occlusion and display checks', { skip: !process.env.B11_CHROME }, t => {
  const dir = mkdtempSync(join(tmpdir(), 'film-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'check.html')
  writeFileSync(file, `<!doctype html><body><script type="importmap">{"imports":{"three":"${import.meta.resolve('three')}"}}</script>
    <script type="module">
    import * as T from 'three'
    import {createFilm} from '${import.meta.resolve('../camera/film.mjs')}'
    import {createPitch} from '${import.meta.resolve('../pitch/index.mjs')}'
    import {createLighting} from '${import.meta.resolve('../lighting/index.mjs')}'
    import * as stadium from '${import.meta.resolve('../stadium/index.mjs')}'
    const errors = []
    console.error = console.warn = (...args) => errors.push(args.join(' '))
    try {
      const result = (${pixels})(T, createFilm, createPitch, createLighting, stadium, ${JSON.stringify(banks())})
      document.body.textContent = JSON.stringify({result,errors})
    } catch (e) {document.body.textContent = JSON.stringify({errors:[...errors,e.stack]})}
    </script>`)
  const dom = execFileSync(process.env.B11_CHROME, [
    '--headless', '--disable-background-networking', '--disable-dev-shm-usage',
    '--use-angle=swiftshader-webgl', '--enable-unsafe-swiftshader',
    '--allow-file-access-from-files', '--user-data-dir=' + dir, '--dump-dom', pathToFileURL(file).href
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 })
  const { errors, result: m } = JSON.parse(dom.match(/<body>(.*)<\/body>/)[1])
  assert.deepEqual(errors, [])
  t.diagnostic(JSON.stringify(m))
  assert.equal(m.alias, 0)
  assert.equal(m.precedence, 0)
  assert.ok(m.air >= 3 && m.glow >= 5 && m.grade >= 5)
  assert.equal(m.turfGlow, 0)
  assert.ok(m.occluded <= 1 && m.grey > 100 && m.grey < 115)
  assert.ok(m.paintContrast > 0.4 && m.blendError < 0.003)
})
