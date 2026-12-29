import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { createLighting } from '../lighting/index.mjs'
import { createTurf } from '../lighting/turf.mjs'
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
  // Direction is filtered with the diffuse texture. Follow one lane
  // through the field to check the strength varies along its length.
  const along = Array.from({ length: 31 }, (_, i) => average(8, i * 2 - 30, 3))
  assert.ok(Math.max(...along) - Math.min(...along) > 25)
  assert.ok(Math.min(...along) > 128)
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
  // The beam covers several metres in each direction and falls away
  // between banks. Compare low with the high unlit albedo to isolate
  // lighting from local variations in mowing direction and wear.
  const low = rig('low', [bank])
  const base = grass.material.map.image
  const baked = low.grass.material.map.image
  function delta(x) {
    const k = 4 * ((base.height / 2 + 18 * 8) * base.width + base.width / 2 + x * 8) + 1
    return baked.data[k] - base.data[k]
  }
  for (const sign of [-1, 1]) {
    assert.ok(delta(sign) > 8 && delta(14 * sign) < -12)
    assert.ok(sample(64 + sign, 18, 1) > sample(64 + 17 * sign, 18, 1) + 100)
  }
  assert.equal(low.grass.material.lightMap, null)
  low.dispose()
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
  stand.material.map = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1)
  const concrete = measure([1, 0, 0])
  assert.ok(Math.abs(concrete.reflected[0] / red.reflected[0] - 128 / 255) < 0.001)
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

