import {createCloth, panels} from './cloth.mjs'

/** One indexed surface per goal. UVs count knots, independent of tessellation. */
export function hangNet(T, parent, sign) {
  const knots = [], borders = [], triangles = []
  for (const [cols, rows] of panels) {
    const start = knots.length / 2
    for (let j = 0; j <= rows; j++) {
      for (let i = 0; i <= cols; i++) {
        knots.push(i, j)
        borders.push(Math.min(i, cols - i), Math.min(j, rows - j))
        if (i && j) {
          const a = start + j * (cols + 1) + i
          const b = a - cols - 1
          triangles.push(b - 1, b, a, b - 1, a, a - 1)
        }
      }
    }
  }
  const geometry = new T.BufferGeometry()
  const position = new T.Float32BufferAttribute(knots.length / 2 * 3, 3).setUsage(T.DynamicDrawUsage)
  geometry.setAttribute('position', position)
  geometry.setAttribute('uv', new T.Float32BufferAttribute(knots, 2))
  geometry.setAttribute('border', new T.Float32BufferAttribute(borders, 2))
  geometry.setIndex(triangles)
  const deform = createCloth(sign, position)
  geometry.computeBoundingSphere()
  geometry.boundingSphere.radius += 1.1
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
  return deform
}
