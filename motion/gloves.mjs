import { clamp, smooth } from './legs.mjs'

const { sin, cos } = Math

/** Aim B10 gloves from shoulder to target without extending either bone.
 * The elbow pole points down, out and back in the shoulder's local frame.
 */
export function createGloves(THREE, root, joints) {
  const down = new THREE.Vector3(0, -1, 0)
  const direction = new THREE.Vector3()
  const elbow = new THREE.Vector3()
  const q = new THREE.Quaternion()
  const inverse = new THREE.Quaternion()

  const glove = new THREE.Vector3()
  let goalSign = 0, near = 0
  let trackingWeight = 0, diving = 0, touch = 0
  const axis = new THREE.Vector3()
  const surface = new THREE.Vector3()
  const paired = new THREE.Vector3()
  const hit = new THREE.Vector3()
  const normal = new THREE.Vector3()
  let contactTick, bank = 0
  const lead = new THREE.Vector3()
  const pose = { aim, track, lean: 0, roll: 0, drop: 0 }

  function track(p, point, yaw, held, save, throwing, age, blend, ball, tick) {
    const tracking = p.keeper?.mode === 'reach' || p.keeper?.mode === 'dive'
    if (blend === 1) {
      glove.set(0,0,0)
      near = bank = 0
      contactTick = undefined
    }
    const driving = p.keeper?.mode === 'dive'
    // Keep the launched trunk moving through a parry as C08 switches to
    // recovery. Ease back into the set position on the trailing foot.
    diving += (Number(driving) - diving) * blend
    goalSign = p.keeper?.sign ?? Math.sign(sin(yaw))
    touch = !held && save ? 1 - smooth((age - .034) / .16) : 0
    trackingWeight += (Number(tracking) - trackingWeight) * blend
    // C08 stores paired glove offsets in pitch axes. B02 owns the held
    // position, including the first frame after a catch and the release.
    const hands = held ? 1 : Math.max(throwing, Math.abs(save), trackingWeight)
    let gloveSide = 0, gloveLean = 0
    if (hands > .001) {
      if (held) glove.copy(ball)
      else if (throwing) {
        glove.copy(point)
        glove.x += sin(yaw) * .31 * throwing
        glove.z += cos(yaw) * .31 * throwing
      } else if (p.keeper?.hand) glove.copy(p.keeper.hand).add(root.position)
      else glove.copy(point)
      paired.copy(glove)
      const intercept = p.keeper?.target
      if (tracking && !held && !save && intercept && intercept.t > 0) {
        lead.copy(intercept).sub(glove).clampLength(0,.08)
        // Ease the forecast out as the physical glove catches up. The
        // predicted ball path can run behind the committed dive.
        const anticipation = smooth((.3-intercept.t)/.18) * smooth(intercept.t/.15)
        glove.addScaledVector(lead,anticipation)
      }
      if ((!touch && (driving || bank < .01)) || !near) {
        near = p.keeper ? -Math.sign((glove.z-p.pos.z)*goalSign) : 0
      }
      surface.copy(glove)
      surface.x += goalSign*.11
      surface.z -= near*goalSign*.07
      if (touch) {
        // C08 uses a pair of spheres at ±.11 m in world Z. Reconstruct
        // their impact normal once, before the glove recoils.
        if (contactTick !== tick || contactTick == null) {
          contactTick = tick
          lead.copy(paired)
          lead.z -= near*goalSign*.11
          normal.subVectors(lead,point).normalize()
          hit.copy(point).addScaledVector(normal,.11)
        }
        surface.lerp(hit,touch)
        glove.lerp(point,touch)
        glove.x -= goalSign*.121*touch
      }
      const forwardReach = (glove.x - p.pos.x) * sin(yaw) + (glove.z - p.pos.z) * cos(yaw)
      gloveLean = hands * clamp((forwardReach - .4) * 1.8, 0, .52)
      gloveSide = (glove.x - p.pos.x) * cos(yaw) - (glove.z - p.pos.z) * sin(yaw)
    }
    const desired = diving * smooth((Math.hypot(glove.x-p.pos.x, glove.z-p.pos.z)-.38)/.68)
    bank += (desired-bank) * (desired > bank ? 1 : blend*.34)
    if (bank < .0001) bank = 0
    const dive = bank
    pose.dive = dive
    pose.side = near
    pose.yaw = goalSign * Math.PI/2
    pose.low = smooth((1-glove.y)/.72)
    pose.lean = gloveLean * (1-dive)
    pose.roll = hands * clamp(gloveSide, -1.1, 1.1) * (1-dive)
    pose.drop = hands * clamp(1.02 - glove.y, 0, .28) + dive * .085
    return hands
  }

  function aim(side, sign, yaw, weight) {
    const arm = joints[side + 'Arm']
    const forearm = joints[side + 'ForeArm']
    const hand = joints[side + 'Hand']
    const a = forearm.position.length()
    // Include half the glove length in the distal segment.
    const extend = sign === near ? Math.max(touch, pose.dive) : 0
    const b = hand.position.length() * (1.29-.29*extend)
    // Only the leading glove intercepts a one-handed parry. Keep the
    // other wrist on C08's paired trajectory while the torso follows through.
    const trailing = touch && near && sign !== near
    direction.copy(trailing ? paired : glove)
    direction.x += sign * .125 * Math.cos(yaw)
    direction.z -= sign * .125 * Math.sin(yaw)
    if (extend) {
      // Wrist-to-fingertip length is .089 body heights on B10.
      axis.copy(surface).sub(arm.getWorldPosition(elbow)).normalize()
      lead.copy(surface).addScaledVector(axis,-hand.position.length()*.089/.15)
      // The side of the palm is thicker than the fingertips.
      if (touch) lead.addScaledVector(normal,touch*(.011+.021*clamp(1+normal.dot(axis),0,1)))
      direction.lerp(lead,extend)
      axis.applyQuaternion(arm.parent.getWorldQuaternion(inverse).invert())
    }
    arm.parent.worldToLocal(direction).sub(arm.position)
    // Keep at least a 40 degree included angle even on a chest catch.
    const length = clamp(direction.length(), (a + b) * .345, (a + b) * .997)
    direction.normalize()
    const projection = (length * length + a * a - b * b) / (2 * length)
    elbow.set(sign * .55, -.65, -1)
    if (extend) elbow.lerp(lead.set(-goalSign*.35,-1,0).applyQuaternion(inverse),extend)
    elbow.addScaledVector(direction, -elbow.dot(direction)).normalize()
      .multiplyScalar(Math.sqrt(Math.max(0, a * a - projection * projection)))
      .addScaledVector(direction, projection)
    direction.multiplyScalar(length).sub(elbow).normalize()
    q.setFromUnitVectors(down, elbow.normalize())
    arm.quaternion.slerp(q, weight)
    direction.applyQuaternion(inverse.copy(q).invert())
    forearm.quaternion.slerp(q.setFromUnitVectors(down, direction), weight)
    if (extend) {
      axis.applyQuaternion(inverse).applyQuaternion(inverse.copy(q).invert())
      q.setFromUnitVectors(down,axis)
    } else q.identity()
    hand.quaternion.slerp(q,weight)
  }

  return pose
}
