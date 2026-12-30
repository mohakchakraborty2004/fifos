import {clamp,smooth} from './legs.mjs'
const {abs,sin,cos,hypot,sign} = Math

// Unload the near boot for a loose ball on the flank. Forecast preparation
// only. The accepted touch still owns the final orientation and tangent point.
export function createReach(THREE,legs) {
  const target = new THREE.Vector3()
  const brace = new THREE.Vector3()
  let braceYaw, stepping, plantYaw
  const plant = new THREE.Vector3()
  const extended = new THREE.Vector3()
  let extendedYaw
  const stance = new THREE.Vector3()
  /** @type {{sign:number, elapsed:number, duration:number, width:number, yaw:number} | undefined} */
  let opening
  let advance = 0
  let recover = 0, releaseLoad = 0
  const recoveryFrom = new THREE.Vector3()
  let tail = 0, openingHip = 0, flank = 0
  const outside = new THREE.Vector3()
  let side = 0, wide = 0, hook = 0
  /** @param {import('../contracts/index.mjs').Touch | undefined} pending
   * @param {boolean} canLoad */
  function approach(p,s,yaw,ahead,across,spin,speed,contact,age,reset,dt=0,pending,canLoad) {
    const ball = s.ball
    if (opening) {
      opening.elapsed += dt
      if (opening.elapsed>opening.duration) opening=undefined
    }
    const a = abs(across), dir = sign(across)
    const vx = ball.vel.x-p.vel.x,vz = ball.vel.z-p.vel.z
    const cross = vx*cos(yaw)-vz*sin(yaw)
    const forward = vx*sin(yaw)+vz*cos(yaw)
    const low = ball.pos.y < .24 && !ball.heldBy && !p.keeper
    if (reset) stepping = opening = undefined
    if (reset || p.impact?.kind==='slide' || p.impact?.kind==='fall') {
      recover=tail=openingHip=0
      wide = hook = advance = 0
      extendedYaw = undefined
      return
    }
    const free = low && (age>.36 || contact?.missed || contact?.kind==='dribble')
    const range = hypot(ahead,across)
    // A remote player can begin opening the hip while turning across an
    // incoming roll. Until confirmation use just the displayed approach.
    // Exclude opponents projected into the receiving lane before landing.
    const closing = -(forward*ahead+across*cross)/Math.max(.05,range)
    const widePass = pending && pending.foot===(dir<0?'R':'L') && pending.pos.y<.2 &&
      hypot(pending.pos.x-p.pos.x,pending.pos.z-p.pos.z)>legs[0].reach &&
      dir*((pending.pos.x-p.pos.x)*cos(yaw)-(pending.pos.z-p.pos.z)*sin(yaw))>.45
    const roll = ahead<-.25 && speed<1 && hypot(forward,cross)*.11<.68 &&
      s.possession==null && range>1+closing*.08
    const turningIn = canLoad && !recover && range>legs[0].reach*1.08 && free && !p.impact &&
      speed<2 && spin*dir>4 && range<1.68 && (openingHip || widePass || roll) &&
      ahead<.3 && a>.55 && closing>3 && abs(across*forward-ahead*cross)<.8*hypot(cross,forward) &&
      (!openingHip || flank===dir) && !s.players.some(/** @param {import('../contracts/index.mjs').Player} q */ q=>{
        if (q.red || q.team===p.team) return false
        const lead = clamp((range-.78)/closing,0,.17)
        const dx = q.pos.x-p.pos.x+(q.vel?.x??0)*lead
        const dz = q.pos.z-p.pos.z+(q.vel?.z??0)*lead
        const x = ball.pos.x-p.pos.x, z = ball.pos.z-p.pos.z
        return hypot(dx,dz)<1.45 && dx*x+dz*z>0 && abs(dx*z-dz*x)<range*.62
      })
    const send = contact?.foot && contact?.side===flank && age<.06
    if (turningIn) flank = dir
    if (age<.06 || p.impact) recover = 0
    // On a miss or interruption, bring the free leg back from its actual
    // position on a short arc. Preserve the opposite ankle until landing.
    if (!recover && openingHip>.03 && !turningIn && age>.4 && !p.impact) {
      const foot = legs[Number(flank<0)]
      recoveryFrom.copy(outside)
      foot.land(recoveryFrom,0)
      releaseLoad = openingHip
      recover = dt
    } else if (recover) recover += dt
    const u = clamp(recover/.175,0,1)
    const want = turningIn ? smooth((1.68-range)/.70) : send ? openingHip : 0
    openingHip += clamp(want-openingHip,-dt*5.2,dt*10)
    if (recover) openingHip = releaseLoad*(1-smooth(u))
    tail = openingHip || recover ? .15 : Math.max(0,tail-dt)
    if ((openingHip || recover) && (!contact?.foot || age>.4)) {
      const leg = legs[Number(flank<0)]
      const other = legs[Number(flank>0)]
      const heading = other.anchor(target)
      if (heading!==undefined) {
        const hold = recover && u<1 && releaseLoad>.65
        other.pose(target,heading,0,hold ? 1 : smooth(openingHip/.50))
      } else {
        target.copy(other.target).setY(other.sole)
        other.pose(target,yaw+other.sign*.125,0,smooth(openingHip/.40))
      }
      if (turningIn) {
        const x = flank*Math.min(a+.045,leg.reach*1.175), z = Math.max(ahead+.187,-.055)
        outside.set(p.pos.x+x*cos(yaw)+z*sin(yaw),leg.sole+.093,p.pos.z-x*sin(yaw)+z*cos(yaw))
      }
      if (recover) {
        const blend = smooth(u)
        const x = flank*leg.reach*.15, z = .215
        const w = 1-smooth((recover-.25)/.105)
        target.set(p.pos.x+x*cos(yaw)+z*sin(yaw),leg.sole,p.pos.z-x*sin(yaw)+z*cos(yaw))
        target.lerp(recoveryFrom,1-blend)
        target.y += .065*sin(Math.PI*u)**2
        leg.pose(target,yaw+flank*(.92-.81*blend),0,w*smooth(releaseLoad/.66))
        if (!w) recover = 0
      } else leg.pose(outside,yaw+flank*.92,0,openingHip)
    }
    const loose = free && s.possession==null && speed<2 && a>.54 && range<1.04 &&
      ahead<-.20 && ahead>-.64 && hypot(cross,forward)<3.1
    // A quick pivot can turn a trailing ball into a lateral strike.
    // Open the near hip as the free boot comes around the support side.
    const wrapAround = free && age>.15 && (s.possession===p.team || wide>0) &&
      speed<1.6 && spin*dir>4 && ahead<-.25 && range<1 && a>.22 && a<.82 &&
      contact?.kind==='dribble'
    const turning = free && speed>1.8 && contact?.kind==='dribble' && dir*spin < -2 &&
      a>.45 && range<.83 && ahead<.16 && ahead>-.49
    if (turning && !hook) {
      const support = legs[Number(dir>0)]
      brace.set(p.pos.x - dir*.078*cos(yaw)+p.vel.x*.061, support.sole,
        p.pos.z + dir*.078*sin(yaw)+p.vel.z*.061)
      braceYaw = yaw
    }
    if (loose || turning || wrapAround) side = dir
    wide = clamp(wide+(wrapAround ? .21 : loose ? .135 : -.095),0,1)
    hook = clamp(hook+(turning ? .185 : -.125),0,1)
    // When pressed from behind, release the trailing support early and
    // step under the hips. Fix the new plant in world space through the cut.
    if (contact?.kind==='dribble' && age<.35 && speed>1.8 && !contact.running) {
      const other = legs[Number(dir>0)]
      if (!stepping && a>.4 && ahead>0 && s.players.some(q=>{
        if (q.team===p.team || q.red) return false
        const x=q.pos.x-p.pos.x, z=q.pos.z-p.pos.z
        return hypot(x,z)<.82 && x*sin(yaw)+z*cos(yaw)<-.28
      })) {
        stepping = {tick:s.tick,leg:other}
        const width = other.sign*.185
        plant.set(p.pos.x + width*cos(yaw)+.145*p.vel.x,other.sole,
          p.pos.z - width*sin(yaw)+.145*p.vel.z)
        plantYaw = yaw+other.sign*.15
      }
    }
    if (stepping) {
      const t = (s.tick-stepping.tick)/6
      const leg = stepping.leg
      if (contact?.kind!=='dribble' || t>3 || p.impact?.kind==='fall') stepping = undefined
      else {
        leg.pose(plant,plantYaw,0,smooth(t)*(1-smooth(t-2)))
        leg.target.y += .094*sin(Math.PI*clamp(t,0,1))
      }
    }
    // A missed challenge carries the defender towards the opponent.
    // Shorten the free step before the sole loads in the occupied lane.
    if (contact?.missed && contact.kind==='tackle' && age<.4) {
      for (const q of s.players) {
        if (q.team===p.team || q.red) continue
        const x=q.pos.x-p.pos.x,z=q.pos.z-p.pos.z
        const gap=hypot(x,z)
        if (gap>=1.15 || x*sin(yaw)+z*cos(yaw)<.18) continue
        for (const leg of legs) {
          const point = leg.target
          const lead = (point.x-p.pos.x)*sin(yaw)+(point.z-p.pos.z)*cos(yaw)
          const shrink = smooth((1.15-gap)/.46)*Math.max(0,lead-.07)
          point.x -= shrink*sin(yaw)
          point.z -= shrink*cos(yaw)
        }
      }
    }
    const elapsed = s.tick-p.impact?.tick
    const impact = elapsed>=0 && elapsed<p.impact.durationTicks ? p.impact : undefined
    // Catch a backwards stumble on a narrower base while the far boot
    // is still airborne. Never move a settled support towards the ball.
    if (impact?.kind==='stumble' && contact?.missed && a>.42 && range<.96) {
      const leg = legs[Number(dir>0)]
      const force = -(impact.dx*sin(yaw)+impact.dz*cos(yaw))
      const weight = smooth(force)*smooth((s.tick-impact.tick+1)/2)
      const inward = .082*weight*dir
      leg.target.x += inward*cos(yaw)
      leg.target.z -= inward*sin(yaw)
    }
    // Draw the unloaded boot back under a runner pushed backwards.
    if (impact?.kind==='pressure' && contact?.tick!==s.tick) {
      const along = p.vel.x*sin(yaw)+p.vel.z*cos(yaw)
      const push = -(impact.dx*sin(yaw)+impact.dz*cos(yaw))
      const weight = smooth(push)*smooth(-along)*smooth((s.tick-impact.tick+1)/2)
      for (const leg of legs) {
        const step = weight*smooth((leg.target.y-leg.sole)/.06)*.103
        leg.target.x -= step*sin(yaw)
        leg.target.z -= step*cos(yaw)
      }
    }
    // Slow turning steps have time to follow the ball across the body.
    // Leave fast inbound passes to the trajectory-based reception solver.
    const tracking = free && hypot(forward,cross)<4
    const intercept = tracking && ahead>.72 && ahead<1.1 && a<.6 && spin*dir>3 &&
      forward<0 && speed<2.5
    advance = clamp(advance+(intercept ? .2 : -.14),0,1)
    if (contact?.tick===s.tick) extendedYaw = undefined
    if (recover || openingHip || !free || contact?.tick===s.tick) return

    // Close the step under the far hip while turning across a loose ball.
    // The leg solver captures this landing and holds it through the strike.
    const facingBall = tracking && dir*spin>3 && ahead>.15 && ahead<1.12 && range<1.19
    const pivoting = contact?.kind==='dribble' && dir*spin < -4 && ahead<0 &&
      range<.65 && speed<2 && age>.07 && age<.4
    if (pivoting || wrapAround || (facingBall && speed<2.5 && s.possession==null && age>.4)) {
      const other = legs[Number(dir>0)]
      const weight = pivoting ? smooth((age-.07)/.06)*smooth((.4-age)/.12)*smooth((.65-range)/.18)
        : wrapAround ? smooth(wide*1.6) : smooth((ahead-.15)/.35)
      const lead = spin*clamp(a*.12,0,.08)
      if (!pivoting && !wrapAround) {
        const heading = yaw+lead
        target.set(p.pos.x+cos(heading)*other.sign*.15+sin(heading)*.09,other.sole,
          p.pos.z-sin(heading)*other.sign*.15+cos(heading)*.09)
      } else target.copy(other.target).setY(other.sole)
      // Lead the pivot but stop adding yaw as the ball centres.
      other.pose(target,yaw+other.sign*.14+lead,0,weight)
    }

    const leg = legs[Number(dir<0)]
    function reach(x,z,rise,angle,amount) {
      target.set(p.pos.x + cos(yaw)*dir*x + sin(yaw)*z,leg.sole+rise,
        p.pos.z - sin(yaw)*dir*x + cos(yaw)*z)
      if (loose || wrapAround) {
        extended.copy(target)
        extendedYaw = yaw+dir*angle
      }
      leg.pose(target,yaw+dir*angle,0,amount)
    }
    if (wrapAround) {
      reach(Math.min(.45,a),Math.max(-.56,ahead+.045),.092,.87,smooth(wide))
    } else if (loose) {
      const stretch = smooth((a-.685)/.119)
      reach(Math.min(.88,a+.044*stretch),ahead+.22,.143-.096*stretch,.86+.13*stretch,smooth(wide))
    } else if (wide>0 && extendedYaw !== undefined && age>.15) {
      // Retain the last world-space goal through withdrawal. A loose
      // ball leaving reach must not send the ankle straight back to gait.
      legs[Number(side<0)].pose(extended,extendedYaw,0,smooth(wide))
    } else if (turning) {
      reach(a-.24,Math.max(-.61,ahead-.28),.13,.79,smooth(hook))
      const support = legs[Number(dir>0)]
      const weight = smooth(hook*1.35)
      support.pose(brace,braceYaw,0,weight)
      if (stepping) support.target.y += .036*sin(Math.PI*weight)
    } else if (ahead<-.46 && a<.26 && forward>5 && abs(cross)<3) {
      // When a fast ball approaches a stationary heel from behind, its
      // current side can change mid-step. Use the projected receiving lane.
      const phase = cos(2*Math.PI*p.stride)
      const reachBack = .36+.10*p.balance+.09*abs(phase)
      const eta = (-ahead-reachBack)/forward
      const lane = across + cross*clamp(eta,0,.24)
      if (low && !impact && speed<.6 && abs(lane)<.05 && abs(cross)<1.6 && eta<.24) {
        const heel = legs[Number(phase>=0)]
        const other = legs[Number(phase<0)]
        const c = cos(yaw), z = sin(yaw)
        const anchor = other.anchor(target)
        // With time and both soles loaded, take a small widening step
        // before unloading the receiving heel. Otherwise keep the plant.
        if (anchor!==undefined && heel.loaded && !opening && eta>.13) {
          const width = other.sign*((target.x-p.pos.x)*c-(target.z-p.pos.z)*z)
          if (width>.08 && width<.155 && hypot(target.x-p.pos.x,target.z-p.pos.z)<.22) {
            opening = {sign:other.sign,elapsed:0,duration:Math.min(.10,eta-.065),width:.18-width,yaw:anchor}
            stance.copy(target)
          }
        }
        if (opening && opening.sign===other.sign) {
          const u = clamp(opening.elapsed/opening.duration,0,1)
          const shift = other.sign*opening.width*smooth((u-.15)/.7)
          target.set(stance.x+c*shift,other.sole+.042*sin(Math.PI*u),stance.z-z*shift)
          other.pose(target,opening.yaw,0,1)
        } else if (anchor!==undefined && hypot(target.x-p.pos.x,target.z-p.pos.z)<other.reach*.5) {
          other.pose(target,anchor,0,1)
        } else if (!other.loaded) {
          const width = other.sign*((other.target.x-p.pos.x)*c-(other.target.z-p.pos.z)*z)
          const shift = other.sign*Math.max(0,.177-width)*smooth((1.69+ahead)/.64)
          other.target.x += shift*c
          other.target.z -= shift*z
        }
        const x = heel.sign*.085
        target.set(p.pos.x+c*x-z*.258,heel.sole+.080,p.pos.z-z*x-c*.258)
        heel.pose(target,yaw+heel.sign*.14,0,smooth((1.34+ahead)/.72))
      } else if (forward>7) reach(.14,-.34,.062,.28,smooth((1.23+ahead)/.73))
    } else if (contact?.kind==='dribble' && age<.10 && a>.44 && ahead<0 &&
        ahead>-.32 && speed<1.6 && spin*dir>3) {
      reach(a-.19,ahead-.18,.088,.85,smooth(age/.054))
    } else if (a>.54 && a<1.4 && dir*cross < -5 && abs(ahead)<.36 && speed<2) {
      reach(.33,ahead-.18,.095,.85,smooth((1.38-a)/.76))
    } else if (intercept) {
      const centre = smooth((.6-a)/.35)
      reach(a*.42,Math.min(.6,ahead-.33),.083,.12,centre)
    } else if (ahead>.8 && ahead<1.4 && forward<-3 && forward>-7 && a<.17) {
      reach(.09,ahead-.48,.08,.08,smooth((1.34-ahead)/.43))
    }
  }
  function load(hips) {
    const lunge = smooth(wide), pivot = smooth(hook)
    hips.position.x += side*(.224*lunge+.055*pivot)
    hips.position.z -= .085*lunge+.085*pivot
    hips.position.y -= .147*lunge+.087*pivot+.048*smooth(advance)
    hips.position.x += (flank*.276-hips.position.x)*openingHip
    hips.position.z += (.085-hips.position.z)*openingHip
    hips.position.y += (.745*legs[0].reach+.065-hips.position.y)*openingHip
  }
  return {approach,load,
    get retreat() { return recover>0 },
    get bank() { return openingHip*flank },
    get tail() { return tail },
    get flank() { return openingHip>.01 ? flank : 0 }}
}
