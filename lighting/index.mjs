import { createBlades } from './blades.mjs'
import { createContacts } from './contacts.mjs'
import { bakeBounce } from './bounce.mjs'
import { bankField, createEnvironment, pitchIrradiance } from './environment.mjs'
import { createTurf } from './turf.mjs'

/**
 * Install one fixed floodlight rig on the B01 grass mesh. Call dispose before
 * disposing the pitch. The caller retains ownership of its original material.
 * @param {typeof import('three')} THREE
 * @param {import('three').Scene} scene
 * @param {{renderer: import('three').WebGLRenderer, grass: import('three').Mesh,
 *   quality?: string, floodlights?: ReadonlyArray<{
 *     position: {x:number,y:number,z:number}, direction: {x:number,y:number,z:number}
 *   }>}} options
 */
export function createLighting(THREE, scene, { renderer, grass, quality, floodlights = [] }) {
  const { shadowMap, capabilities, extensions } = renderer
  const low = quality === 'low' || quality === 0 || capabilities.maxTextureSize < 2048
    || (extensions && !extensions.has('EXT_color_buffer_float') && !extensions.has('EXT_color_buffer_half_float'))
  const original = {
    material: grass.material, geometry: grass.geometry, receiveShadow: grass.receiveShadow,
    environment: scene.environment, environmentIntensity: scene.environmentIntensity,
    background: scene.background, backgroundIntensity: scene.backgroundIntensity,
    toneMapping: renderer.toneMapping, exposure: renderer.toneMappingExposure,
    shadows: shadowMap.enabled, type: shadowMap.type
  }
  const anisotropy = low ? 1 : Math.min(8, capabilities.getMaxAnisotropy() || 1)
  const banks = bankField(floodlights)
  const turf = createTurf(THREE, low, anisotropy, banks)
  const blades = createBlades(THREE, turf, low)
  const sky = new THREE.HemisphereLight(0xe4efff, 0xc3bca4, low ? 1.62 : 0.5)
  const fill = new THREE.DirectionalLight(0xe6efff, 0.62)
  fill.name = 'Harbour fill'
  fill.position.set(45, 54, -52)
  const key = new THREE.DirectionalLight(0xfff8ed, 2.04)
  key.name = 'Harbour key'
  key.position.set(-73, 88, 42)
  key.castShadow = !low
  const contacts = createContacts(THREE, scene, key, low)

  const shadow = key.shadow
  let surface, panorama
  if (!low) {
    const bounce = bakeBounce(THREE, scene, turf, sky, key, fill)
    panorama = createEnvironment(THREE, key, floodlights, bounce)
    turf.lightMap = pitchIrradiance(THREE, banks, bounce)
    turf.lightMapIntensity = 2.2
    const { width, height } = original.geometry.parameters
    surface = new THREE.PlaneGeometry(width, height, 160, 104)
    grass.geometry = surface
    scene.environment = panorama.environment
    scene.environmentIntensity = 0.54
    scene.background = panorama.background
    scene.backgroundIntensity = 1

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
    shadow.intensity = 0.94
    shadowMap.type = THREE.PCFSoftShadowMap
  }

  renderer.toneMapping = THREE.NeutralToneMapping
  renderer.toneMappingExposure = 1.07
  shadowMap.enabled = !low
  grass.material = turf
  grass.receiveShadow = !low
  scene.add(sky, key, fill, contacts.ball, contacts.players, blades.mesh)
  const dryColor = turf.color.clone()
  let rain = false

  /**
   * Use the presented position directly, including on replay seeks.
   * @param {{tick?:number, ball:{pos:{x:number,y:number,z:number}},
   *   settings?: {weather:string}, players?: Array<{id?:string,pos:{x:number,z:number},red?:boolean}>}} s
   * @param {number} dt
   * @param {import('three').Camera} camera
   */
  function update(s, dt, camera) {
    contacts.update(s, camera)
    const wet = s.settings?.weather === 'rain'
    if (wet !== rain) {
      rain = wet
      turf.color.copy(dryColor).multiplyScalar(wet ? 0.86 : 1)
      if (!low) {
        turf.roughness = wet ? 0.67 : 1
        scene.backgroundIntensity = wet ? 0.64 : 1
        key.intensity = wet ? 1.64 : 2.04
        shadow.intensity = wet ? 0.52 : 0.94
        sky.intensity = wet ? 0.73 : 0.5
      }
    }
    blades.update(camera, s.tick, contacts.pressure)
  }

  let disposed = false
  function dispose() {
    if (disposed) return
    disposed = true
    scene.remove(sky, key, fill, contacts.ball, contacts.players, blades.mesh)
    grass.material = original.material
    grass.receiveShadow = original.receiveShadow
    shadowMap.enabled = original.shadows
    shadowMap.type = original.type
    renderer.toneMapping = original.toneMapping
    renderer.toneMappingExposure = original.exposure
    contacts.dispose()
    blades.dispose()
    if (panorama) {
      surface.dispose()
      grass.geometry = original.geometry
      panorama.environment.dispose()
      panorama.background.dispose()
      scene.environment = original.environment
      scene.environmentIntensity = original.environmentIntensity
      scene.background = original.background
      scene.backgroundIntensity = original.backgroundIntensity
      turf.displacementMap.dispose()
      turf.lightMap.dispose()
    }
    shadow.dispose()
    turf.map.dispose()
    turf.normalMap?.dispose()
    turf.dispose()
  }

  return { update, dispose }
}
