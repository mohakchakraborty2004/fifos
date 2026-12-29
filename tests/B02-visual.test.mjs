import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import { DT } from '../contracts/index.mjs'
import { pitch } from '../pitch/index.mjs'
import { createCamera } from '../camera/index.mjs'
import { createBallVisual } from '../ball/visual.mjs'

const vec = (x = 0, y = 0, z = 0) => ({ x, y, z })
function frame(tick, spin = vec(), pos = vec(0, pitch.ballRadius)) {
  return { tick, matchId: 'visual', period: 1, phase: 'live', players: [], selected: [],
    ball: { pos, vel: vec(), spin, heldBy: null } }
}

function sameOrientation(a, b) {
  assert.ok(1 - Math.abs(a.dot(b)) < 1e-10)
  assert.ok(Math.abs(a.length() - 1) < 1e-10)
}

for (const quality of ['high', 'low']) {
  test(quality + ' shell has 32 separate panels, closed seams and no protrusions', t => {
    const ball = createBallVisual(T, { quality })
    t.after(ball.dispose)
    const { geometry, material } = ball.root
    const { position, normal, uv } = geometry.attributes
    const seams = new Map()
    const vertices = []
    let pent = 0, hex = 0
    for (let i = 0; i < position.count; i++) {
      const v = new T.Vector3().fromBufferAttribute(position, i)
      const n = new T.Vector3().fromBufferAttribute(normal, i)
      assert.ok(Math.abs(n.length() - 1) < 1e-6 && v.dot(n) > 0)
      assert.ok(v.length() <= pitch.ballRadius + 1e-8)
      if (v.length() < pitch.ballRadius - 0.0005) {
        const key = v.toArray().map(x => Math.round(x * 1e6)).join(',')
        seams.set(key, (seams.get(key) ?? 0) + 1)
      }
      if (uv.getX(i) === 0.5 && uv.getY(i) === 0.25) pent++
      if (uv.getX(i) === 0.5 && uv.getY(i) === 0.75) hex++
      vertices.push(v)
    }
    assert.equal(pent, 12)
    assert.equal(hex, 20)
    assert.equal([...seams.values()].filter(n => n === 3).length, 60)
    assert.ok([...seams.values()].every(n => n === 2 || n === 3))
    const faces = geometry.index.array
    for (let i = 0; i < faces.length; i += 3) {
      const a = vertices[faces[i]], b = vertices[faces[i + 1]], c = vertices[faces[i + 2]]
      assert.ok(a.dot(b.clone().cross(c)) > 0, 'outward winding')
    }
    assert.equal(material.isMeshStandardMaterial, true)
    assert.equal(material.metalness, 0)
    assert.equal(material.map.colorSpace, T.SRGBColorSpace)
    for (const map of [material.map, material.normalMap, material.roughnessMap]) {
      assert.ok(map.generateMipmaps)
      assert.equal(map.minFilter, T.LinearMipmapLinearFilter)
      assert.equal(map.magFilter, T.LinearFilter)
      const values = new Set()
      for (let i = 1; i < map.image.data.length; i += 4) values.add(map.image.data[i])
      assert.ok(values.size > 20, 'surface variation')
    }
  })

  test(quality + ' camera projection and centre remain physical at both ends', t => {
    const visual = createBallVisual(T, { quality })
    t.after(visual.dispose)
    const camera = new T.PerspectiveCamera(20, 16 / 9, 0.2, 300)
    const rig = createCamera(T, camera)
    t.after(rig.dispose)
    const root = visual.root
    assert.ok(root.castShadow && root.receiveShadow)
    const radius = root.geometry.boundingSphere.radius
    assert.ok(Math.abs(radius - pitch.ballRadius) < 1e-8)
    for (const x of [-43, 43]) {
      const s = frame(3, vec(), vec(x, 0.11, 1))
      const copy = structuredClone(s)
      visual.update(s, DT)
      rig.update(s, DT, 0)
      assert.deepEqual(s, copy)
      assert.deepEqual(root.position.toArray(), [x, 0.11, 1])
      assert.deepEqual(root.scale.toArray(), [1, 1, 1])
      function diameter() {
        const centre = root.position.clone().applyMatrix4(camera.matrixWorldInverse)
        return 540 * radius * camera.projectionMatrix.elements[5] / -centre.z
      }
      assert.ok(diameter() > 4 && diameter() < 6)
      camera.position.copy(root.position).add(new T.Vector3(0, 0.3, 0.9))
      camera.lookAt(root.position)
      camera.updateMatrixWorld()
      assert.ok(diameter() > 300)
    }
  })

  test(quality + ' disposal releases all owned resources exactly once', () => {
    const visual = createBallVisual(T, { quality })
    const scene = new T.Scene()
    const { root } = visual
    scene.add(root)
    const { geometry, material } = root
    const counts = [geometry, material, material.map, material.normalMap, material.roughnessMap]
      .map(resource => {
        let n = 0
        resource.addEventListener('dispose', () => n++)
        return () => n
      })
    visual.dispose()
    visual.dispose()
    assert.equal(root.parent, null)
    assert.deepEqual(counts.map(f => f()), [1, 1, 1, 1, 1])
  })
}

test('world spin uses match ticks, including a change of axis at a fractional contact', t => {
  const visual = createBallVisual(T, { quality: 'low' })
  t.after(visual.dispose)
  const q = visual.root.quaternion
  const roll = vec(0, 0, -12)
  visual.update(frame(8, roll), DT)
  visual.update(frame(11, roll), 0.1)
  const expected = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), -12 * DT * 3)
  sameOrientation(q, expected)
  visual.update(frame(11, roll), 0.1)
  sameOrientation(q, expected)
  const kick = frame(12, vec(4))
  kick.lastTouch = { tick: 12, t: 0.25 }
  visual.update(kick, 0.001)
  expected.premultiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), -3 * DT))
  expected.premultiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), 3 * DT))
  sameOrientation(q, expected)
  const held = frame(13, roll)
  held.ball.heldBy = 'keeper'
  visual.update(held, DT)
  visual.update({ ...frame(14, roll), phase: 'stoppage' }, DT)
  sameOrientation(q, expected)
})

test('replay restores sampled poses, fills skipped ticks and clears orientation on reset', t => {
  const visual = createBallVisual(T, { quality: 'low' })
  t.after(visual.dispose)
  const q = visual.root.quaternion
  const spin = vec(0, 37, 0)
  const poses = new Map()
  for (let tick = 3; tick <= 450; tick += 3) {
    visual.update(frame(tick, spin), 0.05)
    poses.set(tick, q.clone())
  }
  for (const tick of [300, 303, 303, 342, 309, 450]) {
    visual.update(frame(tick, spin), 0.003)
    sameOrientation(q, poses.get(tick))
  }
  visual.update(frame(301, spin), DT)
  const delta = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), 37 * DT)
  sameOrientation(q, delta.multiply(poses.get(300)))
  visual.update(frame(0), DT)
  sameOrientation(q, new T.Quaternion())
  visual.update(frame(3, spin), DT)
  assert.ok(q.angleTo(new T.Quaternion()) > 1)
  visual.update({ ...frame(3, spin), matchId: 'new' }, DT)
  sameOrientation(q, new T.Quaternion())
})
