import { pitch } from '../pitch/index.mjs'

// Cut each edge of an icosahedron at its thirds. An original vertex now
// supports a pentagon, and each former triangular face becomes a hexagon.
function panels(THREE) {
  const phi = (1 + Math.sqrt(5)) / 2
  const vertices = []
  for (const a of [-1, 1]) for (const b of [-phi, phi]) {
    vertices.push(new THREE.Vector3(0, a, b), new THREE.Vector3(a, b, 0), new THREE.Vector3(b, 0, a))
  }
  const adjacent = (a, b) => Math.abs(a.distanceToSquared(b) - 4) < 1e-6
  const third = (a, b) => a.clone().lerp(b, 1 / 3)
  const faces = []
  for (const a of vertices) {
    const near = vertices.filter(b => adjacent(a, b))
    const u = near[0].clone().projectOnPlane(a.clone().normalize())
    const v = a.clone().normalize().cross(u)
    const angle = b => Math.atan2(b.dot(v), b.dot(u))
    near.sort((b, c) => angle(b) - angle(c))
    faces.push(near.map(b => third(a, b)))
  }
  for (let i = 0; i < vertices.length; i++) {
    for (let j = i + 1; j < vertices.length; j++) {
      for (let k = j + 1; k < vertices.length; k++) {
        const a = vertices[i]
        let b = vertices[j], c = vertices[k]
        if (!adjacent(a, b) || !adjacent(b, c) || !adjacent(c, a)) continue
        if (a.dot(b.clone().cross(c)) < 0) [b, c] = [c, b]
        // Even edges meet pentagons. Keep the three ink sweeps on those edges.
        faces.push([third(a, c), third(a, b), third(b, a), third(b, c), third(c, b), third(c, a)])
      }
    }
  }
  return faces
}

// Each polygon is mapped to a padded cell in the same two-cell texture.
// All panels meet along the same recessed curve, without a second shell.
const UV_RADIUS = 0.45

