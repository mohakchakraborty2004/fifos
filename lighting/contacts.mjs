const BALL_RADIUS = 0.11

// A small extra occlusion term for the last few centimetres, where a
// full-field shadow map has only a handful of samples across the ball.
function contactShadow(THREE) {
  const size = 64
  const pixels = new Uint8Array(size * size * 4)
  for (let j = 0, k = 0; j < size; j++) {
    for (let i = 0; i < size; i++, k += 4) {
      const r2 = ((i - 31.5) ** 2 + (j - 31.5) ** 2) / 1024
      pixels[k + 3] = 255 * Math.max(0, 1 - r2) ** 3
    }
  }
  const map = new THREE.DataTexture(pixels, size, size)
  map.magFilter = THREE.LinearFilter
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.generateMipmaps = true
  map.needsUpdate = true
  const material = new THREE.MeshBasicMaterial({
    map, transparent: true, depthWrite: false, toneMapped: false,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1
  })
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material)
  mesh.rotation.x = -Math.PI / 2
  mesh.visible = false
  mesh.name = 'Ball contact shadow'
  return mesh
}

// One radial mask for the ball and a single batch of soft occlusion at
// both boots and the torso of each player. No per-frame mesh creation.
export function createContacts(T, scene, key, low) {
  const ball = contactShadow(T)
  const geometry = ball.geometry.clone()
  const opacity = new T.InstancedBufferAttribute(new Float32Array(22 * 3), 1)
  geometry.setAttribute('contactOpacity', opacity.setUsage(T.DynamicDrawUsage))
  const material = ball.material.clone()
  material.onBeforeCompile = shader => {
    shader.vertexShader = 'attribute float contactOpacity; varying float contactWeight;\n' +
      shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\ncontactWeight = contactOpacity;')
    shader.fragmentShader = 'varying float contactWeight;\n' +
      shader.fragmentShader.replace('#include <opaque_fragment>', 'diffuseColor.a *= contactWeight;\n#include <opaque_fragment>')
  }
  const players = new T.InstancedMesh(geometry, material, opacity.count)
  players.name = 'Ground shadows'
  players.count = 0
  players.frustumCulled = false
  players.instanceMatrix.setUsage(T.DynamicDrawUsage)
  const dx = -key.position.x / key.position.y
  const dz = -key.position.z / key.position.y
  const stamp = new T.Object3D()
  const a = new T.Vector3(), b = new T.Vector3()
  const cache = new WeakMap()

  function project(x, z, alongX, alongZ, length, width, alpha) {
    if (alpha < 0.002 || players.count === opacity.count) return
    stamp.position.set(x, 0.009, z)
    stamp.rotation.set(-Math.PI / 2, Math.atan2(-alongZ, alongX), 0, 'YXZ')
    stamp.scale.set(length, width, 1)
    stamp.updateMatrix()
    opacity.setX(players.count, alpha)
    players.setMatrixAt(players.count++, stamp.matrix)
  }

  // B10 attaches the skeleton to its LOD root, shared across mesh levels.
  // Cache by object identity so a replacement model cannot reuse old bones.
  function skeleton(id) {
    if (!id) return
    for (const root of scene.children) {
      if (root.userData.playerId !== id) continue
      if (!cache.has(root)) {
        const joint = name => root.getObjectByName(name)
        const bones = {
          hips: joint('hips'), chest: joint('chest'),
          left: joint('leftFoot'), right: joint('rightFoot'),
          leftToe: joint('leftToe'), rightToe: joint('rightToe')
        }
        cache.set(root, Object.values(bones).every(Boolean) ? bones : null)
      }
      return cache.get(root)
    }
  }

  function foot(ankle, toe) {
    a.setFromMatrixPosition(ankle.matrixWorld)
    b.setFromMatrixPosition(toe.matrixWorld)
    const lift = Math.max(0, Math.min(a.y - 0.075, b.y - 0.032))
    const weight = Math.max(0, 1 - lift / 0.35) ** 2
    project((a.x + b.x) / 2, (a.z + b.z) / 2, b.x - a.x, b.z - a.z,
      0.65 + lift, 0.4 + lift, weight * (low ? 0.46 : 0.58))
  }

  function body({ hips, chest, left, right, leftToe, rightToe }) {
    hips.updateWorldMatrix(true, true)
    foot(left, leftToe)
    foot(right, rightToe)
    a.setFromMatrixPosition(hips.matrixWorld)
    b.setFromMatrixPosition(chest.matrixWorld)
    const height = Math.max(0, (a.y + b.y) / 2)
    // Blend between an upright projection and the grounded torso.
    // High already has the directional cast from the shadow map.
    const up = T.MathUtils.smoothstep(height, 0.2, 0.92)
    const offset = low ? up * height * 0.74 : 0
    const contact = 0.36 * (1 - up)
    const cast = low ? 0.22 * up / Math.max(1, height) : 0
    project((a.x + b.x) / 2 + dx * offset, (a.z + b.z) / 2 + dz * offset,
      b.x - a.x + dx * offset, b.z - a.z + dz * offset,
      1.52 + offset, 0.91 + 0.35 * offset, contact + cast)
  }

  function update(s) {
    players.count = 0
    if (s.players) {
      for (const p of s.players) {
        if (p.red) continue
        const bones = skeleton(p.id)
        if (bones) body(bones)
        else if (low) project(p.pos.x + dx * 0.82, p.pos.z + dz * 0.82, dx, dz, 2.4, 1.2, 0.23)
        else project(p.pos.x, p.pos.z, dx, dz, 1.05, 0.83, 0.16)
      }
    }
    players.instanceMatrix.needsUpdate = opacity.needsUpdate = true

    const { x, y, z } = s.ball.pos
    const lift = Math.max(0, y - BALL_RADIUS)
    const offset = low ? lift : 0
    const spread = 1 + Math.min(1.25, lift * 1.5)
    ball.position.set(x + dx * offset, 0.012, z + dz * offset)
    ball.scale.set(0.58 * spread, 0.72 * spread, 1)
    const touch = 0.63 * Math.max(0, 1 - lift / (low ? 1.5 : 0.8)) ** 2 / spread
    // Keep a single faint projected landing cue beyond contact on low.
    ball.material.opacity = low ? Math.max(touch, 0.18 / (1 + lift * 0.28)) : touch
    ball.visible = ball.material.opacity > 0.002
  }

  function dispose() {
    players.dispose()
    geometry.dispose()
    material.dispose()
    ball.geometry.dispose()
    ball.material.map.dispose()
    ball.material.dispose()
  }
  return { ball, players, update, dispose }
}
