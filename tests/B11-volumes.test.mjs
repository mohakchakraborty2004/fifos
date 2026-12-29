import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as T from 'three'
import { createFilm } from '../camera/film.mjs'
import { floodlights } from '../stadium/index.mjs'

test('Low uses one scene draw, a reduced air target and one presentation pass', () => {
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera(14, 16 / 9, 0.2, 300)
  camera.position.set(0, 25, 92)
  camera.lookAt(0, 0, -4.5)
  camera.updateMatrixWorld()
  const pose = camera.matrixWorld.clone()
  const draws = []
  let target = null
  const renderer = {
    capabilities: { isWebGL2: true, maxTextureSize: 4096 },
    extensions: { has: () => false }, xr: {}, debug: {}, info: { autoReset: true },
    outputColorSpace: T.SRGBColorSpace, toneMapping: T.NeutralToneMapping,
    getContext: () => ({
      checkFramebufferStatus: () => 1, FRAMEBUFFER_COMPLETE: 1,
      getFramebufferAttachmentParameter: () => 2, TEXTURE: 2
    }),
    getScissorTest: () => false, getRenderTarget: () => target,
    setRenderTarget: rt => { target = rt },
    getDrawingBufferSize: size => size.set(960, 540),
    render(object) { draws.push({ object, target }) }
  }
  const film = createFilm(T, renderer, { quality: 'low', floodlights })
  film.render(scene, camera, 1 / 60)
  const [base, air, output] = draws
  assert.equal(draws.length, 3)
  assert.equal(base.object, scene)
  assert.equal(base.target.texture.type, T.UnsignedByteType)
  assert.equal(base.target.samples, 0)
  assert.equal(air.target.texture.type, T.UnsignedByteType)
  assert.deepEqual([air.target.width, air.target.height], [120, 68])
  const u = air.object.material.uniforms
  assert.equal(u.zBuffer.value, base.target.depthTexture)
  assert.equal(output.object.material.uniforms.mist.value, air.target.texture)
  assert.equal(output.target, null)
  assert.equal(output.object.material.toneMapped, false)
  const dry = u.density.value
  scene.userData.weather = 'rain'
  film.render(scene, camera, 1 / 60)
  assert.ok(u.density.value > dry && dry > 0)
  delete scene.userData.weather
  film.render(scene, camera, 0)
  assert.equal(u.density.value, dry)
  assert.deepEqual(camera.matrixWorld, pose)
  assert.equal(renderer.info.autoReset, true)
  assert.equal(renderer.outputColorSpace, T.SRGBColorSpace)
  const resources = [base.target, air.target, air.object.geometry, air.object.material, output.object.material]
  let released = 0
  for (const resource of resources) resource.addEventListener('dispose', () => released++)
  film.dispose()
  film.dispose()
  assert.equal(released, resources.length)
})

test('overhead, disabled Low and High without float support stay direct with banks', () => {
  for (const [quality, volume, supported] of [
    ['overhead', true, true], ['low', false, true], ['high', true, false]
  ]) {
    const scene = new T.Scene(), camera = new T.PerspectiveCamera()
    const calls = []
    const renderer = {
      capabilities: { isWebGL2: true }, extensions: { has: () => supported },
      render: (...args) => calls.push(args)
    }
    const film = createFilm(T, renderer, { quality, volume, floodlights })
    film.render(scene, camera, 0)
    film.dispose()
    assert.deepEqual(calls, [[scene, camera]])
  }
})

