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
      near(p.y, position.getY(i))
      near(p.z, position.getZ(i))
      assert.ok(p.y >= -1e-6)
      if (Math.abs(p.y) < 1e-6) planted++
    }
  }
  assert.ok(moved && planted)
  athlete.dispose()
})

test('sleeves and shorts stay joined through a bent sprint pose at both distances', () => {
  const player = home.players.find(p => p.id === home.captain)
  const { root, joints, dispose } = createAthlete(THREE, { player, club: home })
  joints.chest.rotation.y = .3
  joints.leftShoulder.rotation.z = .17
  joints.leftArm.rotation.x = .86
  joints.rightArm.rotation.x = -.9
  joints.leftUpLeg.rotation.x = -1.2
  joints.rightUpLeg.rotation.x = .5
  root.updateMatrixWorld()
  for (const { object: mesh } of root.levels) {
    const { geometry } = mesh
    const { position, normal } = geometry.attributes
    const shirt = geometry.groups[1]
    const torso = new Set(geometry.index.array.subarray(shirt.start))
    const seams = new Map()
    const point = i => new THREE.Vector3().fromBufferAttribute(position, i).divideScalar(player.height)
    for (let i = 0; i < position.count; i++) {
      const key = point(i).toArray().map(x => Math.round(x * 1e6)).join(',')
      if (!seams.has(key)) seams.set(key, [])
      seams.get(key).push(i)
    }
    const armholes = [0, 0]
    let rise = 0
    for (const [a, ...rest] of seams.values()) {
      if (!rest.length) continue
      const { x, y } = point(a)
      if (y > .7 && rest.some(b => torso.has(a) !== torso.has(b))) armholes[Number(x > 0)]++
      else if (Math.abs(x) < 1e-6 && y > .43 && y < .53) rise++
      else continue
      const posed = i => mesh.getVertexPosition(i, new THREE.Vector3())
      const direction = i => new THREE.Vector3().fromBufferAttribute(normal, i)
      for (const b of rest) {
        near(posed(a).distanceTo(posed(b)), 0)
        near(direction(a).distanceTo(direction(b)), 0)
      }
    }
    assert.ok(armholes.every(count => count >= 8), 'both sleeves meet the torso')
    assert.ok(rise >= 6, 'front and back of shorts meet at the centre')
  }
  dispose()
})

