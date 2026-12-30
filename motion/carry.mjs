import { clamp, smooth } from './legs.mjs'

const { abs, sin, cos, hypot, atan2, PI } = Math
const HZ = 60
// Match the close-control cadence in dribble/index.mjs for visual anticipation.
const controlTicks = Math.ceil(.18*HZ)
const rollDecel = 1.2

// Estimate when the runner can catch up to a low ball. A forecast only
// unweights the near boot. B02 alone decides the time and place of impact.
export function createCarry(THREE, legs) {
  const target = new THREE.Vector3()
  const plant = new THREE.Vector3()
  const skidding = new THREE.Vector3()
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
  let free, catchWeight = 0, planted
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
  /** @param {{x:number,z:number}} impact Last confirmed contact in world space.
   * @param {number} lag Seconds between the reconstructed pose and its ball sample.
   * @param {number} [fraction] Accepted time within the contact tick. */
  function prepare(p, ball, yaw, forward, lateral, ahead, across, age, reset, dribble, kicking,
    accel, rearTouch, heelTouch = false, impact, lag, fraction = 1) {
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
    const cushioning = heelTouch && !p.impact && age>1/60 && age<.4 &&
      ball.pos.y<.2 && abs(across)<.085 && ahead<0 && hypot(forward,lateral)<.3
    if (cushioning) {
      // Do not settle the opposite sole into the heel lane.
      const support = legs[Number(kicking.sign>0)]
      const heading = support.anchor(target)
      if (heading!==undefined && hypot(target.x-p.pos.x,target.z-p.pos.z)<support.reach*.5)
        support.pose(target,heading,0,1)
    }
    // When the ball runs beyond a heel cushion, step through in the
    // inside lane instead of blending back through the trailing ball.
    if (rearTouch && dribble && !p.impact && age>1/60 && age<.43 && ball.pos.y<.24) {
      const advance = smooth((age-.035)/.19)
      // Follow a slow central roll with the same heel. Retain clearance
      // for half a frame of ball travel between player samples.
      const central = heelTouch ? smooth((.5-hypot(forward,lateral))/.32)*smooth((.08-abs(across))/.035) : 0
      const trap = central*smooth((-closing-.2)/.55)*smooth((2.6+closing)/.5)*smooth((age-.074)/.098)
      const lane = kicking.sign*(.106-.036*sin(PI*advance))
      const x = lane+(across-lane)*trap
      const z = clamp(ahead+.208+.022*central-(.052+closing/120)*trap,-.34,.206)
      const rise = (.051+.079*sin(PI*advance))*(1-trap)+.032*trap
      target.set(p.pos.x + cos(yaw)*x + sin(yaw)*z,kicking.sole+rise,
        p.pos.z - sin(yaw)*x + cos(yaw)*z)
      kicking.pose(target,yaw+kicking.sign*.27*trap,0,smooth(age/.046)*(1-smooth((age-.296)/.129)))
      // When the roll crosses the central lane, plant the receiving
      // heel before releasing the opposite foot. A quicker roll needs
      // the support under the hip, clear of the ball's path.
      const slow = closing > -1
      let horizon = .17-age
      if (cushioning && !slow) {
        // Limit the crossing forecast to the next close-control opportunity.
        // A ball that reaches the other lane later still needs this heel.
        // The displayed ball can lag the event clock. Estimate elapsed time
        // from the distance rolled at mean speed, allowing ~1.2 m/s² drag.
        const travel = hypot(ball.pos.x-impact.x,ball.pos.z-impact.z)
        const velocity = Math.max(1,hypot(ball.vel.x,ball.vel.z))
        const elapsed = 2*travel/(velocity+Math.sqrt(velocity*velocity+2*rollDecel*travel))
        const remaining = Math.max(0, (controlTicks-fraction)/HZ-Math.min(age,elapsed-lag))
        const forecast = remaining*(1-.5*rollDecel*remaining/(-closing))
        horizon = Math.min(forecast, (ahead+.16)/closing)
      }
      const crossing = -kicking.sign*(across + cross*clamp(horizon,0,.10)) - .05
      if (cushioning && closing<-.20 && (!slow || ahead<-.25) && crossing>0) {
        const x = kicking.sign*.125, z = slow ? ahead+.30 : 0
        // Feather the lane boundary over half a tick of lateral travel.
        const shift = slow ? 1 : smooth(crossing / Math.max(.0005, abs(cross)/(2*HZ)))
        target.set(p.pos.x+cos(yaw)*x+sin(yaw)*z,kicking.sole,p.pos.z-sin(yaw)*x+cos(yaw)*z)
        kicking.pose(target,yaw,0,shift*smooth((age-.04)/.065))
        if (kicking.loaded) {
          const other = legs[Number(kicking.sign>0)]
          const back = ahead+.19
          target.set(p.pos.x-cos(yaw)*x+sin(yaw)*back,other.sole+.055,p.pos.z+sin(yaw)*x+cos(yaw)*back)
          const release = slow ? (age-.105)/.07 : (ahead+.34)/.19
          other.pose(target,yaw+other.sign*.27,0,smooth(release))
        }
      }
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
    // When the ball stops behind the ankle, step out beside it and
    // accept weight before the support leg releases into idle.
    if (cushioning && ahead>-.40 && hypot(ball.vel.x,ball.vel.z)<.3) {
      // A settled ball cancels any queued lift of the loaded heel.
      weight = 0
      const t = smooth((age-1/60)/.105)
      const x = across+(kicking.sign*.122-across)*t
      const z = (ahead+.210)*(1-t)+.029*sin(PI*t)+Math.max(0,ahead+.18)*t
      target.set(p.pos.x + cos(yaw)*x + sin(yaw)*z,kicking.sole+.037*(1-t)+.058*sin(PI*t),
        p.pos.z - sin(yaw)*x + cos(yaw)*z)
      kicking.pose(target,yaw+kicking.sign*(.27-.185*t),0,smooth((age-1/60)/.029)*(1-smooth((age-.34)/.06)))
      return 0
    }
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
  // On a short rolling dribble, read the side the ball is moving into
  // before the next possible touch. No command or cooldown is replicated.
  // Lift around the near side and leave room for a brush or a return pass.
  function roll(p,yaw,ahead,across,spin,age,kicking,ball,stretch,lateralSpeed) {
    planted=null
    if (age>.54 || ball.heldBy || ball.pos.y>.20 || ahead<.03) return stretch
    const c=cos(yaw), z=sin(yaw)
    const vx=ball.vel.x-p.vel.x,vz=ball.vel.z-p.vel.z
    const speed=hypot(p.vel.x,p.vel.z)
    const range=hypot(ahead,across)
    // A sprinter can run across the ball faster than the stance changes.
    // Keep each recovering ankle in its own lane, even when the previous
    // contact heading still drives the first step of a turn.
    const sprint=smooth((speed-6.25)/1.8)*smooth((.76-range)/.18)
    if (sprint) {
      for (const leg of legs) {
        if (leg===kicking && age<.045) continue
        const local=(leg.target.x-p.pos.x)*c-(leg.target.z-p.pos.z)*z
        const lane=clamp(leg.sign*local,.106,.315)
        const lift=leg.sign*local>.315 ? 1 : smooth((leg.target.y-leg.sole)/.065)
        const shift=(leg.sign*lane-local)*sprint*lift
        if (leg.sign*local>.315) {
          const rise=.115*sprint*smooth((leg.sign*local-.315)/.25)
          leg.target.y=Math.max(leg.target.y,leg.sole+rise)
        }
        leg.target.x+=shift*c
        leg.target.z-=shift*z
      }
    }
    // A long push should have a flight phase and an opposite support,
    // even if the ball stays reachable throughout. Drive that foot along
    // travel instead of along a heading captured before the turn.
    const running=smooth((speed-7.15)/1.45)*(1-smooth((range-.68)/.25))*
      (1-smooth((abs(spin)-.7)/1.2))
    if (running) {
      const other=legs[Number(kicking.sign>0)]
      const weight=running*smooth((age-.065)/.088)*(1-smooth((age-.225)/.078))
      const time=clamp(.19-age,-.05,.05)
      target.set(p.pos.x+c*other.sign*.146+p.vel.x*time,other.sole,p.pos.z-z*other.sign*.146+p.vel.z*time)
      other.pose(target,yaw,0,weight)
      // Let the heel rise as the stance leg falls behind. Blend out
      // before the next swing so a skipped frame cannot replant it.
      const off=running*smooth((age-.228)/.044)*(1-smooth((age-.294)/.055))
      other.target.y+=off*.116
    }
    const close=smooth((ahead-.23)/.12)*(1-smooth((ahead-.57)/.12))*
      (1-smooth((speed-1.6)/1.2))*(1-smooth((abs(spin)-.7)/2))
    if (close && age<.19) {
      // Walk a close ball. Set the receiving boot down inside the ball,
      // carry the other boot forward, then free the instep for a retouch.
      const plant=close*smooth((age-.017)/.035)*(1-smooth((age-.09)/.048))
      if (plant>.5) planted=kicking
      const x=kicking.sign*.093, f=.052-speed*(age-.048)
      target.set(p.pos.x+c*x+z*f,kicking.sole,p.pos.z-z*x+c*f)
      kicking.pose(target,yaw,0,plant)
      const other=legs[Number(kicking.sign>0)]
      const advance=clamp((age-.043)/.101,0,1)
      const lead=.14+(.147-age)*speed
      const lift=.085*sin(PI*advance)**2
      target.set(p.pos.x-c*x+z*lead,other.sole+lift,p.pos.z+z*x+c*lead)
      other.pose(target,yaw,0,close*smooth(advance*1.35))
    }
    // Cutting across the roll can keep the ball-side leg busy through
    // two short strokes. Plant the other foot along the actual travel
    // direction, then let its world lock support the turn.
    const curve=Math.max(abs(spin)*.31,abs(lateralSpeed))
    const accept=smooth((curve-.65)/1.5)*smooth((speed-1.6)/1.6)*smooth((5.7-speed)/1.55)
    if (accept && range<.74 && abs(across)>.095) {
      const other=legs[Number(across>0)]
      if (other!==kicking || age>.065) {
        // Do not aim a drop step through the ball as the pelvis turns.
        const x=other.sign*.146-clamp(lateralSpeed*.052,-.09,.09)*smooth((speed-3.5)/.9)
        target.set(p.pos.x+c*x+p.vel.x*.052,other.sole,p.pos.z-z*x+p.vel.z*.052)
        other.pose(target,yaw,0,accept)
      }
    }
    if (age<.045) return stretch
    // When a straight roll lasts longer than the first swing, land
    // under the moving hip before starting the next reach. Constrain()
    // captures the actual touchdown and keeps it fixed through stance.
    const release=.335-.034*smooth((-(vx*z+vz*c)-.45)/.28)
    const support=smooth((age-.212)/.065)*(1-smooth((age-release)/.032))*
      (1-smooth((speed-6.3)/1.5))*smooth((speed-4.1)/1.28)*smooth((ahead-.37)/.09)*(1-smooth((ahead-.58)/.10))*
      (1-smooth((abs(across)-.25)/.1))*(1-smooth(abs(spin)/2))
    if (support>.5) planted=kicking
    if (support>0) {
      const along=.184-(age-.27)*speed
      const x=kicking.sign*.093
      target.set(p.pos.x+c*x+z*along,kicking.sole,p.pos.z-z*x+c*along)
      kicking.pose(target,yaw,0,support)
    }
    // When cutting across a sprint roll, take the next load on the
    // opposite foot. Aim ahead of travel and brake into a short plant.
    const cutting=smooth((abs(spin)-1.9)/1.4)*smooth((abs(lateralSpeed)-1.7)/1.5)
    const overtaking=smooth((.33-ahead)/.12)*(1-smooth(abs(spin)/2))
    const bracing=Math.max(cutting,overtaking)*smooth((speed-6.2)/1.0)*smooth((age-.205)/.065)*
      smooth((abs(across)-.04)/.065)*(1-smooth((range-.70)/.13))
    if (bracing) {
      const other=legs[Number(across>0)]
      const x=other.sign*.146
      const t=clamp(.325-age,-.034,.036)
      target.set(p.pos.x+c*x+p.vel.x*t,other.sole,p.pos.z-z*x+p.vel.z*t)
      other.pose(target,yaw,0,bracing)
    }
    const landing=smooth((age-.353)/.068)*smooth((speed-4.1)/1.28)*
      smooth((ahead-.37)/.09)*(1-smooth((ahead-.55)/.12))*(1-smooth(abs(spin)/2))
    if (landing>0 && abs(across)>.095) {
      const other=legs[Number(across>0)]
      const x=other.sign*.146
      target.set(p.pos.x+c*x+p.vel.x*.04,other.sole,p.pos.z-z*x+p.vel.z*.04)
      other.pose(target,yaw,0,landing)
    }
    if (age>.25 && abs(across)<.06 && speed>3 && ahead>.3 && ahead<.78) {
      const side=cos(2*PI*(p.stride+speed*(.04-.023*sprint)/(1.2+.34*speed)))>0 ? -1 : 1
      const leg=legs[Number(side<0)]
      target.set(p.pos.x+c*side*.088+z*(ahead-.33),leg.sole+.132,p.pos.z-z*side*.088+c*(ahead-.33))
      leg.pose(target,yaw,0,smooth((age-.25)/.057))
    }
    // Where the hips are already pivoting but the runner is still
    // sliding laterally, cushion from beside the ball. A direct plant
    // would leave the recovering foot behind the centre of mass.
    const skid=smooth((abs(lateralSpeed)-2.7)/1.6)*smooth((abs(across)-.07)/.12)*
      smooth((age-.21)/.05)*smooth((speed-6)/.9)*(1-smooth((range-.68)/.12))
    const weight=Math.max(skid,(1-support)*(1-close*(1-smooth((age-.094)/.06)))*smooth((age-.075)/.093)*(1-smooth((age-.238)/.095))*
      (1-smooth((range-.66)/.09))*(1-smooth((hypot(vx,vz)-2.4)/1.8)))
    if (!weight) return stretch
    const time=clamp(.19-age,.050*sprint*smooth(abs(spin)/3),.082)
    const lane=across+time*(vx*c-vz*z-ahead*spin)
    const side=abs(lane)>.05 ? Math.sign(lane) : abs(spin)>2 ? (sprint>.5 ? -1 : 1)*Math.sign(spin) :
      cos(2*PI*(p.stride+speed*time/(1.2+.34*speed)))>0 ? -1 : 1
    const leg=legs[Number(side<0)]
    const turn=smooth((abs(spin)-1.4)/2.6)
    const trap=turn*(1-smooth((abs(across)-.314)/.087))*smooth((speed-.65)/1.2)*(1-smooth((ahead-.36)/.23))
    const angle=clamp(atan2(across-side*.095,Math.max(ahead,.19)),-.92,.92)
    const lateral=side*Math.max(.095,side*across-.21*side*sin(angle))+.13*side*trap
    const open=smooth((ahead-.49)/.12)*smooth((speed-4)/1.42)*(1-smooth((abs(ball.vel.x*c-ball.vel.z*z)-.6)/1.8))
    const x=lateral + open*(side*.079-lateral)
    const f=ahead-.23+(.21+.08*smooth((ahead-.32)/.1))*trap+.16*open
    target.set(p.pos.x+c*x+z*f,leg.sole+.162-.01*open+.058*trap,p.pos.z-z*x+c*f)
    if (skid) {
      const along=ahead-.22
      const wide=side*Math.max(.132,side*across*.72)
      skidding.set(p.pos.x+c*wide+z*along,leg.sole+.162,p.pos.z-z*wide+c*along)
      target.lerp(skidding,skid)
    }
    if (running && leg===kicking) {
      const fold=running*(1-smooth((abs(lateralSpeed)-2.4)/1.4))*smooth((age-.10)/.05)*(1-smooth((age-.186)/.104))
      target.x-=z*.32*fold
      target.z-=c*.32*fold
      target.y+=.078*fold
    }
    leg.pose(target,yaw+angle*(1-open)-side*.14*open,0,weight)
    return Math.max(stretch,weight*.94*smooth((speed-3)/2)*smooth((ahead-.35)/.2))
  }
  // Under hard braking the pelvis turns ahead of travel. Roll over
  // a close ball with the outside foot ready to block its forward path.
  function brake(p,yaw,ahead,across,lateral,age,contact) {
    if (!contact.running) return
    const c=cos(yaw),z=sin(yaw)
    const forward=p.vel.x*z+p.vel.z*c
    // Reversing past the ball, recover the heel inside its path.
    if (ahead<0 && across*lateral<0 && forward<0 && abs(across)>.12) {
      const side=Math.sign(across)
      const leg=legs[Number(side<0)]
      const carry=smooth((age-.075)/.075)*(1-smooth((age-.18)/.06))*
        smooth(-forward/.9)*smooth((abs(across)-.12)/.08)*(1-smooth((hypot(ahead,across)-.3)/.1))
      const x=side*.09, f=ahead-.18
      target.set(p.pos.x+c*x+z*f,leg.sole+.162,p.pos.z-z*x+c*f)
      leg.pose(target,yaw,0,carry)
    }
    if (forward<0 && ahead>.15 && abs(across)<.16 && age>.04 && age<.24) {
      // As travel reverses, unthread the outside ankle before stepping
      // back into the new lane, keeping the instep on its own side.
      const leg=legs[Number(lateral<0)]
      const weight=smooth((-forward)/.72)*smooth((age-.04)/.07)*(1-smooth((age-.17)/.07))*
        (1-smooth((ahead-.31)/.13))*(1-smooth((abs(across)-.095)/.065))
      const x=leg.sign*.175, f=ahead-.22
      target.set(p.pos.x+c*x+z*f,leg.sole+.162,p.pos.z-z*x+c*f)
      leg.pose(target,yaw,0,weight)
    }
    if (Math.max(contact.cycle,contact.previousCycle||0)<=1.8) return
    const speed=hypot(p.vel.x,p.vel.z)
    const pressure=smooth((abs(lateral)-.74*speed)/(.11*speed+.01))*smooth((abs(lateral)-3)/.6)*
      smooth((age-.06)/.077)*(1-smooth((age-.2)/.06))*(1-smooth((hypot(ahead,across)-.38)/.09))
    if (ahead>.11 && across*lateral<0 && abs(across)<.115 && abs(lateral)>.8*speed && age>1/60) {
      const transfer=smooth((.115-abs(across))/.048)*smooth((age-.056)/.08)*(1-smooth((age-.204)/.066))*
        smooth((abs(lateral)-.8*speed)/(.11*speed+.01))*(1-smooth((ahead-.28)/.1))
      if (transfer) {
        for (const leg of legs) {
          const inside=leg.sign*lateral<0
          const x=leg.sign*(inside ? .055 : .142)
          const f=inside ? ahead-.02 : ahead-.205
          target.set(p.pos.x+c*x+z*f,leg.sole+(inside ? .196 : .01),p.pos.z-z*x+c*f)
          leg.pose(target,yaw,0,transfer)
        }
        return
      }
    }
    if (!pressure) return
    const side=abs(across)>.05 ? Math.sign(across) : Math.sign(lateral)
    const other=legs[Number(side>0)]
    const accept=pressure*smooth((age-.05)/.05)
    if (accept>0 && side*lateral>0) {
      const offset=side*.178
      target.set(p.pos.x-c*offset+z*.037,other.sole,p.pos.z+z*offset+c*.037)
      other.pose(target,yaw,0,accept)
    }
    const leg=legs[Number(side<0)]
    const x=side*Math.max(.108,side*across*.67)+side*.08*smooth((4.9-speed)/.8)
    const f=ahead+.14-.4*smooth((.12-ahead)/.18)-.066*smooth((4.8-speed)/.8)
    target.set(p.pos.x+c*x+z*f,leg.sole+.162,p.pos.z-z*x+c*f)
    leg.pose(target,yaw,0,pressure)
  }
  return {brake,roll,get planted(){return planted},get crossing(){return sweep},circle,get crouch(){return smooth(crouch)},backstep,prepare,anchor,rear,ready,get loading(){return smooth(load)}}
}
