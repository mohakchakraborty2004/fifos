import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import {stepBall} from '../ball/index.mjs'
import {createPitch, pitch} from '../pitch/index.mjs'
import {createStadium, floodlights} from '../stadium/index.mjs'

const dt = 1 / 60
const state = (tick, events = []) => ({
  tick, matchId: 'harbour', phase: 'live', events,
  ball: {pos: {x: 0, y: pitch.ballRadius, z: 0}, vel: {x: 0, y: 0, z: 0}}
})

function fixture(t, quality) {
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera(16, 16 / 9, .1, 300)
  const stadium = createStadium(T, scene, {quality})
  const root = scene.getObjectByName('Harbour')
  const net = name => root.getObjectByName(name + ' net').geometry.attributes.position.array
  t.after(stadium.dispose)
  return {scene, root, camera, stadium, net, draw: s => stadium.update(s, dt, camera)}
}

test('Harbour fits both B01 goals and leaves field, flags and lights to their owners', t => {
  const {scene, root, stadium} = fixture(t)
  const field = createPitch(T, scene)
  t.after(field.dispose)
  assert.equal(scene.getObjectsByProperty('name', 'corner flags').length, 1)
  assert.equal(scene.getObjectsByProperty('isLight', true).length, 0)
  for (const [name, end] of [['East', 1], ['West', -1]]) {
    const mesh = root.getObjectByName(name + ' net')
    const box = new T.Box3().setFromObject(mesh)
    const close = (x, y) => assert.ok(Math.abs(x - y) < 1e-5, `${x} != ${y}`)
    close(box.min.x, end > 0 ? pitch.postX : -pitch.net.backX)
    close(box.max.x, end > 0 ? pitch.net.backX : -pitch.postX)
    close(box.min.y, 0)
    close(box.max.y, pitch.barY)
    close(box.min.z, -pitch.postZ)
    close(box.max.z, pitch.postZ)
    assert.equal(mesh.material.depthWrite, false)
  }
  const disposed = new Map()
  root.traverse(node => {
    if (!node.isMesh) return
    for (const r of [node.geometry, node.material, ...(node.isInstancedMesh ? [node] : [])]) {
      if (disposed.has(r)) continue
      disposed.set(r, 0)
      r.addEventListener('dispose', () => disposed.set(r, disposed.get(r) + 1))
    }
  })
  stadium.dispose()
  stadium.dispose()
  assert.ok([...disposed.values()].every(count => count === 1))
  assert.equal(root.parent, null)
  assert.equal(field.goals.parent, scene)
  assert.equal(field.grass.parent, scene)
})

test('one world-space net hit, even across duplicates, sparse updates and replay seeks', t => {
  const {draw, net} = fixture(t)
  const east = net('East'), west = net('West')
  const rest = east.slice(), other = west.slice()
  const hit = {type: 'net', tick: 20, id: 'hit', pos: {x: 54.33, y: 1.25, z: -1}}
  const sample = state(23, [hit, hit])
  const original = structuredClone(sample)
  draw(state(19, [hit]))
  assert.deepEqual(east, rest)
  draw(sample)
  assert.deepEqual(sample, original)
  assert.deepEqual(west, other)
  let peak = 0
  for (let i = 0; i < east.length; i += 3) {
    const shift = east[i] - rest[i]
    if (rest[i] < pitch.postX + .001 || !rest[i+1]) assert.equal(shift, 0)
    if (shift > .2) assert.ok(Math.abs(rest[i+2] - hit.pos.z) < 1)
    peak = Math.max(peak, shift)
  }
  assert.ok(peak > .3 && peak < .4)
  const pulse = east.slice()
  draw(state(23))
  assert.deepEqual(east, pulse)
  draw(state(120, [hit]))
  assert.deepEqual(east, rest)
  draw(state(23, [hit]))
  assert.deepEqual(east, pulse)
  draw({...state(24), matchId: 'next'})
  assert.deepEqual(east, rest)
})

test('B02 moves the net only on impact, after whole-ball crossing, then settles', t => {
  const {draw, net} = fixture(t)
  const east = net('East'), rest = east.slice()
  const s = state(0)
  s.ball = {pos: {x: 39, y: .11, z: -.64}, vel: {x: 26, y: 5.25, z: 0}, spin: {x: 0, y: 0, z: 0}}
  let crossing, peak = 0
  for (s.tick = 1; s.tick <= 150; s.tick++) {
    stepBall(s, {dt, contacts: [], emit(type, data) {
      const e = {id: String(s.events.length), tick: s.tick, type, ...data}
      s.events.push(e)
      return e
    }})
    if (!crossing && s.ball.pos.x > pitch.halfLength + pitch.ballRadius) {
      crossing = s.tick
      s.events.push({id: 'confirmed', tick: crossing, type: 'goal', team: 0})
    }
    draw(s)
    if (!s.events.some(e => e.type === 'net')) assert.deepEqual(east, rest)
    for (let i = 0; i < east.length; i += 3) peak = Math.max(peak, east[i] - rest[i])
  }
  const impact = s.events.find(e => e.type === 'net')
  assert.ok(crossing < impact.tick)
  assert.ok(peak > .2 && peak < .6)
  assert.deepEqual(east, rest)
  t.diagnostic(`crossing ${crossing}, hit ${impact.tick}, peak ${peak.toFixed(3)} m`)
})

