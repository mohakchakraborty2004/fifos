import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { clubs, selectKits } from '../roster/index.mjs'
import { createAthlete } from '../athlete/index.mjs'

const [home, away] = clubs
const kits = selectKits(home, away)
const meshOf = athlete => athlete.root.getObjectByProperty('isSkinnedMesh', true)
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} vs ${b}`)

function checkRig({ root, joints }, height) {
  const rest = {
    hips: [0, .53], spine: [0, .62], chest: [0, .73], neck: [0, .84], head: [0, .88]
  }
  for (const [side, s] of [['left', 1], ['right', -1]]) {
    rest[side + 'Shoulder'] = [.06 * s, .81]
    rest[side + 'Arm'] = [.12 * s, .81]
    rest[side + 'ForeArm'] = [.12 * s, .64]
    rest[side + 'Hand'] = [.12 * s, .49]
    rest[side + 'UpLeg'] = [.055 * s, .52]
    rest[side + 'Leg'] = [.055 * s, .28]
    rest[side + 'Foot'] = [.055 * s, .045]
    rest[side + 'Toe'] = [.055 * s, .02, .09]
  }
  assert.deepEqual(Object.keys(joints), Object.keys(rest))
  assert.deepEqual(root.getWorldDirection(new THREE.Vector3()).toArray(), [0, 0, 1])
  for (const [name, [x, y, z = 0]] of Object.entries(rest)) {
    const bone = joints[name]
    assert.ok(bone.isBone && bone.name === name)
    const p = bone.getWorldPosition(new THREE.Vector3()).divideScalar(height)
    near(p.distanceTo(new THREE.Vector3(x, y, z)), 0)
    near(bone.quaternion.w, 1)
  }
}

function checkSkin(mesh, height) {
  const { position, normal, skinIndex, skinWeight } = mesh.geometry.attributes
  const p = new THREE.Vector3(), q = new THREE.Vector3()
  const used = new Set()
  let bottom = Infinity, top = 0, blended = 0
  for (let i = 0; i < position.count; i++) {
    p.fromBufferAttribute(position, i)
    bottom = Math.min(bottom, p.y)
    top = Math.max(top, p.y)
    near(q.fromBufferAttribute(normal, i).length(), 1)
    let sum = 0
    for (let k = 0; k < 4; k++) {
      const index = skinIndex.getComponent(i, k), w = skinWeight.getComponent(i, k)
      assert.ok(mesh.skeleton.bones[index] && w >= 0 && w <= 1)
      if (w) used.add(index)
      if (w > 0 && w < 1) blended++
      sum += w
    }
    near(sum, 1)
    near(mesh.getVertexPosition(i, q).distanceTo(p), 0)
  }
  assert.equal(used.size, 21)
  assert.ok(blended > 0)
  near(bottom, 0)
  assert.ok(top >= height - 1e-6 && top <= height * 1.04)
}

// Sample the back panel's number separately from the name, trim and base
// colour. The same squad number must give the same mask on either strip.
function digitMask(map, kit) {
  const { data, width } = map.image
  const bg = new THREE.Color(kit.primary)
  const luminance = c => .2126 * c.r + .7152 * c.g + .0722 * c.b
  const base = bg.getHex()
  const colors = new Set()
  const mask = []
  for (let y = 30; y < 175; y++) {
    for (let x = 308; x < 460; x++) {
      const i = (width * y + x) * 4
      const color = data[i] * 65536 + data[i + 1] * 256 + data[i + 2]
      if (color === base) continue
      colors.add(color)
      mask.push(i)
    }
  }
  assert.equal(colors.size, 1)
  const a = luminance(bg) + .05, b = luminance(new THREE.Color([...colors][0])) + .05
  assert.ok(Math.max(a, b) / Math.min(a, b) >= 4.5)
  assert.ok(mask.length > 1000)
  return mask.join(',')
}

test('22 independent A03 starters bind at roster scale with distinct high-contrast shirt numbers', () => {
  const scene = new THREE.Scene(), athletes = [], masks = new Map()
  for (const [club, field, keeper] of [[home, kits.home, kits.homeKeeper], [away, kits.away, kits.awayKeeper]]) {
    for (const id of club.xi) {
      const player = club.players.find(p => p.id === id)
      const kit = player.position === 'GK' ? keeper : field
      const before = structuredClone({ player, kit })
      const athlete = createAthlete(THREE, { player, club, kit })
      const { root } = athlete
      const mesh = meshOf(athlete)
      assert.deepEqual({ player, kit }, before)
      assert.deepEqual(root.userData, {
        playerId: id, clubId: club.id, number: player.number, shirtName: player.shirtName, height: player.height
      })
      checkRig(athlete, player.height)
      checkSkin(mesh, player.height)
      const mask = digitMask(mesh.material[1].map, kit)
      if (masks.has(player.number)) assert.equal(masks.get(player.number), mask)
      masks.set(player.number, mask)
      root.position.set(athletes.length % 11, 0, club === home ? 1 : -1)
      scene.add(root)
      athletes.push(athlete)
    }
  }
  scene.updateMatrixWorld()
  assert.equal(new Set(scene.children.map(o => o.name)).size, 22)
  assert.equal(new Set(athletes.map(a => meshOf(a).skeleton)).size, 22)
  assert.equal(new Set(masks.values()).size, masks.size)
  for (const athlete of athletes) athlete.dispose()
  assert.equal(scene.children.length, 0)
})

test('flexing one hip moves its boot forward while the support boot stays planted', () => {
  const athlete = createAthlete(THREE, { club: home, player: home.players[2] })
  const mesh = meshOf(athlete)
  const { position } = mesh.geometry.attributes
  athlete.root.position.set(-11, 0, 8)
  athlete.joints.leftUpLeg.rotation.x = -.8
  athlete.root.updateMatrixWorld()
  const p = new THREE.Vector3()
  let moved = 0, planted = 0
  for (let i = 0; i < position.count; i++) {
    if (position.getY(i) > .01) continue
    mesh.getVertexPosition(i, p)
    if (position.getX(i) > 0) {
      assert.ok(p.z > position.getZ(i) + .5)
      moved++
    } else {
      near(p.y, 0)
      near(p.z, position.getZ(i))
      planted++
    }
  }
  assert.ok(moved && planted)
  athlete.dispose()
})

test('B09 atlas has upright outward-facing UVs, white tint and caller lifetime', () => {
  const texture = new THREE.Texture()
  const athlete = createAthlete(THREE, { club: away, player: away.players[1], texture })
  const mesh = meshOf(athlete)
  assert.equal(mesh.material[1].map, texture)
  assert.equal(mesh.material[1].color.getHex(), 0xffffff)
  const { geometry } = mesh
  const { uv, position } = geometry.attributes
  const shirt = geometry.groups.find(g => g.materialIndex === 1)
  let min = 1, max = 0
  for (let i = shirt.start; i < shirt.start + shirt.count; i++) {
    const index = geometry.index.getX(i)
    const u = uv.getX(index), v = uv.getY(index)
    const x = position.getX(index), z = position.getZ(index)
    if (u > 0 && u < .5) assert.ok(z > 0)
    if (u > .5 && u < 1) assert.ok(z < 0)
    if (u > .5 && u < .75) assert.ok(x > 0)
    if (u > .75) assert.ok(x < 0)
    if (v === 1) assert.ok(position.getY(index) > 1.4)
    if (v === 0) assert.ok(position.getY(index) < 1.1)
    min = Math.min(min, v)
    max = Math.max(max, v)
  }
  assert.deepEqual([min, max], [0, 1])
  let released = 0
  mesh.skeleton.computeBoneTexture()
  for (const resource of [geometry, ...mesh.material, mesh.skeleton.boneTexture]) {
    resource.addEventListener('dispose', () => released++)
  }
  texture.addEventListener('dispose', () => assert.fail('caller owns the B09 atlas'))
  athlete.dispose()
  athlete.dispose()
  assert.equal(released, 4)
})

test('stable A03 face, build and hair produce a repeatable model across rematches', () => {
  const player = home.players[1]
  const make = p => createAthlete(THREE, { club: home, player: p })
  const a = make(player), b = make(structuredClone(player))
  const other = make({ ...player, body: { ...player.body, shoulderScale: 1.2 },
    face: { ...player.face, skin: '#853311', style: 'bun' } })
  const geometry = model => meshOf(model).geometry.attributes
  for (const key of ['position', 'color']) {
    assert.deepEqual(geometry(a)[key].array, geometry(b)[key].array)
    assert.notDeepEqual(geometry(a)[key].array, geometry(other)[key].array)
  }
  assert.deepEqual(meshOf(a).material[1].map.image.data, meshOf(b).material[1].map.image.data)
  let released = 0
  meshOf(a).material[1].map.addEventListener('dispose', () => released++)
  for (const model of [a, b, other]) model.dispose()
  assert.equal(released, 1)
})
