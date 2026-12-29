import { clamp, smooth } from './legs.mjs'

const { sin, cos, hypot, PI } = Math

/** Read the approaching trajectory without creating a gameplay contact.
 * Capture the stance in world space before B02 records the outgoing ball. */
export function createReception(THREE, legs) {
  const target = new THREE.Vector3()
  const bracePoint = new THREE.Vector3()
  let prepared, braceYaw, centred, trailing, wind = 0

  function clear() {
    prepared = centred = trailing = null
    wind = 0
  }

  function anchor(standing,kicking,support) {
    support.copy(centred ? standing.brace : prepared === kicking ? bracePoint : standing.target)
    support.y = standing.sole
    return centred ? standing.braceYaw : prepared === kicking ? braceYaw : standing.yaw
  }

  function prepareFeet(p, ball, velocity, yaw, speed, forward, lateral, ahead, sideBall,
    anticipate, ready, guard, decay) {
    const vx = p.vel.x, vz = p.vel.z
    // Anticipate a possible reception without playing a kick on proximity.
    const leg = legs[Number(sideBall <= .025)]
    const lead = clamp(ahead - .49, -.09, .4)
    target.copy(leg.target)
    target.x += sin(yaw) * lead
    target.z += cos(yaw) * lead
    target.y += .044 + clamp(ball.y - .2, 0, .35) * .68
    if (anticipate > .01) leg.pose(target, yaw + leg.sign * .18, .1, anticipate * (1 - guard))

    // An incoming ground ball can arrive on the trailing foot. Prepare
    // both feet before it enters reach, without guessing a kick or using
    // its outgoing velocity on the frame of contact.
    const closing = -(velocity.x * sin(yaw) + velocity.z * cos(yaw))
    const eta = (ahead - .61) / Math.max(1, closing + forward)
    const across = velocity.x*cos(yaw)-velocity.z*sin(yaw)-lateral
    const cross = sideBall + eta*across
    const prepare = smooth((closing - .5) / 3) * smooth((.14 - eta) / .107) *
      smooth((ahead - .15) / .38) * smooth((.58 - Math.abs(cross)) / .28) *
      smooth((.52 - ball.y) / .32)
    // Near zero the sign of a floating-point projection must never
    // choose the prepared foot. Set both boots for a central reception.
    const centre = Math.abs(cross) < .055 && (prepare || (speed < .3 && ready > .8))
    if (centre) {
      const weight = prepare || ready
      for (const foot of legs) {
        if (!centred) {
          const time = prepare ? clamp(eta,0,.13) : 0
          const lead = prepare ? .215 : .074
          const wide = foot.sign * .107
          foot.braceYaw = yaw - foot.sign*.095
          foot.brace.set(p.pos.x + vx*time + cos(yaw)*wide + sin(yaw)*lead, foot.sole,
            p.pos.z + vz*time - sin(yaw)*wide + cos(yaw)*lead)
        }
        // When an incoming pass crosses the midline during wind-up,
        // bring the previous support through the step before planting it
        // in the new lane. Keep the final central brace in world space.
        if (prepared && prepared!==foot) {
          foot.pose(bracePoint,braceYaw,0,weight)
          foot.pose(foot.brace,foot.braceYaw,0,weight*.48)
          foot.target.y += .035*weight
        } else foot.pose(foot.brace,foot.braceYaw,0,weight)
        foot.target.y += .036*sin(PI*weight)
      }
      prepared = null
    } else if (prepare) {
      const receiving = legs[Number(cross < 0)]
      if (prepared !== receiving) {
        const time = clamp(eta, 0, .13)
        const wide = -.135 * receiving.sign
        braceYaw = yaw - receiving.sign * .12
        bracePoint.set(p.pos.x + vx*time + cos(yaw)*wide + sin(yaw)*.045, receiving.sole,
          p.pos.z + vz*time - sin(yaw)*wide + cos(yaw)*.045)
      }
      prepared = receiving
      const rise = .048 * sin(PI * prepare)
      for (const foot of legs) {
        if (foot !== receiving) {
          foot.pose(bracePoint, braceYaw, 0, prepare)
          foot.target.y += rise
          continue
        }
        const wide = foot.sign * (.145 + .05*sin(PI*prepare))
        const lead = .155
        target.set(p.pos.x + cos(yaw)*wide + sin(yaw)*lead,
          foot.sole + .055, p.pos.z - sin(yaw)*wide + cos(yaw)*lead)
        foot.pose(target, yaw + foot.sign * .12, 0, prepare)
      }
    } else prepared = null
    centred = centre

    // Crosses from behind need an open hip and a backswing before the
    // ball arrives. Forecast entry to the receiving lane using only the
    // observed relative velocity. A miss just lets the leg settle.
    const towards = -(across*sideBall - (closing+forward)*ahead)
    const rate2 = across*across + (closing+forward)**2
    const closest = Math.max(0, towards/Math.max(1,rate2))
    const miss = hypot(sideBall+across*closest, ahead-(closing+forward)*closest)
    const inbound = speed < 2 && !prepare && !centre && ahead < -.1 &&
      Math.abs(sideBall) > .3 && towards > 0 && rate2 > 9 && miss < .78 && ball.y < .45
    const backswing = inbound ? smooth((.19-closest)/.135) : 0
    if (inbound && !wind) trailing = legs[Number(sideBall < 0)]
    // A turn can put a fast pass behind the hip in one sample. Unload the
    // rear leg over several ticks even if the predicted crossing is imminent.
    wind += Math.min(.255,(backswing-wind) * (backswing > wind ? 1 : decay))
    if (wind > .002) {
      const wide = trailing.sign * .34
      target.set(p.pos.x + cos(yaw)*wide - sin(yaw)*.39, trailing.sole+.092,
        p.pos.z - sin(yaw)*wide - cos(yaw)*.39)
      trailing.pose(target,yaw+trailing.sign*.73,.04,wind)
    } else wind = 0
    return wind
  }

  return { clear, anchor, prepareFeet }
}
