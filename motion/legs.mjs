const { acos, atan2, cos, hypot, sin, sqrt } = Math
export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))
export const wrap = a => atan2(sin(a), cos(a))
export function smooth(x) {
  x = clamp(x, 0, 1)
  return x * x * (3 - 2 * x)
}

/** All targets are world-space ankles. The hierarchy is B10's +Z bind pose. */
export function createLeg(THREE, joints, side, sign) {
  const thigh = joints[side + 'UpLeg']
  const shin = joints[side + 'Leg']
  const ankle = joints[side + 'Foot']
  const toe = joints[side + 'Toe']
  const upper = shin.position.length()
  const lower = ankle.position.length()
  const reach = upper + lower
  const sole = joints.hips.position.y + thigh.position.y - reach
  const socket = new THREE.Vector3()
  const goal = new THREE.Vector3()
  const rotation = new THREE.Quaternion()
  const angles = new THREE.Euler()
  const target = new THREE.Vector3()
  const prior = new THREE.Vector3()
  const plant = new THREE.Vector3()
  const correction = new THREE.Vector3()
  let touchdown = false
  let releasing = false
  let locked = false, lockYaw = 0
  const lockedAt = new THREE.Vector3()
  let planted = false
  let plantYaw = 0
  let heading = 0, priorYaw = 0
  let lastPhase = 0, stanceEnd = 0
  let pitch = 0, resting = false

  function gait(root, phase, duty, strideTime, vx, vz, run, turn, width, reset, swingPose) {
    const yaw = root.rotation.y
    const base = yaw + sign * .085
    const lateral = thigh.position.x + sign * width
    // Braking must not lengthen an existing plant. Cut it short if a
    // change of direction would pull the socket past the resting foot.
    if (reset || phase < lastPhase) stanceEnd = duty
    if (planted && phase >= lastPhase && !reset) {
      const dx = root.position.x + lateral * cos(yaw) - plant.x
      const dz = root.position.z - lateral * sin(yaw) - plant.z
      if (hypot(dx, dz) > reach * .41 || Math.abs(plantYaw-yaw) > .84) {
        stanceEnd = Math.min(phase, stanceEnd)
      }
    }
    stanceEnd = Math.min(stanceEnd, planted ? Math.max(lastPhase, duty) : duty)
    lastPhase = phase
    const u = clamp((phase - stanceEnd) / (1 - stanceEnd), 0, 1)
    const swing = smooth(u)
    const lift = sin(Math.PI * u) ** 2
    // Cubic interpolation between two stationary world plants. At either
    // boundary the derivative relative to the runner is -velocity.
    const offset = phase <= stanceEnd ? duty * .5 - phase :
      duty * (swing - .5) + (1 - duty) * (swing - u) * Math.exp(-20 * Math.min(u, 1 - u))
    const time = strideTime * offset
    // Plant times and root displacement come from B03. The selected pose
    // provides the free leg trajectory, scaled to this athlete's bones.
    const blend = .76 * smooth(lift * 8)
    const tuck = reach * ((1-blend)*lift*(1-u)*run*.29 + blend*swingPose[2])
    const lane = sign * blend * swingPose[0]
    const clearance = (1-blend)*lift*(.07+.41*run) + blend*Math.max(0,swingPose[1])
    const x = (lateral+lane) * cos(yaw) + vx * time - tuck * sin(yaw)
    const z = -(lateral+lane) * sin(yaw) + vz * time - tuck * cos(yaw)
    target.set(root.position.x + x, sole + reach * clearance, root.position.z + z)
    heading = base + clamp(turn * time, -.55, .55)
    pitch = (1-blend)*lift*(.17+1.16*run)*(1-u) + blend*clamp(swingPose[3],0,.75)

    if (reset) {
      resting = false
      plantYaw = heading
      planted = false
      correction.set(0, 0, 0)
    }
    if (phase <= stanceEnd) {
      if (!planted && !resting) {
        plant.copy(target)
        plantYaw = heading
      }
      planted = true
      target.copy(plant)
      heading = plantYaw
    } else {
      if (planted) {
        // Preserve the last contact through a velocity change at toe-off.
        correction.subVectors(plant, target)
        correction.y = 0
        correction.clampLength(0, reach * .35)
      }
      planted = false
      target.addScaledVector(correction, 1 - smooth(u * 3))
      // Unweight the toe promptly when stepping out of a pivot.
      target.y += .017 * Math.sin(Math.PI * u)
      heading += (plantYaw - heading) * (1 - smooth(u * 1.4))
      // At push-off the heel rises before the knee comes through. A matched
      // start or braking pose may have almost no pitch despite a high heel.
      // Use the actual trailing distance, fading out as the boot passes under
      // the body. Roll over the forefoot only after releasing the stance lock.
      const forward = vx*sin(yaw) + vz*cos(yaw)
      const trail = (root.position.x-target.x)*sin(yaw) + (root.position.z-target.z)*cos(yaw)
      const drive = smooth((forward-1.3)/3.2)
      const roll = smooth(u/.19) * smooth((trail/reach+.12)/.45) * drive
      pitch = Math.max(pitch, (.57 + .18*run)*roll)
      const rise = toe.position.z*sin(pitch) + toe.position.y*(1-cos(pitch))
      target.y = Math.max(target.y,sole + rise + .02*roll)
    }
    heading = yaw + clamp(heading - yaw, -1.05, 1.05)
  }

  // Once planted, fading locomotion must not pull the sole along with
  // the root. Only the free foot can blend home as cadence goes to zero.
  function settle(point, yaw, activity) {
    if (!planted) {
      pose(point, yaw, 0, 1-activity)
      if (!resting) target.y += .022 * Math.sin(Math.PI * activity)
    }
    resting = activity < .005
    if (resting && !planted) {
      plant.copy(point)
      plantYaw = yaw
    }
  }

  function pose(point, yaw, angle, weight) {
    target.lerp(point, weight)
    heading += wrap(yaw - heading) * weight
    pitch += (angle - pitch) * weight
  }

  // A low loose ball can run back into the recovering boot between
  // touches. Retract only an unloaded ankle. The sole and the accepted
  // contact take priority over this small visual clearance.
  function clearBall(ball, rolling) {
    if (target.y <= sole + .006 || target.distanceToSquared(ball) > .16) return
    const sx = sin(heading), sz = cos(heading)
    const dx = ball.x-target.x, dz = ball.z-target.z
    const along = dx*sx + dz*sz
    const tip = toe.position.z
    const axis = clamp(along,0,tip)
    const x = dx-axis*sx, z = dz-axis*sz
    if (rolling && !locked && ball.y<.2) {
      // A turn can roll the ball underneath the recovering heel. Arc
      // over the sphere before returning to the stance lane. Use the
      // oriented outsole, including the small region behind the ankle.
      const edge = clamp(along,-tip*.39,tip*1.29)
      const width = Math.max(0,Math.abs(dx*sz-dz*sx)-tip*.36)
      const range = hypot(along-edge,width)
      const cross = 1-smooth((range-.025)/.14)
      const rise = cross*smooth((target.y-sole)/.036)
      target.y += rise*Math.max(0,ball.y+.115+sole+edge*sin(pitch)-target.y)
    }
    const y = ball.y-target.y + axis*sin(pitch) - toe.position.y
    const distance = hypot(x,y,z)
    const overlap = .11 + tip*.345 - distance
    if (overlap <= 0) return
    // Estimate intrusion with a rounded boot, then back off along the
    // ankle-to-ball line to avoid sending the toe sideways into a shin.
    const push = Math.min(.062,overlap*1.26) * smooth((target.y-sole)/.037) /
      Math.max(.05,hypot(dx,dz))
    target.x -= dx*push
    target.z -= dz*push
  }

  // Unannounced contact may arrive after the wind-up. Bound the ankle's
  // approach in world space instead of teleporting to an unreachable touch.
  function constrain(dt, limit, reset, root, contact, yawSpeed=18) {
    // Capture the loaded sole, including soft landings outside the nominal
    // gait duty phase. A correction belongs to the swing, never the plant.
    const supporting = locked
    if (reset || contact || target.y>sole+(touchdown ? .010*reach : .006) || Math.abs(pitch)>.055) locked = false
    if (locked) {
      const travel = hypot(root.position.x-lockedAt.x,root.position.z-lockedAt.z)
      // Swing targets can jump while the loaded ankle is still directly
      // under the body. Release on actual travel, lift or pivot only.
      if (travel > reach*.66 || Math.abs(wrap(heading-lockYaw))>.72) {
        locked = false
        target.y = Math.max(target.y,sole+.022)
      } else {
        target.copy(lockedAt)
        heading = lockYaw
        pitch = 0
      }
    }
    // A planted foot may be far from the nominal swing path. Unload,
    // take a short step and settle before accepting another plant.
    if (reset || contact || target.y>sole+.04) releasing = false
    else if (supporting && !locked && target.distanceTo(prior)>.21) releasing = true
    if (releasing) {
      const travel = target.distanceTo(prior)
      if (travel<=6*dt) releasing = false
      else {
        limit = limit || 11
        target.y = Math.max(target.y,sole+.052*smooth(travel/.21))
      }
    }
    // Finish the horizontal transfer before bearing weight. On descent,
    // take up the last bit of boot clearance as the ankle flattens.
    if (limit && !reset && !contact && !locked) {
      // Finish the free ankle turn before recording the heel-strike yaw.
      heading = priorYaw+clamp(wrap(heading-priorYaw),-yawSpeed*dt,yawSpeed*dt)
    }
    const landing = !reset && prior.y>target.y && target.y-sole < .010*reach
    if (!locked && !contact && (landing || target.y<=sole+.005) && Math.abs(pitch)<.055) {
      if (landing && target.y>sole+.005) {
        const descent = prior.y-target.y
        const follow = Math.min(.7,(target.y-sole)/descent)
        target.x += (target.x-prior.x)*follow
        target.z += (target.z-prior.z)*follow
      }
      touchdown = landing
      locked = true
      lockedAt.copy(target)
      lockedAt.y = target.y = sole
      lockYaw = heading
      pitch = 0
    }
    if (limit && !reset) {
      target.y = clamp(target.y, prior.y - 9*dt, prior.y + 9*dt)
      if (supporting && !locked && !contact && limit<10 && target.distanceTo(prior)>limit*dt) {
        // Lift before driving off a loaded ankle. Limiting the diagonal
        // vector alone flattens the release when the intended step is long.
        const lift = clamp(target.y-prior.y,0,limit*dt*.4)
        const y = prior.y+lift
        target.y = prior.y
        target.sub(prior).clampLength(0,Math.sqrt((limit*dt)**2-lift*lift)).add(prior)
        target.y = y
      } else target.sub(prior).clampLength(0, limit*dt).add(prior)
    }
    // A catch step may run out of horizontal travel before reaching
    // the proposed landing. Accept the actual first flat position as
    // support, instead of sliding through it to a speculative plant.
    if (locked && limit && limit<10 && target.y-sole < .010*reach) {
      lockedAt.set(target.x,sole,target.z)
    }
    priorYaw = heading
    prior.copy(target)
  }

  // Lower the pelvis before solving, so a flat foot stays flat even at full extension.
  function dropNeeded(root, hips) {
    socket.copy(thigh.position).applyQuaternion(hips.quaternion).add(hips.position)
    goal.copy(target).sub(root.position).applyQuaternion(rotation.copy(root.quaternion).invert())
    const horizontal = hypot(goal.x - socket.x, goal.z - socket.z)
    const length = reach * .986
    return socket.y - goal.y - sqrt(Math.max(0, length * length - horizontal * horizontal))
  }

  function solve(root, hips, drop, offset) {
    // Offset only the free ankle in this pose. Neither the stance nor
    // the next tick's target history depends on sub-tick redraws.
    const dx = goal.x - socket.x + (offset?.x ?? 0)
    const dy = socket.y - drop - goal.y - (offset?.y ?? 0)
    const dz = goal.z - socket.z + (offset?.z ?? 0)
    // Rotate into the knee plane, then solve the triangle without stretching.
    const yaw = clamp(wrap(heading - root.rotation.y), -.85, .85)
    const x = dx * cos(yaw) - dz * sin(yaw)
    const z = dx * sin(yaw) + dz * cos(yaw)
    const length = clamp(hypot(x, dy, z), reach * .29, reach * .998)
    const flex = acos(clamp((upper ** 2 + length ** 2 - lower ** 2) / (2 * upper * length), -1, 1))
    const knee = acos(clamp((length ** 2 - upper ** 2 - lower ** 2) / (2 * upper * lower), -1, 1))
    const roll = clamp(atan2(x, Math.max(.05, dy)), -.95, .95)
    const bend = clamp(-atan2(z, hypot(x, dy)) - flex, -2.18, .86)
    rotation.setFromEuler(angles.set(bend, yaw, roll, 'YZX'))
    thigh.quaternion.copy(hips.quaternion).invert().multiply(rotation)
    shin.rotation.set(knee, 0, 0)
    rotation.multiply(shin.quaternion).invert()
    ankle.quaternion.setFromEuler(angles.set(pitch, wrap(heading - root.rotation.y), 0, 'YXZ'))
      .premultiply(rotation)
    toe.rotation.x = -pitch * .42
  }

  return {
    brace: new THREE.Vector3(), braceYaw:0,
    sign, side, target, sole, reach, toeLength: toe.position.z, toeHeight: toe.position.y,
    get yaw() { return heading },
    get loaded() { return locked },
    resetSupport() {
      locked = touchdown = releasing = false
    },
    land(out,distance) {
      // A late change of kicking foot can arrive as support is lifting.
      // Settle within one step of the actual ankle, including on a replay.
      const y = out.y
      out.sub(prior).setY(0).clampLength(0,distance).add(prior)
      out.y = y
    },
    anchor(out) {
      if (!locked) return
      out.copy(lockedAt)
      return lockYaw
    },
    gait, settle, pose, clearBall, constrain, dropNeeded, solve
  }
}