test('side and roof hits deform outwards at low quality and stay bounded', t => {
  const {draw, net} = fixture(t, 'low')
  const west = net('West')
  const rest = west.slice()
  for (const [axis, pos] of [[1, {x: -53.4, y: 2.39, z: 0}], [2, {x: -53.6, y: 1, z: 3.61}]]) {
    const hits = Array.from({length: 4}, (_, n) => ({id: String(n), type: 'net', tick: 1, pos}))
    draw(state(0))
    draw(state(5, hits))
    let max = 0
    for (let i = axis; i < west.length; i += 3) max = Math.max(max, west[i] - rest[i])
    assert.ok(max > .5 && max < 1)
  }
})

test('instanced crowd anticipates an opening, gasps, then celebrates only a confirmed goal', t => {
  const {draw, root} = fixture(t)
  const fans = root.getObjectsByProperty('name', 'Supporters')
  assert.ok(fans.every(f => f.isInstancedMesh))
  assert.ok(fans.reduce((sum, f) => sum + f.count, 0) > 10000)
  const u = fans[0].material.uniforms
  assert.ok(fans.every(f => f.material.uniforms === u))
  const s = state(60)
  s.ball.pos.x = 47
  draw(s)
  assert.ok(u.opening.value > .6)
  draw(state(70, [{type: 'post', tick: 61, id: 'post'}]))
  assert.equal(u.gaspAge.value, 9 / 60)
  assert.ok(u.goalAge.value > 5)
  draw(state(90, [{type: 'goal', tick: 75, id: 'winner', team: 1}]))
  assert.equal(u.goalAge.value, .25)
  assert.equal(u.scoringTeam.value, 1)
  draw(state(91))
  assert.equal(u.goalAge.value, 16 / 60)
  draw(state(42))
  assert.ok(u.goalAge.value > 5)
})

test('continuous sweep leaves sight lines clear to midfield, boxes and both wings', t => {
  const {draw, camera, root} = fixture(t)
  const banks = root.children.filter(node => node.name.endsWith(' stand'))
  assert.equal(banks.length, 8)
  const bounds = banks.map(bank => new T.Box3().setFromObject(bank))
  const ray = new T.Raycaster()
  const point = new T.Vector3(), direction = new T.Vector3()
  for (let tick = 0; tick <= 360; tick++) {
    const a = tick * Math.PI / 180
    camera.position.set(94 * Math.sin(a), 25 - 7 * Math.cos(2 * a), 92 * Math.cos(a))
    camera.lookAt(0, 0, 0)
    draw(state(tick))
    assert.ok(banks.some(bank => bank.visible))
    for (const x of [-52.4, -41.5, 0, 41.5, 52.4]) for (const z of [-33.9, 0, 33.9]) {
      point.set(x, pitch.ballRadius, z)
      direction.subVectors(point, camera.position)
      ray.far = direction.length()
      ray.set(camera.position, direction.normalize())
      banks.forEach((bank, i) => {
        if (!bank.visible || !ray.ray.intersectsBox(bounds[i])) return
        assert.equal(ray.intersectObject(bank).length, 0, `${bank.name} blocked ${x},${z} at ${tick}°`)
      })
    }
  }
})

test('B11 near-side cutaway keeps a floor beneath the touchline view', t => {
  const {draw, camera, root} = fixture(t, 'low')
  camera.position.set(0, 25, 92)
  camera.lookAt(0, 0, 17)
  draw(state(1))
  assert.equal(root.getObjectByName('South stand').visible, false)
  assert.equal(root.getObjectByName('North stand').visible, true)
  root.updateMatrixWorld()
  const ground = root.children.filter(node => node.isMesh && !node.material.transparent)
  const ray = new T.Raycaster()
  for (const x of [-50, 0, 50]) for (const z of [35, 38.5, 42, 48]) {
    const target = new T.Vector3(x, 0, z)
    ray.set(camera.position, target.sub(camera.position).normalize())
    const [hit] = ray.intersectObjects(ground)
    assert.ok(hit && Math.abs(hit.point.y) < .05)
  }
})

test('both tiers seed irregular supporter groups within the existing draw budget', t => {
  for (const quality of ['low', 'high']) {
    const {root, draw, camera} = fixture(t, quality)
    const fans = root.getObjectsByProperty('name', 'Supporters')
    assert.ok(fans.length <= 16)
    assert.ok(fans.every(f => f.isInstancedMesh && f.material === fans[0].material))
    const {geometry} = fans[0]
    assert.ok(fans.every(f => f.geometry === geometry))
    const block = root.getObjectByName('North stand').getObjectByName('Supporters')
    const copy = fixture(t, quality).root.getObjectByName('North stand').getObjectByName('Supporters')
    assert.deepEqual(block.instanceMatrix.array, copy.instanceMatrix.array)
    assert.deepEqual(block.instanceColor.array, copy.instanceColor.array)

    // The north bank runs along X. Exclude aisle crossings and row changes
    // when counting close neighbours and gaps between groups.
    const spacing = []
    const matrix = new T.Matrix4(), seat = new T.Vector3()
    let lastX, lastY
    for (let i = 0; i < block.count; i++) {
      block.getMatrixAt(i, matrix)
      seat.setFromMatrixPosition(matrix)
      const gap = seat.x - lastX
      if (seat.y === lastY && gap < 1.5) spacing.push(gap)
      lastX = seat.x
      lastY = seat.y
    }
    assert.ok(spacing.filter(d => d < .65).length > .35 * block.count)
    assert.ok(spacing.filter(d => d > .78).length > .05 * block.count)
    const triangles = () => Math.min(geometry.index.count, geometry.drawRange.count) / 3
    camera.position.set(0,25,92)
    camera.lookAt(0,0,0)
    draw(state(0))
    const far = triangles()
    assert.ok(far <= (quality === 'low' ? 14 : 18))
    camera.position.set(49,1.44,6)
    camera.lookAt(53,1,1)
    draw(state(1))
    assert.ok(triangles() <= (quality === 'low' ? 14 : 26))
    if (quality === 'high') assert.ok(triangles() > far)
    camera.position.set(0,25,92)
    camera.lookAt(0,0,0)
    draw(state(0))
    assert.equal(triangles(),far)
    draw(state(45, [{type: 'goal', tick: 0, id: 'cheer', team: 0}]))
    assert.equal(block.material.uniforms.goalAge.value, .75)
  }
})

