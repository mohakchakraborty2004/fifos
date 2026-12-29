import { grain } from './noise.mjs'

// Half-metre patches are clipped conservatively to the camera frustum.
// Every stem is keyed to a fixed world cell, including across replay cuts.
export function createBlades(T, turf, low) {
  const radius = low ? 3 : 4
  const cells = low ? 8 : 14
  const width = 4 * radius + 1
  // Pitchside replays frame feet 4–8 m ahead. Keep one stem per 2x2
  // block in a second footprint centred 6 m along the view, using the
  // same draw and the same world cells where the footprints overlap.
  const ahead = 6, reach = 4
  const outerWidth = 4 * reach + 1
  const capacity = (cells * width) ** 2 + (cells * outerWidth / 2) ** 2
  const focus = new T.Vector3(), focusWeight = { value: 0 }
  const geometry = new T.BufferGeometry()
  const sparse = new T.InstancedBufferAttribute(new Uint8Array(capacity), 1)
  geometry.setAttribute('farStem', sparse.setUsage(T.DynamicDrawUsage))
  const vertices = low
    ? [-0.5, 0, 0, 0.5, 0, 0, 0, 1, 0]
    : [-0.5, 0, 0, 0.5, 0, 0, -0.29, 0.62, 0, 0.29, 0.62, 0, 0, 1, 0.18]
  geometry.setAttribute('position', new T.Float32BufferAttribute(vertices, 3))
  geometry.setIndex(low ? [0, 1, 2] : [0, 1, 2, 2, 1, 3, 2, 3, 4])
  // Light the comb as a canopy, with a darker base and translucent tips.
  const material = new T.MeshBasicMaterial({
    map: turf.map, transparent: true, depthWrite: false, side: T.DoubleSide,
    forceSinglePass: true, toneMapped: !low
  })
  material.color.copy(turf.color)
  material.onBeforeCompile = shader => {
    shader.uniforms.bladeFocus = { value: focus }
    shader.uniforms.focusWeight = focusWeight
    shader.vertexShader = `
      attribute float farStem;
      uniform vec3 bladeFocus;
      uniform float focusWeight;
      varying float bladeAlpha;
    ` + shader.vertexShader
      .replace('#include <uv_vertex>', `
        #include <uv_vertex>
        vec3 base = instanceMatrix[3].xyz;
        vMapUv = base.xz / vec2(128.0, 96.0) + 0.5;
        float range = distance(base, cameraPosition);
        float fade = 1.0 - smoothstep(${(radius - 1.4).toFixed(1)}, ${radius.toFixed(1)}, range);
        float farFade = farStem * focusWeight *
          (1.0 - smoothstep(2.35, ${reach.toFixed(1)}, distance(base.xz, bladeFocus.xz)));
        fade = max(fade, farFade);
        // Trade contrast for coverage as the stems become subpixel.
        float distant = smoothstep(3.0, 8.0, range);
        bladeAlpha = fade * (0.46 + 0.21 * position.y) * (1.0 - 0.35 * distant);
      `)
      .replace('#include <begin_vertex>', `
        #include <begin_vertex>
        transformed.x *= 1.0 + 0.65 * distant;
        transformed.y *= fade;
        transformed.z *= fade;
        vColor.rgb *= 0.56 + 0.98 * position.y;
      `)
    shader.fragmentShader = 'varying float bladeAlpha;\n' + shader.fragmentShader
      .replace('#include <opaque_fragment>', 'diffuseColor.a = bladeAlpha;\n#include <opaque_fragment>')
  }
  const mesh = new T.InstancedMesh(geometry, material, capacity)
  mesh.name = 'Turf blades'
  mesh.frustumCulled = false
  mesh.visible = false
  mesh.renderOrder = -2 // opaque turf, blades, filtered paint, then contacts
  mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
  const matrix = new T.Matrix4(), tint = new T.Color(), eye = new T.Vector3()
  const frustum = new T.Frustum(), bounds = new T.Box3()
  const tiles = new Int16Array(3 * (width ** 2 + outerWidth ** 2))
  let count = 0

  function update(camera) {
    mesh.visible = false
    if (!camera) return
    camera.getWorldPosition(eye)
    if (eye.y >= radius || Math.abs(eye.x) > 53 + ahead + reach || Math.abs(eye.z) > 35 + ahead + reach) return
    material.color.copy(turf.color)
    frustum.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    const tx = Math.floor(2 * eye.x), tz = Math.floor(2 * eye.z)
    // Crossfade the extra coverage at pitchside heights. A near-ground
    // macro shot keeps its original footprint.
    const blend = T.MathUtils.smoothstep(eye.y, 0.75, 1.35) *
      (1 - T.MathUtils.smoothstep(eye.y, 2.4, 3))
    focusWeight.value = blend
    camera.getWorldDirection(focus)
    focus.y = 0
    focus.setLength(blend > 0 ? ahead : 0).add(eye)
    focus.y = 0
    const fx = Math.floor(2 * focus.x), fz = Math.floor(2 * focus.z)
    const span = blend > 0 ? 2 * reach : 0
    const minX = Math.min(tx - 2 * radius, fx - span), maxX = Math.max(tx + 2 * radius, fx + span)
    const minZ = Math.min(tz - 2 * radius, fz - span), maxZ = Math.max(tz + 2 * radius, fz + span)
    let changed = false, size = 0
    for (let z = minZ; z <= maxZ; z++) {
      if (z < -68 || z >= 68) continue
      for (let x = minX; x <= maxX; x++) {
        if (x < -105 || x >= 105) continue
        // Allow for lean, tip height and slight root burial.
        bounds.min.set(x / 2 - 0.03, -0.01, z / 2 - 0.03)
        bounds.max.set(x / 2 + 0.53, 0.05, z / 2 + 0.53)
        if (!frustum.intersectsBox(bounds)) continue
        const distant = bounds.distanceToPoint(eye) > radius ? 1 : 0
        if (distant && (!blend || bounds.distanceToPoint(focus) > reach)) continue
        if (tiles[size] !== x || tiles[size + 1] !== z || tiles[size + 2] !== distant) changed = true
        tiles[size++] = x
        tiles[size++] = z
        tiles[size++] = distant
      }
    }
    if (changed || count !== size) {
      count = size
      let n = 0
      for (let k = 0; k < count; k += 3) {
        const x0 = tiles[k] * cells, z0 = tiles[k + 1] * cells
        for (let j = z0; j < z0 + cells; j++) {
          for (let i = x0; i < x0 + cells; i++) {
            const selected = Math.floor(2 * (1 + grain(i >> 1, j >> 1))) === ((i & 1) + 2 * (j & 1))
            if (tiles[k + 2] && !selected) continue
            sparse.setX(n, selected ? 1 : 0)
            const x = (i + 0.5 + 0.47 * grain(i, j)) / (2 * cells)
            const z = (j + 0.5 + 0.47 * grain(j + 123, i)) / (2 * cells)
            const lane = Math.floor(x / 5.25) & 1 ? 1 : -1
            const variation = grain(i + 37, j)
            const yaw = Math.PI * grain(i, j + 92)
            const w = 0.005 + 0.002 * variation
            const h = 0.031 + 0.011 * grain(i + 92, j)
            const lean = 0.009 * lane + 0.006 * variation
            matrix.set(w * Math.cos(yaw), 0.011 * variation, 0, x,
              0, h, 0, -0.007,
              w * Math.sin(yaw), lean, h * lane, z,
              0, 0, 0, 1)
            mesh.setMatrixAt(n, matrix)
            mesh.setColorAt(n++, tint.setScalar(1.02 + 0.28 * grain(i - 15, j)))
          }
        }
      }
      mesh.count = n
      if (n) {
        upload(sparse, n)
        upload(mesh.instanceMatrix, n)
        upload(mesh.instanceColor, n)
      }
    }
    mesh.visible = count > 0
  }
  function upload(attribute, n) {
    attribute.clearUpdateRanges()
    attribute.addUpdateRange(0, n * attribute.itemSize)
    attribute.needsUpdate = true
  }
  function dispose() {
    mesh.dispose()
    geometry.dispose()
    material.dispose()
  }
  return { mesh, update, dispose }
}
