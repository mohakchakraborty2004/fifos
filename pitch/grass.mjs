import { pitch } from './index.mjs'

// A stateless spatial seed. Panning, replay seeks and changing detail never
// consume a random stream or change which plant owns a given world position.
function sample(key) {
  key = Math.imul(key ^ (key >>> 16), 0x21f0aaad)
  key = Math.imul(key ^ (key >>> 15), 0x735a2d97)
  return ((key ^ (key >>> 15)) >>> 0) / 4294967296
}

function smooth(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

function upload(attribute, count) {
  attribute.clearUpdateRanges()
  attribute.addUpdateRange(0, count * attribute.itemSize)
  attribute.needsUpdate = true
}

/**
 * One draw for the visible part of the sward. Lighting owns the shader,
 * weather and contact uniforms. It borrows the mesh and supplies the turf
 * material, whose map remains owned by lighting.
 *
 * Local Y is root (0) to tip (1). The matrix columns encode width, lean
 * and height, then bend. Translation is the world root. bladeFade controls
 * coverage and farStem blends a narrow blade into a broader distant tuft.
 * @param {typeof import('three')} T
 * @param {import('three').MeshBasicMaterial | import('three').MeshStandardMaterial} turf
 * @param {boolean} low
 */
export function createGrassInstances(T, turf, low) {
  // Prefixes of one progressive distribution per square metre. Each band
  // adds finer detail to the previous one, never a second copy of its roots.
  const bands = [
    { count: low ? 1 : 3, reach: Infinity },
    { count: low ? 16 : 54, reach: 10 },
    { count: low ? 64 : 216, reach: 6.3 },
    { count: low ? 176 : 672, reach: 3 }
  ]
  // A square containing any accepted root lies within one diagonal of
  // its distance limit. Reserve that area even for a vertical wide lens.
  let capacity = pitch.length * pitch.width * bands[0].count
  for (let i = 1; i < bands.length; i++) {
    const area = Math.PI * (bands[i].reach + Math.SQRT2) ** 2
    capacity += Math.ceil(area * (bands[i].count - bands[i - 1].count))
  }

  const geometry = new T.BufferGeometry()
  const profile = low
    ? [-0.5, 0, 0, 0.5, 0, 0, 0, 1, 0]
    : [-0.5, 0, 0, 0.5, 0, 0, -0.31, 0.59, 0.04, 0.31, 0.59, 0.04, 0, 1, 0.18]
  geometry.setAttribute('position', new T.Float32BufferAttribute(profile, 3))
  geometry.setIndex(low ? [0, 1, 2] : [0, 1, 2, 2, 1, 3, 2, 3, 4])
  const fade = new T.InstancedBufferAttribute(new Float32Array(capacity), 1)
  const far = new T.InstancedBufferAttribute(new Float32Array(capacity), 1)
  geometry.setAttribute('bladeFade', fade.setUsage(T.DynamicDrawUsage))
  geometry.setAttribute('farStem', far.setUsage(T.DynamicDrawUsage))
  const material = new T.MeshBasicMaterial({ map: turf.map })
  const mesh = new T.InstancedMesh(geometry, material, capacity)
  mesh.name = 'Turf blades'
  mesh.frustumCulled = false // Per-patch culling below includes shader displacement.
  mesh.count = 0
  mesh.visible = false
  mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
  mesh.instanceColor = new T.InstancedBufferAttribute(new Float32Array(capacity * 3), 3)
    .setUsage(T.DynamicDrawUsage)

  const eye = new T.Vector3(), bounds = new T.Box3(), frustum = new T.Frustum()
  const matrix = new T.Matrix4(), clip = new T.Matrix4(), previous = new T.Matrix4()
  let valid = false, disposed = false

  function plant(n, key, x, z) {
    const yaw = 2 * Math.PI * sample(key + 3)
    const w = 0.004 + 0.005 * sample(key + 4)
    const h = 0.026 + 0.023 * sample(key + 5)
    const lane = Math.floor(x / 5.25) & 1 ? 1 : -1
    const lean = lane * (0.004 + 0.011 * sample(key + 6))
    matrix.set(w * Math.cos(yaw), 0.022 * (sample(key + 7) - 0.5), 0, x,
      0, h, 0, -0.007,
      w * Math.sin(yaw), lean, h * lane, z,
      0, 0, 0, 1)
    mesh.setMatrixAt(n, matrix)
    const tint = 0.75 + 0.5 * sample(key + 8)
    mesh.instanceColor.setXYZ(n, tint, 0.12 + tint * 0.88, tint * 0.96)
  }

  /** @param {import('three').Camera} camera */
  function update(camera) {
    if (disposed) return
    material.color.copy(turf.color)
    if (!camera) {
      valid = mesh.visible = false
      mesh.count = 0
      return
    }
    camera.getWorldPosition(eye)
    clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    if (valid && previous.equals(clip)) return
    previous.copy(clip)
    valid = true
    frustum.setFromProjectionMatrix(clip)

    // Reference pixel footprint at 540p. Use the actual lens so zooming
    // and approaching the ground both reveal detail. Vertical stems seen
    // end-on contribute very little to an overhead view.
    const focal = 270 * camera.projectionMatrix.elements[5]
    const vertical = Math.abs(camera.matrixWorldInverse.elements[6])
    const scale = 0.04 * focal * Math.sqrt(Math.max(0, 1 - vertical * vertical))
    const detail = Math.min(1, focal / 700)
    let n = 0
    for (let j = 0; j < pitch.width; j++) {
      const z0 = j - pitch.halfWidth
      for (let i = 0; i < pitch.length; i++) {
        const x0 = i - pitch.halfLength
        bounds.min.set(x0 - 0.15, -0.01, z0 - 0.15)
        bounds.max.set(x0 + 1.15, 0.12, z0 + 1.15)
        if (!frustum.intersectsBox(bounds)) continue
        const nearest = bounds.distanceToPoint(eye)
        if (nearest * 0.38 >= scale) continue
        const tile = Math.imul(j * pitch.length + i + 1, 0x9e3779b1)
        const u = sample(tile), v = sample(tile + 1)
        let rank = 0
        for (const band of bands) {
          const reach = band.reach * detail
          if (nearest > reach) break
          for (; rank < band.count; rank++) {
            // Independently shift a low-discrepancy sequence in every
            // patch. Mild jitter breaks up diagonal lines at close range.
            const key = tile + 11 * rank
            const x = x0 + (u + rank * 0.754877666 + 0.045 * sample(key + 2)) % 1
            const z = z0 + (v + rank * 0.569840291 + 0.045 * sample(key + 9)) % 1
            const dx = x - eye.x, dz = z - eye.z
            const distance = Math.sqrt(dx * dx + dz * dz + eye.y * eye.y)
            const limit = reach * (0.86 + 0.14 * sample(key + 10))
            if (distance >= limit) continue
            const pixels = scale / Math.max(distance, 0.01)
            const alpha = smooth(0.38, 0.86, pixels) * (1 - smooth(0.72, 1, distance / limit))
            if (alpha <= 0) continue
            plant(n, key, x, z)
            fade.setX(n, alpha)
            far.setX(n, 1 - smooth(1.15, 4, pixels))
            n++
          }
        }
      }
    }
    mesh.count = n
    mesh.visible = n > 0
    if (n) {
      upload(mesh.instanceMatrix, n)
      upload(mesh.instanceColor, n)
      upload(fade, n)
      upload(far, n)
    }
  }

  function dispose() {
    if (disposed) return
    disposed = true
    mesh.removeFromParent()
    mesh.dispose()
    geometry.dispose()
    material.dispose()
  }
  return { mesh, update, dispose }
}
