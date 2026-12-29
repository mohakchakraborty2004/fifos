import { createGrassInstances } from '../pitch/grass.mjs'

// B01 owns the world cells, CPU visibility/fades and material lifetime.
// Share one transparent draw, below B01 paint and the contact batch.
export function createBlades(T, turf, low) {
  const grass = createGrassInstances(T, turf, low)
  grass.mesh.renderOrder = -2
  Object.assign(grass.mesh.material, {
    transparent: true, depthWrite: false, side: T.DoubleSide,
    forceSinglePass: true, toneMapped: !low
  })
  if (grass.mesh.geometry.hasAttribute('bladeOffset')) {
    grass.mesh.material.defines = { GROUPED_BLADES: 1 }
  }
  const time = { value: 0 }
  const pressure = { value: new Float32Array(45 * 3) }
  const count = { value: 0 }
  grass.mesh.material.onBeforeCompile = shader => {
    shader.uniforms.grassTime = time
    shader.uniforms.pressure = pressure
    shader.uniforms.pressureCount = count
    shader.vertexShader = `
      #ifdef GROUPED_BLADES
        attribute vec2 bladeOffset;
      #endif
      attribute float bladeFade;
      attribute float farStem;
      uniform float grassTime;
      uniform vec3 pressure[45];
      uniform int pressureCount;
      varying float bladeAlpha;
    ` + shader.vertexShader
      .replace('#include <uv_vertex>', `
        #include <uv_vertex>
        vec3 base = instanceMatrix[3].xyz;
        #ifdef GROUPED_BLADES
          // The offsets are local metres, independent of blade width,
          // lean, compression and screen-size compensation.
          vec2 axis = normalize(instanceMatrix[0].xz);
          vec2 offsetXZ = mat2(axis, vec2(-axis.y, axis.x)) * bladeOffset;
          base.xz += offsetXZ;
        #endif
        #ifdef USE_MAP
          vMapUv = base.xz / vec2(128.0, 96.0) + 0.5;
        #endif
        float compression = 0.0;
        for (int i = 0; i < pressureCount; ++i) {
          vec2 d = pressure[i].xy - base.xz;
          compression = max(compression, pressure[i].z * max(0.0, 1.0 - 26.0 * dot(d,d)));
        }
        float breeze = sin(dot(base.xz, vec2(1.7, 0.8)) + grassTime);
        float distant = smoothstep(3.0, 8.0, distance(base, cameraPosition));
        bladeAlpha = bladeFade * (0.46 + 0.21 * position.y) * (1.0 - 0.35 * distant);
      `)
      .replace('#include <begin_vertex>', `
        #include <begin_vertex>
        // The broadcast samples represent small clumps. Preserve some of
        // the actual variation in width and height at either end of the fade.
        float width = length(instanceMatrix[0].xyz);
        float height = instanceMatrix[1].y;
        transformed.x *= mix(1.0 + 0.65 * distant, 5.0 + 0.04 / width, farStem);
        transformed.y *= mix(1.0, 0.5 + 0.043 / height, farStem) * (1.0 - 0.85 * compression);
        transformed.z = (transformed.z + position.y * 0.09 * breeze) * (1.0 - compression);
        vColor.rgb *= mix(0.56 + 0.98 * position.y, 0.58 + 0.79 * position.y, farStem);
        #ifdef GROUPED_BLADES
          // At pitchside a whole group thins at once. Widen subpixel
          // stems and ease coverage with 1 - (1 - fade)^3 until the
          // broadcast silhouette takes over. Keep the roots fixed.
          transformed.x *= 1.0 + distant * (1.0 - farStem);
          float loss = 1.0 - bladeFade;
          bladeAlpha *= 1.0 + (loss + loss * loss) * (1.0 - farStem);
          vColor.rgb *= 0.9 + 0.2 * fract(dot(base.xz, vec2(17.31, 31.7)));
        #endif
      `)
      .replace('#include <project_vertex>', `
        #ifdef GROUPED_BLADES
          vec4 mvPosition = instanceMatrix * vec4(transformed, 1.0);
          mvPosition.xz += offsetXZ;
          mvPosition = modelViewMatrix * mvPosition;
          gl_Position = projectionMatrix * mvPosition;
        #else
          #include <project_vertex>
        #endif
      `)
    // The alpha of the turf texture encodes the mowing direction.
    shader.fragmentShader = 'varying float bladeAlpha;\n' + shader.fragmentShader
      .replace('#include <opaque_fragment>', 'diffuseColor.a = bladeAlpha;\n#include <opaque_fragment>')
  }

  // Driven by presented time, including on paused or rewound replays.
  function update(camera, tick = 0, contacts) {
    time.value = tick * (1.8 / 60)
    count.value = contacts?.count ?? 0
    if (contacts) pressure.value = contacts.points
    grass.update(camera)
  }
  return { mesh: grass.mesh, update, dispose: grass.dispose }
}
