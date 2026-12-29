/**
 * FIFOS bind pose. Root at turf between ankles, facing +Z, +Y up, anatomical
 * left +X. Identity quaternions and unit scales throughout. Arms and legs hang
 * down. Negative rotation about local X swings a thigh or forearm forward,
 * positive X bends a knee back. Y yaw turns +Z towards +X.
 *
 * Offsets below are PARENT-LOCAL fractions of roster height. Bone positions
 * are in metres, including hips. Rest heights: hip sockets .52h, knees .28h,
 * ankles .045h, toe pivots .02h, shoulders .81h, wrists .49h.
 * @param {typeof import('three')} THREE
 * @param {{player:object, club:object, kit?:object, texture?:import('three').Texture}} options
 */
export function createAthlete(THREE, { player, club, kit, texture }) {
  const root = new THREE.Group()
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

  function dispose() {
    root.removeFromParent()
  }
  return { root, joints, dispose }
}
