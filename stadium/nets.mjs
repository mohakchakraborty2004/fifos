import {netDisplacement} from '../ball/index.mjs'
import {pitch} from '../pitch/index.mjs'

// The mouth is open. Only the four sheets behind B01's frame belong here.
const line = pitch.postX
const {halfWidth: half, height: bar, depth, backX} = pitch.net

/** One indexed surface per goal. UVs count knots, independent of tessellation. */
export function hangNet(T, parent, sign) {
  const vertices = [], knots = [], borders = [], triangles = [], freedom = []
  function panel(cols, rows, point) {
    const start = vertices.length / 3
    for (let j = 0; j <= rows; j++) {
      for (let i = 0; i <= cols; i++) {
        const [d, y, z] = point(i / cols, j / rows)
        const side = half - Math.abs(z)
        vertices.push(sign * (line + d), y, z)
        knots.push(i, j)
        borders.push(Math.min(i, cols - i), Math.min(j, rows - j))
        // Laced to the posts, crossbar, ground pegs and two rear top corners.
        freedom.push(Math.min(1, 3 * Math.min(d, y, Math.hypot(side, bar - y, depth - d))))
        if (i && j) {
          const a = start + j * (cols + 1) + i
          const b = a - cols - 1
          triangles.push(b - 1, b, a, b - 1, a, a - 1)
        }
      }
    }
  }
  panel(60, 20, (u, v) => [depth, bar * v, half * (2 * u - 1)])
  panel(60, 16, (u, v) => [depth * v, bar, half * (2 * u - 1)])
  for (const side of [-half, half]) panel(16, 20, (u, v) => [depth * u, bar * v, side])

  const geometry = new T.BufferGeometry()
  const position = new T.Float32BufferAttribute(vertices, 3).setUsage(T.DynamicDrawUsage)
  geometry.setAttribute('position', position)
  geometry.setAttribute('uv', new T.Float32BufferAttribute(knots, 2))
  geometry.setAttribute('border', new T.Float32BufferAttribute(borders, 2))
  geometry.setIndex(triangles)
  geometry.computeBoundingSphere()
  geometry.boundingSphere.radius += 1
  // Filter subpixel cord coverage instead of drawing opaque one-pixel lines
  // that would mask the ball through the side of the goal.
  const mesh = new T.Mesh(geometry, new T.ShaderMaterial({
    side: T.DoubleSide, transparent: true, depthWrite: false, forceSinglePass: true,
    vertexShader: `
      attribute vec2 border;
      varying vec2 knot;
      varying vec2 edge;
      void main() {
        knot = uv;
        edge = border;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
      }`,
    fragmentShader: `
      varying vec2 knot;
      varying vec2 edge;
      void main() {
        vec2 pixel = max(fwidth(knot), vec2(.001));
        vec2 dist = abs(fract(knot + .5) - .5);
        vec2 cord = 1. - smoothstep(vec2(0.), max(pixel, vec2(.054)), dist);
        cord *= min(vec2(1.), .068 / pixel);
        cord = mix(cord, vec2(.068), smoothstep(.5, 1., pixel));
        vec2 binding = 1. - smoothstep(vec2(.05), .11 + .6 * fwidth(edge), edge);
        float rim = max(binding.x, binding.y);
        float alpha = max(.78 * rim, cord.x + cord.y - cord.x * cord.y);
        gl_FragColor = vec4(.85,.91,.94, min(.84, alpha));
        #include <colorspace_fragment>
      }`
  }))
  mesh.name = sign > 0 ? 'East net' : 'West net'
  parent.add(mesh)
  const rest = position.array.slice()
  let moving = false

  /** B02 pulse in metres. Evaluate from rest even on replay seeks. */
  return function deform(hits, tick) {
    if (!moving && !hits.length) return
    position.array.set(rest)
    moving = hits.length > 0
    for (const hit of hits) {
      const age = (tick - hit.tick + 1 - (hit.t ?? 0)) / 60
      const {x, y = 1, z} = hit.pos
      const top = y > bar - .22 && Math.abs(x) < backX - .2
      const side = Math.abs(z) > half - .24 && Math.abs(x) < backX - .2
      // B02 reports an inward normal for a strike from inside the goal
      // and the opposite for an outside hit. Position-only v1 fixtures
      // default to a strike from inside on the nearest sheet.
      const normal = hit.normal ?? (top ? {x: 0, y: -1, z: 0} :
        side ? {x: 0, y: 0, z: -Math.sign(z)} : {x: -sign, y: 0, z: 0})
      const impact = {pos: {x, y, z}, normal, speed: hit.speed ?? 26}
      const point = new T.Vector3()
      for (let i = 0; i < rest.length; i += 3) {
        const w = freedom[i / 3]
        if (!w) continue
        point.fromArray(rest, i)
        const offset = netDisplacement(impact, point, age)
        position.array[i] += w * offset.x
        position.array[i + 1] += w * offset.y
        position.array[i + 2] += w * offset.z
      }
    }
    // Multiple contacts in one ripple must stay inside the culling margin.
    if (hits.length > 1) {
      const offset = new T.Vector3()
      const origin = new T.Vector3()
      for (let i = 0; i < rest.length; i += 3) {
        origin.fromArray(rest, i)
        offset.fromArray(position.array, i).sub(origin).clampLength(0, .94)
        offset.add(origin).toArray(position.array, i)
      }
    }
    position.needsUpdate = true
  }
}
