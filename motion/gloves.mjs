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
  const previous = new THREE.Vector3()
  const palm = new THREE.Vector3()
  const rotation = new THREE.Euler()
  const height = joints.hips.position.y / .53
  let commitment = 0, flight = 0, travel = 0, struck = 0, recovery = 0
  const plant = new THREE.Vector3()
  let support, push, planted, stepping, launchWeight, launchFlight
  const pose = { brace, aim, track, launch, fold, flight:0, lean: 0, roll: 0, drop: 0 }

  function track(p, point, yaw, held, save, throwing, age, blend, ball, tick, fraction, dt, stopped, choice, landing) {
    const g = p.keeper
    // Finish the dive on the match clock even while C08 is frozen.
    // The legs accept load first and the hands come down behind them.
    const settle = 1-smooth(landing/.40)
    const compression = g?.mode==='dive' && !g.penaltySide ?
      smooth(landing/.19)*(1-smooth((landing-.19)/.27)) : 0
    const driving = g?.mode === 'dive' && !((stopped || landing) && g.penaltySide)
    const tracking = g?.mode === 'reach' || driving
    if (blend === 1) {
      glove.set(0,0,0)
      near = bank = commitment = flight = travel = recovery = struck = 0
      contactTick = planted = undefined
    }
    const chosen = !stopped && !landing && g?.penaltySide
    const elapsed = driving && Number.isFinite(g.dive) ? .48-g.dive : 0
    stepping = choice
    support = -(chosen || choice || 0)*(g?.sign ?? Math.sign(sin(yaw)))
    push = stepping ? 1 : chosen ? 1-smooth(elapsed/.105) : 0
    if (!push) planted = undefined
    if (driving && chosen && g.committed) {
      // C08 commits before the save is known. Load the outside foot, then
      // spend the extra lateral reach on flight, even for a wrong guess.
      const span = (g.committed.z-p.pos.z)*g.penaltySide
      travel = Math.max(travel,clamp((span/height-.62)/.63,0,1))
      commitment = smooth(elapsed/.16)
      // Short and intermediate saves require room for a bent elbow.
      // Roll the hips fully only near the end of the lateral envelope.
      flight = travel**2.5*smooth((elapsed-.04)/.21)
      launchWeight = commitment
      launchFlight = flight
      recovery = 0
    } else if (commitment) {
      recovery += dt
      const release = smooth((recovery-.04)/.34)
      commitment = launchWeight*(1-release)
      flight = launchFlight*(1-release)
    } else travel = 0
    pose.flight = flight
    pose.recovering = commitment>0 && recovery>0
    pose.returning = recovery>0
    // Keep the launched trunk moving through a parry as C08 switches to
    // recovery. Ease back into the set position on the trailing foot.
    diving += (Number(driving) - diving) * blend
    goalSign = p.keeper?.sign ?? Math.sign(sin(yaw))
    touch = !held && save ? 1 - smooth((age - .034) / .16) : 0
    trackingWeight += (Number(tracking) - trackingWeight) * blend * (chosen && blend<1 ? .79 : 1)
    // C08 stores paired glove offsets in pitch axes. B02 owns the held
    // position, including the first frame after a catch and the release.
    const hands = held ? 1 : Math.max(throwing, Math.abs(save), trackingWeight*settle, stopped ? commitment : 0)
    let gloveSide = 0, gloveLean = 0
    if (hands > .001) {
      if (held) glove.copy(ball)
      else if (throwing) {
        glove.copy(point)
        glove.x += sin(yaw) * .31 * throwing
        glove.z += cos(yaw) * .31 * throwing
      } else if (p.keeper?.hand) glove.copy(p.keeper.hand).add(root.position)
      else glove.copy(point)
      previous.copy(paired)
      paired.copy(glove)
      const intercept = p.keeper?.target
      if (tracking && !held && !save && !g.penaltySide && intercept && intercept.t > 0) {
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
          struck = near
          if (commitment) {
            // Recover the actual sphere at the fractional touch. The inner
            // glove can meet a narrower shot before the leading glove.
            if (blend !== 1 && dt) lead.lerp(previous,1-fraction)
            struck = -goalSign*Math.sign(point.z-lead.z) || near
          }
          lead.z -= struck*goalSign*.11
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
    if (bank < .0001 || !settle) bank = 0
    if (!settle) diving = trackingWeight = 0
    const dive = bank*settle
    pose.dive = dive
    pose.side = near
    pose.yaw = goalSign * Math.PI/2
    pose.low = smooth((1-glove.y)/.72)
    pose.lean = gloveLean * (1-dive) + .21*compression
    pose.roll = hands * clamp(gloveSide, -1.1, 1.1) * (1-dive)
    pose.drop = hands * clamp(1.02 - glove.y, 0, .28) + dive * .085 + .122*compression
    return hands
  }

  function brace(leg) {
    // The leg opposite the push must trail the keeper's lateral
    // motion. A running gait can otherwise step across the launch foot.
    if (support && !stepping && leg.sign!==support) {
      const side = -goalSign*leg.sign
      const lane = side*(leg.target.z-root.position.z)
      const reach = Math.max(0,height*.132-lane)
      leg.target.z += side*reach
      leg.target.y = Math.max(leg.target.y,leg.sole+.055*smooth(reach/.15))
      return
    }
    if (pose.recovering) {
      // As the body turns back towards play the lanes rotate with
      // the hips. Guide only the unloaded boot around its neighbour.
      const yaw = root.rotation.y
      const x = leg.sign*cos(yaw), z = -leg.sign*sin(yaw)
      const width = (leg.target.x-root.position.x)*x+(leg.target.z-root.position.z)*z
      const release = smooth((leg.target.y-leg.sole)/.025)*smooth(commitment/.3)
      const shift = Math.max(0,.122-width)*release
      leg.target.x += x*shift
      leg.target.z += z*shift
    }
    if (!push || leg.sign !== support) return
    if (stepping) {
      // The line shuffle moves the root before B03 starts striding.
      // Step out on the chosen side and set the push foot when travel slows.
      plant.set(root.position.x,leg.sole+.055,root.position.z+stepping*.19)
      planted = support
    } else if (planted !== support) {
      plant.copy(leg.target)
      plant.y = leg.sole
      planted = support
    }
    if (!stepping) plant.y = leg.sole
    leg.pose(plant,pose.yaw,0,push)
  }

  function launch(yaw) {
    if (!flight) return
    const {hips,spine,chest} = joints
    const angle = pose.yaw-yaw
    const shift = flight*height
    hips.position.x += shift*(.061*sin(angle)+near*.31*cos(angle))
    hips.position.z += shift*(.061*cos(angle)-near*.31*sin(angle))
    hips.position.y += shift*(.031-.12*smooth(recovery/.18))
    hips.rotation.z -= near*flight*.84
    spine.rotation.z += near*flight*.39
    chest.rotation.z += near*flight*.14
  }

  function fold(side, sign) {
    if (!flight) return
    const tuck = sign===near
    function bend(name,pitch,roll=0) {
      q.setFromEuler(rotation.set(pitch,0,roll))
      joints[side+name].quaternion.slerp(q,flight)
    }
    bend('UpLeg',tuck ? -.72 : -.22,sign*.08)
    bend('Leg',tuck ? 1.15 : .45)
    bend('Foot',.38)
    bend('Toe',0)
  }

  // Sample the rigid palm, fingertip and thumb in wrist space once, on
  // the first committed save. The loft is eccentric about the wrist axis.
  const pads = {}
  const residual = new THREE.Vector3()
  const ballCentre = new THREE.Vector3()
  const local = new THREE.Vector3()
  function pad(side,sign) {
    const mesh=root.children.find(child=>child.isSkinnedMesh)
    const points=[]
    if (!mesh) return points
    const {position,skinWeight,skinIndex}=mesh.geometry.attributes
    for (let i=0;i<position.count;i++) {
      if (skinWeight.getX(i)<.999 || mesh.skeleton.bones[skinIndex.getX(i)].name!==side+'Hand') continue
      points.push(new THREE.Vector3(position.getX(i)-sign*.12*height,
        position.getY(i)-.49*height,position.getZ(i)))
    }
    return points
  }

  function aim(side, sign, yaw, weight, refine=true) {
    const arm = joints[side + 'Arm']
    const forearm = joints[side + 'ForeArm']
    const hand = joints[side + 'Hand']
    const a = forearm.position.length()
    // Include half the glove length in the distal segment.
    const extend = Math.max(commitment,sign === near ? Math.max(touch, pose.dive) : 0)
    const b = hand.position.length() * (1.29-.29*extend)
    // The free wrist follows C08 while the striking hand meets the ball.
    const trailing = touch && near && sign !== near
    direction.copy(trailing ? paired : glove)
    direction.x += sign * .125 * Math.cos(yaw)
    direction.z -= sign * .125 * Math.sin(yaw)
    if (extend) {
      // Wrist-to-fingertip length is .089 body heights on B10.
      palm.copy(surface)
      const contact = commitment ? (sign===struck ? touch : 0) : touch
      if (commitment) {
        palm.copy(paired)
        palm.z -= sign*goalSign*.11
        palm.x += goalSign*.12
        if (contact) palm.lerp(hit,contact)
      }
      axis.copy(palm).sub(arm.getWorldPosition(elbow)).normalize()
      lead.copy(palm).addScaledVector(axis,-hand.position.length()*.089/.15)
      // The side of the palm is thicker than the fingertips.
      if (contact) lead.addScaledVector(normal,contact*(.011+.017*commitment+.021*clamp(1+normal.dot(axis),0,1)))
      if (!refine) lead.add(residual)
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
    if (refine && commitment && sign===struck && touch && weight>.995) {
      // One bounded refinement in the same IK evaluation. Keep the elbow
      // limits and bone lengths, also for oblique, near-body deflections.
      const points=pads[side] ??= pad(side,sign)
      ballCentre.copy(hit).addScaledVector(normal,-.11)
      hand.worldToLocal(ballCentre)
      let best=Infinity, closest
      for (const point of points) {
        const d=point.distanceToSquared(ballCentre)
        if (d<best) { best=d; closest=point }
      }
      if (closest) {
        local.copy(closest)
        residual.copy(hit).sub(hand.localToWorld(local)).clampLength(0,.045)
        residual.multiplyScalar(touch)
        aim(side,sign,yaw,weight,false)
      }
    }
  }

  return pose
}