for (const quality of ['low', 'high']) test(`${quality} tier keeps visible fans when culling rows`, t => {
  const {root, camera, draw} = fixture(t, quality)
  const banks = root.getObjectsByProperty('name', 'Supporters')
  const plans = banks.map(mesh => ({
    mesh, count: mesh.count, matrices: mesh.instanceMatrix.array.slice(),
    colours: mesh.instanceColor.array.slice()
  }))
  const frustum = new T.Frustum(), p = new T.Vector3(), seat = new T.Vector3()
  let tick = 0
  for (const x of [0, -44, -15, 44, 0]) {
    camera.position.set(x * .27, 25, 92)
    camera.lookAt(x, 0, -4.5)
    tick += 60
    const event = {id: 'rise' + tick, tick, type: 'goal', team: 0}
    draw(state(tick, [event]))
    frustum.setFromProjectionMatrix(new T.Matrix4().multiplyMatrices(
      camera.projectionMatrix, camera.matrixWorldInverse))
    let full = 0, submitted = 0
    for (const {mesh, count, matrices, colours} of plans) {
      if (!mesh.parent.visible || !frustum.intersectsObject(mesh)) continue
      full += count
      if (mesh.visible) submitted += mesh.count
      let cursor = 0
      for (let i = 0; i < count; i++) {
        p.fromArray(matrices, i * 16 + 12)
        const drawn = mesh.visible && cursor < mesh.count &&
          p.equals(seat.fromArray(mesh.instanceMatrix.array, cursor * 16 + 12))
        if (drawn) {
          assert.deepEqual(mesh.instanceMatrix.array.subarray(cursor * 16, cursor * 16 + 16),
            matrices.subarray(i * 16, i * 16 + 16))
          assert.deepEqual(mesh.instanceColor.array.subarray(cursor * 3, cursor * 3 + 3),
            colours.subarray(i * 3, i * 3 + 3))
          cursor++
        } else {
          const y = p.y
          for (const lift of [.4, 1.3, 2.1]) {
            p.y = y + lift
            assert.ok(!frustum.containsPoint(p), 'culled a visible supporter')
          }
        }
      }
      assert.equal(cursor, mesh.count)
    }
    assert.ok(submitted > 0 && submitted < full * .8, `${submitted} of ${full} fans`)
    const versions = banks.map(mesh => mesh.instanceMatrix.version)
    draw(state(tick + 45, [event]))
    assert.deepEqual(banks.map(mesh => mesh.instanceMatrix.version), versions)
  }
})

test('all HDR lens centres and axes coincide with the exported beam layout', t => {
  assert.equal(floodlights.length, 16)
  assert.deepEqual(JSON.parse(JSON.stringify(floodlights)), floodlights)
  const {root} = fixture(t, 'high')
  const banks = root.getObjectsByProperty('name', 'Floodlight lenses')
  assert.equal(banks.length, 4)
  const at = new T.Matrix4(), found = new Set()
  for (const lamps of banks) {
    assert.ok(lamps.isInstancedMesh && lamps.material.emissiveIntensity > 2)
    assert.ok(lamps.parent.getObjectByName('Roof truss and floodlight housings').isInstancedMesh)
    for (let i = 0; i < lamps.count; i += 16) {
      const centre = new T.Vector3()
      for (let j = 0; j < 16; j++) {
        lamps.getMatrixAt(i + j, at)
        centre.add(new T.Vector3().setFromMatrixPosition(at))
      }
      centre.divideScalar(16)
      const bank = floodlights.find(b => centre.distanceTo(b.position) < 1e-5)
      assert.ok(bank)
      const axis = new T.Vector3(0, 0, 1).transformDirection(at)
      assert.ok(axis.distanceTo(bank.direction) < 1e-5)
      assert.ok(axis.y < 0 && Math.abs(axis.length() - 1) < 1e-6)
      found.add(bank)
    }
  }
  assert.equal(found.size, 16)
})