// Same optional local Chromium as B11-film. Use a single actual far-side
// bank so the fixed foreground strip cannot be lit by a second, nearer bank.
test('WebGL2 clips air at thin silhouettes on both tiers and falls back on Low target failure',
  { skip: !process.env.B11_CHROME }, async t => {
    const { chromium } = await import('playwright')
    const browser = await chromium.launch({ executablePath: process.env.B11_CHROME,
      args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--allow-file-access-from-files'] })
    t.after(() => browser.close())
    const dir = mkdtempSync(join(tmpdir(), 'b11-volume-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const file = join(dir, 'volume.html')
    writeFileSync(file, '<!doctype html><body>')
    const page = await browser.newPage()
    const errors = []
    page.on('console', m => {
      if (m.type() === 'error' || m.text().includes('film unavailable')) errors.push(m.text())
    })
    await page.goto(pathToFileURL(file).href)
    const result = await page.evaluate(async ([three, module, bank]) => {
      const T = await import(three)
      const { createFilm } = await import(module)
      const renderer = new T.WebGLRenderer()
      renderer.toneMapping = T.NeutralToneMapping
      const gl = renderer.getContext()
      const scene = new T.Scene()
      scene.background = new T.Color(0.48, 0.62, 0.76)
      const ground = new T.Mesh(new T.PlaneGeometry(105, 68), new T.MeshBasicMaterial({ color: 0x306040 }))
      ground.rotation.x = -Math.PI / 2
      const camera = new T.PerspectiveCamera(16, 16 / 9, 0.2, 300)
      camera.position.set(0, 25, 92)
      camera.lookAt(0, 6, -28)
      const strip = new T.Mesh(new T.PlaneGeometry(0.003, 1), new T.MeshBasicMaterial({ color: 0x272727 }))
      strip.position.z = -2
      camera.add(strip)
      scene.add(ground, camera)
      const rows = []
      for (const quality of ['low', 'high']) {
        const film = createFilm(T, renderer, { quality, floodlights: [bank] })
        for (const [w, h] of [[960, 540], [701, 403], [1280, 720]]) {
          renderer.setSize(w, h)
          camera.aspect = w / h
          camera.updateProjectionMatrix()
          function draw(intensity, weather) {
            bank.intensity = intensity
            scene.userData.weather = weather
            film.render(scene, camera, 0)
            const pixels = new Uint8Array(4 * w * h)
            gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
            if (gl.getError() || renderer.getRenderTarget()) throw Error('Bad WebGL state')
            return pixels
          }
          const base = draw(0, 'dry'), dry = draw(1, 'dry'), rain = draw(1, 'rain')
          function change(frame, x, y) {
            const i = 4 * (Math.floor(y * h) * w + Math.floor(x * w))
            return frame[i] - base[i]
          }
          const skyBase = base[4 * (Math.floor(0.55 * h) * w + Math.floor(0.515 * w))]
          let leak = 0
          for (let y = 0; y < h; y++) leak = Math.max(leak, Math.abs(change(rain, 0.5, (y + 0.5) / h)))
          rows.push({ quality, w, leak, skyBase, sky: change(rain, 0.515, 0.55),
            ground: change(rain, 0.515, 0.3), dry: change(dry, 0.515, 0.55),
            outside: change(rain, 0.9, 0.55), textures: renderer.info.memory.textures })
        }
        film.dispose()
        if (renderer.info.memory.textures) throw Error('Film retained textures')
      }
      // Detach a real attachment on first bind. A missing depth texture
      // still leaves a complete color target. Both failures must present
      // exactly the direct-rendered frame and stop allocating on retry.
      const bind = renderer.setRenderTarget.bind(renderer)
      const readFrame = () => {
        const { width, height } = renderer.domElement
        const color = new Uint8Array(width * height * 4)
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, color)
        return color
      }
      renderer.render(scene, camera)
      const reference = readFrame()
      const warnings = [], warn = console.warn
      console.warn = (...args) => warnings.push(args.join(' '))
      for (const depth of [true, false]) {
        let attempts = 0
        renderer.setRenderTarget = target => {
          bind(target)
          if (target?.texture.name !== (depth ? 'Film Low' : 'Film air')) return
          attempts++
          gl.framebufferTexture2D(gl.FRAMEBUFFER, depth ? gl.DEPTH_ATTACHMENT : gl.COLOR_ATTACHMENT0,
            gl.TEXTURE_2D, null, 0)
        }
        const film = createFilm(T, renderer, { quality: 'low', floodlights: [bank] })
        for (let frame = 0; frame < 2; frame++) {
          film.render(scene, camera, 0)
          if (renderer.getRenderTarget() || renderer.info.memory.textures ||
              readFrame().some((c, i) => c !== reference[i]) || gl.getError()) throw Error('Bad Low fallback')
        }
        film.dispose()
        if (attempts !== 1) throw Error('Unexpected framebuffer retries')
      }
      renderer.setRenderTarget = bind
      console.warn = warn
      renderer.dispose()
      if (warnings.length !== 2 || !warnings[0].includes('depth texture unavailable') ||
          !warnings[1].includes('framebuffer incomplete')) throw Error(warnings.join())
      return rows
    }, [import.meta.resolve('three'), import.meta.resolve('../camera/film.mjs'),
      floodlights.find(b => b.position.x === 0 && b.position.z < 0)])
    assert.deepEqual(errors, [])
    t.diagnostic(JSON.stringify(result))
    for (const row of result) {
      assert.ok(row.skyBase > 150)
      assert.ok(row.sky > row.dry && row.dry > 0 && row.ground > 0)
      assert.equal(row.leak, 0)
      assert.equal(row.outside, 0)
      assert.equal(row.textures, row.quality === 'low' ? 3 : 6)
    }
  })
