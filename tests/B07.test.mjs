import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { createLighting } from '../lighting/index.mjs'
import { bakeBounce } from '../lighting/bounce.mjs'

function rig(quality, floodlights, extensions, scene = new THREE.Scene()) {
  const grass = new THREE.Mesh(new THREE.PlaneGeometry(116, 78))
  grass.rotation.x = -Math.PI / 2
  scene.add(grass)
  const original = grass.material
  const geometry = grass.geometry
  const renderer = {
    extensions,
    capabilities: { getMaxAnisotropy: () => 4, maxTextureSize: 4096 },
    toneMapping: THREE.NoToneMapping, toneMappingExposure: 0.9,
    shadowMap: { enabled: false, type: THREE.BasicShadowMap }
  }
  const lighting = createLighting(THREE, scene, { renderer, grass, quality, floodlights })
  const contact = scene.getObjectByName('Ball contact shadow')
  const key = scene.children.find(child => child.castShadow)
  return { scene, renderer, grass, geometry, original, contact, key, ...lighting }
}

test('mipmapped grass has gentle bands and local wear at both ends on both tiers', () => {
  const high = rig('high'), low = rig('low')
  const { map, normalMap, isMeshStandardMaterial } = high.grass.material
  assert.ok(isMeshStandardMaterial && high.grass.receiveShadow)
  for (const texture of [map, normalMap]) {
    assert.ok(texture.generateMipmaps)
    assert.equal(texture.minFilter, THREE.LinearMipmapLinearFilter)
    assert.equal(texture.anisotropy, 4)
  }
  assert.equal(map.colorSpace, THREE.SRGBColorSpace)
  assert.ok(low.grass.material.isMeshBasicMaterial)
  assert.equal(low.grass.material.map.minFilter, THREE.LinearMipmapLinearFilter)
  assert.deepEqual(low.grass.material.map.image.data, map.image.data)
  const { data, width, height } = map.image
  function average(x, z, channel) {
    const centre = (height / 2 + z * 8) * width + width / 2 + x * 8
    let sum = 0
    for (let j = -8; j < 8; j++) {
      for (let i = -8; i < 8; i++) sum += data[(centre + j * width + i) * 4 + channel]
    }
    return sum / 256
  }
  for (const sign of [-1, 1]) {
    const contrast = Math.abs(average(sign * 2, 0, 1) - average(sign * 8, 0, 1))
    assert.ok(contrast > 5 && contrast < 24)
    assert.ok(average(sign * 51, 0, 0) > average(sign * 51, 10, 0) + 10)
  }
  assert.equal(high.key.shadow.mapSize.x, 2048)
  assert.equal(low.renderer.shadowMap.enabled, false)
  assert.equal(low.key, undefined)
  high.dispose()
  low.dispose()
})

test('linear HDR probe captures the banks and pitch bounce without painting lamps on the sky', () => {
  const bank = { position: { x: 0, y: 13.55, z: 39.6 },
    direction: new THREE.Vector3(0, -13.55, -0.64 * 39.6).normalize() }
  const { scene, grass, dispose } = rig('high', [bank])
  const probe = scene.environment
  assert.equal(probe.type, THREE.HalfFloatType)
  assert.equal(probe.mapping, THREE.EquirectangularReflectionMapping)
  assert.equal(probe.colorSpace, THREE.LinearSRGBColorSpace)
  const { width, height, data } = probe.image
  const channel = (array, v, c) => THREE.DataUtils.fromHalfFloat(
    array[(Math.floor(v * height) * width + 3 * width / 4) * 4 + c])
  const v = 0.5 + Math.atan2(13.55, 39.6) / Math.PI
  assert.ok(channel(data, v, 1) > 8)
  assert.ok(channel(scene.background.image.data, v, 1) < 2)
  assert.ok(channel(data, 0.1, 1) > 2 * channel(data, 0.1, 0))
  const light = grass.material.lightMap.image
  const sample = (x, y, c) => light.data[4 * (y * light.width + x) + c]
  assert.ok(sample(64, 23, 1) > sample(64, 56, 1))
  dispose()
})