test('one clipped HDR pass for visible windscreens restores renderer and scene, even on failure', t => {
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera(20, 16/9, .2, 300)
  const original = {}, shadowMap = {enabled: true}, xr = {enabled: true}
  let active = original, calls = 0, disposed = 0, fail = false
  const renderer = {
    shadowMap, xr, autoClear: false,
    getRenderTarget: () => active, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
    setRenderTarget(target) { active = target },
    render(world, mirror) {
      assert.equal(world, scene)
      assert.equal(shadowMap.enabled || xr.enabled, false)
      assert.equal(active.texture.type, T.HalfFloatType)
      assert.equal(active.texture.colorSpace, T.LinearSRGBColorSpace)
      assert.equal(pitchView.grass.geometry.index.count, 6)
      assert.ok(active.width * active.height < 20000)
      if (!calls++) active.addEventListener('dispose', () => disposed++)
      const pane = world.getObjectByName('Dugout glazing')
      assert.equal(pane.visible, false)
      assert.equal(pane.material.emissiveMap, active.texture)
      const z = pane.geometry.attributes.position.getZ(0)
      assert.ok(Math.abs((mirror.position.z + camera.position.z)/2 - z) < 1e-5)
      assert.ok(new T.Vector3(8, 1, z - .02).project(mirror).z < -1)
      assert.ok(new T.Vector3(8, 1, z + .02).project(mirror).z > -1)
      if (fail) throw new Error('test interruption')
    }
  }
  const pitchView = createPitch(T, scene)
  const relief = new T.PlaneGeometry(pitch.length, pitch.width, 160, 104)
  pitchView.grass.geometry = relief
  t.after(() => relief.dispose())
  const stadium = createStadium(T, scene, {quality:'high', renderer})
  t.after(() => {stadium.dispose(); pitchView.dispose()})
  function checkRestored() {
    assert.equal(active, original)
    assert.equal(pitchView.grass.geometry, relief)
    assert.ok(shadowMap.enabled && xr.enabled && !renderer.autoClear)
    assert.ok(scene.getObjectByName('Dugout glazing').visible && pitchView.goals.visible)
  }
  function aim(x, z, targetX, targetZ) {
    camera.position.set(x, 2, z)
    camera.lookAt(targetX, 1, targetZ)
    stadium.update(state(0), dt, camera)
  }
  aim(0, -50, 0, 0)
  aim(35, 18, 53, 0)
  assert.equal(calls, 0)
  aim(6, -20, 9, -38)
  checkRestored()
  aim(6, -20, 11, -38)
  assert.equal(calls, 1)
  fail = true
  assert.throws(() => aim(-7, -22, -9, -38), /test interruption/)
  checkRestored()
  stadium.dispose()
  assert.equal(disposed, 1)
  const low = createStadium(T, scene, {quality:'low', renderer})
  low.update(state(0), dt, camera)
  assert.equal(calls, 2)
  low.dispose()
})

// Run on the integration overlay with B08_CHROMIUM pointing to Chromium.
// All imports are served from disk. No game server or network is required.
test('WebGL shows HDR lamps, dugout reflections, cloth motion and repeatable crowd reactions', {
  skip: !process.env.B08_CHROMIUM
}, async t => {
  const {chromium} = await import('playwright')
  const {fileURLToPath} = await import('node:url')
  const browser = await chromium.launch({
    executablePath: process.env.B08_CHROMIUM,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  await page.route('http://harbour.test/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/') return route.fulfill({contentType:'text/html', body:'<!doctype html>'})
    if (!/^\/(three\.(module|core)\.js|(stadium|ball|pitch|lighting)\/[\w-]+\.mjs)$/.test(path)) {
      return route.abort()
    }
    const url = path.startsWith('/three.') ? new URL(path.slice(1), import.meta.resolve('three')) :
      new URL('..' + path, import.meta.url)
    return route.fulfill({path:fileURLToPath(url), contentType:'text/javascript'})
  })
  await page.goto('http://harbour.test/')
  const result = await page.evaluate(async () => {
    const T = await import('/three.module.js')
    const {createStadium, floodlights} = await import('/stadium/index.mjs')
    const {createPitch} = await import('/pitch/index.mjs')
    const {createLighting} = await import('/lighting/index.mjs')
    const renderer = new T.WebGLRenderer()
    const scene = new T.Scene(), camera = new T.PerspectiveCamera(16, 16/9, .2, 300)
    const field = createPitch(T, scene)
    const stadium = createStadium(T, scene, {renderer, quality:'high'})
    const lights = createLighting(T, scene, {renderer, grass:field.grass, quality:'high', floodlights})
    const {environment, background} = scene
    const {toneMapping, toneMappingExposure} = renderer
    const surface = field.grass.geometry
    const state = {matchId:'glass', tick:1, phase:'live', events:[], players:[],
      ball:{pos:{x:0, y:.11, z:0}}}
    const target = new T.WebGLRenderTarget(640, 360, {type:T.HalfFloatType})
    renderer.setRenderTarget(target)
    function sample() {
      stadium.update(state, 1/60, camera)
      if (renderer.getRenderTarget() !== target || renderer.toneMapping !== toneMapping ||
          renderer.toneMappingExposure !== toneMappingExposure || scene.environment !== environment ||
          scene.background !== background || field.grass.geometry !== surface) {
        throw new Error('Dugout pass changed main render state')
      }
      lights.update(state, 1/60, camera)
      renderer.render(scene, camera)
      const pixels = new Uint16Array(640 * 360 * 4)
      renderer.readRenderTargetPixels(target, 0, 0, 640, 360, pixels)
      return pixels
    }
    camera.position.set(5, 4, 0)
    camera.lookAt(0, 8, -44)
    camera.fov = 24
    camera.updateProjectionMatrix()
    const wide = sample()
    let bright = 0, changed = 0
    for (let i = 0; i < wide.length; i += 4) if (T.DataUtils.fromHalfFloat(wide[i]) > 2) bright++
    camera.position.set(5, 1.15, -29)
    camera.lookAt(8, 1.04, -38)
    camera.fov = 13
    camera.updateProjectionMatrix()
    const reflected = sample()
    scene.getObjectByName('Dugout glazing').material.emissiveIntensity = 0
    const plain = sample()
    for (let i = 1; i < reflected.length; i += 4) {
      if (T.DataUtils.fromHalfFloat(reflected[i]) - T.DataUtils.fromHalfFloat(plain[i]) > .01) changed++
    }
    const netPixels = []
    for (const sign of [-1,1]) {
      camera.position.set(49*sign,2,8)
      camera.lookAt(53.8*sign,1.24,0)
      camera.fov = 22
      camera.updateProjectionMatrix()
      state.matchId = 'shot'+sign
      state.events = []
      const still = sample()
      const {calls,triangles} = renderer.info.render
      state.tick = 9
      state.events = [{type:'net',id:'strike',tick:5,t:.5,part:'back',speed:43,
        pos:{x:sign*54.44,y:1.28,z:0},normal:{x:-sign,y:0,z:0}}]
      const moving = sample()
      if (calls !== renderer.info.render.calls || triangles !== renderer.info.render.triangles) {
        throw new Error('Net motion increased the render budget')
      }
      let pixels = 0
      for (let i=0;i<still.length;i+=4) {
        if (Math.abs(T.DataUtils.fromHalfFloat(still[i])-T.DataUtils.fromHalfFloat(moving[i])) > .05) pixels++
      }
      netPixels.push(pixels)
    }
    // Look into the home end, pan to the opposite stand, then seek back.
    // Repacking rows must not change any attendee's identity or pose.
    const fans = scene.getObjectByName('Supporters')
    let released = 0
    fans.material.uniforms.atlas.value.addEventListener('dispose', () => released++)
    function section(tick, end, team) {
      state.matchId = 'crowd'
      state.tick = tick
      state.events = team == null ? [] : [{type:'goal', id:'cheer', tick:12, team}]
      camera.position.set(end*47, 2, 0)
      camera.lookAt(end*61, 4.2, 0)
      camera.fov = 18
      camera.updateProjectionMatrix()
      return sample()
    }
    const idle = section(55,-1)
    section(5,1)
    const celebration = section(55,-1,0)
    section(85,1,0)
    section(5,-1)
    const replay = section(55,-1,0)
    let reaction = 0
    for (let i=0;i<replay.length;i++) {
      if (replay[i] !== celebration[i]) throw new Error('Divergent crowd replay')
      if (i%4 === 1 && Math.abs(T.DataUtils.fromHalfFloat(idle[i]) -
          T.DataUtils.fromHalfFloat(celebration[i])) > .02) reaction++
    }
    renderer.setRenderTarget(null)
    target.dispose()
    stadium.dispose()
    lights.dispose()
    field.dispose()
    renderer.dispose()
    return {bright, changed, netPixels, reaction, released}
  })
  assert.deepEqual(errors, [])
  t.diagnostic(JSON.stringify(result))
  assert.ok(result.bright > 100)
  assert.ok(result.reaction > 8000)
  assert.equal(result.released,1)
  assert.ok(result.changed > 5000)
  assert.ok(result.netPixels.every(n => n > 1000))
})

