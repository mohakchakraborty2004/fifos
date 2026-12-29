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
  let advance = 0
  let side = 0, wide = 0, hook = 0
  function approach(p,s,yaw,ahead,across,spin,speed,contact,age,reset) {
    const ball = s.ball
    const a = abs(across), dir = sign(across)
    const vx = ball.vel.x-p.vel.x,vz = ball.vel.z-p.vel.z
    const cross = vx*cos(yaw)-vz*sin(yaw)
    const forward = vx*sin(yaw)+vz*cos(yaw)
    const low = ball.pos.y < .24 && !ball.heldBy && !p.keeper
    if (reset) stepping = undefined
    if (reset || p.impact?.kind==='slide' || p.impact?.kind==='fall') {
      wide = hook = advance = 0
      extendedYaw = undefined
      return
    }
    const free = low && (age>.36 || contact?.missed || contact?.kind==='dribble')
    const range = hypot(ahead,across)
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
      brace.set(p.pos.x - dir*.17*cos(yaw)+p.vel.x*.078, support.sole,
        p.pos.z + dir*.17*sin(yaw)+p.vel.z*.078)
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
    // Slow turning steps have time to follow the ball across the body.
    // Leave fast inbound passes to the trajectory-based reception solver.
    const tracking = free && hypot(forward,cross)<4
    const intercept = tracking && ahead>.72 && ahead<1.1 && a<.6 && spin*dir>3 &&
      forward<0 && speed<2.5
    advance = clamp(advance+(intercept ? .2 : -.14),0,1)
    if (contact?.tick===s.tick) extendedYaw = undefined
    if (!free || contact?.tick===s.tick) return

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
    } else if (ahead<-.46 && a<.26 && forward>7 && abs(cross)<3) {
      reach(.14,-.34,.062,.28,smooth((1.23+ahead)/.73))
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
  }
  return {approach,load}
}
