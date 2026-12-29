import { clamp, smooth } from './legs.mjs'

const { abs, sin, cos, hypot, atan2, PI } = Math

// Estimate when the runner can catch up to a low ball. A forecast only
// unweights the near boot. B02 alone decides the time and place of impact.
export function createCarry(THREE, legs) {
  const target = new THREE.Vector3()
  const plant = new THREE.Vector3()
  const transfer = new THREE.Vector3()
  const pivot = new THREE.Vector3()
  let pivotYaw
  let receiving, load = 0, sweep = false, crouch = 0
  let weight = 0, side = 0, brace, plantedYaw
  function anchor(leg,out) {
    if (brace !== leg) return
    out.copy(plant)
    return plantedYaw
  }
  // A low ball rolling across the heels can switch sides in one step.
  // Let the free foot arc around it while the cushioning leg takes weight.
  // Keep the winding leg available across another short same-side touch.
  function ready(leg) { return receiving === leg && load > .35 }
  // A low diagonal cushion may be played with the heel or carried
  // through to the other foot. Circle the ball with the receiving
  // boot, then return to the approach lane if it is still rolling.
  function circle(p,ball,yaw,ahead,across,cross,forward,age,reset,dribble,kicking) {
    if (reset || p.impact) {
      sweep = false
      crouch = 0
    }
    const release = sweep && !dribble && !p.impact && age<=1/60
    if (!dribble || p.impact || age>.202) sweep = false
    else if (age<=1/60) {
      sweep = ahead<-.31 && ahead>-.53 && abs(across)>.255 && abs(across)<.46 &&
        kicking.sign*cross<-.48 && forward>0 && ball.pos.y<.2
    }
    crouch=clamp(crouch+((sweep && age<.145) || release ? .267 : -.124),0,1)
    if (!sweep || age<=1/60) {
      pivotYaw = undefined
      return
    }
    const back = clamp(age/.070,0,1)
    // While the ball is crossing the heels it can still be played
    // with this instep. Keep a low backswing until the ball reaches
    // the centre lane, then lift away to make room for the other foot.
    const lane = kicking.sign*across
    const through = smooth((.142-lane)/.09)*smooth((age-.095)/.047)
    const stride = smooth(hypot(p.vel.x,p.vel.z)/1.52)
    const side = kicking.sign
    // Keep the outside edge clear of the rolling ball. At speed the
    // heel rises sooner and the ankle can settle beside either tangent.
    const arc = sin(PI*back)
    const outward = .241*sin(through*PI*.70)+.058*sin(2*PI*through)*(1-through)
    const x = across+side*(-.23+.176*back*stride+outward)
    const z = ahead+.10-.426*smooth(back*1.10)+.456*through
    const lift = (.092+.030*stride)*(1-through)+.036*sin(PI*through)+
      stride*(.044*arc**3+.107*(1-back)**2)
    const cushion = stride*smooth((age-.021)/.033)*(1-smooth(through/.7))
    const laneX = x+(across+side*.151-x)*cushion
    const laneZ = z+(ahead-.206-z)*cushion-.065*stride*arc**6
    target.set(p.pos.x + cos(yaw)*laneX + sin(yaw)*laneZ,kicking.sole+lift,
      p.pos.z - sin(yaw)*laneX + cos(yaw)*laneZ)
    const pitch = -.09*sin(PI*through)
    const turn = (.35+.63*(1-back))*(1-.45*through)*(1-.68*cushion)
    kicking.pose(target,yaw+side*turn,pitch,1-smooth((age-.167)/.035))
    const other = legs[Number(side>0)]
    if (age<.04) pivotYaw = other.anchor(pivot)
    if (pivotYaw!==undefined) {
      const transfer = smooth((through-.23)/.86)
      other.pose(pivot,pivotYaw+side*.22*sin(PI*transfer),0,1-transfer)
    }
  }
  function rear(p,ball,yaw,ahead,across,cross,age,reset,dribble,kicking) {
    if (reset || p.impact) { load = 0; receiving = null }
    const close = dribble && !p.impact && ahead < -.2 && ahead > -.5 &&
      ball.pos.y < .23 && abs(across) < .24 && age < .30
    if (close && !load && kicking.sign*cross < -.7 && abs(across+.1*cross)<.06) {
      receiving = legs[Number(kicking.sign>0)]
      const side = kicking.sign*.16
      transfer.set(p.pos.x + cos(yaw)*side + sin(yaw)*.04,kicking.sole,
        p.pos.z - sin(yaw)*side + cos(yaw)*.04)
    }
    const active = close && receiving && receiving !== kicking
    load = clamp(load + (active ? .15 : -.15),0,1)
    if (!load) receiving = null
    if (!dribble || !receiving || receiving === kicking) return
    const leg = receiving, bend = smooth(load)
    const x = leg.sign*(.08+.14*sin(PI*bend))
    const z = ahead-.354
    target.set(p.pos.x + cos(yaw)*x + sin(yaw)*z,leg.sole+.093,
      p.pos.z - sin(yaw)*x + cos(yaw)*z)
    leg.pose(target,yaw-leg.sign*.32*bend,0,bend)
    if (active && age > 1/60) {
      const weight = smooth(load/.28)*(1-smooth((load-.75)/.22))
      kicking.pose(transfer,yaw,0,weight)
    }
  }
  // Cushion with the unweighted heel when shuffling backwards over
  // a slow, central ball. Let the landing take over before preparing
  // the other heel. Leave the shuffle in control of the support foot.
  let free, catchWeight = 0
  function backstep(p,ball,yaw,forward,lateral,ahead,across,age,reset,contact) {
    if (reset || age<=1/60 || p.impact || contact?.kind!=='dribble') {
      free = null
      catchWeight = 0
      return
    }
    const closure = ball.vel.x*sin(yaw)+ball.vel.z*cos(yaw)-forward
    const alignment = smooth((-forward-.45)/.72)*smooth((.21-abs(across))/.15)*
      smooth((.26-ball.pos.y)/.1)*smooth((.84-abs(lateral))/.5)
    const approach = alignment*smooth((ahead+.71)/.11)*smooth((-ahead-.32)/.14)*
      smooth((closure+.06)/.15)*smooth((age-.20)/.105)
    catchWeight += clamp(approach-catchWeight,-.16,.22)
    if (!catchWeight) {
      free = null
      return
    }
    free ??= legs[Number(legs[0].target.y<=legs[1].target.y)]
    const x = across + free.sign*.024
    const z = ahead + .212
    target.set(p.pos.x + cos(yaw)*x + sin(yaw)*z,free.sole+.092+.035*sin(PI*catchWeight),
      p.pos.z - sin(yaw)*x + cos(yaw)*z)
    free.pose(target,yaw-free.sign*.44,0,catchWeight)
  }
  function prepare(p, ball, yaw, forward, lateral, ahead, across, age, reset, dribble, kicking, accel, rearTouch) {
    // When the runner is overtaking a short push, the next swing goes
    // inside the ball. Do not start it on the accepted contact tick.
    const stretch = dribble && ball.pos.y < .28 && !p.impact ?
      smooth((age-.018)/.082)*(1-smooth((age-.11)/.11)) * smooth((forward-3)/2) *
      smooth((ahead-.43)/.16)*smooth((.699-ahead)/.02) *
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
      // Project the runner's observed acceleration as well as the slowing
      // ball, so the ankle can start moving before the last reach tick.
      const decel = 1 + .5*clamp(accel,0,8)
      for (let i=0; i<=6; i++) {
        const t = i/60
        const reach = .46 + .1*p.balance + .07*clamp(speed/8,0,1) +
          .09*abs(cos(2*PI*(p.stride+hz*t)))
        const gap = hypot(ahead-.1-closing*t-t*t*decel,across+cross*t)-reach
        if (gap < .002 && closing + 2*t > -.26) {
          amount = smooth((7-i)/6) * smooth((age-.07)/.105)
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
    // When the ball runs beyond a heel cushion, step through in the
    // inside lane instead of blending back through the trailing ball.
    if (rearTouch && dribble && !p.impact && age>1/60 && age<.43 && ball.pos.y<.24) {
      const advance = smooth((age-.035)/.19)
      const x = kicking.sign*(.106-.036*sin(PI*advance))
      const z = clamp(ahead+.208,-.34,.206)
      const rise = .051+.079*sin(PI*advance)
      target.set(p.pos.x + cos(yaw)*x + sin(yaw)*z,kicking.sole+rise,
        p.pos.z - sin(yaw)*x + cos(yaw)*z)
      kicking.pose(target,yaw,0,smooth(age/.046)*(1-smooth((age-.296)/.129)))
      return 0
    }
    // On a rear cushion the ball advances past the instep. Follow it
    // inward with the heel, leaving the toe clear until the next stride.
    const tuck = dribble && age > 1/60 && !p.impact && ball.pos.y < .23 ?
      smooth((-ahead-.10)/.22) * smooth((ahead+.73)/.21) * smooth((.5-abs(across))/.19) *
      smooth(age/.055) * (1-smooth((age-.18)/.12)) : 0
    // If the ball is slowing alongside the hip, the next preparation
    // must blend through the tail of the cushion, even with a small tuck.
    const wrap = weight && dribble && side===kicking.sign && forward>.8 && !p.impact ?
      smooth((ahead+.25)/.15)*smooth((.05-ahead)/.12)*smooth((abs(across)-.21)/.14)*
      smooth((age-.085)/.075)*smooth((.245-age)/.07) : 0
    if (tuck) {
      const leg = kicking
      const x = across*.58, z = ahead + .20 - .017*smooth((age-.08)/.09)
      target.set(p.pos.x + cos(yaw)*x + sin(yaw)*z,leg.sole+.10,
        p.pos.z - sin(yaw)*x + cos(yaw)*z)
      leg.pose(target,yaw,0,tuck)
      if (!wrap) return 0
    }
    if (wrap) {
      const turn = clamp(atan2(across-side*.095,.22),-1,1)
      const x = across - side*.277, z = ahead-.095
      target.set(p.pos.x + cos(yaw)*x + sin(yaw)*z,kicking.sole+.10+.096*sin(PI*wrap),
        p.pos.z - sin(yaw)*x + cos(yaw)*z)
      kicking.pose(target,yaw+turn,0,wrap)
      return 0
    }
    if (!weight) return 0
    const leg = legs[side > 0 ? 0 : 1]
    const angle = clamp(atan2(across-side*.095,Math.max(ahead,.19)),-1,1)
    const x = across - .3*sin(angle)*(1-heel)
    const z = ahead - (.35-.022*smooth(ahead/.5))*cos(angle)*(1-heel) + .17*heel
    target.set(p.pos.x + cos(yaw)*x + sin(yaw)*z,leg.sole+.035+.057*smooth(weight),
      p.pos.z - sin(yaw)*x + cos(yaw)*z)
    leg.pose(target,yaw+angle*(1-heel),0,weight)
    return 0
  }
  return {get crossing(){return sweep},circle,get crouch(){return smooth(crouch)},backstep,prepare,anchor,rear,ready,get loading(){return smooth(load)}}
}