test('B02 fast shots, glances and outside contacts push both nets away from the incident ball', t => {
  const {draw, net, root} = fixture(t)
  const peaks = []
  for (const sign of [-1,1]) {
    const end = sign < 0 ? 'West' : 'East'
    const xyz = net(end), rest = xyz.slice()
    for (const [part, x,y,z, vx,vy,vz, min] of [
      ['back', 51,1.3,0, 45,0,0, .45],
      ['side', 53.1,1.12,3.54, 16,0,5, .08],
      ['side', 53.1,1.12,4.1, 4,0,-18, .2],
      ['roof', 53.14,2.85,0, 2,-14,0, .15]
    ]) {
      const s = state(0)
      s.score = [0,0]
      s.ball = {pos:{x:sign*x,y,z}, vel:{x:sign*vx,y:vy,z:vz}, spin:{x:0,y:0,z:0}}
      draw(s)
      assert.deepEqual(xyz, rest)
      let peak = 0, nearest = Infinity
      for (s.tick = 1; s.tick <= 40; s.tick++) {
        stepBall(s, {dt, contacts:[], emit(type,data) {
          const e = {id:String(s.events.length),tick:s.tick,type,...data}
          s.events.push(e)
          return e
        }})
        const original = structuredClone(s)
        draw(s)
        assert.deepEqual(s, original)
        if (!s.events.length) {
          assert.deepEqual(xyz, rest)
          continue
        }
        const {normal:n} = s.events[0], b = s.ball.pos
        for (let i = 0; i < xyz.length; i += 3) {
          const x = xyz[i], y = xyz[i+1], z = xyz[i+2]
          const d = n.x*(rest[i]-x) + n.y*(rest[i+1]-y) + n.z*(rest[i+2]-z)
          peak = Math.max(peak, d)
          nearest = Math.min(nearest, (x-b.x)**2 + (y-b.y)**2 + (z-b.z)**2)
        }
      }
      assert.equal(s.events[0].part, part)
      assert.ok(s.events.every(e => e.type === 'net'))
      assert.ok(peak > min && peak < .65)
      assert.ok(Math.sqrt(nearest) >= pitch.ballRadius)
      assert.deepEqual(s.score, [0,0])
      assert.ok(root.getObjectByName('Supporters').material.uniforms.goalAge.value > 5)
      peaks.push(peak.toFixed(3))
    }
    draw(state(0))
  }
  assert.deepEqual(peaks.slice(0,4), peaks.slice(4))
  t.diagnostic('Back, glancing side, outside side, outside roof (m) ' + peaks.slice(0,4).join(', '))
})

