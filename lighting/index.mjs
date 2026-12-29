import { createTurf } from './turf.mjs'

const BALL_RADIUS = 0.11

// A small extra occlusion term for the last few centimetres, where a
// full-field shadow map has only a handful of samples across the ball.
function contactShadow(THREE) {
  const size = 64
  const pixels = new Uint8Array(size * size * 4)
  for (let j = 0, k = 0; j < size; j++) {
    for (let i = 0; i < size; i++, k += 4) {
      const r2 = ((i - 31.5) ** 2 + (j - 31.5) ** 2) / 1024
      pixels[k + 3] = 255 * Math.max(0, 1 - r2) ** 3
    }
  }
  const map = new THREE.DataTexture(pixels, size, size)
  map.magFilter = THREE.LinearFilter
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.generateMipmaps = true
  map.needsUpdate = true
  const material = new THREE.MeshBasicMaterial({
    map, transparent: true, depthWrite: false, toneMapped: false,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1
  })
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material)
  mesh.rotation.x = -Math.PI / 2
  mesh.visible = false
  mesh.name = 'Ball contact shadow'
  return mesh
}

// Low: project soft footprints along the key instead of skinning everyone
// a second time and filtering a depth map across the whole screen. The
// geometry and radial mask are borrowed from the ball contact mesh.
function groundShadows(THREE, contact, key) {
  const material = contact.material.clone()
  material.opacity = 0.23
  const mesh = new THREE.InstancedMesh(contact.geometry, material, 22 + 1)
  mesh.name = 'Ground shadows'
  mesh.count = 0
  mesh.frustumCulled = false
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  const dx = -key.position.x / key.position.y
  const dz = -key.position.z / key.position.y
  const stamp = new THREE.Object3D()
  stamp.rotation.set(-Math.PI / 2, Math.atan2(-dz, dx), 0, 'YXZ')

  function project(pos, height) {
    stamp.position.set(pos.x + dx * height, 0.009, pos.z + dz * height)
    stamp.updateMatrix()
    mesh.setMatrixAt(mesh.count++, stamp.matrix)
  }

  function update({ players, ball }) {
    mesh.count = 0
    // A lofted ball still needs a landing cue as contact fades.
    const height = ball.pos.y
    if (height > BALL_RADIUS) {
      const size = Math.min(0.8, (height - BALL_RADIUS) * 2)
      stamp.scale.set(size, size, 1)
      project(ball.pos, height)
    }
    stamp.scale.set(2.4, 1.2, 1)
    if (players) {
      for (const player of players) {
        if (mesh.count === mesh.instanceMatrix.count) break
        if (!player.red) project(player.pos, 0.82)
      }
    }
    mesh.instanceMatrix.needsUpdate = true
  }
  return { mesh, update }
}

/**
 * Install one fixed floodlight rig on the B01 grass mesh. Call dispose before
 * disposing the pitch. The caller retains ownership of its original material.
 * @param {typeof import('three')} THREE
 * @param {import('three').Scene} scene
 * @param {{renderer: import('three').WebGLRenderer, grass: import('three').Mesh,
 *   quality?: string}} options
 */
export function createLighting(THREE, scene, { renderer, grass, quality }) {
  const low = quality === 'low'
  const { shadowMap, capabilities } = renderer
  const original = {
    material: grass.material, receiveShadow: grass.receiveShadow,
    toneMapping: renderer.toneMapping, exposure: renderer.toneMappingExposure,
    shadows: shadowMap.enabled, type: shadowMap.type
  }
  const anisotropy = low ? 1 : Math.min(8, capabilities.getMaxAnisotropy() || 1)
  const turf = createTurf(THREE, low, anisotropy)
  const contact = contactShadow(THREE)
  const sky = new THREE.HemisphereLight(0xe4efff, 0xc3bca4, 1.62)
  const fill = new THREE.DirectionalLight(0xe6efff, 0.62)
  fill.position.set(45, 54, -52)
  const key = new THREE.DirectionalLight(0xfff6e8, 1.85)
  key.position.set(-32, 88, 45)
  key.castShadow = !low
  const ground = low ? groundShadows(THREE, contact, key) : null

  const shadow = key.shadow
  if (ground) {
    scene.add(ground.mesh)
  } else {
    // Keep the entire field in one light-space grid. Never move or resize it
    // with the camera, including on cuts between opposite penalty boxes.
    const resolution = Math.min(capabilities.maxTextureSize, 2048)
    shadow.mapSize.set(resolution, resolution)
    Object.assign(shadow.camera, {
      left: -72, right: 72, top: 72, bottom: -72, near: 1, far: 180
    })
    shadow.camera.updateProjectionMatrix()
    shadow.normalBias = 0.018
    shadow.bias = -0.00006
    shadow.intensity = 0.72
    shadowMap.type = THREE.PCFSoftShadowMap
  }

  renderer.toneMapping = THREE.NeutralToneMapping
  renderer.toneMappingExposure = 1.07
  shadowMap.enabled = !low
  grass.material = turf
  grass.receiveShadow = !low
  scene.add(sky, key, fill, contact)

  /**
   * Use the presented position directly, including on replay seeks.
   * @param {{ball:{pos:{x:number,y:number,z:number}},
   *   players?: Array<{pos:{x:number,z:number},red?:boolean}>}} s
   * @param {number} dt
   * @param {import('three').Camera} camera
   */
  function update(s, dt, camera) {
    ground?.update(s)
    const { x, y, z } = s.ball.pos
    const lift = Math.max(0, y - BALL_RADIUS)
    contact.visible = lift < 1.5
    if (!contact.visible) return
    const spread = 1 + lift * 1.5
    contact.position.set(x, 0.012, z)
    contact.scale.set(0.58 * spread, 0.72 * spread, 1)
    contact.material.opacity = 0.63 * (1 - lift / 1.5) ** 2 / spread
  }

  let disposed = false
  function dispose() {
    if (disposed) return
    disposed = true
    scene.remove(sky, key, fill, contact)
    grass.material = original.material
    grass.receiveShadow = original.receiveShadow
    shadowMap.enabled = original.shadows
    shadowMap.type = original.type
    renderer.toneMapping = original.toneMapping
    renderer.toneMappingExposure = original.exposure
    if (ground) {
      scene.remove(ground.mesh)
      ground.mesh.dispose()
      ground.mesh.material.dispose()
    }
    shadow.dispose()
    turf.map.dispose()
    turf.normalMap?.dispose()
    turf.dispose()
    contact.geometry.dispose()
    contact.material.map.dispose()
    contact.material.dispose()
  }

  return { update, dispose }
}