test('a change in terrace vertex albedo reaches the correct probe direction and nearby turf', () => {
  const scene = new THREE.Scene()
  const geometry = new THREE.PlaneGeometry(30, 14)
  const stand = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ vertexColors: true }))
  stand.position.set(-60, 7, 0)
  stand.rotation.y = Math.PI / 2
  scene.add(stand)

  function measure(rgb) {
    geometry.setAttribute('color', new THREE.Float32BufferAttribute([...rgb, ...rgb, ...rgb, ...rgb], 3))
    const { grass, dispose } = rig('high', [], undefined, scene)
    const { data, width, height } = scene.environment.image
    const light = grass.material.lightMap.image
    const west = 4 * (width * (height / 2) + 1)
    const field = x => [...light.data.slice(4 * (40 * light.width + x), 4 * (40 * light.width + x) + 3)]
    const result = {
      reflected: Array.from(data.slice(west, west + 3), THREE.DataUtils.fromHalfFloat),
      home: field(0), centre: field(64), away: field(127)
    }
    dispose()
    return result
  }

  const red = measure([1, 0, 0]), blue = measure([0, 0, 1])
  assert.ok(red.reflected[0] > 0 && red.reflected[2] === 0)
  assert.ok(blue.reflected[2] > 0 && blue.reflected[0] === 0)
  assert.ok(red.home[0] > red.centre[0] && blue.home[2] > blue.centre[2])
  assert.deepEqual(red.away, blue.away)
  assert.deepEqual(red, measure([1, 0, 0]))
})

test('ground bounce decodes sRGB, scales with incident light and vanishes in darkness', () => {
  const scene = new THREE.Scene()
  const sky = new THREE.HemisphereLight(0xffffff, 0xffffff, 0)
  const key = new THREE.DirectionalLight(0xffffff, Math.PI)
  const fill = new THREE.DirectionalLight(0xffffff, 0)
  const map = new THREE.DataTexture(new Uint8Array([128, 255, 0, 255]), 1, 1)
  map.colorSpace = THREE.SRGBColorSpace
  const turf = new THREE.MeshStandardMaterial({ map })
  const sample = () => bakeBounce(THREE, scene, turf, sky, key, fill).incident(0, -1, 0)
  const reflected = sample()
  assert.ok(Math.abs(reflected.r - 0.21586) < 0.0001)
  assert.equal(reflected.g, 1)
  assert.equal(reflected.b, 0)
  key.intensity *= 0.5
  assert.equal(sample().g, 0.5)
  key.intensity = 0
  assert.deepEqual(sample().toArray(), [0, 0, 0])
})

test('relief stays under the paint, rain changes finish without rebuilding maps', () => {
  const { scene, grass, geometry, update, dispose } = rig('high')
  const m = grass.material
  assert.ok(grass.geometry.attributes.position.count > 10000)
  assert.equal(m.roughnessMap, m.displacementMap)
  const { data, width, height } = m.displacementMap.image
  let deepest = 0, min = 255, max = 0
  for (let k = 0; k < data.length; k += 4) {
    const y = data[k] / 255 * m.displacementScale + m.displacementBias
    if (y > 0) assert.fail('grass above line plane')
    if (k < width * 4 || k >= width * (height - 1) * 4 || k / 4 % width === 0 ||
        k / 4 % width === width - 1) assert.equal(y, 0)
    deepest = Math.min(deepest, y)
    min = Math.min(min, data[k + 1])
    max = Math.max(max, data[k + 1])
  }
  assert.ok(deepest < -0.003 && deepest > -0.01 && max - min > 40)
  const probe = scene.environment, dry = m.color.clone()
  const ball = { pos: { x: 0, y: 0.11, z: 0 } }
  update({ ball, settings: { weather: 'rain' } }, 0)
  assert.ok(m.roughness < 0.8 && m.color.g < dry.g)
  update({ ball, settings: { weather: 'dry' } }, 0)
  assert.ok(m.color.equals(dry) && m.roughness === 1)
  assert.equal(scene.environment, probe)
  assert.equal(m.displacementMap.image.data, data)
  dispose()
  assert.equal(grass.geometry, geometry)
  assert.equal(scene.environment, null)
  assert.equal(scene.background, null)
})

test('devices without float targets keep the inexpensive v1 path', () => {
  const { scene, grass, geometry, renderer, dispose } = rig('auto', [], { has: () => false })
  assert.equal(scene.environment, null)
  assert.equal(grass.geometry, geometry)
  assert.equal(renderer.shadowMap.enabled, false)
  assert.ok(grass.material.isMeshBasicMaterial)
  dispose()
})