test('cord constraints keep seams joined and attachments still while a wave spreads and relaxes', t => {
  const {draw, net} = fixture(t, 'high')
  const xyz = net('East'), rest = xyz.slice()
  const back = (i,j) => 3*(61*j+i)
  const top = (i,j) => back(i,j+21)
  const side = (i,j,k) => top(0,17) + 3*(k*17*21 + 17*j + i)
  const hit = {type:'net', tick:1, id:'wave', part:'back', speed:36, t:.2,
    pos:{x:54.44, y:1.25, z:-.992}, normal:{x:-1,y:0,z:0}}
  const same = (i,j) => {
    for (let k=0;k<3;k++) assert.equal(xyz[i+k],xyz[j+k])
  }
  const pinned = i => {
    for (let k=0;k<3;k++) assert.equal(xyz[i+k],rest[i+k])
  }
  // The roof hangs under gravity between the crossbar and the two rear ties.
  assert.ok(rest[top(30,8)+1] < pitch.net.height - .02)
  let first, late, rebound, residual = 0, maxStretch = 0
  for (let tick=1;tick<=90;tick++) {
    draw(state(tick,[hit]))
    for (let i=0;i<=60;i++) {
      same(back(i,20),top(i,16))
      pinned(back(i,0))
      pinned(top(i,0))
    }
    for (const k of [0,1]) {
      pinned(back(60*k,20))
      for (let j=0;j<=20;j++) {
        same(side(16,j,k),back(k*60,j))
        pinned(side(0,j,k))
      }
      for (let i=0;i<=16;i++) {
        same(side(i,20,k),top(k*60,i))
        pinned(side(i,0,k))
      }
    }
    for (let j=0;j<20;j++) for (let i=0;i<60;i++) {
      const a = back(i,j)
      for (const b of [back(i+1,j), back(i,j+1), back(i+1,j+1)]) {
        const length = Math.hypot(xyz[a]-xyz[b],xyz[a+1]-xyz[b+1],xyz[a+2]-xyz[b+2])
        const goal = b===back(i+1,j+1) ? Math.hypot(.124,.125) : .125
        maxStretch = Math.max(maxStretch,length/goal)
      }
    }
    const shift = i => xyz[back(i,10)] - rest[back(i,10)]
    if (tick===1) first = shift(30)
    if (tick===9) late = shift(30)
    if (tick===20) rebound = shift(22)
    if (tick===90) for (let i=0;i<xyz.length;i++) residual = Math.max(residual,Math.abs(xyz[i]-rest[i]))
  }
  assert.ok(first < .02 && late > .05 && rebound < -.06)
  assert.ok(maxStretch < 1.25 && residual < .004)
  draw(state(91,[hit]))
  assert.deepEqual(xyz,rest)
  t.diagnostic(JSON.stringify({first,late,rebound,maxStretch,residual}))
})

test('goal tail rebuilds by exact ID at 30/60/120 Hz, on late delivery, rewind and exit to live', t => {
  const {stadium, camera, net, root} = fixture(t)
  const east = net('East'), rest = east.slice()
  const attribute = root.getObjectByName('East net').geometry.attributes.position
  // Detached samples model the five confirmed contacts in the goal tail,
  // including three different event IDs at the same tick.
  const goal = {type:'goal', id:'goal', tick:389, team:0}
  const hits = [415,423,424,424,424].map((tick,i) => ({
    type:'net', id:'m:'+i, tick, part:'back', speed:12-i, t:.14*i,
    normal:{x:-1,y:0,z:0}, pos:{x:54.44,y:1,z:i*.36-1}
  }))
  function frame(tick, hz=60, events=hits) {
    const s = state(tick, structuredClone([goal,...events]))
    s.phase = tick < 389 || tick >= 569 ? 'live' : 'goal'
    stadium.update(s,1/hz,camera)
    return east.slice()
  }
  const reference = new Map()
  for (let tick=388;tick<=516;tick++) reference.set(tick,frame(tick))
  assert.deepEqual(reference.get(414),rest)
  assert.notDeepEqual(reference.get(415),rest)
  assert.deepEqual(reference.get(514),rest)
  for (const hz of [30,60,120]) {
    for (let n=0;n<=128*hz/60;n++) {
      const tick = 388 + Math.floor(n*60/hz)
      const version = attribute.version
      assert.deepEqual(frame(tick,hz,[...hits,...hits].reverse()),reference.get(tick))
      if (hz===120 && n%2) assert.equal(attribute.version,version)
    }
  }
  frame(388)
  const partial = frame(427,60,hits.slice(0,3))
  assert.notDeepEqual(partial,reference.get(427))
  assert.deepEqual(frame(427),reference.get(427))
  assert.deepEqual(frame(400),rest)
  assert.deepEqual(frame(433),reference.get(433))
  assert.deepEqual(frame(424),reference.get(424))
  assert.deepEqual(frame(473),reference.get(473))
  assert.deepEqual(frame(569,60,[]),rest)
  const version = attribute.version
  frame(570)
  assert.equal(attribute.version,version)
})

function maxMotion(xyz, rest, region = () => true) {
  let peak = 0
  for (let i=0; i<xyz.length; i+=3) {
    if (!region(Math.abs(rest[i]),rest[i+1],rest[i+2])) continue
    peak = Math.max(peak,Math.hypot(xyz[i]-rest[i],xyz[i+1]-rest[i+1],xyz[i+2]-rest[i+2]))
  }
  return peak
}

