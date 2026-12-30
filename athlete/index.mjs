import { kitMotion } from './cloth.mjs'
import { athleteGeometry } from './body.mjs'
import { acquireSurface } from './surface.mjs'
import { fallbackShirt } from './shirt.mjs'

/**
 * FIFOS bind pose. Root at turf between ankles, facing +Z, +Y up, anatomical
 * left +X. Identity quaternions and unit scales throughout. Arms and legs hang
 * down. Negative rotation about local X swings a thigh or forearm forward,
 * positive X bends a knee back. Y yaw turns +Z towards +X.
 *
 * Offsets below are PARENT-LOCAL fractions of roster height. Bone positions
 * are in metres, including hips. Rest heights: hip sockets .52h, knees .28h,
 * ankles .045h, toe pivots .02h, shoulders .81h, wrists .49h.
 * Pass B09's shirt atlas as texture (front left half, back right half,
 * v=0 hem, v=1 shoulders). The caller retains ownership of that texture.
 * @param {typeof import('three')} THREE
 * @param {object} options
 * @param {import('../contracts/index.mjs').RosterPlayer} options.player
 * @param {import('../contracts/index.mjs').Club} options.club
 * @param {import('../contracts/index.mjs').Kit} [options.kit]
 * @param {import('three').Texture} [options.texture]
 * @param {{normalMap:import('three').Texture, roughnessMap:import('three').Texture}} [options.surface] Shared, caller-owned B09 kitSurface.
 */
export function createAthlete(THREE, { player, club, kit, texture, surface }) {
  // Refresh only the visible kit. A camera switch selects the same
  // spring state on the other topology before Three submits any draws.
  class AthleteLOD extends THREE.LOD {
    update(camera) {
      super.update(camera)
      refresh()
    }
  }
  const root = new AthleteLOD()
  const { id, number, shirtName, height } = player
  root.name = id
  root.userData = { playerId: id, clubId: club.id, number, shirtName, height }
  /** @type {Record<string, import('three').Bone>} */
  const joints = {}
  function joint(name, parent, x, y, z = 0) {
    const bone = new THREE.Bone()
    bone.name = name
    bone.position.set(x * height, y * height, z * height)
    parent.add(bone)
    joints[name] = bone
    return bone
  }

  const hips = joint('hips', root, 0, .53)
  const spine = joint('spine', hips, 0, .09)
  const chest = joint('chest', spine, 0, .11)
  const neck = joint('neck', chest, 0, .11)
  joint('head', neck, 0, .04)
  for (const [side, s] of [['left', 1], ['right', -1]]) {
    const shoulder = joint(side + 'Shoulder', chest, s * .06, .08)
    const arm = joint(side + 'Arm', shoulder, s * .06, 0)
    const elbow = joint(side + 'ForeArm', arm, 0, -.17)
    joint(side + 'Hand', elbow, 0, -.15)
    const thigh = joint(side + 'UpLeg', hips, s * .055, -.01)
    const knee = joint(side + 'Leg', thigh, 0, -.24)
    const ankle = joint(side + 'Foot', knee, 0, -.235)
    joint(side + 'Toe', ankle, 0, -.025, .09)
  }
  root.updateMatrixWorld(true)

  kit ??= player.position === 'GK' ? club.keeper : club.home
  const geometry = athleteGeometry(THREE, joints, player, kit, id === club.captain)
  const map = texture ?? fallbackShirt(THREE, player, kit)
  const detail = acquireSurface(THREE, surface)
  const materials = [
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, ...detail.body }),
    new THREE.MeshStandardMaterial({
      map, roughness: .94, metalness: 0, normalScale: new THREE.Vector2(.55, .55),
      normalMap: detail.shirt.normalMap, roughnessMap: detail.shirt.roughnessMap
    })
  ]
  // The broadcast camera stays beyond this switch. Both meshes follow the
  // same skeleton, and only the active level submits its two material groups.
  const skeleton = new THREE.Skeleton(Object.values(joints))
  const distant = athleteGeometry(THREE, joints, player, kit, id === club.captain, true)
  // Three updates local matrices before both rendering and CPU surface
  // queries (including C06 grounding). Use the same corrected vertices.
  class AthleteMesh extends THREE.SkinnedMesh {
    updateMatrix() {
      this.geometry.correctPose()
      super.updateMatrix()
    }
  }
  for (const shape of [geometry, distant]) {
    const mesh = new AthleteMesh(shape, materials)
    const far = shape === distant
    mesh.name = id + (far ? '-broadcast' : '-body')
    mesh.visible = !far
    mesh.castShadow = mesh.receiveShadow = true
    mesh.bind(skeleton)
    // Include a fully extended reach in the culling volume even after a dive.
    mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, .53 * height, 0), height)
    root.addLevel(mesh, far ? 32 : 0, .12)
  }

  const kitState = kitMotion(root, joints)
  let disposed = false, revision = 0
  const applied = [0, 0]
  function refresh() {
    const level = root.getCurrentLevel()
    if (disposed || applied[level] === revision) return
    root.levels[level].object.geometry.applyKit(kitState.load)
    applied[level] = revision
  }

  /** After motion.update, including confirmed hidden advances. The
   * snapshot tick drives cloth, independent of display dt and ball time.
   * @param {import('../contracts/index.mjs').Player} p
   * @param {import('../contracts/index.mjs').State} s
   * @param {number} dt
   * @param {{replay?:boolean,tickFraction?:number}} [options]
   */
  function updateKit(p, s, dt, options) {
    if (disposed || !kitState.sample(p, s, options)) return
    revision++
    refresh()
  }

  /** Clear inertia before a seek that reuses the same scene and tick. */
  function resetKit() {
    if (disposed) return
    kitState.reset()
    revision++
    refresh()
  }

  function dispose() {
    if (disposed) return
    disposed = true
    kitState.reset()
    root.removeFromParent()
    skeleton.dispose()
    geometry.dispose()
    distant.dispose()
    for (const material of materials) material.dispose()
    detail.release()
    if (!texture) map.dispose()
  }
  return { root, joints, updateKit, resetKit, dispose }
}
