import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import {stepBall} from '../ball/index.mjs'
import {createPitch, pitch} from '../pitch/index.mjs'
import {createStadium} from '../stadium/index.mjs'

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
    const {root, draw} = fixture(t, quality)
    const fans = root.getObjectsByProperty('name', 'Supporters')
    assert.ok(fans.length <= 16)
    assert.ok(fans.every(f => f.isInstancedMesh && f.material === fans[0].material))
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
    draw(state(45, [{type: 'goal', tick: 0, id: 'cheer', team: 0}]))
    assert.equal(block.material.uniforms.goalAge.value, .75)
    if (quality === 'high') assert.deepEqual(block.instanceMatrix.array, copy.instanceMatrix.array)
  }
})

test('low tier culls off-screen rows without losing fans or changing colours during a pan', t => {
  const {root, camera, draw} = fixture(t, 'low')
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
