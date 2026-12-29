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
  let trackingWeight = 0
  const pose = { aim, track, lean: 0, roll: 0, drop: 0 }

  function track(p, s, point, yaw, held, save, throwing, age, blend) {
    const tracking = p.keeper?.mode === 'reach' || p.keeper?.mode === 'dive'
    trackingWeight += (Number(tracking) - trackingWeight) * blend
    // C08 stores paired glove offsets in pitch axes. B02 owns the held
    // position, including the first frame after a catch and the release.
    const hands = held ? 1 : Math.max(throwing, Math.abs(save), trackingWeight)
    let gloveSide = 0, gloveLean = 0
    if (hands > .001) {
      if (held) glove.copy(s.ball.pos)
      else if (throwing) {
        glove.copy(point)
        glove.x += sin(yaw) * .31 * throwing
        glove.z += cos(yaw) * .31 * throwing
      } else if (p.keeper?.hand) glove.copy(p.keeper.hand).add(root.position)
      else glove.copy(point)
      if (save && !held) {
        const impact = 1 - smooth(age / .17)
        glove.lerp(point, impact)
        glove.x -= sin(yaw) * .121 * impact
        glove.z -= cos(yaw) * .121 * impact
      }
      const forwardReach = (glove.x - p.pos.x) * sin(yaw) + (glove.z - p.pos.z) * cos(yaw)
      gloveLean = hands * clamp((forwardReach - .4) * 1.8, 0, .52)
      gloveSide = (glove.x - p.pos.x) * cos(yaw) - (glove.z - p.pos.z) * sin(yaw)
    }
    pose.lean = gloveLean
    pose.roll = hands * clamp(gloveSide, -1.1, 1.1)
    pose.drop = hands * clamp(1.02 - glove.y, 0, .28)
    return hands
  }

  function aim(side, sign, yaw, weight) {
    const arm = joints[side + 'Arm']
    const forearm = joints[side + 'ForeArm']
    const hand = joints[side + 'Hand']
    const a = forearm.position.length()
    // Include half the glove length in the distal segment.
    const b = hand.position.length() * 1.29
    direction.copy(glove)
    direction.x += sign * .125 * Math.cos(yaw)
    direction.z -= sign * .125 * Math.sin(yaw)
    arm.parent.worldToLocal(direction).sub(arm.position)
    // Keep at least a 40 degree included angle even on a chest catch.
    const length = clamp(direction.length(), (a + b) * .345, (a + b) * .997)
    direction.normalize()
    const projection = (length * length + a * a - b * b) / (2 * length)
    elbow.set(sign * .55, -.65, -1)
    elbow.addScaledVector(direction, -elbow.dot(direction)).normalize()
      .multiplyScalar(Math.sqrt(Math.max(0, a * a - projection * projection)))
      .addScaledVector(direction, projection)
    direction.multiplyScalar(length).sub(elbow).normalize()
    q.setFromUnitVectors(down, elbow.normalize())
    arm.quaternion.slerp(q, weight)
    direction.applyQuaternion(inverse.copy(q).invert())
    forearm.quaternion.slerp(q.setFromUnitVectors(down, direction), weight)
    hand.quaternion.slerp(q.identity(), weight)
  }

  return pose
}
