import { bodyUV } from './surface.mjs'

/**
 * Loft horizontal sections in bind space. Each section is
 * [height, half width, half depth, forward offset?, lateral offset?].
 * Distances are fractions of stature until the final vertex write.
 */
export function surface(THREE, joints, height, distant) {
  const positions = [], colors = [], uv = [], indices = [], weights = [], bones = []
  const seams = []
  const boneIndex = new Map(Object.keys(joints).map((name, i) => [name, i]))
  const palette = new Map()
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

  // The MakeHuman patches share the same index and skin buffers as the kit.
  function patch({ points, triangles }, sign, bind, fit) {
    const start = positions.length / 3
    for (let i = 0; i < points.length; i += 3) {
      const p = fit(points[i] / 1e5, points[i + 1] / 1e5, points[i + 2] / 1e5)
      vertex(sign * p.x, p.y, p.z, p.color, bind, p.u, p.v, p.tile ?? 'skin', p.shade)
    }
    for (let i = 0; i < triangles.length; i += 3) {
      const a = triangles[i], b = triangles[i + 1], c = triangles[i + 2]
      indices.push(start + a, start + (sign > 0 ? b : c), start + (sign > 0 ? c : b))
    }
  }

  function loft(center, rows, color, bind, { sides = 10, shape, shirt = false, tile = 'fabric' } = {}) {
    const start = positions.length / 3
    if (distant) sides = shirt ? 12 : sides > 10 ? 8 : 6
    if (shirt) shirtStart = indices.length
    const stride = sides + 1
    for (const [j, [y, rx, rz, z = 0, x = 0]] of rows.entries()) {
      const row = start + j * stride
      for (let i = 0; i < stride; i++) {
        const angle = (i % sides / sides - .25) * 2 * Math.PI
        const dx = Math.sin(angle), dz = Math.cos(angle)
        const point = { x: center + x + rx * dx, y, z: z + rz * dz, color }
        shape?.(point, dx, dz, j)
        const v = (y - rows[0][0]) / (rows.at(-1)[0] - rows[0][0])
        vertex(point.x, point.y, point.z, point.color, bind, i / sides, v, shirt ? null : tile, point.shade)
        if (j && i < sides) {
          const a = row + i, b = row + i + 1
          indices.push(a - stride, b - stride, a, a, b - stride, b)
        }
      }
      seams.push([row, row + sides])
    }
    // Duplicate the perimeter for flat end caps, keeping side normals smooth.
    for (const top of [false, true]) {
      const row = start + (top ? rows.length - 1 : 0) * stride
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
    for (const [a, b] of seams) {
      const n = new THREE.Vector3().fromBufferAttribute(normal, a)
      n.add(new THREE.Vector3().fromBufferAttribute(normal, b)).normalize()
      normal.setXYZ(a, n.x, n.y, n.z)
      normal.setXYZ(b, n.x, n.y, n.z)
    }
    geometry.addGroup(0, shirtStart, 0)
    geometry.addGroup(shirtStart, indices.length - shirtStart, 1)
    return geometry
  }
  return { loft, oval, patch, finish, distant }
}