test('11v11 high shot transmits tension to roof and side before the second impact on either end', async t => {
  const {create,step} = await import('../integration/simulation.mjs')
  const high = fixture(t,'high'), low = fixture(t,'low')
  for (const sign of [-1,1]) {
    const end = sign < 0 ? 'West' : 'East'
    const s = create({matchId:'B'+sign,seed:42,clubs:['CBA','VGR']})
    assert.equal(s.players.length,22)
    s.phase = 'live'
    s.restart = null
    s.countdown = 0
    s.ball = {pos:{x:51*sign,y:1.75,z:1.18},vel:{x:43*sign,y:4.2,z:16},spin:{x:0,y:0,z:0}}
    const fine = high.net(end), coarse = low.net(end), rest = fine.slice()
    const geometry = f => f.root.getObjectByName(end+' net').geometry
    assert.equal(geometry(low).index.count * 4,geometry(high).index.count)
    let peak = 0, roof = 0, side = 0, rebound = 0
    while (s.tick < 110) {
      step(s)
      const before = structuredClone(s.ball)
      high.draw(s)
      low.draw(s)
      assert.deepEqual(s.ball,before)
      const motion = maxMotion(fine,rest)
      assert.ok(motion < .65)
      if (s.tick < 5) assert.equal(motion,0)
      peak = Math.max(peak,motion)
      if (s.tick < 20) {
        roof = Math.max(roof,maxMotion(fine,rest,(x,y) => x<53.6 && y>2.3))
        side = Math.max(side,maxMotion(fine,rest,(x,y,z) => x<53.6 && z>3.68 && y<2.2))
      }
      if (s.tick === 24) rebound = maxMotion(fine,rest,(_,y,z) => z>3.68 && y<2.2)
      if (s.tick === 9) {
        // A new interpolated position within a tick may shear the pocket,
        // but must not inject momentum or affect the next solver step.
        const sliding = fine.slice()
        const contact = s.events.find(e=>e.type==='net')
        const pos = {...s.ball.pos,z:contact.pos.z}
        high.draw({...s,ball:{...s.ball,pos}})
        let slip = 0
        for (let i=2;i<fine.length;i+=3) slip = Math.max(slip,sliding[i]-fine[i])
        assert.ok(slip>.025 && slip<.08)
        high.draw(s)
        assert.deepEqual(fine,sliding)
      }
      if (![9,17,24,110].includes(s.tick)) continue
      // The low mesh drops intermediate samples but keeps the same knots.
      let base = 0, k = 0
      for (const [w,h] of [[60,20],[60,16],[16,20],[16,20]]) {
        for (let j=0;j<=h;j+=2) for (let i=0;i<=w;i+=2) {
          const a = base + 3*(j*(w+1)+i)
          for (let c=0;c<3;c++) assert.equal(coarse[k++],fine[a+c])
        }
        base += 3*(w+1)*(h+1)
      }
      assert.equal(k,coarse.length)
    }
    assert.deepEqual(s.events.filter(e=>e.type==='net').map(e=>[e.tick,e.part]),[[5,'back'],[20,'side']])
    assert.deepEqual(s.score,sign>0?[1,0]:[0,1])
    assert.ok(peak>.4 && roof>.07 && side>.01 && rebound>.06)
    assert.deepEqual(fine,rest)
    t.diagnostic(JSON.stringify({end,peak,roof,side,rebound}))
  }
})

test('slow B02 roll transfers little energy, wide miss leaves cloth untouched', t => {
  const {draw,net} = fixture(t,'high')
  const xyz = net('East'), rest = xyz.slice()
  for (const miss of [true,false]) {
    const s = state(0)
    const vx = miss ? 26 : .5
    s.ball = {pos:miss?{x:51,y:1.5,z:4.4}:{x:54.32,y:.11,z:.5},
      vel:{x:vx,y:0,z:0},spin:{x:0,y:0,z:-vx/.11}}
    let peak = 0
    for (s.tick=1;s.tick<=95;s.tick++) {
      stepBall(s,{dt,contacts:[],emit(type,data) {
        const e = {id:String(s.events.length),tick:s.tick,type,...data}
        s.events.push(e)
        return e
      }})
      draw(s)
      peak = Math.max(peak,maxMotion(xyz,rest))
    }
    assert.deepEqual(xyz,rest)
    if (miss) assert.equal(peak,0)
    else {
      assert.equal(s.events.filter(e=>e.type==='net').length,2)
      assert.ok(peak>.002 && peak<.025)
      t.diagnostic('Slow roll peak '+peak.toFixed(4)+' m')
    }
  }
})