/** @param {typeof import('three')} THREE @param {boolean} low */
export function shell(THREE, low) {
  const positions = [], normals = [], uvs = [], indices = []
  const steps = low ? 2 : 5
  // Fraction from panel centre, depth below outer skin (mm), shoulder slope.
  const rings = low
    ? [[0.52, 0, 0], [0.95, 0, 0], [1, 0.58, 0.46]]
    : [[0.25, 0, 0], [0.50, 0, 0], [0.73, 0, 0], [0.94, 0, 0], [0.98, 0.25, 0.45], [1, 0.58, 0.68]]
  for (const face of panels(THREE)) {
    const n = face.length
    const centre = new THREE.Vector3()
    for (const p of face) centre.add(p)
    centre.divideScalar(n)
    const axis = centre.clone().normalize()
    const base = positions.length / 3
    const row = n === 5 ? 0.25 : 0.75
    positions.push(...axis.clone().multiplyScalar(pitch.ballRadius).toArray())
    normals.push(...axis.toArray())
    uvs.push(0.5, row)
    const count = n * steps
    const corner = i => new THREE.Vector2(
      Math.cos((2 * i - 1) * Math.PI / n), Math.sin((2 * i - 1) * Math.PI / n))
    for (let i = 0; i < count; i++) {
      const side = Math.floor(i / steps), t = (i % steps) / steps
      const edge = face[side].clone().lerp(face[(side + 1) % n], t)
      const uv = corner(side).lerp(corner(side + 1), t)
      for (const [fraction, depth, slope] of rings) {
        const radial = centre.clone().lerp(edge, fraction).normalize()
        const shoulder = radial.clone().sub(axis).projectOnPlane(radial).normalize()
        normals.push(...radial.clone().addScaledVector(shoulder, slope).normalize().toArray())
        positions.push(...radial.multiplyScalar(pitch.ballRadius - depth / 1000).toArray())
        uvs.push(0.5 + UV_RADIUS * fraction * uv.x, row + UV_RADIUS * fraction * uv.y / 2)
      }
      const a = base + 1 + i * rings.length
      const b = base + 1 + ((i + 1) % count) * rings.length
      indices.push(base, a, b)
      for (let j = 1; j < rings.length; j++) {
        indices.push(a + j - 1, a + j, b + j, a + j - 1, b + j, b + j - 1)
      }
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  g.setIndex(indices)
  g.computeBoundingSphere()
  return g
}

// Coordinates in a single sector: d is inward distance from the edge,
// t runs along it. Each sweeping blade starts narrow and curves into the seam.
const pearl = [250, 249, 242], ink = [13, 30, 58], cobalt = [20, 72, 152]
const aqua = [13, 192, 190], ember = [255, 91, 34]
function print(pentagon, d, t, x, y) {
  if (pentagon) {
    const arc = d - 0.32 * t * t
    if (arc < 0.055) return pearl
    if (arc < 0.10) return ink
    if (arc < 0.13) return t < 0.16 ? aqua : pearl
    if (arc < 0.17) return cobalt
    if (arc > 0.49) {
      // Slanted split F, aligned to the top vertex of the medallion.
      const up = 0.309 * x - 0.951 * y
      const across = -0.951 * x - 0.309 * y - 0.31 * up
      if (across > -0.135 && across < 0.15 && up > 0.076 && up < 0.15) return pearl
      if (across > -0.135 && across < 0.068 && up > -0.04 && up < 0.032) return aqua
      if (across > -0.135 && across < -0.055 && up > -0.16 && up < -0.03) return aqua
      if (arc < 0.508) return aqua
      return ink
    }
    if (arc > 0.415 && arc < 0.46 && t > -0.035 && t < 0.06) return ember
    if (t < 0.12 - 0.48 * d && arc < 0.36) return cobalt
    return ink
  }
  const u = t + 0.26 - d * 1.19 + d * d * 0.8
  const width = 0.45 - 0.93 * d
  if (u > 0 && u < width) {
    if (u < width * 0.2) return aqua
    if (u < width * 0.28) return pearl
    if (u < width * 0.48) return cobalt
    return ink
  }
  if (u > width + 0.035 && u < width + 0.10 - d * 0.19 && d < 0.32) return ember
  return pearl
}

/** @param {typeof import('three')} THREE @param {boolean} low */
export function finish(THREE, low) {
  const size = low ? 256 : 512
  const length = size * size * 2 * 4
  const color = new Uint8ClampedArray(length)
  const normal = new Uint8ClampedArray(length)
  const rough = new Uint8ClampedArray(length)
  let seed = 193
  function noise() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296 - 0.5
  }
  let k = 0
  for (const sides of [5, 6]) {
    const pentagon = sides === 5
    const angle = Math.PI * 2 / sides
    const rim = Math.cos(angle / 2)
    const cos = [], sin = []
    for (let i = 0; i < sides; i++) {
      cos.push(Math.cos(i * angle))
      sin.push(Math.sin(i * angle))
    }
    for (let j = 0; j < size; j++) {
      const y = ((j + 0.5) / size - 0.5) / UV_RADIUS
      for (let i = 0; i < size; i++, k += 4) {
        const x = ((i + 0.5) / size - 0.5) / UV_RADIUS
        let side = 0, far = x
        for (let m = 1; m < sides; m++) {
          const along = x * cos[m] + y * sin[m]
          if (along > far) { far = along; side = m }
        }
        const d = rim - far
        const t = y * cos[side] - x * sin[side]
        const paint = d < -0.025 || (!pentagon && side % 2) ? pearl : print(pentagon, d, t, x, y)
        // Dark heat-bonded channel, softer pressed lip and a faint roller line.
        const edge = Math.abs(d)
        const shade = edge < 0.009 ? 0.33 : edge < 0.027 ? 0.76 + 8 * edge
          : edge > 0.041 && edge < 0.048 ? 0.86 : 1

        // Staggered emboss, with granular variation on the crown of each pebble.
        const gy = y * 42, row = Math.round(gy)
        const gx = x * 37 + (row & 1) * 0.5
        const dx = gx - Math.round(gx), dy = gy - row
        const relief = Math.max(0, 1 - 4 * (dx * dx + dy * dy))
        const fleck = noise()
        const tint = shade * (0.984 + fleck * 0.032 + relief * 0.016)
        color[k] = paint[0] * tint
        color[k + 1] = paint[1] * tint
        color[k + 2] = paint[2] * tint
        const nx = dx * relief * 0.65 + 0.065 * noise()
        const ny = dy * relief * 0.65 + 0.065 * noise()
        normal[k] = 128 + 127 * nx
        normal[k + 1] = 128 + 127 * ny
        normal[k + 2] = 255 - 64 * (nx * nx + ny * ny)
        rough[k + 1] = (edge < 0.02 ? 197 : paint === pearl ? 135 : 105) + 24 * fleck - 18 * relief
        color[k + 3] = normal[k + 3] = rough[k + 3] = 255
      }
    }
  }
  function map(data) {
    const texture = new THREE.DataTexture(new Uint8Array(data.buffer), size, size * 2)
    texture.generateMipmaps = true
    texture.magFilter = THREE.LinearFilter
    texture.minFilter = THREE.LinearMipmapLinearFilter
    texture.anisotropy = low ? 1 : 4
    texture.needsUpdate = true
    return texture
  }
  const albedo = map(color)
  albedo.colorSpace = THREE.SRGBColorSpace
  return new THREE.MeshStandardMaterial({
    map: albedo, normalMap: map(normal), roughnessMap: map(rough), roughness: 1, metalness: 0
  })
}
