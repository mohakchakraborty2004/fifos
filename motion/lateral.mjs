import { clamp, smooth } from './legs.mjs'
import { createStrike } from './strike.mjs'

const { sin, cos, atan2, PI } = Math
const tick = 1/60

/**
 * @typedef {ReturnType<typeof import('./legs.mjs').createLeg>} Leg
 * @typedef {import('../contracts/index.mjs').V3} V3
 * @typedef {import('../contracts/index.mjs').State} State
 * @typedef {{leg:Leg,support:Leg,sign:number}} Pair
 */

/** Prepare for an unclaimed roll across the body. The forward reception
 * solver handles balls coming down the player's line of sight.
 * @param {{Vector3:new()=>import('./throw.mjs').Vector}} THREE
 * @param {Parameters<typeof createStrike>[1]} root
 * @param {Leg[]} legs */
export function createLateralReception(THREE,root,legs) {
  // A speculative tangent must never replace a confirmed strike's anchor.
  const preview = createStrike(THREE,root)
  const mark = new THREE.Vector3(), centre = new THREE.Vector3()
  const surface = new THREE.Vector3(), ankle = new THREE.Vector3()
  /** @type {(Pair & {weight:number}) | undefined} */
  let approach
  /** @type {(Pair & {age:number}) | undefined} */
  let recovery
  /** @type {Leg | undefined} */
  let plant
  /** @type {Leg | undefined} */
  let swing
  let earlyRelease = false
  let side = 0, settle = 0

  /** @param {Leg} leg */
  function lock(leg) {
    const yaw = leg.anchor(mark)
    if (yaw!==undefined) leg.pose(mark,yaw,0,1)
  }

  /** @param {State} s @param {{x:number,z:number}} pos
   * @param {number} yaw @param {number} spin @param {number} speed
   * @param {number} front @param {number} across @param {number} forward @param {number} lateral
   * @param {number} lag @param {number} dt @param {boolean} enabled @param {boolean} reset
   * @param {boolean} strike @param {Leg | null | undefined} receiving @param {number} age */
  function sample(s,pos,yaw,spin,speed,front,across,forward,lateral,lag,dt,enabled,reset,strike,receiving,age) {
    swing = plant = undefined
    if (!receiving || age<=tick || reset || !enabled) earlyRelease = false
    if (!enabled || reset || strike) {
      approach = recovery = undefined
      settle = 0
      if (reset || !enabled) side = 0
    }
    if (!enabled) return
    const c = cos(yaw), sn = sin(yaw)
    // After cushioning into a turn, let the receiving foot take the load
    // while the other leg comes through. Never swap the confirmed foot.
    if (receiving && receiving.sign===side && age<.20 && spin*side>3 && speed<3.2) {
      // When the turn has already unloaded the trailing foot, bring it
      // under the hip before it has to swing across the new heading.
      // A late release has a shorter path and retains its gait timing.
      const trail = legs[Number(side>0)]
      if (!trail.loaded && age>.024 && age<.139) {
        if (age<.065) earlyRelease = true
        if (earlyRelease) {
          swing = trail
          const gain = smooth((age-.016)/.083)*(1-smooth((age-.093)/.045))
          mark.set(pos.x-c*side*.155,trail.sole+.092,pos.z+sn*side*.155)
          trail.pose(mark,yaw-side*.1,0,gain*.65)
        }
      }
      const weight = smooth((age-.030)/.105)
      if (weight>.95) plant = receiving
      if (receiving.loaded) lock(receiving)
      else {
        mark.set(pos.x+c*side*.16,receiving.sole,pos.z-sn*side*.16)
        receiving.pose(mark,yaw+side*.15,0,weight)
      }
      if (weight>.25 && weight<.9) receiving.target.y += .018
      return
    }
    side = 0
    if (strike) return
    settle = Math.max(0,settle-dt)
    const {pos:ball,vel:v} = s.ball
    const rolling = s.phase==='live' && s.possession==null && !s.ball.heldBy && ball.y<.15 && Math.abs(v.y)<.9
    if (!approach && !recovery && !rolling) return

    // First intersection of the relative velocity ray with the control
    // radius. Require at least four steps to unload without snapping.
    const cross = v.x*c-v.z*sn-lateral, along = v.x*sn+v.z*c-forward
    const speed2 = cross*cross+along*along
    const closing = -(across*cross+front*along)
    const radius = Math.min(.685,legs[0].reach*.84)
    const disc = closing*closing-speed2*(front*front+across*across-radius*radius)
    const eta = disc>0 && closing>0 ? Math.max(0,(closing-Math.sqrt(disc))/speed2) : Infinity
    const rate = Math.abs(cross)
    // Both the runner's forward travel and the distance closed along
    // that axis must justify a step. Reject a rapidly rotating forecast.
    if (!recovery && !approach && rolling && speed<3.6 && front>.14 &&
        eta>4*tick && eta<.128 && Math.min(forward,-along)*eta>radius*.12 && Math.abs(spin)*eta<.6 &&
        cross*across<0 && Math.abs(across+cross*eta)>.24 &&
        rate>4.8 && rate<9.5 && Math.abs(along)<rate*.55 && Math.abs(v.x*sn+v.z*c)<rate*.35) {
      const leg = legs[Number(across<0)]
      approach = {leg,support:legs[Number(across>0)],sign:leg.sign,weight:0}
    }

    if (approach) {
      const {leg,support,sign} = approach
      const keep = rolling && eta<.16 && across*sign>.14 && cross*sign<0 && rate>3
      if (!keep) {
        settle = .21
        if (!recovery && approach.weight>.3) recovery = {leg,support,sign,age:0}
      }
      approach.weight = clamp(approach.weight+(keep ? 1 : -1)*dt*10,0,1)
      if (!approach.weight) approach = undefined
      else {
        side = sign
        const w = smooth(approach.weight)
        if (keep) {
          const x = across+cross*eta, z = front+along*eta
          centre.set(ball.x+v.x*(eta-lag),ball.y,ball.z+v.z*(eta-lag))
          const bearing = yaw+atan2(x,z)
          surface.copy(centre)
          surface.x -= sin(bearing)*.11
          surface.z -= cos(bearing)*.11
          const turn = spin*clamp(eta,tick,.041)
          const lead = Math.max(tick-eta,0)
          const dx = x-lead*lateral, dz = z-lead*forward
          const heading = yaw+turn+atan2(dx*cos(turn)-dz*sin(turn)-sign*.095,dz*cos(turn)+dx*sin(turn))
          preview.place(leg,centre,surface,heading)
          const angle = preview.sweep(ankle,leg,0)
          ankle.y += .07*sin(PI*w)
          leg.pose(ankle,angle,0,w)
        } else {
          mark.set(pos.x+c*.155*sign+sn*.12,leg.sole+.060*w,pos.z-sn*.155*sign+c*.12)
          leg.pose(mark,yaw,0,w)
        }
        if (support.loaded) lock(support)
        else {
          const f = clamp(forward*.105,.07,.29)
          mark.set(pos.x-c*sign*.13+sn*f,support.sole,pos.z+sn*sign*.13+c*f)
          support.pose(mark,yaw,0,smooth(approach.weight*2))
        }
      }
    }

    // An intercepted or stopped roll gets a short balance step. Put the
    // raised foot down clear of the ball before releasing the old support.
    if (recovery) {
      const {leg,sign,support} = recovery
      recovery.age += dt
      const t = recovery.age
      if (t<.12 && !leg.loaded && support.loaded) lock(support)
      if (leg.loaded) lock(leg)
      else {
        const f = clamp(forward*.065,-.1,.12)
        mark.set(pos.x+c*sign*.15+sn*f,leg.sole+.060*(1-smooth(t/.087)),pos.z-sn*sign*.15+c*f)
        if (mark.distanceTo(ball)>.35) leg.pose(mark,yaw+sign*.1,0,1)
      }
      if (speed<1.6 && leg.loaded && !support.loaded && t>.12) {
        mark.set(pos.x-c*sign*.17,support.sole,pos.z+sn*sign*.17)
        if (mark.distanceTo(ball)>.35) support.pose(mark,yaw-sign*.12,0,smooth((t-.12)/.12))
      }
      if (t>.36 || (t>.17 && (speed>2.2 || (support.loaded && speed>1.6)))) recovery = undefined
    }
  }

  return {sample, get plant(){return plant}, get swing(){return swing},
    get limit(){return approach || recovery || settle>0 ? 9.5 : 0}}
}
