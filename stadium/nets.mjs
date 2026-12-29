import {createCloth, panels} from './cloth.mjs'

/** One indexed surface per goal. UVs count knots, independent of tessellation. */
export function hangNet(T, parent, sign, compact = false) {
  const knots = [], borders = [], triangles = []
  const stride = compact ? 2 : 1
  for (const [width, height] of panels) {
    const cols = width / stride, rows = height / stride
    const start = knots.length / 2
    for (let j = 0; j <= rows; j++) {
      for (let i = 0; i <= cols; i++) {
        knots.push(stride*i, stride*j)
        borders.push(stride*Math.min(i, cols - i), stride*Math.min(j, rows - j))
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
  const deform = createCloth(sign, position, compact)
  geometry.computeBoundingSphere()
  geometry.boundingSphere.radius += 1.1
  // Filter subpixel cord coverage instead of drawing opaque one-pixel lines
  // that would mask the ball through the side of the goal.
  const mesh = new T.Mesh(geometry, new T.ShaderMaterial({
    defines: compact ? {} : {BRAID: 1},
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
        vec2 pixel = max(fwidth(knot), vec2(.0001));
        vec2 offset = fract(knot + .5) - .5;
        vec2 dist = abs(offset);
        // Integrate ~5 mm twine over a pixel. Fade to mean coverage when
        // many cells fall in one pixel, including foreshortened side panels.
        vec2 width = vec2(.041);
        vec2 window = .5 * (pixel + width);
        vec2 cord = clamp((window - dist) / pixel, vec2(0.), min(vec2(1.), width / pixel));
        cord = mix(cord, width, smoothstep(.47, 1., pixel));
        vec2 hem = clamp((.068 + .5 * pixel - edge) / pixel, 0., 1.);
        float rim = max(hem.x,hem.y);
        float coverage = max(rim, cord.x + cord.y - cord.x * cord.y);
        float light = .81;
        #ifdef BRAID
          // The top of each rounded strand catches the floodlights. Resolve
          // individual hitches and the twist only when close enough.
          float detail = 1. - smoothstep(.02,.085,max(pixel.x,pixel.y));
          vec2 crossSection = clamp(offset / .0205, -1., 1.);
          vec2 cylinder = sqrt(max(vec2(0.), 1. - crossSection*crossSection));
          vec2 shade = .42 + .48*cylinder + .19*crossSection*sign(dFdy(knot));
          float yarn = cord.x > cord.y ? shade.x : shade.y;
          float hitch = 1. - smoothstep(.024, .044 + .4*max(pixel.x,pixel.y), length(offset));
          float twist = cos(75.3982*(knot.x + knot.y));
          yarn = mix(yarn + .055*twist, .57 + .27*twist, hitch);
          light = mix(light, yarn, detail*(1. - rim));
          coverage = max(coverage, detail*hitch);
        #endif
        gl_FragColor = vec4(vec3(.94,.975,1.)*light, .94 * coverage);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  }))
  mesh.name = sign > 0 ? 'East net' : 'West net'
  parent.add(mesh)
  return deform
}
