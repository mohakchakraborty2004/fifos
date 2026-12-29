import { clamp, smooth } from './legs.mjs'

/** Minimum skinned Y on the actual B10 surface. Only evaluate the vertical
 * row of each skin matrix, and only during a fall. No GPU readback or change
 * to the skeleton bind pose. B10 has at most two influences per vertex. */
function floorProbe(THREE, root) {
  // Close and broadcast anatomy share bones but have different extrema.
  // Ground the union so changing the camera never moves the skeleton.
  const meshes = root.children.filter(child => child.isSkinnedMesh)
  if (!meshes.length) return () => 0
  const { bones, boneInverses } = meshes[0].skeleton
  const surfaces = meshes.map(mesh => mesh.geometry.attributes)
  const row = new Float64Array(4 * bones.length)
  const matrix = new THREE.Matrix4()
  return function minimum() {
    root.updateWorldMatrix(true, true)
    for (let i = 0; i < bones.length; i++) {
      const m = matrix.multiplyMatrices(bones[i].matrixWorld, boneInverses[i]).elements
      for (let j = 0; j < 4; j++) row[4*i+j] = m[4*j+1]
    }
    let low = Infinity
    for (const {position, skinIndex, skinWeight} of surfaces) {
      const xyz = position.array
      for (let i = 0; i < position.count; i++) {
        const x = xyz[3*i], y = xyz[3*i+1], z = xyz[3*i+2]
        const a = skinIndex.array[4*i] * 4, b = skinIndex.array[4*i+1] * 4
        const h = row[a]*x + row[a+1]*y + row[a+2]*z + row[a+3]
        const k = row[b]*x + row[b+1]*y + row[b+2]*z + row[b+3]
        low = Math.min(low, h + (k-h) * skinWeight.array[4*i+1])
      }
    }
    return low
  }
}

/** Fold the live pose toward the push. The support surface determines
 * pelvis height, and only B03's actual travel can translate the root. */
export function createGround(THREE, root, joints) {
  const minimum = floorProbe(THREE, root)
  const rotation = new THREE.Quaternion()
  const euler = new THREE.Euler()
  function bend(bone, weight, pitch, yaw, roll) {
    rotation.setFromEuler(euler.set(pitch, yaw, roll, 'YXZ'))
    bone.quaternion.slerp(rotation, weight)
  }

  return function ground(response, speed, player, players, yaw) {
    const {down, rise, side, fore, slide} = response
    if (!down) return
    const back = slide || fore < -.45
    const facing = back && !slide ? -1 : 1
    let turn = Math.atan2(side * facing, fore * facing)
    // Keep an oncoming pair's legs in adjacent lanes. Both bodies turn in
    // the same sense, since one lands feet first and one head first.
    const axis = yaw + turn
    const sx = Math.sin(axis), sz = Math.cos(axis)
    let clearance = 0
    for (const other of players) {
      if (other.id === player.id || other.red) continue
      const x = other.pos.x - player.pos.x, z = other.pos.z - player.pos.z
      const along = (x*sx + z*sz) * (back ? 1 : -1)
      if (along <= 0 || along >= 1.55) continue
      const across = Math.abs(x*sz - z*sx)
      clearance = Math.max(clearance, smooth((1.55-along)/.88) * smooth((.5-across)/.38))
    }
    const avoid = clearance * smooth(down * 1.4)
    turn += .69 * avoid
    const tucked = side < -.001 ? -1 : 1
    const fold = smooth(down) * (1 - down) * 3
    const velocity = clamp(speed / 7, 0, 1)
    const { hips, spine, chest, neck, head } = joints
    // A sliding challenge leads with the boot. A forward fall reaches out
    // to break the landing. On recovery draw a knee under the body first.
    bend(hips, down, back ? -1.42 : 1.48, turn, 0)
    hips.position.x *= 1 - down
    hips.position.x += (back ? .076 : -.076) * avoid * Math.cos(turn)
    hips.position.z *= 1 - down
    hips.position.z -= (back ? .076 : -.076) * avoid * Math.sin(turn)
    bend(spine, down, back ? .25 + rise*.32 : -.06, 0, .06 * tucked)
    bend(chest, down, back ? .22 : -.04, .09*tucked, 0)
    bend(neck, down, back ? .23 : -.23, 0, 0)
    bend(head, down, back ? .12 : -.21, .22*tucked, 0)
    for (const sign of [-1, 1]) {
      const name = sign > 0 ? 'left' : 'right'
      const knee = sign === tucked ? 1 : 0
      const flex = back ? .31 + knee * (.92 - velocity*.35) : .72 + knee*.32
      const gather = rise * (.42 + knee * .72)
      bend(joints[name+'UpLeg'], down, (back ? -.55*flex : -.08) - fold*.92 - gather, 0, sign*.12)
      bend(joints[name+'Leg'], down, Math.min(2.48, flex + fold*1.35 + gather*.76), 0, 0)
      bend(joints[name+'Foot'], down, back ? -.08 : .38, 0, 0)
      bend(joints[name+'Toe'], down, 0, 0, 0)
      const brace = smooth(down * 1.55)
      const reach = 1 - smooth((down - .53) / .47)
      bend(joints[name+'Arm'], brace, back ? .37 : .49 - reach*1.45, 0, sign*(back ? .45 : .47))
      bend(joints[name+'ForeArm'], brace, back ? -.98 : -1.91 + 1.38*reach, 0, -sign*.14)
      bend(joints[name+'Hand'], brace, back ? -.24 : -1.05, 0, 0)
    }
    hips.position.y -= minimum()
  }
}