test('only the verified r180 turf and CubeUV layout select the fast lookup', () => {
  const atlas = { mapping: THREE.CubeUVReflectionMapping, image: { width: 384, height: 512 } }
  function compile(material, envMap = atlas) {
    const shader = {
      ...THREE.ShaderLib.standard,
      envMapMode: envMap?.mapping,
      envMapCubeUVHeight: envMap?.image.height
    }
    material.onBeforeCompile(shader, { properties: { get: () => ({ envMap }) } })
    return shader.fragmentShader
  }
  const high = createTurf(THREE, false, 1)
  const optimized = compile(high)
  assert.match(optimized, /#define textureCubeUV turfCubeUV/)
  assert.match(optimized, /if \(roughness < 0\.21\) return textureCubeUV\(/)
  const stock = compile(createTurf(THREE, true, 1))
  assert.doesNotMatch(stock, /turfCubeUV/)
  assert.match(stock, /#include <envmap_physical_pars_fragment>/)
  for (const envMap of [
    null, { ...atlas, mapping: THREE.CubeReflectionMapping },
    { ...atlas, image: { width: 512, height: 512 } },
    { ...atlas, image: { width: 384, height: 256 } }
  ]) assert.equal(compile(high, envMap), stock)
  const chunks = THREE.ShaderChunk
  for (const overrides of [
    { REVISION: '181' },
    { ShaderChunk: { ...chunks, cube_uv_reflection_fragment:
      chunks.cube_uv_reflection_fragment.replace('cubeUV_minTileSize 16.0', 'cubeUV_minTileSize 32.0') } },
    { ShaderChunk: { ...chunks, envmap_physical_pars_fragment: undefined } }
  ]) {
    const fallback = createTurf({ ...THREE, ...overrides }, false, 1)
    assert.equal(compile(fallback), stock)
    assert.notEqual(fallback.customProgramCacheKey(), high.customProgramCacheKey())
  }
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
  // Even the glossiest wet blade stays on r180's equal-size PMREM tiles.
  // Filtering averages these texels and geometry roughness only adds to it.
  assert.ok(m.roughness * min / 255 > 0.21)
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

test('world cells survive patch changes and replay cuts on both tiers', () => {
  for (const quality of ['high', 'low']) {
    const { scene, update, dispose } = rig(quality)
    const blades = scene.getObjectByName('Turf blades')
    const camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.1, 200)
    function look(x, y = 0.75) {
      camera.position.set(x, y, 2)
      camera.lookAt(x, 0, 0)
      update({ ball: { pos: { x, y: 0.11, z: 0 } } }, 0, camera)
    }
    look(0, 25) // Almost vertical. The projected blade height vanishes.
    assert.ok(blades.isInstancedMesh && !blades.visible)
    assert.equal(blades.renderOrder, -2)
    assert.equal(blades.material.depthWrite, false)
    assert.equal(blades.material.side, THREE.DoubleSide)
    assert.ok(blades.material.forceSinglePass && blades.material.transparent)
    assert.equal(blades.material.toneMapped, quality !== 'low')
    // At the same height with an oblique lens the foreground survives.
    camera.position.set(0, 25, 32)
    camera.lookAt(0, 0, 0)
    update({ ball: { pos: { x: 0, y: 0.11, z: 0 } } }, 0, camera)
    const { farStem, bladeFade } = blades.geometry.attributes
    assert.ok(blades.visible && blades.count > 150 && blades.count < (quality === 'low' ? 3500 : 10000))
    const stems = blades.count * blades.geometry.index.count / (quality === 'low' ? 3 : 9)
    assert.ok(stems > 1000)
    assert.ok(farStem.array.subarray(0, blades.count).every(v => v === 1))
    assert.ok(bladeFade.array.subarray(0, blades.count).some(v => v > 0 && v < 1))
    look(-0.02)
    assert.ok(blades.visible && blades.count < (quality === 'low' ? 5000 : 17000))
    const { array, version } = blades.instanceMatrix
    const saved = array.slice(0, 16 * blades.count)
    look(-0.02)
    assert.equal(blades.instanceMatrix.version, version)
    look(0.06)
    // Compare each shared stem's entire transform through a tile crossing.
    const shared = new Map()
    for (let i = 0; i < saved.length; i += 16) shared.set(saved[i + 12] + '/' + saved[i + 14], i)
    let overlap = 0
    for (let i = 0; i < 16 * blades.count; i += 16) {
      const k = shared.get(array[i + 12] + '/' + array[i + 14])
      if (k === undefined) continue
      overlap++
      assert.deepEqual(array.subarray(i, i + 16), saved.subarray(k, k + 16))
      assert.equal(Math.sign(array[i + 6]), Math.floor(array[i + 12] / 5.25) & 1 ? 1 : -1)
    }
    assert.ok(overlap > 0.65 * blades.count)
    look(52.4)
    for (let i = 0; i < blades.count; i++) assert.ok(array[16 * i + 12] <= 52.5)
    look(-0.02)
    assert.deepEqual(array.subarray(0, blades.count * 16), saved)
    look(-40, 25)
    assert.equal(blades.visible, false)
    dispose()
  }
})

test('contacts follow animated boots and grounded torso through lift, fall and recovery', () => {
  for (const quality of ['high', 'low']) {
    const { scene, contact, update, dispose } = rig(quality)
    const root = new THREE.Group()
    root.userData.playerId = 'test'
    root.userData.height = 1.8
    root.position.set(-38, 0, 5)
    scene.add(root)
    function joint(parent, name, x, y, z) {
      const node = new THREE.Bone()
      node.name = name
      node.position.set(x, y, z)
      parent.add(node)
      return node
    }
    const hips = joint(root, 'hips', 0, 0.94, 0)
    const chest = joint(hips, 'chest', 0, 0.4, 0)
    const left = joint(hips, 'leftFoot', 0.1, -0.86, 0)
    const right = joint(hips, 'rightFoot', -0.1, -0.86, 0)
    joint(left, 'leftToe', 0, -0.045, 0.15)
    joint(right, 'rightToe', 0, -0.045, 0.15)
    const state = { players: [{ id: 'test', pos: { x: 0, z: 0 } }], ball: { pos: { x: 3, y: 0.11, z: 0 } } }
    const shadows = scene.getObjectByName('Ground shadows')
    const alpha = shadows.geometry.attributes.contactOpacity
    const data = shadows.instanceMatrix.array
    update(state, 0)
    const planted = alpha.getX(0), count = shadows.count
    assert.equal(count, 5)
    const cast = alpha.getX(2)
    assert.ok(Math.abs(data[12] + 37.9) < 0.001 && Math.abs(data[14] - 5.0588) < 0.001)
    left.position.y += 0.15
    update(state, 0)
    assert.ok(alpha.getX(0) < planted / 2 && alpha.getX(1) === planted)
    left.position.y -= 0.15
    root.position.y = 0.6
    update(state, 0)
    assert.equal(shadows.count, count - 2)
    assert.ok(alpha.getX(0) < cast / 2)
    root.position.y = 0
    hips.position.y = 0.16
    chest.position.set(0.4, 0, 0)
    update(state, 0)
    assert.equal(shadows.count, count)
    assert.ok(Math.abs(data[44] + 37.8) < 0.001 && alpha.getX(2) > 0.3)
    const down = Math.hypot(data[32], data[34])
    chest.position.x = 0.1
    update(state, 0)
    assert.ok(Math.hypot(data[32], data[34]) < down - 0.25)
    hips.position.y = 0.94
    chest.position.set(0, 0.4, 0)
    update(state, 0)
    assert.equal(shadows.count, count)
    assert.equal(alpha.getX(0), planted)
    const broadcast = new THREE.PerspectiveCamera()
    broadcast.position.y = 25
    update(state, 1 / 60, broadcast)
    assert.equal(shadows.count, 5)
    assert.ok(data[44] > -37.3 && data[46] < 4.65)
    // Two leg masks bridge the projected torso to the animated boots.
    for (const k of [60, 76]) assert.ok(data[k] > -38 && data[k] < data[44])
    const wide = data.slice(0, 80)
    const wideWeights = alpha.array.slice(0, 5)
    broadcast.position.y = 1.44
    update(state, 0, broadcast)
    assert.equal(shadows.count, 5)
    assert.ok(alpha.getX(2) > 0.2 && alpha.getX(2) < wideWeights[2])
    assert.ok(alpha.getX(3) > 0.1 && alpha.getX(3) < wideWeights[3])
    assert.ok(data[44] > -37.4 && data[44] < wide[44])
    const seated = contact.material.opacity
    state.ball.pos.y = 0.32 // parry
    update(state, 0, broadcast)
    assert.ok(contact.material.opacity > 0.2 && contact.material.opacity < seated)
    state.ball.pos.y = 0.11
    broadcast.position.y = 4
    update(state, 0, broadcast)
    assert.equal(shadows.count, count)
    assert.ok(alpha.getX(0) >= planted && alpha.getX(0) < wideWeights[0])
    assert.equal(contact.material.opacity, seated)
    broadcast.position.y = 25
    update(state, 0, broadcast)
    assert.deepEqual(data.slice(0, 80), wide)
    assert.deepEqual(alpha.array.slice(0, 5), wideWeights)
    // Read the live scene after pose, even with stale state on a seek.
    const mesh = new THREE.Object3D()
    mesh.name = 'FIFOS match ball'
    mesh.position.set(-38, 0.11, 6)
    scene.add(mesh)
    broadcast.position.set(-38, 1.44, 9)
    broadcast.lookAt(-38, 0, 6)
    state.tick = 104
    update(state, 0, broadcast)
    assert.equal(contact.position.x, -38)
    assert.equal(contact.position.z, 6)
    const shader = { uniforms: {}, vertexShader: '', fragmentShader: '' }
    scene.getObjectByName('Turf blades').material.onBeforeCompile(shader)
    const { pressure, pressureCount, grassTime } = shader.uniforms
    assert.equal(pressureCount.value, 3)
    const clock = grassTime.value
    const supports = pressure.value.slice(0, 9)
    mesh.position.y += 0.4
    left.rotation.x = 0.3
    left.position.y += 0.045
    state.tick = 70
    update(state, 0, broadcast)
    assert.ok(data[14] > 5.065) // pressure moves to the forefoot at toe-off
    assert.ok(pressureCount.value < 3 && grassTime.value < clock)
    assert.ok(contact.material.opacity < seated / 2)
    left.rotation.x = 0
    left.position.y -= 0.045
    mesh.position.y = 0.11
    state.tick = 104
    update(state, 0, broadcast)
    assert.equal(grassTime.value, clock)
    assert.deepEqual(pressure.value.slice(0, 9), supports)
    root.visible = mesh.visible = false
    update(state, 0, broadcast)
    assert.equal(shadows.count, 0)
    assert.equal(pressureCount.value, 0)
    assert.equal(contact.visible, false)
    scene.remove(root, mesh)
    root.visible = mesh.visible = true
    update(state, 0, broadcast)
    assert.equal(shadows.count, 0)
    assert.equal(contact.visible, false)
    scene.add(root, mesh)
    state.players[0].red = true
    update(state, 0)
    assert.equal(shadows.count, 0)
    assert.equal(contact.visible, true)
    dispose()
  }
})

test('low batches players separately from the single ball shadow, drops stale shadows on seeks', () => {
  const { scene, update, contact, dispose, grass } = rig('low')
  const shadows = scene.getObjectByName('Ground shadows')
  assert.ok(shadows.isInstancedMesh)
  assert.equal(shadows.count, 0)
  const players = Array.from({ length: 22 }, (_, x) => ({ pos: { x, z: 2 } }))
  update({ players, ball: { pos: { x: 4, y: 3, z: 0 } } }, 0)
  assert.equal(shadows.count, 22)
  assert.ok(contact.visible && contact.material.opacity < 0.15)
  assert.ok(contact.position.x > 4 && contact.position.z < 0 && contact.position.y < 0.02)
  const matrix = new THREE.Matrix4()
  const centre = new THREE.Vector3()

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
  const blades = scene.getObjectByName('Turf blades')
  const players = scene.getObjectByName('Ground shadows')
  const owned = [blades, blades.geometry, blades.material, players, players.geometry, players.material,
    grass.material, grass.material.map, grass.material.normalMap,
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
    if (!/^\/(three\.(core|module)\.js|(pitch|lighting|athlete|roster)\/\w+\.mjs)$/.test(path)) return route.abort()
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
    const w = 1280, h = 720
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
    // Exercise the same boot, leg and torso batch as a B10 athlete.
    const actor = new T.Group()
    actor.userData.playerId = 'runner'
    const hips = new T.Bone()
    hips.name = 'hips'
    hips.position.y = 0.94
    actor.add(hips)
    for (const [name, x, y, z] of [
      ['chest', 0, 0.38, 0],
      ['leftFoot', 0.14, -0.86, 0], ['leftToe', 0.14, -0.91, 0.15],
      ['rightFoot', -0.14, -0.86, 0], ['rightToe', -0.14, -0.91, 0.15]
    ]) {
      const joint = new T.Bone()
      joint.name = name
      joint.position.set(x, y, z)
      hips.add(joint)
    }
    scene.add(ball, player, actor)
    // Exercise the contact term independently of the directional map.
    const frames = [], close = [], sheen = [], replay = [], lookup = []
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
        actor.position.set(end * 38, 0, 8)
        const key = scene.getObjectByName('Harbour key').position
        const torso = actor.position.clone().addScaledVector(key, -1.12 / key.y)
        for (let frame = 0; frame < 8; frame++) {
          const x = end * (40 + frame * 0.18)
          camera.position.set(x, 25, 92)
          camera.lookAt(x, 0, -4.5)
          ball.position.set(x, pitch.ballRadius, -6 + frame * 1.5)
          rig.update({ players: [{ id: actor.userData.playerId, pos: actor.position }], ball: { pos: ball.position } }, 1 / 60, camera)
          renderer.render(scene, camera)
          const turf = patch(end * 38, 0, -14)
          const lit = patch(x, pitch.ballRadius, ball.position.z)
          const cast = patch(torso.x, 0, torso.z)
          // Same pixels without the foreground objects or their shadows.
          ball.visible = player.visible = false
          rig.update({ players: [], ball: { pos: { x, y: 3, z: ball.position.z } } }, 0, camera)
          renderer.render(scene, camera)
          const ground = patch(x, pitch.ballRadius, ball.position.z)
          const bare = patch(torso.x, 0, torso.z)
          frames.push({ end, quality, turf: turf.mean, highlight: lit.max - ground.max,
            contact: ground.min - lit.min, cast: bare.mean - cast.mean })
          ball.visible = player.visible = true
        }
      }
      // Measure the change in contrast between the same two lanes
      // looking with and against the comb, independent of fixed albedo.
      const contrast = []
      for (const side of [-1, 1]) {
        camera.position.set(0, 14, side * 47)
        camera.lookAt(0, 0, 0)
        rig.update({ ball: { pos: ball.position } }, 0, camera)
        renderer.render(scene, camera)
        contrast.push(patch(-2.6, 0, 2).mean - patch(2.6, 0, 2).mean)
      }
      sheen.push({ quality, change: contrast[1] - contrast[0] })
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
      }
      let warm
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
          warm ??= { ...renderer.info.memory }
          const line = patch(end * 36.06, 0, z)
          const turf = patch(end * 36.42, 0, z)
          const lit = patch(end * 35.6, pitch.ballRadius, z)
          close.push({ end, weather, line: line.mean - turf.mean, ball: lit.max - turf.mean })
        }
      }
      // Isolate both draws from the visible geometry. At a grazing
      // angle the large, flat Low pitch can otherwise hide an entire
      // contact. Compare the same pixels on paint and beyond the pitch.
      camera.fov = 42
      camera.updateProjectionMatrix()
      player.visible = ball.visible = false
      const stamps = scene.getObjectByName('Ground shadows')
      const contact = scene.getObjectByName('Ball contact shadow')
      for (const end of [-1, 1]) {
        const x = end * 52.44, z = 14
        camera.position.set(x - end * 2, 1.44, z + 5.1)
        camera.lookAt(x, 0.67, z)
        actor.position.set(x - 0.14, 0, z - 1.08)
        const state = { players: [{ id: 'runner', pos: actor.position }],
          ball: { pos: { x, y: pitch.ballRadius, z } } }
        function read() {
          renderer.render(scene, camera)
          return [patch(x, 0, z), patch(x, 0, z - 1), patch(end * 52.61, 0, z)].map(p => p.mean)
        }
        rig.update(state, 0, camera)
        const down = read()
        contact.visible = stamps.visible = false
        const base = read()
        stamps.visible = true
        state.ball.pos.y += 0.4
        actor.position.y += 0.4
        rig.update(state, 0, camera)
        const up = read()
        if (base[0] - down[0] < 35 || base[1] - down[1] < 30 ||
            up[0] - down[0] < 20 || up[1] - down[1] < 15 ||
            Math.abs(base[2] - down[2]) > 1 || Math.abs(base[2] - up[2]) > 1) {
          throw new Error(JSON.stringify({ quality, end, down, up, base }))
        }
      }
      ball.visible = player.visible = true
      // Compare just the turf at boot height to an identical render
      // without blades. A nonzero instance count alone missed fully faded
      // geometry on the far edge of the original near-camera patch.
      const blades = scene.getObjectByName('Turf blades')
      for (const [height, distance, end] of [[1.4, 4, -1], [1.44, 5.5, 1], [1.44, 5.5, -1], [1.8, 6, 1], [2.2, 8, -1]]) {
        const x = end * 35.6
        camera.position.set(x, height, distance)
        camera.lookAt(x, 0.65, 0)
        ball.position.set(x, pitch.ballRadius, 0)
        rig.update({ ball: { pos: ball.position } }, 0, camera)
        renderer.render(scene, camera)
        const calls = renderer.info.render.calls
        const base = new T.Vector3(x, 0, 0).project(camera)
        const row = Math.round((1 + base.y) * h / 2)
        function band() {
          const pixels = new Uint8Array(320 * 40 * 4)
          gl.readPixels(w / 2 - 160, row - 20, 320, 40, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
          return pixels
        }
        const withBlades = band()
        blades.visible = false
        renderer.render(scene, camera)
        const bare = band()
        let changed = 0
        for (let k = 0; k < bare.length; k += 4) {
          if (Math.abs(bare[k + 1] - withBlades[k + 1]) >= 3) changed++
        }
        const draws = calls - renderer.info.render.calls
        // Isolate the soft cast beside the player from the mapped shadow.
        actor.position.set(x - 1.6, 0, 0)
        player.position.copy(actor.position)
        player.position.y = 0.9
        rig.update({ players: [{ id: 'runner', pos: actor.position }], ball: { pos: ball.position } }, 0, camera)
        renderer.render(scene, camera)
        const cast = patch(x - 0.8, 0, -0.46)
        stamps.visible = false
        renderer.render(scene, camera)
        const bareCast = patch(x - 0.8, 0, -0.46)
        stamps.visible = true
        replay.push({ quality, distance, changed, draws, cast: bareCast.mean - cast.mean })
      }
      if (renderer.info.memory.textures !== warm.textures || renderer.info.memory.geometries !== warm.geometries) {
        throw new Error('New GPU resources during pan or weather change')
      }
      camera.fov = 16
      camera.updateProjectionMatrix()
      if (quality === 'high') {
        // Use the actual unsupported-revision callback as the stock control
        // on this same material, renderer and PMREM. Check both linked shaders.
        const { createTurf } = await import('/lighting/turf.mjs')
        const material = grass.material
        const compile = material.onBeforeCompile
        const control = createTurf({ ...T, REVISION: 'unknown' }, false, 1).onBeforeCompile
        function sample(hook) {
          material.onBeforeCompile = hook
          material.needsUpdate = true
          renderer.render(scene, camera)
          const { fragmentShader } = renderer.properties.get(material).currentProgram
          if (gl.getShaderSource(fragmentShader).includes('vec4 turfCubeUV(') !== (hook === compile)) {
            throw new Error('Unexpected CubeUV program')
          }
          const data = new Uint8Array(4 * 320 * 128)
          gl.readPixels(480, 128, 320, 128, gl.RGBA, gl.UNSIGNED_BYTE, data)
          return data
        }
        for (const [weather, height, distance, glossy] of [
          ['dry', 25, 92], ['rain', 1.44, 5.5], ['rain', 1.44, 5.5, true]
        ]) {
          camera.position.set(0, height, distance)
          camera.lookAt(0, 0, 0)
          rig.update({ settings: { weather }, ball: { pos: ball.position } }, 0, camera)
          // Force samples across variable-size tiles below the 0.21 boundary.
          if (glossy) material.roughness = 0.1
          const base = sample(control), optimized = sample(compile)
          let peak = 0
          for (let k = 0; k < base.length; k++) peak = Math.max(peak, Math.abs(optimized[k] - base[k]))
          lookup.push({ weather, roughness: material.roughness, peak })
        }
        rig.update({ ball: { pos: ball.position } }, 0, camera)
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
      }
      rig.dispose()
    }
    return { frames, close, peakHDR, sheen, replay, lookup }
  })
  // Isolate B10 self-occlusion from foot contacts, mapped shadows and kit
  // colour. Keep a fixed neutral source while the arm moves away and back.
  const body = await page.evaluate(async () => {
    const T = await import('three')
    const { createAthlete } = await import('/athlete/index.mjs')
    const { clubs } = await import('/roster/index.mjs')
    const { createOcclusion } = await import('/lighting/occlusion.mjs')
    const club = clubs.find(c => c.id === 'CBA')
    const player = club.players.find(p => p.id === 'CBA-sar')
    const { root, joints, dispose } = createAthlete(T, { player, club })
    const scene = new T.Scene()
    scene.add(root, new T.AmbientLight(0xffffff, Math.PI))
    const camera = new T.OrthographicCamera(-0.65, 0.65, 0.65, -0.65, 0.1, 10)
    camera.position.set(0, 1.32, 3)
    const renderer = new T.WebGLRenderer()
    renderer.setSize(320, 320)
    const gl = renderer.getContext()
    const materials = root.levels[0].object.material
    const hooks = materials.map(m => m.onBeforeCompile)
    for (const m of materials) {
      m.color.setHex(0xaaaaaa)
      m.vertexColors = false
      m.map = m.normalMap = m.roughnessMap = null
    }
    const occlusion = createOcclusion(T)
    function sample(update) {
      root.updateMatrixWorld(true)
      update?.()
      renderer.render(scene, camera)
      const pixels = new Uint8Array(320 * 320 * 4)
      gl.readPixels(0, 0, 320, 320, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
      return pixels
    }
    const before = sample()
    const calls = renderer.info.render.calls
    const update = occlusion.bind(root)
    const after = sample(update)
    const extraCalls = renderer.info.render.calls - calls
    function region(joint, radius) {
      const centre = joint.getWorldPosition(new T.Vector3()).project(camera)
      const x = Math.round((1 + centre.x) * 160)
      const y = Math.round((1 + centre.y) * 160)
      let count = 0
      for (let j = y - radius; j <= y + radius; j++) {
        for (let i = x - radius; i <= x + radius; i++) {
          const k = (j * 320 + i) * 4
          if (before[k] - after[k] >= 10) count++
        }
      }
      return count
    }
    const neck = region(joints.neck, 23), arm = region(joints.leftArm, 40)
    joints.leftArm.rotation.z = 1.3
    const away = sample(update)
    joints.leftArm.rotation.z = 0
    const repeated = sample(update)
    occlusion.dispose()
    const restored = sample()
    const result = { neck, arm, extraCalls,
      moved: away.some((v, i) => after[i] !== v),
      replay: repeated.every((v, i) => after[i] === v),
      restored: restored.every((v, i) => before[i] === v) &&
        materials.every((m, i) => m.onBeforeCompile === hooks[i]) }
    dispose()
    renderer.dispose()
    return result
  })
  // Resolve a single tilted clump in profile at two magnifications.
  // Read its first raster row, so the tip's intentional lean cannot mask
  // a root drifting as the shader widens an individual stem.
  const zoom = await page.evaluate(async () => {
    const T = await import('three')
    const { createBlades } = await import('/lighting/blades.mjs')
    const renderer = new T.WebGLRenderer()
    renderer.setSize(640, 300)
    const gl = renderer.getContext()
    const scene = new T.Scene()
    const camera = new T.OrthographicCamera(-0.32, 0.32, 0.15, -0.15, 0.1, 25)
    camera.position.z = 2
    const turf = new T.MeshBasicMaterial()
    const blades = createBlades(T, turf, true)
    const points = new Float32Array(45 * 3)
    blades.update(camera, 0, { count: 1, points })
    const { mesh } = blades
    scene.add(mesh)
    mesh.visible = true
    mesh.count = 1
    mesh.setMatrixAt(0, new T.Matrix4().set(
      0.0048, 0, 0, 0,
      0, 0.04, 0, 0,
      0.0064, 0, 0.04, 0,
      0, 0, 0, 1))
    mesh.setColorAt(0, new T.Color(1, 1, 1))
    const { bladeOffset, bladeFade, farStem } = mesh.geometry.attributes
    bladeFade.setX(0, 1)
    let start = 0, expected = 0
    for (let i = 0; i < (bladeOffset?.count ?? 0); i += 3) {
      const x = 0.6 * bladeOffset.getX(i) - 0.8 * bladeOffset.getY(i)
      if (Math.abs(x) > Math.abs(expected)) {
        start = i
        expected = x
      }
    }
    mesh.geometry.setDrawRange(start, 3)
    points[0] = expected
    points[1] = bladeOffset ? 0.8 * bladeOffset.getX(start) + 0.6 * bladeOffset.getY(start) : 0
    const roots = []
    for (const [zoom, far] of [[1.5, 0], [1, 1], [1.5, 0]]) {
      camera.zoom = zoom
      camera.updateProjectionMatrix()
      farStem.setX(0, far)
      farStem.needsUpdate = true
      renderer.render(scene, camera)
      const row = new Uint8Array(640 * 4)
      gl.readPixels(0, 150, 640, 1, gl.RGBA, gl.UNSIGNED_BYTE, row)
      let total = 0, count = 0
      for (let i = 0; i < 640; i++) {
        if (row[4 * i + 1] < 5) continue
        total += i + 0.5
        count++
      }
      roots.push((total / count - 320) / (1000 * zoom))
    }
    function bladeHeight() {
      const area = new Uint8Array(640 * 80 * 4)
      gl.readPixels(0, 150, 640, 80, gl.RGBA, gl.UNSIGNED_BYTE, area)
      for (let i = area.length - 3; i >= 0; i -= 4) {
        if (area[i] > 5) return Math.floor(i / (640 * 4)) + 1
      }
      return 0
    }
    const standing = bladeHeight()
    points[2] = 1
    renderer.render(scene, camera)
    const pressed = bladeHeight()
    blades.dispose()
    turf.dispose()
    renderer.dispose()
    return { expected, roots, standing, pressed }
  })
  t.diagnostic(JSON.stringify(zoom))
  assert.ok(zoom.roots.every(x => Math.abs(x - zoom.expected) < 0.0015))
  assert.equal(zoom.roots[0], zoom.roots[2])
  assert.ok(zoom.standing > 30 && zoom.pressed > 0 && zoom.pressed < 0.25 * zoom.standing)
  t.diagnostic(JSON.stringify(body))
  assert.ok(body.arm > 40 && body.neck > 40 && body.extraCalls === 0)
  assert.ok(body.moved && body.replay && body.restored)
  assert.deepEqual(errors, [])
  assert.ok(Number.isFinite(samples.peakHDR) && samples.peakHDR > 4)
  assert.equal(samples.close.length, 16)
  t.diagnostic(JSON.stringify(samples.lookup))
  assert.equal(samples.lookup.length, 3)
  for (const row of samples.lookup) assert.ok(row.peak <= 1, JSON.stringify(row))
  t.diagnostic(JSON.stringify(samples.replay))
  for (const row of samples.replay) {
    assert.equal(row.draws, 1)
    assert.ok(row.changed >= 8, JSON.stringify(row))
    assert.ok(row.cast > 10, JSON.stringify(row))
  }
  t.diagnostic(JSON.stringify(samples.sheen))
  for (const row of samples.sheen) assert.ok(row.change > 4, JSON.stringify(row))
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
      assert.ok(drift < 3 && highlight > 60 && contact > 15 && cast > 10)
    }
  }
})