test('low batches the on-field players and airborne ball, drops stale shadows on seeks', () => {
  const { scene, update, contact, dispose, grass } = rig('low')
  const shadows = scene.getObjectByName('Ground shadows')
  assert.ok(shadows.isInstancedMesh)
  assert.equal(shadows.count, 0)
  const players = Array.from({ length: 22 }, (_, x) => ({ pos: { x, z: 2 } }))
  update({ players, ball: { pos: { x: 4, y: 3, z: 0 } } }, 0)
  assert.equal(shadows.count, 23)
  assert.equal(contact.visible, false)
  const matrix = new THREE.Matrix4()
  shadows.getMatrixAt(0, matrix)
  const centre = new THREE.Vector3().setFromMatrixPosition(matrix)
  assert.ok(centre.x > 4 && centre.z < 0 && centre.y < 0.02)

  players[0].red = true
  const ball = { pos: { x: -12, y: 0.11, z: 8 } }
  update({ players, ball }, 0)
  assert.equal(shadows.count, 21)
  assert.ok(contact.visible)
  shadows.getMatrixAt(0, matrix)
  centre.setFromMatrixPosition(matrix)
  assert.ok(centre.x > 1 && centre.x < 2 && centre.z < 2)
  update({ players: [], ball }, 0)
  assert.equal(shadows.count, 0)
  const released = []
  for (const resource of [shadows, shadows.material, contact.material.map]) {
    resource.addEventListener('dispose', () => released.push(resource))
  }
  dispose()
  assert.equal(new Set(released).size, 3)
  assert.equal(released.length, 3)
  assert.deepEqual(scene.children, [grass])
})

test('fixed shadow map covers both boxes and contact follows the presented ball on cuts', () => {
  const { key, contact, update, dispose } = rig()
  const camera = new THREE.PerspectiveCamera(16, 336 / 188, 0.1, 250)
  key.updateMatrixWorld()
  key.shadow.updateMatrices(key)
  const fixed = key.shadow.matrix.clone()
  for (const x of [-52.5, 0, 52.5]) {
    for (const z of [-34, 0, 34]) {
      camera.position.set(x, 25, 92)
      camera.lookAt(x, 0, -4.5)
      const pos = Object.freeze({ x, y: 0.11, z })
      const state = Object.freeze({ ball: Object.freeze({ pos }) })
      update(state, 1 / 60, camera)
      key.updateMatrixWorld()
      key.shadow.updateMatrices(key)
      assert.ok(key.shadow.matrix.equals(fixed))
      const uv = new THREE.Vector3(x, 0, z).applyMatrix4(fixed)
      assert.ok(uv.toArray().every(n => n > 0 && n < 1))
      assert.ok(contact.visible && contact.position.x === x && contact.position.z === z)
      const { opacity } = contact.material
      const width = contact.scale.x
      update({ ball: { pos: { x, y: 0.55, z } } }, 0, camera)
      assert.ok(contact.scale.x > width && contact.material.opacity < opacity)
      update({ ball: { pos: { x, y: 3, z } } }, 0, camera)
      assert.equal(contact.visible, false)
    }
  }
  dispose()
})

test('dispose restores renderer and B01 mesh, releasing only owned resources once', () => {
  const { scene, renderer, grass, original, contact, key, dispose } = rig()
  key.shadow.map = new THREE.WebGLRenderTarget()
  const owned = [grass.material, grass.material.map, grass.material.normalMap,
    grass.geometry, grass.material.lightMap, grass.material.displacementMap,
    scene.environment, scene.background,
    contact.geometry, contact.material, contact.material.map, key.shadow.map]
  let released = 0
  for (const item of owned) item.addEventListener('dispose', () => released++)
  original.addEventListener('dispose', () => assert.fail('disposed pitch material'))
  assert.ok(renderer.shadowMap.enabled)
  dispose()
  dispose()
  assert.equal(released, owned.length)
  assert.deepEqual(scene.children, [grass])
  assert.equal(grass.material, original)
  assert.equal(grass.receiveShadow, false)
  assert.deepEqual(renderer.shadowMap, { enabled: false, type: THREE.BasicShadowMap })
  assert.equal(renderer.toneMapping, THREE.NoToneMapping)
  assert.equal(renderer.toneMappingExposure, 0.9)
})