test('hinge corrections follow either stride, restore exactly and leave contact anchors fixed', () => {
  const player = home.players.find(p => p.position === 'FW')
  const { root, joints, dispose } = createAthlete(THREE, { player, club: home })
  const buffers = root.levels.map(({ object }) => object.geometry.attributes.position)
  const rest = buffers.map(p => p.array.slice())
  const anchors = Object.values(joints).map(j => j.position.clone())
  for (const [side, sign] of [['left', 1], ['right', -1]]) {
    const pose = [side + 'Arm', side + 'ForeArm', side + 'UpLeg', side + 'Leg']
    const set = scale => {
      pose.forEach((name, i) => { joints[name].rotation.x = [.95, -1.32, -1.2, 1.65][i] * scale })
      root.updateMatrixWorld(true)
    }
    set(1)
    for (const [level, p] of buffers.entries()) {
      const changed = new Set()
      for (let i = 0; i < p.count; i++) {
        const dz = p.getZ(i) - rest[level][3*i + 2]
        if (!dz) continue
        assert.ok(sign * p.getX(i) > 0)
        const y = p.getY(i) / player.height
        assert.ok(y > .22 && y < .83 && Math.abs(dz) < .03)
        changed.add(y < .35 ? 'knee' : y < .5 ? 'shorts' : y < .68 ? 'elbow' : 'sleeve')
      }
      assert.equal(changed.size, 4)
      const version = p.version
      root.updateWorldMatrix(true, true)
      assert.equal(p.version, version)
    }
    set(0)
    buffers.forEach((p, i) => assert.deepEqual(p.array, rest[i]))
  }
  Object.values(joints).forEach((j, i) => assert.deepEqual(j.position, anchors[i]))
  dispose()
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
    if (u > 0 && u < .5) assert.ok(z > 0 || (v === 1 && z === 0))
    if (u > .5 && u < 1) assert.ok(z < 0 || (v === 1 && z === 0))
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

// The lower right atlas tile holds hair, including eyebrows. Restrict
// measurements to the crown so a shaved player can still have brows.
function checkCrown(mesh, player) {
  const { uv, skinIndex, skinWeight, position, color } = mesh.geometry.attributes
  const head = mesh.skeleton.bones.findIndex(b => b.name === 'head')
  const heights = new Set()
  let count = 0
  for (let i = 0; i < uv.count; i++) {
    if (uv.getX(i) <= .5 || uv.getY(i) >= .5) continue
    const y = position.getY(i) / player.height
    if (y < .95) continue
    assert.equal(skinIndex.getX(i), head)
    near(skinWeight.getX(i), 1)
    for (let k = 0; k < 3; k++) {
      const value = color.getComponent(i, k)
      assert.ok(Number.isFinite(value) && value >= 0)
    }
    heights.add(Math.round(y * 1000))
    count++
  }
  if (player.face.style === 'shaved') assert.equal(count, 0)
  else {
    assert.ok(count > 0, player.id)
    // The cranium and hair share the head transform above the temples.
    // Probe the bind mesh directly to catch exposed scalp between rings.
    const bindMesh = new THREE.Mesh(mesh.geometry, mesh.material)
    const ray = new THREE.Raycaster()
    for (let i = 0; i < 12; i++) {
      const angle = i * Math.PI / 6
      ray.ray.direction.set(-Math.sin(angle), -.77, -Math.cos(angle)).normalize()
      ray.ray.origin.set(0, .944 * player.height, 0).sub(ray.ray.direction)
      const hit = ray.intersectObject(bindMesh, false)[0]
      assert.ok(hit?.uv.x > .5 && hit.uv.y < .5, mesh.name + ' exposed scalp at ' + i * 30)
    }
  }
  return { count, heights: heights.size }
}

test('both detail levels fit every roster entry and keep one skeleton and two draw groups', t => {
  const texture = new THREE.Texture()
  const camera = new THREE.PerspectiveCamera()
  let count = 0
  for (const club of clubs) for (const player of club.players) {
    const athlete = createAthlete(THREE, { player, club, texture })
    const { root } = athlete
    const [close, far] = root.levels.map(level => level.object)
    const crown = checkCrown(close, player)
    const broadcast = checkCrown(far, player)
    if (player.face.style !== 'shaved') {
      assert.ok(crown.heights >= 24, player.id + ' crown contour')
      assert.ok(crown.count > broadcast.count * 2)
      assert.ok(broadcast.count < 100, 'keep dense strands out of broadcast')
    }
    assert.equal(close.skeleton, far.skeleton)
    assert.equal(close.material, far.material)
    assert.ok(far.geometry.index.count < close.geometry.index.count * .5)
    for (const [mesh, distance] of [[close, 5], [far, 70]]) {
      camera.position.z = distance
      camera.updateMatrixWorld()
      root.update(camera)
      assert.ok(mesh.visible && close.visible !== far.visible)
      assert.equal(mesh.geometry.groups.length, 2)
      checkSkin(mesh, player.height)
      for (const uv of mesh.geometry.attributes.uv.array) assert.ok(uv >= 0 && uv <= 1)
    }
    athlete.dispose()
    count++
  }
  t.diagnostic(`Validated ${count} registrations at both levels`)
  texture.dispose()
})

test('rear waistband remains behind the double hem across all eight kits', () => {
  // Orthographic 540 x 560 reproduction from VQT-hen, in stature units.
  const camera = new THREE.OrthographicCamera(-.17, .17, .17 * 560 / 540, -.17 * 560 / 540, .1, 10)
  camera.position.set(0, .692, 4)
  camera.updateMatrixWorld()
  const ray = new THREE.Raycaster()
  const texture = new THREE.Texture()
  for (const club of clubs) for (const player of club.players) {
    const a = createAthlete(THREE, { player, club, texture })
    const { root, joints, dispose } = a
    joints.leftArm.rotation.z = .3
    joints.rightArm.rotation.z = -.3
    root.rotation.y = Math.PI
    root.scale.setScalar(1 / player.height)
    root.updateMatrixWorld()
    // Keep the original static rays, then probe the moving rear edge.
    for (const { object } of root.levels) {
      for (const [x, y] of [[232, 518], [345, 510]]) {
        ray.setFromCamera({ x: x / 270 - 1, y: 1 - y / 280 }, camera)
        const hit = ray.intersectObject(object, false)[0]
        assert.equal(hit?.face.materialIndex, 1, object.name + ' hem at ' + x)
      }
    }
    const p = { id: player.id, vel: { x: 2, z: -9 }, pos: { x: 0, z: 0 } }
    for (let tick = 0; tick <= 15; tick++) a.updateKit(p, { tick, seed: 42, matchId: 'run' }, 1 / 60)
    for (const level of [0, 1]) {
      const mesh = selectMesh(a, level)
      const g = mesh.geometry, shirt = g.groups[1]
      const first = g.index.getX(shirt.start + shirt.count / 2)
      const columns = level ? 8 : 14
      // Check just above the outer edge, following its actual lift.
      const v = new THREE.Vector3(), w = new THREE.Vector3()
      for (const i of [Math.floor(columns / 2) - 1, Math.floor(columns / 2)]) {
        const j = first + columns + i
        // Aim inside the triangle. A ray exactly on a shared edge
        // can miss both neighbours after the world/local round trip.
        mesh.getVertexPosition(j, v).lerp(mesh.getVertexPosition(j + columns, w), .15)
        v.lerp(mesh.getVertexPosition(j + 1, w), .24).applyMatrix4(mesh.matrixWorld)
        ray.ray.origin.set(v.x, v.y, 1)
        ray.ray.direction.set(0, 0, -1)
        assert.equal(ray.intersectObject(mesh, false)[0]?.face.materialIndex, 1, mesh.name)
      }
    }
    dispose()
  }
  texture.dispose()
})

function selectMesh(athlete, level) {
  const view = new THREE.PerspectiveCamera()
  athlete.root.updateMatrixWorld(true)
  view.position.copy(athlete.root.position)
  view.position.z += level ? 70 : 5
  view.updateMatrixWorld()
  athlete.root.update(view)
  assert.equal(athlete.root.getCurrentLevel(), level)
  return athlete.root.levels[level].object
}

test('secondary kit motion stays bounded, preserves contact geometry and resets without residue', () => {
  for (const player of [home.players.find(p => p.id === 'CBA-orl'), home.players.find(p => p.position === 'GK')]) {
    const a = createAthlete(THREE, { player, club: home })
    const p = { id: player.id, vel: { x: 0, z: 0 }, pos: { x: 0, z: 0 } }
    const s = { tick: 0, matchId: 'live', phase: 'live', seed: 42, settings: { weather: 'dry' } }
    const anchors = Object.values(a.joints).map(j => j.position.clone())
    const rest = a.root.levels.map(({ object }) => object.geometry.attributes.position.array.slice())
    const uv = a.root.levels.map(({ object }) => object.geometry.attributes.uv.array.slice())
    const step = () => a.updateKit(p, s, 1 / 60)
    step()
    p.vel.z = 9
    for (s.tick = 1; s.tick <= 20; s.tick++) step()
    const verify = level => {
      const g = selectMesh(a, level).geometry
      const { position, normal, skinIndex } = g.attributes
      const body = new Set(g.index.array.subarray(g.groups[1].start))
      const q = new THREE.Vector3(), v = new THREE.Vector3()
      const regions = new Set()
      for (let i = 0; i < position.count; i++) {
        near(q.fromBufferAttribute(normal, i).length(), 1)
        q.fromArray(rest[level], i*3)
        const distance = q.distanceTo(v.fromBufferAttribute(position, i))
        if (distance === 0) continue
        const { x, y } = q.divideScalar(player.height)
        assert.ok(distance < .055)
        assert.ok(y > .35 && y < .73)
        const joint = Object.keys(a.joints)[skinIndex.getX(i)]
        assert.doesNotMatch(joint, /Hand|Foot|Toe|ForeArm/)
        if (body.has(i)) {
          assert.ok(y < .56 || Math.abs(x) > .035, 'print area remains fixed')
          regions.add(y < .56 ? 'hem' : 'side')
        } else regions.add(y < .5 ? 'shorts' : 'sleeve')
      }
      assert.equal(regions.size, 4)
      assert.deepEqual(g.attributes.uv.array, uv[level])
      return position.array.slice()
    }
    const sprint = [verify(0), verify(1)]
    p.vel.z = 0
    s.tick = 21
    step()
    const atStop = verify(0)
    assert.notDeepEqual(atStop, sprint[0])
    const buffer = a.root.levels[0].object.geometry.attributes.position
    const version = buffer.version
    for (let i = 0; i < 4; i++) a.updateKit(p, s, 1 / 120)
    assert.equal(buffer.version, version)
    assert.deepEqual(buffer.array, atStop)
    for (s.tick = 22; s.tick < 80; s.tick++) step()
    const peak = data => data.reduce((m, n, i) => Math.max(m, Math.abs(n - rest[0][i])), 0)
    assert.ok(peak(buffer.array) < peak(atStop) * .5, 'braking transient settles into breeze')
    assert.ok(peak(buffer.array) > 0)
    for (const reset of [
      () => { s.tick = 1 }, () => { s.tick += 13 }, () => { s.matchId = 'new' },
      () => { p.pos.x += 3 }, () => { p.id += 'b' }, () => a.resetKit()
    ]) {
      reset()
      step()
      for (const level of [0,1]) {
        assert.deepEqual(selectMesh(a, level).geometry.attributes.position.array, rest[level])
      }
      s.tick++
      step()
    }
    Object.values(a.joints).forEach((j, i) => assert.ok(j.position.equals(anchors[i])))
    a.dispose()
    const disposed = buffer.version
    s.tick++
    step()
    a.resetKit()
    assert.equal(buffer.version, disposed)
  }
})

test('C16 direct seek, rewind and repeated draws restore cloth on both meshes', async () => {
  const { createMotion } = await import('../motion/index.mjs')
  const { createReplay } = await import('../replay/index.mjs')
  const { playDuel } = await import('../sim-qa/index.mjs')
  const replay = createReplay({ seat: 0, send() {} })
  await playDuel(42, 'outside', (_, s) => { if (s.tick % 3 === 0) replay.record(s) })
  const player = home.players.find(p => p.id === 'CBA-orl')
  function actor() {
    const a = createAthlete(THREE, { player, club: home })
    const motion = createMotion(THREE, a)
    const advance = (s, dt) => {
      const p = s.players.find(q => q.id === player.id)
      const options = { replay: true }
      motion.update(p, s, dt, options)
      a.updateKit(p, s, dt, options)
    }
    function draw(ms) {
      const s = replay.sample(ms, advance)
      assert.ok(s)
      advance(s, 1 / 60)
      return [0, 1].map(level => {
        const { position, normal } = selectMesh(a, level).geometry.attributes
        return [position.array.slice(), normal.array.slice()]
      })
    }
    return { draw, dispose() { motion.dispose(); a.dispose() } }
  }
  const linear = actor(), seek = actor()
  linear.draw(0)
  for (let ms = 25; ms < 500; ms += 25) linear.draw(ms)
  const cut = linear.draw(500)
  const after = linear.draw(700)
  assert.deepEqual(seek.draw(500), cut)
  assert.deepEqual(seek.draw(500), cut)
  assert.deepEqual(linear.draw(500), cut)
  assert.deepEqual(linear.draw(700), after)
  assert.deepEqual(seek.draw(700), after)
  seek.dispose()
  linear.dispose()
  replay.dispose()
})

test('body relief is shared until the last release, while both B09 maps remain caller-owned', () => {
  const surface = { normalMap: new THREE.Texture(), roughnessMap: new THREE.Texture() }
  const a = createAthlete(THREE, { club: home, player: home.players[0], surface })
  const b = createAthlete(THREE, { club: home, player: home.players[1], surface })
  const [body, shirt] = meshOf(a).material
  let released = 0
  for (const key of ['normalMap', 'roughnessMap']) {
    assert.equal(meshOf(b).material[0][key], body[key])
    assert.equal(body[key].colorSpace, THREE.NoColorSpace)
    assert.equal(body[key].minFilter, THREE.LinearMipmapLinearFilter)
    assert.ok(body[key].generateMipmaps)
    assert.equal(shirt[key], surface[key])
    body[key].addEventListener('dispose', () => released++)
    surface[key].addEventListener('dispose', () => assert.fail('caller owns the fabric'))
  }
  assert.deepEqual(shirt.normalScale.toArray(), [.55, .55])
  assert.equal(shirt.roughness, .94)
  assert.equal(shirt.metalness, 0)
  a.dispose()
  a.dispose()
  assert.equal(released, 0)
  b.dispose()
  assert.equal(released, 2)
})

// B10_CHROMIUM=$(command -v chromium) node --test tests/B10.test.mjs
// Run with the integrated A03/B09/C06 modules and the project's Playwright install.
if (process.env.B10_CHROMIUM) test('B09 crests, names and numbers on 22 rendered torsos', async t => {
  const { chromium } = await import('playwright')
  // Keep headless SwiftShader independent of an inaccessible desktop display.
  const env = { ...process.env }
  delete env.DISPLAY
  const browser = await chromium.launch({
    env,
    executablePath: process.env.B10_CHROMIUM,
    args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader']
  })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.route('**/*', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
    if (!/^\/(athlete|identity|roster|motion|contracts|node_modules\/three\/build)\/[\w.-]+\.m?js$/.test(path)) return route.abort()
    return route.fulfill({ path: new URL('..' + path, import.meta.url).pathname, contentType: 'text/javascript' })
  })
  await page.goto('http://athlete.test/')
  const ids = await page.evaluate(async () => {
    const T = await import('/node_modules/three/build/three.module.js')
    const { clubs } = await import('/roster/index.mjs')
    const { chooseKits, kitTexture, kitSurface } = await import('/identity/index.mjs')
    const { createAthlete } = await import('/athlete/index.mjs')
    const { samples } = await import('/contracts/samples.mjs')
    const { createMotion } = await import('/motion/index.mjs')
    const surface = kitSurface?.(T)
    let releases = 0
    if (surface) {
      for (const map of [surface.normalMap, surface.roughnessMap]) {
        map.addEventListener('dispose', () => releases++)
      }
    }
    const lineup = []
    const kits = chooseKits(...clubs)
    const scene = new T.Scene()
    scene.add(new T.AmbientLight(0xffffff, Math.PI))
    const renderer = new T.WebGLRenderer()
    renderer.setSize(320, 320)
    const ctx = new OffscreenCanvas(320, 320).getContext('2d', { willReadFrequently: true })
    const ray = new T.Raycaster()
    const ids = []
    for (const [team, club] of clubs.slice(0, 2).entries()) {
      for (const id of club.xi) {
        const player = club.players.find(p => p.id === id)
        const keeper = player.position === 'GK'
        const kit = team ? (keeper ? kits.awayKeeper : kits.away) : (keeper ? kits.homeKeeper : kits.home)
        const texture = kitTexture(T, club, kit, player)
        const athlete = createAthlete(T, { player, club, kit, texture, surface })
        const { root } = athlete
        const mesh = root.getObjectByProperty('isSkinnedMesh', true)
        if (mesh.material[1].map !== texture) throw Error(id + ' missing B09 shirt')
        scene.add(root)
        // One pixel per thousandth of stature, showing y=.85 down to .53.
        const h = player.height
        const camera = new T.OrthographicCamera(-.16 * h, .16 * h, .85 * h, .53 * h, .1, 5)
        camera.position.z = 2
        function render(yaw) {
          root.rotation.y = yaw
          renderer.render(scene, camera)
          ctx.drawImage(renderer.domElement, 0, 0)
        }

        // Trace the visible fabric back to B09 canvas pixels. Check axes as
        // well as placement so mirrored lettering cannot pass on contrast.
        function check(label, x, y, w, h, atlasX, atlasY) {
          function sample(px, py) {
            ray.setFromCamera({ x: px / 160 - 1, y: 1 - py / 160 }, camera)
            const hit = ray.intersectObject(mesh, false)[0]
            if (hit?.face.materialIndex !== 1) throw Error(id + ' obscured ' + label)
            return texture.transformUv(hit.uv).multiply(new T.Vector2(512, 256))
          }
          const center = sample(x, y)
          if (Math.abs(center.x - atlasX) > 10 || Math.abs(center.y - atlasY) > 5 ||
              sample(x + 10, y).x <= center.x || sample(x, y + 10).y <= center.y) {
            throw Error(id + ' misplaced or flipped ' + label)
          }
          const { data } = ctx.getImageData(x - w / 2, y - h / 2, w, h)
          const light = []
          for (let i = 0; i < data.length; i += 4) {
            light.push(.2126 * data[i] + .7152 * data[i + 1] + .0722 * data[i + 2])
          }
          light.sort((a, b) => a - b)
          const margin = Math.floor(light.length * .05)
          if (light.at(-1 - margin) - light[margin] < 60) throw Error(id + ' faint ' + label)
        }
        render(0)
        check('left chest crest', 218, 90, 46, 46, 174, 65)
        render(Math.PI)
        check('shirt name', 160, 78, 140, 32, 384, 55)
        check('squad number', 160, 184, 116, 140, 384, 147)
        ids.push(id)
        scene.remove(root)
        root.rotation.y = 0
        lineup.push({ ...athlete, texture, motion: createMotion(T, athlete) })
      }
    }
    // Reuse the same 22 B09 atlases and verify real C06 poses in both views.
    const state = samples().live
    const camera = new T.OrthographicCamera(-16, 16, 16, -16, .1, 120)
    for (const [i, { root, motion, updateKit }] of lineup.entries()) {
      scene.add(root)
      const p = state.players.find(p => p.id === root.name)
      p.pos = { x: (i % 11 - 5) * 2, z: p.team ? 3 : -3 }
      p.vel = { x: 4, z: 3 }
      p.facing = { x: .8, z: .6 }
      for (let frame = 0; frame < 24; frame++) {
        state.tick = 100 + frame
        p.stride = ((i + frame) % 25) / 25
        p.pos.x += p.vel.x / 60
        p.pos.z += p.vel.z / 60
        motion.update(p, state, 1 / 60)
        updateKit(p, state, 1 / 60)
      }
    }
    const key = new T.DirectionalLight(0xffffff, 3.8)
    key.position.set(-4, 1, 1)
    scene.add(key)
    scene.children.find(o => o.isAmbientLight).intensity = 1
    for (const [level, distance] of [[0, 15], [1, 80]]) {
      camera.position.z = distance
      renderer.render(scene, camera)
      if (renderer.info.render.calls !== 44 || renderer.getContext().getError()) throw Error('Lineup draw')
      for (const { root, joints } of lineup) {
        if (root.getCurrentLevel() !== level || !joints.leftLeg.rotation.x) throw Error(root.name + ' pose')
        const mesh = root.levels[level].object
        const v = new T.Vector3()
        for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
          if (!Number.isFinite(mesh.getVertexPosition(i, v).lengthSq())) throw Error(root.name + ' skin')
        }
      }
    }
    if (surface) {
      const out = lineup[1]
      out.motion.dispose()
      out.dispose()
      out.texture.dispose()
      const club = clubs[0]
      const player = club.players.find(p => p.position !== 'GK' && !club.xi.includes(p.id))
      const texture = kitTexture(T, club, kits.home, player)
      const sub = createAthlete(T, { player, club, kit: kits.home, texture, surface })
      lineup[1] = { ...sub, texture, motion: createMotion(T, sub) }
      scene.add(sub.root)
      const p = state.players.find(p => p.id === out.root.name)
      p.id = player.id
      for (const distance of [15, 80]) {
        camera.position.z = distance
        for (let frame = 0; frame < 4; frame++) {
          state.tick++
          for (const { root, motion, updateKit } of lineup) {
            const current = state.players.find(q => q.id === root.name)
            current.stride = (current.stride + .04) % 1
            current.pos.x += current.vel.x / 60
            current.pos.z += current.vel.z / 60
            motion.update(current, state, 1 / 60)
            updateKit(current, state, 1 / 60)
          }
          renderer.render(scene, camera)
          const material = sub.root.levels[sub.root.getCurrentLevel()].object.material[1]
          if (material.normalMap !== surface.normalMap || material.roughnessMap !== surface.roughnessMap ||
              releases || renderer.info.render.calls !== 44 || renderer.getContext().getError()) {
            throw Error('Lost shared B09 fabric during substitution')
          }
        }
      }
    }
    for (const { motion, dispose, texture } of lineup) {
      motion.dispose()
      dispose()
      texture.dispose()
    }
    if (releases) throw Error('Athlete disposed B09 maps')
    surface?.dispose()
    if (surface && releases !== 2) throw Error('B09 maps were not released exactly once')
    renderer.dispose()
    return ids
  })
  assert.deepEqual(ids, [...home.xi, ...away.xi])
})