// From the crossing onward there are no player contacts. Resample B02 in
// isolation to inspect fractional turf and sheet contacts between live frames.
function checkGoalFlight(previous, s) {
  const {ballRadius:r, gravity:g, net:{backX}} = pitch
  const square = v => v.x*v.x + v.y*v.y + v.z*v.z
  const energy = b => g*(b.pos.y-r) + square(b.vel)/2 + r*r*square(b.spin)/3
  const free = {ball:structuredClone(previous), settings:s.settings}
  const contacts = []
  const ctx = {dt,contacts:[],emit(type,data) { contacts.push({type,...data}) }}
  stepBall(free,ctx)
  assert.deepEqual(free.ball,s.ball)
  assert.ok(energy(s.ball) <= energy(previous) + 1e-10)
  for (const {pos} of ctx.path) {
    assert.ok(pos.y >= r && pos.x <= backX-r && Math.abs(pos.z) <= pitch.net.halfWidth-r)
  }
  // Two short hops before net impact. The ball remains airborne at 248,
  // then lands at 249 and rolls to rest by 286.
  const floor = ctx.path.find(p=>p.pos.y===r)
  const landing = {241:.522298,246:.471653,249:.922251}[s.tick]
  if (landing) {
    assert.ok(floor && Math.abs(floor.t-landing)<1e-6)
    assert.ok(previous.vel.y<0)
    if (s.tick<249) assert.ok(s.ball.vel.y>0)
  } else if (s.tick<249) assert.equal(floor,undefined)
  if (s.tick>=249) {
    assert.equal(s.ball.pos.y,r)
    assert.equal(s.ball.vel.y,0)
  }
  if (s.tick===239) assert.ok(Math.abs(s.ball.pos.y-.125181316)<1e-6)
  // The return crosses into the next tick with 3.10 µm still to travel.
  if (s.tick===283) {
    assert.ok(s.ball.vel.x>0)
    assert.ok(Math.abs(backX-r-s.ball.pos.x-3.09666e-6)<1e-9)
  }
  if (s.tick>=286) assert.equal(energy(s.ball),0)
  // Each encounter needs a fresh approach and separation, including
  // the two contacts within 285. Compare swept samples in double precision.
  const events = s.events.filter(e=>e.tick===s.tick && e.type==='net')
  assert.equal(contacts.length,events.length)
  for (const [j,e] of events.entries()) {
    const i = ctx.path.findIndex(p=>p.t===e.t)
    assert.ok(i>0 && i+1<ctx.path.length)
    const x = ctx.path[i].pos.x
    assert.ok(Math.abs(x-(backX-r))<1e-9)
    assert.ok(ctx.path[i-1].pos.x<x && ctx.path[i+1].pos.x<x)
    assert.equal(contacts[j].speed,e.speed)
  }
}

test('seed 42 outside finish matches sparse C16 playback, seeks, repeated contacts and reset', async t => {
  const {playDuel} = await import('../sim-qa/duel-inputs.mjs')
  const {createReplay} = await import('../replay/index.mjs')
  const replay = createReplay({seat:0,send:assert.fail})
  t.after(replay.dispose)
  const {draw,net} = fixture(t,'high')
  const xyz = net('East'), rest = xyz.slice()
  const withoutLast = fixture(t,'high')
  const live = new Map()
  let previous, lastFrame, grazingDelta = 0
  const result = await playDuel(42,'outside',(_,s)=>{
    if (s.tick>237) checkGoalFlight(previous,s)
    if (s.tick>=237) previous = structuredClone(s.ball)
    draw(s)
    if (s.tick>=237) {
      assert.deepEqual(s.ball,previous)
      assert.deepEqual(s.score,[1,0])
    }
    if (s.tick>=286) {
      withoutLast.draw({...s,events:s.events.filter(e=>e.type!=='net' || e.tick!==286)})
      grazingDelta = Math.max(grazingDelta,maxMotion(xyz,withoutLast.net('East')))
    }
    if (s.tick<248) assert.deepEqual(xyz,rest)
    if (s.tick%3===0) {
      replay.record(s)
      if (s.tick>=237) live.set(s.tick,xyz.slice())
      if (s.tick===330) lastFrame = structuredClone(s)
    }
  })
  const hits = result.events.filter(e=>e.type==='net')
  assert.equal(result.events.find(e=>e.type==='goal').tick,237)
  // Raw B02 history. Spin and turf friction return the ball to the sheet.
  // The final sub-nanometre return is a grazing contact in the numerical
  // model. Its ID must survive replay without a visible new cloth impulse.
  assert.deepEqual(hits.map(e=>e.tick),[248,284,285,285,286])
  assert.equal(new Set(hits.map(e=>e.id)).size,5)
  const times = [.079861794,.005751980,.575275330,.928890624,.233572575]
  const speeds = [9.12971598,.032373087,.00059048329,.000010684198,1.01934043e-7]
  for (const [i,e] of hits.entries()) {
    assert.equal(e.part,'back')
    assert.equal(e.pos.x,pitch.net.backX)
    assert.equal(e.normal.x,-1)
    assert.ok(Math.abs(e.t-times[i])<1e-6)
    assert.ok(Math.abs(e.speed/speeds[i]-1)<.001)
  }
  assert.ok(Math.abs(hits[0].pos.y-.114537283)<1e-6)
  assert.ok(grazingDelta<.00001)
  assert.ok(maxMotion(live.get(285),rest)<.01)
  assert.ok(maxMotion(live.get(321),rest)<.001)
  const peak = maxMotion(live.get(252),rest)
  assert.ok(peak>.11 && peak<.22)
  assert.ok(maxMotion(live.get(294),rest)<.012)
  assert.equal(replay.sample(0).tick,87)
  for (const tick of [252,246,252,288,282,285,288,285,294,291,294,237,321]) {
    const frame = replay.sample((tick-87-60)*1000/60)
    assert.equal(frame.tick,tick)
    assert.deepEqual(frame.events.filter(e=>e.type==='net'),hits.filter(e=>e.tick<=tick))
    const original = structuredClone(frame)
    draw(frame)
    assert.deepEqual(frame,original)
    assert.deepEqual(xyz,live.get(tick))
    draw(frame)
    assert.deepEqual(xyz,live.get(tick))
  }
  assert.equal(replay.sample(3000),null)
  draw({...lastFrame,tick:376})
  assert.deepEqual(xyz,rest)
  draw(lastFrame)
  assert.deepEqual(xyz,live.get(330))
  draw(state(500))
  assert.deepEqual(xyz,rest)
  t.diagnostic('Outside tick 252 peak '+peak.toFixed(3)+' m')
})
