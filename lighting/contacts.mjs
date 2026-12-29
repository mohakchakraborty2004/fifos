import { createOcclusion } from './occlusion.mjs'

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
  // A 1 mm offset alone can vanish against B01's two large triangles
  // at grazing angles on software WebGL. Use a slope bias as on the paint.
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
  const opacity = new T.InstancedBufferAttribute(new Float32Array(22 * 5), 1)
  geometry.setAttribute('contactOpacity', opacity.setUsage(T.DynamicDrawUsage))
  const material = ball.material.clone()
  // Paint and blades are transparent. These two draws come last, clipped
  // per fragment so even oblique projections stop at the outside of paint.
  ball.material.onBeforeCompile = material.onBeforeCompile = shader => {
    shader.vertexShader = `
      varying vec2 groundXZ;
      varying float contactWeight;
      #ifdef USE_INSTANCING
        attribute float contactOpacity;
      #endif
    ` + shader.vertexShader.replace('#include <begin_vertex>', `
      #include <begin_vertex>
      vec4 pointOnPitch = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        pointOnPitch = instanceMatrix * pointOnPitch;
        contactWeight = contactOpacity;
      #else
        contactWeight = 1.0;
      #endif
      groundXZ = (modelMatrix * pointOnPitch).xz;
    `)
    shader.fragmentShader = `
      varying vec2 groundXZ;
      varying float contactWeight;
    ` + shader.fragmentShader.replace('#include <opaque_fragment>', `
      if (any(greaterThan(abs(groundXZ), vec2(52.5, 34.0)))) discard;
      diffuseColor.a *= contactWeight;
      #include <opaque_fragment>
    `)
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
  const occlusion = low ? null : createOcclusion(T)
  const pressure = { points: new Float32Array(45 * 3), count: 0 }
  const eye = new T.Vector3()
  let wide = 0, hasActors = false, hasBall = false

  // Store only active nearby supports for the canopy vertex shader.
  // Broadcast still uses the two transparent draws for all 22 athletes.
  function press(x, z, weight) {
    const dist2 = (eye.x - x) ** 2 + (eye.z - z) ** 2
    if (weight <= 0 || dist2 >= 121 || pressure.count >= 45) return
    const i = pressure.count++ * 3
    pressure.points[i] = x
    pressure.points[i + 1] = z
    pressure.points[i + 2] = weight * (1 - T.MathUtils.smoothstep(dist2, 81, 121))
  }

  function project(x, z, alongX, alongZ, length, width, alpha) {
    if (alpha < 0.002 || players.count === opacity.count) return
    stamp.position.set(x, 0.005, z)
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
      if (!root.visible) return
      if (!cache.has(root)) {
        const joint = name => root.getObjectByName(name)
        const bones = {
          hips: joint('hips'), chest: joint('chest'),
          left: joint('leftFoot'), right: joint('rightFoot'),
          leftToe: joint('leftToe'), rightToe: joint('rightToe')
        }
        cache.set(root, Object.values(bones).every(Boolean) ? { ...bones, height: root.userData.height, occlude: occlusion?.bind(root) } : null)
      }
      return cache.get(root)
    }
  }

  function foot(ankle, toe, height) {
    // B10's +Z boot. Sample inside the curved ends of the outsole,
    // respecting independent ankle and toe roll and each athlete's scale.
    if (height) {
      a.set(0, -0.045 * height, -0.018 * height).applyMatrix4(ankle.matrixWorld)
      b.set(0, -0.020 * height, 0).applyMatrix4(toe.matrixWorld)
    } else {
      a.setFromMatrixPosition(ankle.matrixWorld)
      b.setFromMatrixPosition(toe.matrixWorld)
      a.y -= 0.075
      b.y -= 0.032
    }
    const lift = Math.max(0, Math.min(a.y, b.y))
    const roll = T.MathUtils.clamp((a.y - b.y) * 4, -0.45, 0.45)
    const x = T.MathUtils.lerp(a.x, b.x, 0.5 + roll)
    const z = T.MathUtils.lerp(a.z, b.z, 0.5 + roll)
    const weight = Math.max(0, 1 - lift / 0.39) ** 2
    if (eye.y < 5) press(x, z, Math.max(0, 1 - lift / 0.055))
    project(x + lift * dx, z + lift * dz, b.x - a.x, b.z - a.z,
      0.74 - 0.34 * Math.abs(roll) + lift + 0.16 * wide, 0.47 + lift + 0.15 * wide,
      weight * ((low ? 0.59 : 0.76) + 0.06 * wide))
    return lift
  }

  // Join the projected hip and ankle. The same segments support a slide
  // or dive, where applying an upright projection would detach the cast.
  function leg(ankle, x, z, lift, strength) {
    const m = ankle.matrixWorld.elements
    const fx = m[12] + lift * dx, fz = m[14] + lift * dz
    const length = Math.hypot(x - fx, z - fz)
    project((x + fx) / 2, (z + fz) / 2, x - fx, z - fz,
      1.25 * length + 0.78 + lift, 0.59 + 0.25 * lift, strength / (1 + lift))
  }

  function body({ hips, chest, left, right, leftToe, rightToe, height, occlude }) {
    hips.updateWorldMatrix(true, true)
    occlude?.()
    const l = foot(left, leftToe, height)
    const r = foot(right, rightToe, height)
    a.setFromMatrixPosition(hips.matrixWorld)
    b.setFromMatrixPosition(chest.matrixWorld)
    const h = Math.max(0, (a.y + b.y) / 2)
    const up = T.MathUtils.smoothstep(h, 0.23, 1.04)
    const lift = Math.min(l, r, Math.max(0, h - 0.2))
    const spread = Math.min(1, lift)
    const density = 1 / (1 + 1.65 * lift)
    const offset = up * h * (0.87 + 0.13 * wide)
    const span = Math.hypot(b.x - a.x, b.z - a.z)
    const cast = (low ? 0.31 : 0.39) + 0.08 * wide
    project((a.x + b.x) / 2 + dx * offset, (a.z + b.z) / 2 + dz * offset,
      b.x - a.x + dx * offset, b.z - a.z + dz * offset,
      1.47 + 0.66 * offset + span + spread, 0.94 + 0.4 * offset + spread,
      density * T.MathUtils.lerp(low ? 0.47 : 0.59, cast / Math.max(1, h), up))
    const x = a.x + dx * a.y * up, z = a.z + dz * a.y * up
    const strength = density * ((low ? 0.19 : 0.25) + 0.07 * wide + 0.06 * (1 - up))
    leg(left, x, z, l, strength)
    leg(right, x, z, r, strength)
  }

  function update(s, camera) {
    if (camera) camera.getWorldPosition(eye)
    wide = T.MathUtils.smoothstep(eye.y, 2.4, 17)
    pressure.count = players.count = 0
    // Scene creation precedes model creation. Once bound, a missing
    // model is a removal, not a request for a state-only shadow.
    let matchBall
    for (const root of scene.children) {
      if (root.name === 'FIFOS match ball') matchBall = root
      if (root.userData.playerId) hasActors = true
    }
    if (s.players) {
      for (const p of s.players) {
        if (p.red) continue
        const bones = skeleton(p.id)
        if (bones) body(bones)
        else if (!hasActors) {
          if (low) project(p.pos.x + dx * 0.82, p.pos.z + dz * 0.82, dx, dz, 2.4, 1.2, 0.23 + 0.12 * wide)
          else project(p.pos.x, p.pos.z, dx, dz, 1.05, 0.83, 0.16)
        }
      }
    }
    players.instanceMatrix.needsUpdate = opacity.needsUpdate = true

    if (matchBall) hasBall = true
    if (hasBall && !matchBall?.visible) {
      ball.visible = false
      return
    }
    const { x, y, z } = matchBall ? matchBall.getWorldPosition(a) : s.ball.pos
    const lift = Math.max(0, y - BALL_RADIUS)
    press(x, z, Math.max(0, 1 - lift / 0.055))
    // Centre the dense core under a rolling ball. Track the key as it
    // rises, broadening into one soft cue. High's map carries long casts.
    const spread = 1 + Math.min(1.7, lift * 1.45)
    ball.position.set(x + dx * lift, 0.005, z + dz * lift)
    ball.scale.set((0.66 + 0.12 * wide) * spread, (0.78 + 0.17 * wide) * spread, 1)
    const fade = 1 - T.MathUtils.smoothstep(lift, low ? 1 : 0.3, low ? 5 : 1.2)
    ball.material.opacity = (low ? 0.69 : 0.84) * fade / (1 + 3.2 * lift)
    ball.visible = ball.material.opacity > 0.002
  }

  function dispose() {
    occlusion?.dispose()
    players.dispose()
    geometry.dispose()
    material.dispose()
    ball.geometry.dispose()
    ball.material.map.dispose()
    ball.material.dispose()
  }
  return { ball, players, pressure, update, dispose }
}
