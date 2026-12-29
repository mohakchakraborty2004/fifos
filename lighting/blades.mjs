import { grain } from './noise.mjs'

// Half-metre patches are clipped conservatively to the camera frustum.
// Every stem is keyed to a fixed world cell, including across replay cuts.
export function createBlades(T, turf, low) {
  const radius = low ? 3 : 4
  const cells = low ? 8 : 14
  const width = 4 * radius + 1
  const geometry = new T.BufferGeometry()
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
    shader.vertexShader = 'varying float bladeAlpha;\n' + shader.vertexShader
      .replace('#include <uv_vertex>', `
        #include <uv_vertex>
        vec3 base = instanceMatrix[3].xyz;
        vMapUv = base.xz / vec2(128.0, 96.0) + 0.5;
        float range = distance(base, cameraPosition);
        float fade = 1.0 - smoothstep(${(radius - 1.4).toFixed(1)}, ${radius.toFixed(1)}, range);
        bladeAlpha = fade * (0.46 + 0.21 * position.y);
      `)
      .replace('#include <begin_vertex>', `
        #include <begin_vertex>
        transformed.y *= fade;
        transformed.z *= fade;
        vColor.rgb *= 0.56 + 0.98 * position.y;
      `)
    shader.fragmentShader = 'varying float bladeAlpha;\n' + shader.fragmentShader
      .replace('#include <opaque_fragment>', 'diffuseColor.a = bladeAlpha;\n#include <opaque_fragment>')
  }
  const mesh = new T.InstancedMesh(geometry, material, (cells * width) ** 2)
  mesh.name = 'Turf blades'
  mesh.frustumCulled = false
  mesh.visible = false
  mesh.renderOrder = -2 // opaque turf, blades, filtered paint, then contacts
  mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
  const matrix = new T.Matrix4(), tint = new T.Color(), eye = new T.Vector3()
  const frustum = new T.Frustum(), bounds = new T.Box3()
  const tiles = new Int16Array(2 * width * width)
  let count = 0

  function update(camera) {
    mesh.visible = false
    if (!camera) return
    camera.getWorldPosition(eye)
    if (eye.y >= radius || Math.abs(eye.x) > 53 + radius || Math.abs(eye.z) > 35 + radius) return
    material.color.copy(turf.color)
    frustum.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    const tx = Math.floor(2 * eye.x), tz = Math.floor(2 * eye.z)
    let changed = false, size = 0
    for (let z = tz - 2 * radius; z <= tz + 2 * radius; z++) {
      if (z < -68 || z >= 68) continue
      for (let x = tx - 2 * radius; x <= tx + 2 * radius; x++) {
        if (x < -105 || x >= 105) continue
        // Allow for lean, tip height and slight root burial.
        bounds.min.set(x / 2 - 0.03, -0.01, z / 2 - 0.03)
        bounds.max.set(x / 2 + 0.53, 0.05, z / 2 + 0.53)
        if (!frustum.intersectsBox(bounds) || bounds.distanceToPoint(eye) > radius) continue
        if (tiles[size] !== x || tiles[size + 1] !== z) changed = true
        tiles[size++] = x
        tiles[size++] = z
      }
    }
    if (changed || count !== size) {
      count = size
      let n = 0
      for (let k = 0; k < count; k += 2) {
        const x0 = tiles[k] * cells, z0 = tiles[k + 1] * cells
        for (let j = z0; j < z0 + cells; j++) {
          for (let i = x0; i < x0 + cells; i++) {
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
        mesh.instanceMatrix.clearUpdateRanges()
        mesh.instanceColor.clearUpdateRanges()
        mesh.instanceMatrix.addUpdateRange(0, n * 16)
        mesh.instanceColor.addUpdateRange(0, n * 3)
        mesh.instanceMatrix.needsUpdate = mesh.instanceColor.needsUpdate = true
      }
    }
    mesh.visible = count > 0
  }
  function dispose() {
    mesh.dispose()
    geometry.dispose()
    material.dispose()
  }
  return { mesh, update, dispose }
}
