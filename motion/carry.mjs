import { clamp, smooth } from './legs.mjs'

const { abs, sin, cos, hypot, atan2, PI } = Math

// Estimate when the runner can catch up to a low ball. A forecast only
// unweights the near boot. B02 alone decides the time and place of impact.
export function createCarry(THREE, legs) {
  const target = new THREE.Vector3()
  const plant = new THREE.Vector3()
  let weight = 0, side = 0, brace, plantedYaw
  function anchor(leg,out) {
    if (brace !== leg) return
    out.copy(plant)
    return plantedYaw
  }
  function prepare(p, ball, yaw, forward, lateral, ahead, across, age, reset, dribble) {
    // When the runner is overtaking a short push, the next swing goes
    // inside the ball. Do not start it on the accepted contact tick.
    const stretch = dribble && ball.pos.y < .28 && !p.impact ?
      smooth((age-.018)/.082)*(1-smooth((age-.11)/.11)) * smooth((forward-3)/2) *
      smooth((ahead-.43)/.16)*smooth((.73-ahead)/.045) *
      smooth((abs(across)-.2)/.13)*smooth((.57-abs(across))/.16) : 0
    if (!stretch || reset) brace = undefined
    if (reset || age < .07) weight = 0
    const closing = forward - ball.vel.x*sin(yaw) - ball.vel.z*cos(yaw)
    const cross = ball.vel.x*cos(yaw) - ball.vel.z*sin(yaw) - lateral
    let amount = 0
    if (ahead > -.5 && ahead < 1.15 && abs(across) < .72 && ball.pos.y < .28 &&
        forward > .8 && abs(cross) < 2 && abs(closing) < 2.4 && !p.impact && age > .07) {
      // Evaluate a few points of the projected stride against the boot
      // reach envelope. A receding ball needs no extra reach.
      const speed = hypot(forward,lateral)
      const hz = speed / (1.2 + .34*speed)
      for (let i=0; i<=12; i++) {
        const t = i/60
        const reach = .46 + .1*p.balance + .07*clamp(speed/8,0,1) +
          .09*abs(cos(2*PI*(p.stride+hz*t)))
        const gap = hypot(ahead-.1-closing*t-t*t,across+cross*t)-reach
        if (gap < .018 && closing + 2*t > -.26) {
          amount = smooth((13-i)/10) * smooth((age-.07)/.105)
          break
        }
      }
    }
    // A cushion behind the hip is a heel reception. Bring that leg
    // through before the next short touch instead of extending away.
    const heel = smooth((-ahead-.11)/.17) * smooth((.5-abs(across))/.28)
    if (heel && ahead > -.65 && ball.pos.y < .28 && age < .32 && abs(cross)<2 && abs(closing)<2 && !p.impact) {
      amount = Math.max(amount,heel*smooth((age-.05)/.11))
    }
    if (side*across < 0 || hypot(ahead,across) > 1.25) weight = 0
    side = across >= 0 ? 1 : -1
    weight += clamp(amount-weight,-.14,.20)
    if (stretch > 0) {
      // Set a world-space support before a possible change of direction.
      const leg = legs[side > 0 ? 0 : 1]
      const x = across*.41, z = ahead-.036
      target.set(p.pos.x + cos(yaw)*x + sin(yaw)*z,leg.sole+.055,
        p.pos.z - sin(yaw)*x + cos(yaw)*z)
      leg.pose(target,yaw+side*.12,0,stretch)
      const other = legs[side > 0 ? 1 : 0]
      if (!brace) {
        const lead = .068*forward
        plant.set(p.pos.x - side*.13*cos(yaw) + lead*sin(yaw),other.sole,
          p.pos.z + side*.13*sin(yaw) + lead*cos(yaw))
        plantedYaw = yaw
        brace = other
      }
      if (brace === other) {
        other.pose(plant,plantedYaw,0,stretch)
        other.target.y += .035*sin(PI*stretch)
      }
      return stretch
    }
    if (!weight) return 0
    const leg = legs[side > 0 ? 0 : 1]
    const angle = clamp(atan2(across-side*.095,Math.max(ahead,.19)),-1,1)
    const x = across - .3*sin(angle)*(1-heel)
    const z = ahead - (.35-.022*smooth(ahead/.5))*cos(angle)*(1-heel) + .17*heel
    target.set(p.pos.x + cos(yaw)*x + sin(yaw)*z,leg.sole+.092,
      p.pos.z - sin(yaw)*x + cos(yaw)*z)
    leg.pose(target,yaw+angle*(1-heel),0,weight)
    return 0
  }
  return {prepare,anchor}
}