// Opt in with B07_CHROMIUM=/path/to/chromium in the integrated checkout.
// Serve only local modules via Playwright. No web server or remote assets.
test('A01 camera pan on B01 keeps turf stable and ball and shadow distinct', {
  skip: !process.env.B07_CHROMIUM
}, async t => {
  const { chromium } = await import('playwright')
  const { fileURLToPath } = await import('node:url')
  const browser = await chromium.launch({
    executablePath: process.env.B07_CHROMIUM,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  await page.route('http://pitch.test/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/') return route.fulfill({
      contentType: 'text/html',
      body: '<script type="importmap">{"imports":{"three":"/three.module.js"}}</script>'
    })
    if (!/^\/(three\.(core|module)\.js|(pitch|lighting)\/\w+\.mjs)$/.test(path)) return route.abort()
    const url = path.startsWith('/three.')
      ? new URL(path.slice(1), import.meta.resolve('three'))
      : new URL('..' + path, import.meta.url)
    return route.fulfill({ path: fileURLToPath(url), contentType: 'text/javascript' })
  })
  await page.goto('http://pitch.test/')
  const samples = await page.evaluate(async () => {
    const T = await import('three')
    const { createPitch, pitch } = await import('/pitch/index.mjs')
    const { createLighting } = await import('/lighting/index.mjs')
    const renderer = new T.WebGLRenderer({ antialias: true })
    const w = 1008, h = 564
    renderer.setSize(w, h)
    const gl = renderer.getContext()
    const scene = new T.Scene()
    const { grass } = createPitch(T, scene)
    const camera = new T.PerspectiveCamera(16, w / h, 0.1, 250)
    const ball = new T.Mesh(new T.SphereGeometry(pitch.ballRadius, 24, 16),
      new T.MeshStandardMaterial({ color: 0xffffff }))
    const player = new T.Mesh(new T.CapsuleGeometry(0.24, 1.32),
      new T.MeshStandardMaterial({ color: 0xffffff }))
    player.castShadow = true
    scene.add(ball, player)
    // Exercise the contact term independently of the directional map.
    const frames = [], close = []
    let peakHDR
    // B08 light bank layout. Use plain vectors as supplied by integration.
    const floodlights = []
    function bank(x, z, tx, tz) {
      const direction = new T.Vector3(tx - x, -13.55, tz - z).normalize()
      floodlights.push({ position: { x, y: 13.55, z }, direction })
    }
    for (const sign of [-1, 1]) {
      const z = sign * 39.6
      for (const x of [-42.4, -21.2, 0, 21.2, 42.4]) bank(x, z, 0.75 * x, 0.36 * z)
      for (const side of [-23, 0, 23]) bank(sign * 58.1, side, sign * 34, 0.45 * side)
    }
    function patch(x, y, z) {
      const centre = new T.Vector3(x, y, z).project(camera)
      const pixels = new Uint8Array(4 * 9 * 9)
      gl.readPixels(Math.floor((centre.x + 1) * w / 2) - 4,
        Math.floor((centre.y + 1) * h / 2) - 4, 9, 9, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
      const luma = Array.from({ length: 81 }, (_, i) =>
        (pixels[i * 4] + 2 * pixels[i * 4 + 1] + pixels[i * 4 + 2]) / 4)
      return { min: Math.min(...luma), max: Math.max(...luma),
        mean: luma.reduce((a, b) => a + b) / 81 }
    }
    for (const quality of ['high', 'low']) {
      const rig = createLighting(T, scene, { renderer, grass, quality, floodlights })
      for (const end of [-1, 1]) {
        player.position.set(end * 38, 0.9, 8)
        for (let frame = 0; frame < 8; frame++) {
          const x = end * (40 + frame * 0.18)
          camera.position.set(x, 25, 92)
          camera.lookAt(x, 0, -4.5)
          ball.position.set(x, pitch.ballRadius, -6 + frame * 1.5)
          rig.update({ players: [{ pos: player.position }], ball: { pos: ball.position } }, 1 / 60, camera)
          renderer.render(scene, camera)
          const turf = patch(end * 38, 0, -14)
          const lit = patch(x, pitch.ballRadius, ball.position.z)
          const cast = patch(player.position.x + 0.44, 0, 7.4)
          // Same pixels without the foreground objects or their shadows.
          ball.visible = player.visible = false
          rig.update({ players: [], ball: { pos: { x, y: 3, z: ball.position.z } } }, 0, camera)
          renderer.render(scene, camera)
          const ground = patch(x, pitch.ballRadius, ball.position.z)
          const bare = patch(player.position.x + 0.44, 0, 7.4)
          frames.push({ end, quality, turf: turf.mean, highlight: lit.max - ground.max,
            contact: ground.min - lit.min, cast: bare.mean - cast.mean })
          ball.visible = player.visible = true
        }
      }
      if (quality === 'high') {
        // The real r180 PBR shader must receive the prefiltered CubeUV target.
        const pmrem = renderer.properties.get(grass.material).envMap
        if (pmrem?.mapping !== T.CubeUVReflectionMapping || pmrem.type !== T.HalfFloatType) {
          throw new Error('No linear PMREM on the grass')
        }
        if (renderer.properties.get(player.material).envMap !== pmrem ||
            renderer.properties.get(ball.material).envMap !== pmrem) {
          throw new Error('Moving geometry did not receive the shared bounce probe')
        }
        const { textures, geometries } = renderer.info.memory
        camera.fov = 40
        camera.updateProjectionMatrix()
        for (const end of [-1, 1]) {
          for (let i = 0; i < 4; i++) {
            const z = i * 0.15
            camera.position.set(end * (35 + i * 0.06), 1.4, z + 3)
            camera.lookAt(end * 36, 0, z)
            ball.position.set(end * 35.6, pitch.ballRadius, z)
            const weather = i < 2 ? 'dry' : 'rain'
            rig.update({ settings: { weather }, ball: { pos: ball.position } }, 1 / 60, camera)
            renderer.render(scene, camera)
            const line = patch(end * 36.06, 0, z)
            const turf = patch(end * 36.42, 0, z)
            const lit = patch(end * 35.6, pitch.ballRadius, z)
            close.push({ end, weather, line: line.mean - turf.mean, ball: lit.max - turf.mean })
          }
        }
        if (renderer.info.memory.textures !== textures || renderer.info.memory.geometries !== geometries) {
          throw new Error('New GPU resources during pan or weather change')
        }
        // B11 composites offscreen. Verify that radiance above display
        // white reaches a linear target before the one final tone map.
        const target = new T.WebGLRenderTarget(33, 33, { type: T.HalfFloatType })
        camera.position.set(0, 0, 0)
        camera.lookAt(scene.getObjectByName('Harbour key').position)
        renderer.setRenderTarget(target)
        renderer.render(scene, camera)
        const pixel = new Uint16Array(4)
        renderer.readRenderTargetPixels(target, 16, 16, 1, 1, pixel)
        peakHDR = T.DataUtils.fromHalfFloat(pixel[0])
        renderer.setRenderTarget(null)
        target.dispose()
        camera.fov = 16
        camera.updateProjectionMatrix()
      }
      rig.dispose()
    }
    return { frames, close, peakHDR }
  })
  assert.deepEqual(errors, [])
  assert.ok(Number.isFinite(samples.peakHDR) && samples.peakHDR > 4)
  assert.equal(samples.close.length, 8)
  t.diagnostic(JSON.stringify({ peakHDR: samples.peakHDR,
    minLineContrast: Math.min(...samples.close.map(shot => shot.line)),
    minBallContrast: Math.min(...samples.close.map(shot => shot.ball)) }))
  for (const shot of samples.close) {
    assert.ok(shot.line > 65 && shot.ball > 55, JSON.stringify(shot))
  }
  for (const quality of ['high', 'low']) {
    for (const end of [-1, 1]) {
      const group = samples.frames.filter(s => s.end === end && s.quality === quality)
      assert.equal(group.length, 8)
      const means = group.map(s => s.turf)
      if (quality === 'low') {
        const high = samples.frames.filter(s => s.end === end && s.quality === 'high')
        assert.ok(means.every((mean, i) => Math.abs(mean - high[i].turf) < 6))
      }
      const drift = Math.max(...means) - Math.min(...means)
      const highlight = Math.min(...group.map(s => s.highlight))
      const contact = Math.min(...group.map(s => s.contact))
      const cast = Math.min(...group.map(s => s.cast))
      t.diagnostic(JSON.stringify({ quality, end, drift, highlight, contact, cast }))
      assert.ok(drift < 3 && highlight > 60 && contact > 15 && cast > 4)
    }
  }
})
