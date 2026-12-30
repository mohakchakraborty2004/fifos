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
  const lower = bones.map(b=>/Leg$|Foot$|Toe$/.test(b.name))
  return function minimum(legsOnly=false) {
    root.updateWorldMatrix(true, true)
    for (let i = 0; i < bones.length; i++) {
      const m = matrix.multiplyMatrices(bones[i].matrixWorld, boneInverses[i]).elements
      for (let j = 0; j < 4; j++) row[4*i+j] = m[4*j+1]
    }
    let low = Infinity
    for (const {position, skinIndex, skinWeight} of surfaces) {
      const xyz = position.array
      for (let i = 0; i < position.count; i++) {
        if (legsOnly && !lower[skinIndex.array[4*i]]) continue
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

  const inverse = new THREE.Quaternion()
  const anchor = new THREE.Vector3()
  const offset = new THREE.Vector3()
  let onset, foot, away, avoidance, deflection, planted

  // Keep the accepted touch. Once through the ball, extend that boot into
  // free space and fold the braking leg rather than scissoring the pair.
  function slidePose(response, player, players, lead, compression, pushOff) {
    const {progress:u, side, fore} = response
    const {hips, spine, chest, neck, head} = joints
    const {dx,dz} = player.impact
    let across = 0, danger = 0
    for (const q of players) {
      if (q.id === player.id || q.red) continue
      const x = q.pos.x - player.pos.x, z = q.pos.z - player.pos.z
      const forward = x*dx + z*dz, lateral = x*dz - z*dx
      const weight = smooth((1.42-forward)/.7) * smooth((forward+.24)/.42) *
        smooth((.85-Math.abs(lateral))/.44)
      if (weight > danger) {
        danger = weight
        across = lateral
      }
    }
    // Keep the side throughout a challenge even if the ball changes hands
    // or the other player crosses the midline during the slide.
    const bendAway = danger * (.87 - .82*Math.abs(across))
    if (onset !== player.impact.tick) {
      onset = player.impact.tick
      planted = false
      foot = lead || (side < -.001 ? -1 : 1)
      away = Math.abs(across) < .02 ? foot : -Math.sign(across)
      avoidance = danger
      deflection = bendAway
    }
    avoidance += clamp(danger-avoidance,-.055,.12)
    deflection += clamp(bendAway-deflection,-.04,.08)
    const enter = smooth(u / .248)
    const release = smooth((u-.77)/.23)
    const weight = smooth(u/.133) * (1-release)
    const brake = smooth((u-.22)/.29)
    const gather = smooth((u-.43)/.28)
    const stand = smooth((u-.55)/.41)
    const drop = enter * (1-stand)
    const steer = smooth(u/.122) * (1-gather)
    const turn = (clamp(Math.atan2(side,fore),-1.42,1.42) +
      away * deflection) * steer
    const bank = foot * drop * (.15-.1*gather)
    const recline = enter * (1-gather*.48) * (1-stand)
    const drive = gather * (1-stand)
    bend(hips, weight, -1.32*recline + .75*drive, turn, -bank)
    const shift = away * avoidance * .135 * steer
    // Give the folding knee room before the pelvis has turned fully.
    const recoil = avoidance * smooth(u/.057) * (1-smooth((u-.06)/.09))
    const sit = -(drop*.082 + .06*drive + .072*avoidance*steer*(1-enter))
    hips.position.x += (shift*Math.cos(turn) + sit*Math.sin(turn) - hips.position.x)*weight
    hips.position.z += (sit*Math.cos(turn) - shift*Math.sin(turn) - hips.position.z)*weight
    hips.position.z -= (.04+.064*compression+(pushOff ? .019 : 0))*recoil
    bend(spine, weight, .21*drop + .29*drive, 0, .08*bank)
    bend(chest, weight, .16*drop + .17*drive, -.17*foot*drop, 0)
    bend(neck, weight, .29*recline - .14*drive, 0, 0)
    bend(head, weight, .15*recline - .14*drive, -.22*turn, 0)
    inverse.copy(hips.quaternion).invert()
    for (const sign of [-1,1]) {
      const name = sign > 0 ? 'left' : 'right'
      const front = sign === foot
      // Solve each leg in the slide plane, in fractions of the B10 bind
      // height. The rear heel comes under the hip before the lead retracts.
      const distance = (front ? .06 + (.40-.026*brake)*enter*(1-gather) :
        .045 + .135*enter*(1-smooth((u-.38)/.34))) - .044*stand
      // Tuck the released leg while the extended boot takes the load.
      const tuck = !front && pushOff ? .082*smooth(u/.07)*(1-smooth((u-.09)/.09)) : 0
      const height = .439 - .069*compression - .397*drop + .077*drive + (front ? 0 : .012*recline) - tuck
      const length = clamp(Math.hypot(distance,height),.155,.469)
      const flex = Math.acos(clamp((length**2-.24**2-.235**2)/(2*.24*.235),-1,1))
      const pitch = -Math.atan2(distance,height) - Math.atan2(.235*Math.sin(flex),.24+.235*Math.cos(flex))
      rotation.setFromEuler(euler.set(pitch,turn+sign*.09,sign*.08,'YZX')).premultiply(inverse)
      joints[name+'UpLeg'].quaternion.slerp(rotation,weight)
      bend(joints[name+'Leg'],weight,flex,0,0)
      bend(joints[name+'Foot'],weight,clamp(-pitch-flex,-.62,.45),0,0)
      bend(joints[name+'Toe'],weight,0,0,0)
      // Sweep one arm back for a hand brace. Free it as weight transfers
      // over the heels and bring the other arm forward for balance.
      const brace = front ? .63 : 1
      bend(joints[name+'Arm'],weight, .63 + brace*.8*recline - 1.24*drive,0,
        sign*(.52+.55*recline))
      bend(joints[name+'ForeArm'],weight,-.75-.59*recline-.48*drive,0,-sign*.12)
      bend(joints[name+'Hand'],weight,-.8*drop,0,0)
    }
  }

  function ground(response, speed, player, players, yaw, lead, reset, compression, pushOff, flight) {
    const {down, rise, side, fore, slide} = response
    if (reset || !down) onset = undefined
    if (!down) {
      if (flight) joints.hips.position.y -= Math.min(0,minimum())
      return
    }
    if (slide) {
      slidePose(response, player, players, lead, compression, pushOff)
      joints.hips.position.y -= minimum()
      // As the runner pushes up the ankle rolls over the ball of the foot.
      // Keep that toe fixed while loaded. Give up the anchor if B03 carries
      // the body beyond a small pelvis adjustment.
      const u = response.progress
      if (u >= .66) {
        const toe = foot > 0 ? joints.rightToe : joints.leftToe
        toe.getWorldPosition(offset)
        if (!planted) {
          anchor.copy(offset)
          planted = true
        }
        offset.subVectors(anchor,offset)
        offset.y = 0
        offset.clampLength(0,.068).applyQuaternion(inverse.copy(root.quaternion).invert())
        joints.hips.position.addScaledVector(offset,1-smooth((u-.8)/.2))
      }
      return
    }
    const back = fore < -.45
    const facing = back ? -1 : 1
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

  // The arms still have the previous pose here. Use only leg vertices
  // when resolving the dive base before aiming either glove.
  function land() {
    joints.hips.position.y -= Math.min(0,minimum(true))
  }
  return {ground,land}
}
