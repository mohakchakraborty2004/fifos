import { createThrowGuide } from './throw.mjs'
import { clamp, smooth } from './legs.mjs'

/**
 * @typedef {import('./throw.mjs').Joint} Joint
 * @typedef {import('./throw.mjs').Rotation} Rotation
 * @typedef {import('./throw.mjs').V3} V3
 * @typedef {import('./throw.mjs').Vector} Vector
 * @typedef {import('./throw.mjs').Pad} Pad
 * @typedef {import('./throw.mjs').Side} Side
 * @typedef {import('./throw.mjs').ContactTiming} ContactTiming
 */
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
  /** @type {number|undefined} */
  let contactTick
  /** @type {boolean|0|undefined} */
  let gathering
  /** @type {boolean|undefined} */
  let insideSave
  let bank = 0, crouch = 0, rise = 0
  const lead = new THREE.Vector3()
  const previous = new THREE.Vector3()
  const palm = new THREE.Vector3()
  const rotation = new THREE.Euler()
  const height = joints.hips.position.y / .53
  let commitment = 0, flight = 0, travel = 0, struck = 0, recovery = 0
  const plant = new THREE.Vector3()
  let support, push, planted, stepping, launchWeight, launchFlight
  const guide = createThrowGuide(THREE,joints,height,pad)

  /**
   * @type {{
   *   settle:typeof settle, guide:typeof guide.update, restore:typeof restore,
   *   withdraw:typeof withdraw, open:typeof open, brace:typeof brace,
   *   aim:typeof aim, track:typeof track, launch:typeof launch, fold:typeof fold,
   *   lift:number, hinge:number, flight:number, lean:number, roll:number, drop:number,
   *   recovering?:boolean, returning?:boolean, dive?:number, side?:number, yaw?:number, low?:number
   * }}
   */
  const pose = { settle, guide:guide.update, restore, withdraw, open, brace, aim, track, launch, fold, lift:0, hinge:0, flight:0, lean: 0, roll: 0, drop: 0 }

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
      insideSave=false
      crouch=rise=0
      glove.set(0,0,0)
      near = bank = commitment = flight = travel = recovery = struck = 0
      contactTick = planted = undefined
    }
    const prepare=g?.mode==='reach' && g.target && !g.penaltySide && !save && !held
    const block=save && g?.mode==='reach' && !held && point.y<.28 && !g.penaltySide
    gathering=(held || prepare || block || (throwing && !!g)) && !g?.penaltySide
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
    if (hands <= .001) insideSave=false
    if (hands > .001) {
      if (held) glove.copy(ball)
      else if (throwing) {
        glove.copy(point)
        // Keep the hold's elbow pole and grip on release. Extend from
        // the accepted point over the first part of the follow-through.
        const extent = .31 * throwing * (gathering ? smooth((age-1/60)/.052) : 1)
        glove.x += sin(yaw) * extent
        glove.z += cos(yaw) * extent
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
      // When the committed dive overtakes a low skidding shot,
      // cup the hand back towards the intercept on the inside.
      const inside=driving && !chosen && g.committed ?
        (1-smooth((glove.y-.19)/.14))*smooth((Math.abs(glove.z-p.pos.z)-Math.abs(g.committed.z-p.pos.z)-.09)/.20) : 0
      surface.copy(glove)
      surface.x += goalSign*.11
      surface.z -= near*goalSign*.07
      if (inside) surface.z+=(g.committed.z-surface.z)*inside*.6
      if (touch) {
        // C08 uses a pair of spheres at ±.11 m in world Z. Reconstruct
        // their impact normal once, before the glove recoils.
        if (contactTick !== tick || contactTick == null) {
          contactTick = tick
          lead.copy(paired)
          struck = near
          // A skipped impact tick may already show recovery. Keep the
          // inner lane from the preceding dive in that case.
          if (driving) insideSave = inside > .5
          if (commitment || insideSave) {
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
        // The inside palm gives along the contact normal when the shot
        // skids back into it. Keep the impact pose on the save frame.
        if (insideSave && age > 1/60) {
          const recoil = clamp(lead.subVectors(ball,point).dot(normal),0,.19)
          surface.addScaledVector(normal,recoil*touch)
        }
        glove.lerp(point,touch)
        glove.x -= goalSign*.121*touch
      } else insideSave = inside > .5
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
    // Low, central catches need a hip hinge in addition to the bend
    // in the knees. Begin from the live intercept and unfold as B02
    // raises the ball. A lateral dive already supplies its own hinge.
    const scoop=!g?.penaltySide && (g?.mode==='reach'||gathering) && dive<.2 ?
      smooth((.75-glove.y)/.62)*(1-smooth(dive/.2)) : 0
    crouch+=clamp(scoop-crouch,blend===1?-1:-dt*6,blend===1?1:dt*6)
    pose.hinge=crouch*.76
    if (gathering) pose.lean*=1-smooth((glove.y-1.42)/.55)
    pose.lean=pose.lean*(1-crouch)+.53*crouch
    pose.drop+=.092*crouch
    // A high forecast can require a two-foot takeoff. Let the body
    // complete its arc even if the ball starts descending in the hands.
    const high=g?.mode==='reach' && !g.penaltySide && g.target ?
      clamp(g.target.y-height*1.04,0,.25)*smooth((.25-g.target.t)/.205) : 0
    rise=blend===1 ? high : clamp(high,rise-dt*1.15,rise+dt*1.7)
    pose.lift=rise
    if (block) glove.copy(point)
    if (prepare) {
      // Present open palms ahead of C08's wrist line. The final centre
      // still comes from B02 and only after the save is confirmed.
      glove.x+=goalSign*.19
      glove.y+=.104*smooth((glove.y-1.6)/.5)
    }
    return hands
  }

  // Restore the contact solution before another IK solve or a same-tick
  // retry. Only the displayed pose includes post-impact displacement.
  const impactRotation = new THREE.Quaternion()
  const elbowRotation = new THREE.Quaternion()
  /** @type {Joint|undefined} */
  let yielding
  /** @type {Joint|undefined} */
  let flexing
  /** @type {{arm:Joint,fore:Joint,event:ContactTiming,shoulder:Rotation,elbow:Rotation}|undefined} */
  let follow
  function restore() {
    guide.restore()
    if (yielding) yielding.quaternion.copy(impactRotation)
    if (flexing) flexing.quaternion.copy(elbowRotation)
    yielding = flexing = undefined
  }

  // Ease the extra opening back into the regular follow-through. A reset
  // or replacement contact owns a different object, even on the same tick.
  /** @param {ContactTiming|null|undefined} contact @param {number} tick */
  function settle(contact,tick) {
    if (!follow) return
    const age = tick-follow.event.tick
    if (contact!==follow.event || !age || age>3) {
      follow = undefined
      return
    }
    const weight = 1-smooth(age/3.5)
    yielding = follow.arm
    flexing = follow.fore
    impactRotation.copy(yielding.quaternion)
    elbowRotation.copy(flexing.quaternion)
    yielding.quaternion.multiply(q.identity().slerp(follow.shoulder,weight*.32))
    flexing.quaternion.multiply(q.identity().slerp(follow.elbow,weight))
  }

  // Search eight directions per ring around the current joint-to-palm
  // axis. Transform the ball into pad space instead of reskinning per trial.
  /** @param {Joint} hand @param {Vector[]} points @param {V3} centre @param {boolean} forearm */
  function clearArc(hand,points,centre,forearm) {
    direction.crossVectors(axis,down).normalize()
    if (!direction.lengthSq()) return
    lead.crossVectors(direction,axis)
    hand.getWorldQuaternion(inverse).invert()
    hand.getWorldPosition(residual)
    const rings = forearm ? 7 : 3
    let best=-Infinity, angle=0, arc=0
    for (let i=0;i<=rings*8;i++) {
      const a = (i-1)*Math.PI/4
      const delta = forearm ? Math.ceil(i/8)*.02 : Math.ceil(i/8)*.32/3
      local.copy(direction).multiplyScalar(cos(a)).addScaledVector(lead,-sin(a))
      q.setFromAxisAngle(local,-delta)
      ballCentre.subVectors(centre,elbow).applyQuaternion(q).add(elbow)
      ballCentre.sub(residual).applyQuaternion(inverse)
      let gap = Infinity
      for (const pt of points) gap = Math.min(gap,pt.distanceToSquared(ballCentre))
      const score = forearm ? Math.min(.112,Math.sqrt(gap))-.012*delta :
        Math.min(.119,Math.sqrt(gap))-.015*delta-(i ? .001*(1-cos(a)) : 0)
      if (!i && score>=(forearm ? .109 : .116)) return
      if (score>best) { best=score; angle=a; arc=delta }
    }
    if (!arc) return
    local.copy(direction).multiplyScalar(cos(angle)).addScaledVector(lead,-sin(angle))
    return {arc,best}
  }

  const exit = new THREE.Vector3()
  /** @param {V3} point @param {V3} ball @param {number} elapsed @param {ContactTiming} event */
  function open(point,ball,elapsed,event) {
    if (!gathering) return
    const yaw = root.rotation.y
    lead.subVectors(ball,point).normalize()
    const lateral = lead.x*cos(yaw)-lead.z*sin(yaw)
    if (!lateral) return
    const side = lateral > 0 ? 'left' : 'right'
    const arm = joints[side+'Arm'], hand = joints[side+'Hand']
    exit.copy(point).addScaledVector(lead,.22)
    hand.localToWorld(palm.set(0,-height*.046,0))
    if (palm.distanceTo(exit) > .24) return
    arm.getWorldPosition(elbow)
    axis.subVectors(palm,elbow).normalize()
    const {points} = pad(side)
    const turn = clearArc(hand,points,exit,false)
    if (!turn) return
    q.setFromAxisAngle(local,turn.arc)
    swing(arm,Math.min(turn.arc,20*elapsed))
    if (turn.best>=.109) return

    // The shoulder can run out of room on a sideways throw. Let the
    // forearm yield up to eight degrees against the actual displayed ball.
    const fore = joints[side+'ForeArm']
    fore.getWorldPosition(elbow)
    axis.subVectors(hand.getWorldPosition(residual),elbow).normalize()
    const bend = clearArc(hand,points,ball,true)
    if (!bend) return
    flexing = fore
    elbowRotation.copy(fore.quaternion)
    q.setFromAxisAngle(local,Math.min(bend.arc,8.4*elapsed))
    arm.getWorldQuaternion(inverse)
    fore.quaternion.copy(q.multiply(inverse).premultiply(inverse.invert()).multiply(elbowRotation))
    follow = {arm,fore,event,
      shoulder:impactRotation.clone().invert().multiply(arm.quaternion),
      elbow:elbowRotation.clone().invert().multiply(fore.quaternion)}
  }

  /** @param {V3} point @param {V3} ball @param {number} elapsed */
  function withdraw(point,ball,elapsed) {
    if (!touch || (!insideSave && !gathering)) return
    const displacement = lead.subVectors(ball,point)
    let side = near
    if (gathering) {
      // A low two-handed block opens only the palm on the rebound
      // side. Do not follow the ball forwards as it leaves the body.
      side = -goalSign*displacement.z
      displacement.x = 0
      displacement.y = clamp(displacement.y,0,Math.abs(side))
    } else if (displacement.dot(normal) <= 0) return
    if (!side) return
    // A skidding rebound can travel back through the palm. Sweep the
    // shoulder-to-contact ray with the observed ball, retaining elbow
    // flexion and wrist orientation. Bound travel by C08's dive speed.
    const arm = side > 0 ? joints.leftArm : joints.rightArm
    axis.subVectors(hit,arm.getWorldPosition(elbow))
    displacement.clampLength(0,7.5*elapsed)
    direction.copy(axis).add(displacement)
    q.setFromUnitVectors(axis.normalize(),direction.normalize())
    swing(arm,13*elapsed)
  }

  /** @param {Joint} arm @param {number} angle */
  function swing(arm,angle) {
    yielding = arm
    impactRotation.copy(arm.quaternion)
    arm.parent.getWorldQuaternion(inverse)
    q.multiply(inverse).premultiply(inverse.invert()).multiply(impactRotation)
    arm.quaternion.rotateTowards(q,angle)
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
    joints.hips.position.y+=pose.lift
    if (!flight) return
    const {hips,spine,chest} = joints
    const angle = (pose.yaw ?? 0)-yaw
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
  /** @type {Partial<Record<Side,Pad>>} */
  const pads = {}
  const residual = new THREE.Vector3()
  const ballCentre = new THREE.Vector3()
  const local = new THREE.Vector3()
  /** @param {Side} side @returns {Pad} */
  function pad(side) {
    if (pads[side]) return pads[side]
    const sign=side==='left' ? 1 : -1
    const mesh=root.children.find(child=>child.isSkinnedMesh)
    /** @type {Pad} */
    const surface={points:[],cuff:[]}
    pads[side]=surface
    if (!mesh) return surface
    const {points,cuff}=surface
    const {position,skinWeight,skinIndex}=mesh.geometry.attributes
    for (let i=0;i<position.count;i++) {
      if (mesh.skeleton.bones[skinIndex.getX(i)].name!==side+'Hand') continue
      const rest=new THREE.Vector3(position.getX(i)-sign*.12*height,
        position.getY(i)-.49*height,position.getZ(i))
      const weight=skinWeight.getX(i)
      if (weight>=.999) points.push(rest)
      else if (mesh.skeleton.bones[skinIndex.getY(i)].name===side+'ForeArm')
        cuff.push({rest,weight,point:new THREE.Vector3()})
    }
    return surface
  }

  const lastAim = new THREE.Vector3()
  function align(direction,prior) {
    // At full overhead extension the shortest arc from rest changes
    // twist axes abruptly. Transport from the preceding orientation.
    if (!gathering || !prior) return q.setFromUnitVectors(down,direction)
    lastAim.copy(down).applyQuaternion(prior)
    return q.setFromUnitVectors(lastAim,direction).multiply(prior)
  }

  function aim(side, sign, yaw, weight, priorArm, priorElbow, refine=true) {
    const arm = joints[side + 'Arm']
    const forearm = joints[side + 'ForeArm']
    const hand = joints[side + 'Hand']
    const a = forearm.position.length()
    // Include half the glove length in the distal segment.
    const extend = gathering ? 1 : Math.max(commitment,sign === near ? Math.max(touch, pose.dive ?? 0) : 0)
    const b = hand.position.length() * (1.29-.29*extend)
    // The free wrist follows C08 while the striking hand meets the ball.
    const trailing = touch && near && sign !== near
    direction.copy(trailing ? paired : glove)
    direction.x += sign * .125 * Math.cos(yaw)
    direction.z -= sign * .125 * Math.sin(yaw)
    if (gathering) {
      // Open the palms to either side of the held centre, then use
      // fingertip contact as the arm straightens. Keep the elbow pole
      // outside the ribs throughout the descent from a high catch.
      axis.copy(glove).sub(arm.getWorldPosition(elbow))
      const reach=smooth((axis.length()-a-b+.02)/.29)
      // Near the chest keep fingertips pointing forward as the ball
      // crosses a shoulder. The forearm alone is a poor wrist axis here.
      axis.x+=(1-reach)*sin(yaw)*.25
      axis.z+=(1-reach)*cos(yaw)*.25
      axis.normalize()
      lead.set(sign*cos(yaw),0,-sign*sin(yaw))
      lead.addScaledVector(axis,-lead.dot(axis)).normalize()
      direction.copy(glove).addScaledVector(lead,.164-.098*reach)
        .addScaledVector(axis,-.09-(height*.089+.016)*reach)
      if (!refine) direction.add(residual)
      axis.applyQuaternion(arm.parent.getWorldQuaternion(inverse).invert())
    } else if (extend) {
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
    if (gathering) {
      elbow.set(sign*.95,-.62,-.86)
      if (priorArm) {
        lastAim.copy(down).applyQuaternion(priorArm)
        lastAim.addScaledVector(direction,-lastAim.dot(direction))
        elbow.addScaledVector(lastAim,3.8)
      }
    }
    else if (extend) elbow.lerp(lead.set(-goalSign*.35,-1,0).applyQuaternion(inverse),extend)
    elbow.addScaledVector(direction, -elbow.dot(direction)).normalize()
      .multiplyScalar(Math.sqrt(Math.max(0, a * a - projection * projection)))
      .addScaledVector(direction, projection)
    direction.multiplyScalar(length).sub(elbow).normalize()
    align(elbow.normalize(),priorArm)
    arm.quaternion.slerp(q, weight)
    direction.applyQuaternion(inverse.copy(q).invert())
    forearm.quaternion.slerp(align(direction,priorElbow),weight)
    if (extend) {
      axis.applyQuaternion(inverse).applyQuaternion(inverse.copy(q).invert())
      q.setFromUnitVectors(down,axis)
    } else q.identity()
    hand.quaternion.slerp(q,weight)
    const blocked = touch && ((commitment && sign===struck) || (insideSave && sign===near))
    if (refine && weight>.995 && (gathering || blocked)) {
      // One bounded refinement in the same IK evaluation. Keep the elbow
      // limits and bone lengths, also for oblique, near-body deflections.
      const {points}=pad(side)
      ballCentre.copy(hit).addScaledVector(normal,-.11)
      if (gathering) ballCentre.copy(glove)
      hand.worldToLocal(ballCentre)
      let best=Infinity, closest
      for (const point of points) {
        const d=point.distanceToSquared(ballCentre)
        if (d<best) { best=d; closest=point }
      }
      if (closest) {
        local.copy(closest)
        residual.copy(hit).sub(hand.localToWorld(local)).clampLength(0,.045)
        if (gathering) {
          residual.subVectors(local,glove)
          const gap=residual.length()-.111
          residual.normalize().multiplyScalar(clamp(-gap,-.11,.11))
        } else residual.multiplyScalar(touch)
        aim(side,sign,yaw,weight,priorArm,priorElbow,false)
      }
    }
  }

  return pose
}
