import { garment } from './cloth.mjs'
import { bodyUV } from './surface.mjs'

/**
 * Loft horizontal sections in bind space. Each section is
 * [height, half width, half depth, forward offset?, lateral offset?].
 * Distances are fractions of stature until the final vertex write.
 */
export function surface(THREE, joints, height, distant) {
  const positions = [], colors = [], uv = [], indices = [], weights = [], bones = []
  const seams = [], panels = []
  const flex = new Map()
  const boneIndex = new Map(Object.keys(joints).map((name, i) => [name, i]))
  const palette = new Map()
  const borders = new Map()
  let shirtStart

  function vertex(x, y, z, tint, bind, u, v, tile, shade = 1) {
    if (!palette.has(tint)) palette.set(tint, new THREE.Color(tint))
    const color = palette.get(tint)
    colors.push(color.r * shade, color.g * shade, color.b * shade)
    positions.push(x * height, y * height, z * height)
    if (tile) bodyUV(uv, tile, u, v)
    else uv.push(u, v)
    const influence = typeof bind === 'function' ? bind(y, x, z) : bind
    const [a, b = a, t = 0] = typeof influence === 'string' ? [influence] : influence
    bones.push(boneIndex.get(a), boneIndex.get(b), 0, 0)
    weights.push(1 - t, t, 0, 0)
  }

  function tintVertex(p) {
    if (p.blend) {
      if (!palette.has(p.tint)) palette.set(p.tint, new THREE.Color(p.tint))
      const tint = palette.get(p.tint)
      const k = colors.length - 3
      colors[k] += p.blend * (tint.r - colors[k])
      colors[k + 1] += p.blend * (tint.g - colors[k + 1])
      colors[k + 2] += p.blend * (tint.b - colors[k + 2])
    }
  }

  // Sparse bind-space offsets grouped by driving joint. Only the depth
  // component changes, so cuffs and contact rows can remain fixed.
  function correction(p) {
    if (!p.flex) return
    const [joint, offset] = p.flex
    if (!flex.has(joint)) flex.set(joint, [])
    flex.get(joint).push(positions.length - 1, p.z * height, offset * height)
  }

  // The MakeHuman patches share the same index and skin buffers as the kit.
  function patch({ points, triangles }, sign, bind, fit) {
    const start = positions.length / 3
    for (let i = 0; i < points.length; i += 3) {
      const p = fit(points[i] / 1e5, points[i + 1] / 1e5, points[i + 2] / 1e5)
      vertex(sign * p.x, p.y, p.z, p.color, bind, p.u, p.v, p.tile ?? 'skin', p.shade)
      tintVertex(p)
      correction(p)
    }
    for (let i = 0; i < triangles.length; i += 3) {
      const a = triangles[i], b = triangles[i + 1], c = triangles[i + 2]
      indices.push(start + a, start + (sign > 0 ? b : c), start + (sign > 0 ? c : b))
    }
  }

  // Adjacent garment panels can have independent UVs and materials. Average
  // normals at matching borders, keeping the duplicate UV seam vertices.
  function panel(columns, rows, sample, { reverse = false, shirt = false, rise = false } = {}) {
    const start = positions.length / 3, first = indices.length, moving = []
    if (shirt) shirtStart ??= indices.length
    for (let j = 0; j <= rows; j++) {
      for (let i = 0; i <= columns; i++) {
        const p = sample(i, j)
        const n = positions.length / 3
        vertex(p.x, p.y, p.z, p.color, p.bind, p.u ?? i / columns, p.v ?? j / rows,
          shirt ? null : (p.tile ?? 'fabric'), p.shade)
        correction(p)
        if (p.cloth) moving.push([n, ...p.cloth])
        if (!i || !j || i === columns || j === rows) {
          const key = [p.x, p.y, p.z].map(x => Math.round(x * 1e6)).join(',')
          if (!borders.has(key)) borders.set(key, [])
          borders.get(key).push(n)
        }
        if (!i || !j) continue
        const a = n - columns - 2, b = a + 1, c = n - 1
        if (reverse) indices.push(a, c, b, c, n, b)
        else indices.push(a, b, c, c, b, n)
      }
    }
    // Include the fixed shorts rise for the welded seam normals.
    if (moving.length || rise) panels.push({ start, end: positions.length / 3, first, last: indices.length, moving })
  }

  function loft(center, rows, color, bind, { sides = 10, shape, fixedSides = false, skipFar, tile = 'fabric', capped = true, bottom = true } = {}) {
    const start = positions.length / 3
    if (distant && !fixedSides) sides = sides > 10 ? 8 : 6
    const stride = sides + 1
    for (const [j, [y, rx, rz, z = 0, x = 0]] of rows.entries()) {
      if (distant && skipFar?.includes(j)) continue
      const row = positions.length / 3
      for (let i = 0; i < stride; i++) {
        const angle = (i % sides / sides - .25) * 2 * Math.PI
        const dx = Math.sin(angle), dz = Math.cos(angle)
        const point = { x: center + x + rx * dx, y, z: z + rz * dz, color }
        shape?.(point, dx, dz, j)
        const v = (y - rows[0][0]) / (rows.at(-1)[0] - rows[0][0])
        vertex(point.x, point.y, point.z, point.color, bind, i / sides, v, tile, point.shade)
        tintVertex(point)
        if (j && i < sides) {
          const a = row + i, b = row + i + 1
          indices.push(a - stride, b - stride, a, a, b - stride, b)
        }
      }
      seams.push([row, row + sides])
    }
    if (!capped) return
    // Duplicate the perimeter for flat end caps, keeping side normals smooth.
    const lastRow = positions.length / 3 - stride
    for (const top of [false, true]) {
      if (!top && !bottom) continue
      const row = top ? lastRow : start
      const base = positions.length / 3
      for (let i = row; i < row + sides; i++) {
        for (const [array, size] of [[positions, 3], [colors, 3], [uv, 2], [bones, 4], [weights, 4]]) {
          for (let k = 0; k < size; k++) array.push(array[i * size + k])
        }
      }
      for (let i = 1; i < sides - 1; i++) {
        if (top) indices.push(base, base + i, base + i + 1)
        else indices.push(base, base + i + 1, base + i)
      }
    }
  }

  /** Small rounded features, e.g. ears and brows. */
  function oval(bind, color, x, y, z, w, h, d, sides = 8, tile = 'skin') {
    loft(x, [
      [y - h, w * .35, d * .35, z], [y, w, d, z], [y + h, w * .35, d * .35, z]
    ], color, bind, { sides, tile })
  }

  function finish() {
    const geometry = new THREE.BufferGeometry()
    geometry.setIndex(indices)
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(bones, 4))
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4))
    geometry.computeVertexNormals()
    const { normal } = geometry.attributes
    const n = new THREE.Vector3(), temp = new THREE.Vector3()
    for (const edge of [...seams, ...borders.values()]) {
      if (edge.length < 2) continue
      n.set(0, 0, 0)
      for (const i of edge) n.add(temp.fromBufferAttribute(normal, i))
      n.normalize()
      for (const i of edge) normal.setXYZ(i, n.x, n.y, n.z)
    }
    geometry.addGroup(0, shirtStart, 0)
    geometry.addGroup(shirtStart, indices.length - shirtStart, 1)
    geometry.correctPose = poseDriver(THREE, geometry.attributes.position, joints, flex)
    geometry.applyKit = garment(THREE, geometry, panels, borders, height)
    return geometry
  }
  return { loft, oval, patch, panel, finish, distant }
}

// Linear blend skinning loses radius on the outside of a bent hinge.
// sin²(half angle) restores volume smoothly and has zero slope at rest.
// Always start at bind depth so seeks and repeated poses are exact.
function poseDriver(THREE, position, joints, flex) {
  const drivers = Array.from(flex, ([joint, rows]) => ({
    joint: joints[joint], rows: new Float32Array(rows), last: 0
  }))
  position.setUsage(THREE.DynamicDrawUsage)
  return (force = false) => {
    let changed = false
    for (const driver of drivers) {
      const { joint, rows } = driver
      const amount = Math.min(.82, joint.quaternion.x ** 2)
      if (!force && driver.last === amount) continue
      driver.last = amount
      changed = true
      for (let i = 0; i < rows.length; i += 3) {
        position.array[rows[i]] = rows[i + 1] + rows[i + 2] * amount
      }
    }
    if (changed) position.needsUpdate = true
  }
}
