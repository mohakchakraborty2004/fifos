import { createShotClock, shotAt } from './shot-clock.mjs'
import { createPlayback } from './playback.mjs'
import { createCarry } from './carry.mjs'
import { createReception } from './reception.mjs'
import { createStrike } from './strike.mjs'
import { createMatcher } from './matching.mjs'
import { createReach } from './reach.mjs'
import { createDuel, createRelease } from './duel.mjs'
import { createDynamics } from './dynamics.mjs'
import { createGround } from './ground.mjs'
import { createTurn } from './turn.mjs'
import { createStride } from './stride.mjs'
import { createGloves } from './gloves.mjs'
import { createLanding } from './landing.mjs'
import { clamp, createLeg, smooth, wrap } from './legs.mjs'

/**
 * @typedef {import('../contracts/index.mjs').State} State
 * @typedef {import('../contracts/index.mjs').V3} V3
 * @typedef {import('./throw.mjs').ContactTiming & {
 *   named:boolean, exchange:boolean, skip:number, power:number, braced:boolean,
 *   extended:boolean, missed:boolean, rear:boolean, heel:boolean, slidePlant:boolean,
 *   cycle:number, previousCycle?:number, landingYaw:number, oldYaw?:number,
 *   transfer:boolean, running:boolean, foot:boolean, side:number, stumble?:number
 * }} MotionContact
 */
const { atan2, cos, exp, hypot, sin, PI } = Math
const HZ = 60
const contactTypes = new Set(['kick', 'touch', 'tackle', 'save'])
const passes = new Set(['pass', 'driven', 'through', 'loft', 'cross', 'cutback', 'oneTwo'])
const upperBody = new Set(['header', 'save', 'shoulder', 'throw', 'catch', 'body'])
const shots = new Set(['shot', 'placed', 'power', 'chip', 'volley'])

/** Prefer the actual physics point when multiple messages describe one touch. */
function latestContact(p, s) {
  const touch = s.lastTouch
  let latest = touch?.playerId === p.id && touch.tick <= s.tick ? touch : null
  for (const event of s.events) {
    if (event.playerId !== p.id || !contactTypes.has(event.type) || event.tick > s.tick) continue
    if (!latest || event.tick > latest.tick) latest = event
  }
  return latest
}

/**
 * Procedural, presentation-only motion for one B10 athlete. Pass the rendered
 * simulation state, including its tick. Pass {replay:true} as the fourth
 * update argument only while displaying a C16 clip. No ball prediction
 * or visual joint position is ever sent back to simulation.
 * @param {typeof import('three')} THREE
 * @param {{root:import('three').Object3D,joints:Record<string,import('three').Bone>}} athlete
 */
export function createMotion(THREE, athlete) {
  return createPlayback(athlete, () => createSolver(THREE, athlete))
}

// C08 can assign the gloves to an outfielder without changing their
// roster position. Use the actual assignment, including penalty setup.
function keeperRole(p,s) {
  return p.position==='GK' || !!p.keeper || s.restart?.keeperId===p.id
}

/** Capture an unloaded swing across a change of selection. The two
 * endpoints are fixed even when the same cursor is presented again.
 * @param {Parameters<typeof createMotion>[1]['joints']} joints
 * @param {number} start
 */
function airbornePose(joints,start) {
  const hips = joints.hips.position
  const from = hips.clone(), to = hips.clone()
  const bones = Object.values(joints).map(({quaternion:q})=>({q,from:q.clone(),to:q.clone()}))
  let captured = false
  return {
    at:start,
    restore() {
      hips.copy(to)
      for (const b of bones) b.q.copy(b.to)
    },
    /** @param {number} now */
    display(now) {
      if (!captured) {
        to.copy(hips)
        for (const b of bones) b.to.copy(b.q)
        captured = true
      }
      this.at = now
      const f = clamp((now-start)/2,0,1)
      if (f===1) return false
      hips.lerpVectors(from,to,f)
      // Let the pelvis descend gently while the rear boot is off the turf.
      hips.y += Math.max(0,from.y-to.y)*f*(1-f)
      for (const b of bones) b.q.slerpQuaternions(b.from,b.to,f)
      return true
    }
  }
}

function createSolver(THREE, { root, joints }) {
  const { hips, spine, chest, neck, head } = joints
  const rest = hips.position.clone()
  const legs = [createLeg(THREE, joints, 'left', 1), createLeg(THREE, joints, 'right', -1)]
  const pivot = createTurn(joints,legs)
  const gait = createStride(THREE,joints,legs)
  const dynamics = createDynamics()
  const reach = createReach(THREE,legs)
  const duel = createDuel(joints,legs)
  const releaseUpper = createRelease(THREE,joints)
  let duelActive = false
  const boot = createStrike(THREE,root)
  const matchPose = createMatcher()
  const {ground,land} = createGround(THREE, root, joints)
  const previousArm = new THREE.Quaternion()
  const previousElbow = new THREE.Quaternion()
  const gloves = createGloves(THREE, root, joints)
  const recovery = createLanding(THREE,legs)
  const offset = new THREE.Vector3()
  const sampled = new THREE.Vector3()
  let displayedDrop, timedStrike = false
  const point = new THREE.Vector3()
  const nextStep = new THREE.Vector3()
  const previousStep = new THREE.Vector3()
  const support = new THREE.Vector3()
  const target = new THREE.Vector3()
  const origin = new THREE.Vector3()
  const initialPosition = root.position.clone()
  const initialRotation = root.quaternion.clone()
  /** @type {string|undefined} */
  let match
  /** @type {string|undefined} */
  let player
  /** @type {number|undefined} */
  let tick
  /** @type {MotionContact|null|undefined} */
  let activeContact
  const shotClock = createShotClock()
  /** @type {import('./shot-clock.mjs').Path|undefined} */
  let shot
  /** @type {ReturnType<typeof createLeg>|undefined} */
  let returning
  /** @type {ReturnType<typeof createLeg>|undefined} */
  let weightBearing
  /** @type {ReturnType<typeof airbornePose>|undefined} */
  let handoffPose
  let shotTime = 0, returnStepTime = 0, approachStart = 0, approachEnd = 0
  const before = legs.map(()=>new THREE.Vector3())
  const approach = new THREE.Vector3()
  const withdrawn = new THREE.Vector3()
  // Snapshot the support targets before reconstructing any missing ticks.
  // An intermediate swing can be farther from the plant than either draw.
  const priorAnkles = legs.map(()=>new THREE.Vector3())
  /** @type {number|undefined} */
  let priorDraw
  let supportYaw, kickYaw
  /** @type {ReturnType<typeof createLeg>|null|undefined} */
  let kicking
  /** @type {number|undefined} */
  let facing
  let height = 0, stride = 0, phase = 0, speed = 0, turn = 0, load = 0, brake = 0
  /** @type {number|undefined} */
  let cursor
  /** @type {boolean|undefined} */
  let selected
  let contactFloor = -Infinity, goalTick
  let leanIn = 0, guard = 0, anticipate = 0, activity = 0, gaze = 0, disposed = false

  function startContact(event, s, lateral, yaw, reset) {
    const kind = event.save || event.type === 'save' ? 'save' : event.kind ?? event.action ?? event.type
    const pos = event.pos ?? s.ball.pos
    point.set(pos.x, pos.y ?? .11, pos.z)
    const contact = activeContact
    const oldYaw = contact?.running && (s.tick-contact.tick)<32 && kind === 'dribble' &&
      Math.abs(wrap(yaw-contact.landingYaw)) < .28 ? contact.landingYaw : undefined
    previousStep.copy(origin)
    origin.copy(root.position)
    const side = (point.x - origin.x) * cos(yaw) - (point.z - origin.z) * sin(yaw)
    // Anatomical L is local +X in B10, irrespective of the attack half.
    // Avoid crossing the standing leg for an incompatible far-side label.
    const previousFoot = kicking
    const named = event.foot === 'L' ? legs[0] : event.foot === 'R' ? legs[1] : null
    const hitSide = kind==='dribble' && event.tick===s.tick ? side + lateral*(1-(event.t ?? 1))/HZ : side
    kicking = named && named.sign * hitSide >= -.1 ? named :
      Math.abs(side) > .05 ? legs[Number(side < 0)] :
      legs[Number(legs[0].target.y <= legs[1].target.y)]
    const standing = kicking === legs[0] ? legs[1] : legs[0]
    const brace = kind === 'cutback' && !reset ? carry.anchor(standing,support) : undefined
    // A second short dribble on the same foot can arrive as the support
    // releases. Keep the last reachable brace instead of snapping to a
    // different point on the gait cycle on this contact.
    const repeat = !reset && kind==='dribble' && contact?.kind==='dribble' &&
      !contact.running && previousFoot===kicking && s.tick-contact.tick<15 &&
      support.distanceTo(origin)<standing.reach*.5
    // A slide starts on the existing loaded leg as well. Choose a new
    // support only if the previous one is airborne or already out of reach.
    const retain = named===kicking || kind==='slide'
    let planted = !reset && retain && brace===undefined ? standing.anchor(support) : undefined
    if (kind==='slide' && support.distanceTo(origin)>standing.reach*.62) planted = undefined
    if (!repeat) supportYaw = brace ?? planted ?? reception.anchor(standing,kicking,support)
    const fore = (point.x - origin.x) * sin(yaw) + (point.z - origin.z) * cos(yaw)
    // A heel cushion can finish with the ball stopped between the feet.
    // Open the toe on the confirmed side so the knee stays outside the plant.
    const heel = kind==='dribble' && named===kicking && speed<.6 && fore<0 &&
      ((fore<-.35 && Math.abs(side)<.05) ||
       (contact?.heel===true && event.tick-contact.tick<24 && Math.abs(side)<.085))
    if (kind==='dribble' && named && !reset && planted===undefined && !repeat && speed<=3) {
      // A late heel exchange can leave the receiving foot airborne.
      // Land toward its own hip, away from the newly occupied lane.
      if (heel && contact?.heel && previousFoot===standing) {
        const x = standing.sign*.125
        support.set(origin.x+cos(yaw)*x,standing.sole,origin.z-sin(yaw)*x)
        supportYaw = yaw
      }
      standing.land(support,.072)
    }
    // Limit a quick pass landing only after the dribble was presented.
    // The free boot must finish closer to its previous draw and clear of
    // the outgoing ball. Project onto the confirmed contact normal in XZ.
    const surface = event.contactPoint
    if (!reset && priorDraw!==undefined && surface && planted===undefined && brace===undefined &&
        named===kicking && previousFoot===kicking && contact?.kind==='dribble' &&
        contact.tick<=priorDraw && event.tick-contact.tick<=16 && passes.has(kind) && speed<4) {
      const prior = priorAnkles[standing===legs[0] ? 0 : 1]
      nextStep.copy(support)
      standing.land(nextStep,.126)
      const nx = point.x-surface.x, nz = point.z-surface.z
      const dx = nextStep.x-point.x, dz = nextStep.z-point.z
      const along = Math.max(0,(dx*nx+dz*nz)/Math.max(1e-8,nx*nx+nz*nz))
      // Allow the ball radius plus the boot's forefoot and toe box.
      const clearance = .11 + standing.toeLength + .07
      if (prior.distanceToSquared(nextStep)<prior.distanceToSquared(support) &&
          hypot(dx-nx*along,dz-nz*along)>clearance) support.copy(nextStep)
    }
    const transfer = !reset && carry.ready(kicking) && named === kicking && fore < -.16
    if (transfer) {
      const side = standing.sign*.20
      support.set(origin.x + cos(yaw)*side - sin(yaw)*.145,standing.sole,
        origin.z - sin(yaw)*side - cos(yaw)*.145)
      supportYaw = yaw + standing.sign*.10
    }
    const exchange = !reset && carry.crossing
    if (exchange && planted===undefined) standing.land(support,.094)
    // Keep an open instep after the trap. A side release rolls the
    // boot inward, a forward release can use the outside of the toe.
    let skip = 0
    kickYaw = yaw + clamp(atan2(side - kicking.sign * .095, Math.max(.22, fore)), -.94, .94)
    if (exchange && passes.has(kind) && event.contactPoint && !transfer) {
      const dir = atan2(point.x-event.contactPoint.x,point.z-event.contactPoint.z)
      const along = cos(dir-yaw)
      const open = smooth((along-.66)/.30)
      kickYaw = yaw+clamp(wrap(dir-yaw)*.42+kicking.sign*.20,-.16,.16)*(1-open)+
        open*clamp(wrap(kickYaw-yaw),-.43,.43)
      // A hard cross-body ball can leave directly through the support
      // lane. Step over the outgoing path after the accepted touch.
      const vx = s.ball.vel.x, vz = s.ball.vel.z
      const speed = hypot(vx,vz)
      const cross = (vx*cos(yaw)-vz*sin(yaw))*standing.sign
      if (speed>5 && cross>speed*.55 && planted!==undefined) {
        const d = ((support.x-point.x)*vz-(support.z-point.z)*vx)*standing.sign/speed
        skip = clamp((.24+d)*speed/cross,0,.32)
      }
    }
    if (heel) kickYaw = yaw + kicking.sign*.27
    boot.place(kicking,point,event.contactPoint,kickYaw)
    const power = shots.has(kind) ? 1 : passes.has(kind) || kind === 'kick' ? .74 :
      kind === 'slide' || kind === 'tackle' ? .85 : .36
    activeContact = {
      named:!!named, heel, exchange, skip, tick: event.tick, fraction: event.t ?? 1, power, kind, braced:brace !== undefined,
      extended:named===kicking && Math.abs(side)>.71 && fore<0, missed:event.outcome === 'miss', rear:fore < -.4 && Math.abs(side)<.26,
      slidePlant:kind==='slide' && planted!==undefined,
      cycle:clamp(.51*speed-1.24,1.8,3.8), previousCycle:contact?.cycle,
      landingYaw:yaw, oldYaw, transfer, running:kind === 'dribble' && speed > 3,
      // A passive deflection is a recoil, not a second kick.
      foot: !upperBody.has(kind) && kind !== 'block' && !event.outcome,
      side: Math.sign(side || lateral || 1)
    }
  }

  const carry = createCarry(THREE,legs)
  const reception = createReception(THREE,legs)
  // Only a completed update supplies the start point for interpolation.
  /** @type {{phase?:State['phase'], onLine?:boolean, held?:boolean, impact?:import('./dynamics.mjs').Impact,
   *   x:number, z:number, vx:number, vz:number, balance:number, recovery:number, ball:V3}} */
  const previous = {x:0,z:0,vx:0,vz:0,balance:0,recovery:0,ball:{x:0,y:0,z:0}}
  const between = {pos:{}, vel:{}, facing:{}}
  /** @type {Partial<Pick<State,'tick'|'matchId'|'phase'|'restart'|'players'|'events'|'lastTouch'|'possession'> &
   *   {end:number,ball:Pick<State['ball'],'pos'|'vel'|'heldBy'>}>} */
  const frame = {}
  /** @type {Pick<State['ball'],'pos'|'vel'|'heldBy'>} */
  const incoming = { pos:{x:0,y:0,z:0}, vel:{x:0,y:0,z:0} }
  /** @param {import('../contracts/index.mjs').Player & {impact?:import('./dynamics.mjs').Impact,keeper?:{mode:string,dive?:number,penaltySide?:number,committed?:{z:number},hand:import('../contracts/index.mjs').V3,sign?:number,target?:{x:number,y:number,z:number,t:number}}}} p
   * @param {import('../contracts/index.mjs').State} s
   * @param {number} dt Rendered seconds since last update.
   * @param {number} [tickFraction] Ball time within this tick, 1 for the endpoint.
   * @param {number} [poseTick] Live movement cursor, in simulation ticks.
   */
  function update(p, s, dt, tickFraction, poseTick) {
    if (disposed) return
    // Never feed an interpolated display pose back into the solver.
    handoffPose?.restore()
    gloves.restore()
    const distance = hypot(p.pos.x - root.position.x, p.pos.z - root.position.z)
    // A restart is awarded before C12 places its taker. Discard old
    // anchors on the explicit placement, even within the same phase.
    const award = previous.phase==='stoppage' && s.phase==='restart' && distance<.001 &&
      activeContact?.kind==='dribble' && root.position.distanceTo(s.ball.pos)<.64
    const waiting = award || keeperRole(p,s) && previous.phase==='goal' && s.phase==='kickoff' && distance<.001
    // A shootout retake repositions the keeper inside the same phase.
    // Discard the previous launch only at the actual line placement.
    const retake = s.phase==='shootout' && s.restart?.keeperId===p.id &&
      !previous.onLine && distance>.20
    const placed = retake || (!waiting && previous.phase !== s.phase &&
      ['restart', 'kickoff', 'setup', 'countdown', 'halftime'].includes(s.phase)) ||
      (s.phase==='restart' && distance>.2 && s.events.some(e=>e.type==='restart' &&
        e.playerId===p.id && e.reason==='ready' && tick!==undefined && e.tick>tick && e.tick<=s.tick))
    // Selected prediction can run ahead of the packet, while another
    // athlete on the same draw can be held or between two samples.
    // Only positive movement deltas drive the continuous pose graph.
    const live = poseTick!==undefined && Number.isFinite(poseTick)
    const own = s.selected?.[p.team]===p.id
    const yawGoal = atan2(p.facing.x, p.facing.z)
    const elapsed = live ? poseTick-(cursor ?? poseTick) : s.tick-(tick ?? s.tick)
    const corrected = elapsed===0 && (yawGoal!==facing || p.stride!==stride)
    const switched = own!==selected
    const rebase = live !== (cursor!==undefined) || (live &&
      (switched || corrected || elapsed<0 || elapsed>12))
    // On a throw the keeper can switch between prediction and interpolation.
    // Preserve a dive across that short handoff (up to two 20 Hz packets),
    // but never carry it across a placement, unrelated switch or rewind.
    const throwSwitch = switched && s.lastTouch?.kind==='throw' && s.lastTouch.playerId===p.id &&
      s.lastTouch.tick<=s.tick && s.tick-s.lastTouch.tick<=6 && keeperRole(p,s)
    const adjacent = live && cursor!=null && match===s.matchId && player===p.id &&
      elapsed>=0 && distance<.56 && tick!==undefined && s.tick>=tick && !placed && previous.phase===s.phase
    const transfer = adjacent && throwSwitch && elapsed<=6 && (gloves.dive ?? 0)>.02
    const linked = adjacent && elapsed<=3 && (!switched || throwSwitch)
    // A kick can outlive local selection. Preserve the active brace only
    // on a continuous, almost stationary loss of control of that exact kick.
    const replaced = match!==s.matchId || player!==p.id || tick===undefined || s.tick<tick
    const handoff = facing!==undefined && selected===true && !own && distance<.05 &&
      Math.abs(wrap(yawGoal-facing))<.28 && tick!==undefined && s.tick-tick<=6 && Math.abs(elapsed)<=6
    const cut = replaced || placed || previous.phase!==s.phase || s.phase!=='live' ||
      !!s.ball.heldBy || !!p.impact || keeperRole(p,s) || distance>.35 ||
      (tick!==undefined && s.tick-tick>12) || (rebase && !handoff)
    const airborne = handoff && elapsed===0 && !cut && shot?.phase==='recovering' &&
      shot.end && legs.every(leg=>!leg.loaded) && kicking && kicking.target.y-kicking.sole>kicking.toeLength
    const timing = shotClock.update(s,p.id,live,cut,switched,handoff,activeContact?.tick)
    const interrupted = shot && !timing
    shot = timing?.path
    if (timing?.abort && kicking) withdrawn.copy(kicking.target)
    if (timing?.release) {
      // A new passive block can end a swing mid-air. Finish the free
      // leg's descent without displacing either loaded sole.
      if (kicking && !kicking.loaded) returning=kicking
      activeContact=kicking=null
    }
    // With no movement advance the fresh remote pose can be held for
    // several draws. Finish the swing over two ticks of the same shot clock.
    const now = shotClock.cursor
    if (airborne && !timing && now!=null && now>shotTime && now-shotTime<=2.25 &&
        activeContact?.tick===shotClock.retired) {
      handoffPose = airbornePose(joints,shotTime)
    } else if (handoffPose && (elapsed!==0 || !live || switched || cut || shot ||
        now==null || now<handoffPose.at || shotClock.retired<0)) {
      handoffPose = undefined
    }
    cursor = live ? poseTick : undefined
    selected = own
    const reset = !!interrupted || (rebase && !transfer && !timing?.transfer) || placed || match !== s.matchId || player !== p.id || tick === undefined ||
      s.tick < tick || s.tick - tick > 12 || distance > 1.8
    if (reset) contactFloor = placed ? s.tick : -Infinity
    const gap = tick===undefined ? NaN : s.tick-tick
    if (reset || shot || cut) returning=undefined
    if (reset || cut || switched || !live || (shotClock.retired<0 && !shot)) weightBearing=undefined
    const span = shot && timing ? timing.now-timing.from : elapsed
    const count = live ? Math.max(1,Math.ceil(span-1e-8)) : Math.max(1,gap)
    // A newly confirmed ID can arrive on a held cursor. Acquire it
    // once with at most one draw's travel. Do not advance its age.
    const budget = Math.max(0,dt*HZ)
    const progress = shot && timing?.first ? Math.min(budget,span || budget) : span
    const advance = progress/count
    returnStepTime = Math.min(advance,budget/count)/HZ
    // Reconstruct intermediate presentation samples for skipped ticks. Use
    // only observed endpoints. Never advance the simulation or invent hits.
    if (!reset && tick!==undefined && count > 1 && Number.isInteger(count)) {
      const first = tick
      const startYaw = facing ?? yawGoal
      const startStride = stride
      const travel = (p.stride - stride + 1) % 1
      frame.matchId = s.matchId
      frame.phase = s.phase
      frame.restart = s.restart
      frame.end = s.tick
      frame.players = s.players
      frame.ball = s.ball
      frame.events = s.events
      frame.lastTouch = s.lastTouch
      frame.possession = s.possession
      between.id = p.id
      between.number = p.number
      between.team = p.team
      between.position = p.position
      const impulsive = hypot(p.vel.x - previous.vx, p.vel.z - previous.vz) > 11 * elapsed / HZ
      const onset = impulsive && p.impact && p.impact.tick > first && p.impact.tick <= s.tick ? p.impact.tick : null
      // An expired impact can still cover an intermediate missing tick.
      // Keep C05's velocity discontinuity at its actual time.
      between.impact = p.impact ?? previous.impact
      between.keeper = p.keeper
      for (let i = 1; i < count; i++) {
        const f = i / count
        frame.tick = first + (live ? Math.floor(f*gap) : i)
        // At low refresh rates the next snapshot can already contain the
        // rebound. Keep the prior approach up to the accepted collision.
        if (s.lastTouch && s.lastTouch.tick > frame.tick && s.lastTouch.tick <= s.tick) {
          frame.ball = incoming
          // During a gather held velocity is zero. Keep the grip while
          // filling a skipped frame before the confirmed release.
          const release = previous.held && s.lastTouch.kind === 'throw' &&
            s.lastTouch.playerId === p.id && s.lastTouch.pos
          incoming.heldBy = release ? p.id : null
          for (const axis of /** @type {const} */ (['x','y','z'])) {
            const from = previous.ball[axis]
            incoming.pos[axis] = release
              ? from + (release[axis]-from)*(frame.tick-first)/Math.max(1,s.lastTouch.tick-first-1+(s.lastTouch.t ?? 1))
              : from + incoming.vel[axis] * (frame.tick-first) / HZ
          }
        } else frame.ball = s.ball
        const heading = startYaw + f * wrap(yawGoal - startYaw)
        between.facing.x = sin(heading)
        between.facing.z = cos(heading)
        between.stride = (startStride + travel * f) % 1
        between.pos.x = previous.x + (p.pos.x - previous.x) * f
        between.pos.z = previous.z + (p.pos.z - previous.z) * f
        const weight = onset === null ? f : Number(frame.tick >= onset)
        between.vel.x = previous.vx + (p.vel.x - previous.vx) * weight
        between.vel.z = previous.vz + (p.vel.z - previous.vz) * weight
        between.balance = previous.balance + (p.balance - previous.balance) * weight
        between.recovery = previous.recovery + (p.recovery - previous.recovery) * weight
        if (shot && timing) shotTime=timing.from+span*f
        sample(between, frame, heading, false, undefined, advance)
      }
    }
    previous.held = s.ball.heldBy === p.id
    Object.assign(previous.ball, s.ball.pos)
    Object.assign(incoming.vel, s.ball.vel)
    previous.onLine = s.restart?.keeperId===p.id
    previous.phase = s.phase
    previous.impact = p.impact
    previous.x = p.pos.x
    previous.z = p.pos.z
    previous.vx = p.vel.x
    previous.vz = p.vel.z
    previous.balance = p.balance
    previous.recovery = p.recovery
    if (shot && timing) shotTime=timing.now
    sample(p, s, yawGoal, reset, tickFraction, advance)
    if (handoffPose && (activeContact || now==null || !handoffPose.display(now))) handoffPose=undefined
    const contact = activeContact
    gloves.settle(contact,s.tick)
    const touch = s.lastTouch
    if (touch?.playerId === p.id && touch.tick === s.tick && contact?.tick === s.tick &&
        !s.ball.heldBy && tickFraction!==undefined && Number.isFinite(tickFraction) && tickFraction > contact.fraction && tickFraction <= 1) {
      const elapsed = (tickFraction-contact.fraction)/HZ
      if (touch.kind === 'parry') gloves.withdraw(point,s.ball.pos,elapsed)
      if (touch.kind === 'throw') gloves.open(point,s.ball.pos,elapsed,contact)
    }
    gloves.guide(live && keeperRole(p,s) && (s.ball.heldBy===p.id || contact?.kind==='throw'), linked, contact, s, tickFraction, elapsed)
    // A live movement cursor may lead or trail the confirmed contact.
    priorDraw = live ? undefined : tick
    if (priorDraw!==undefined) {
      for (let i=0;i<legs.length;i++) priorAnkles[i].copy(legs[i].target)
    }
  }

  function displayOffset(s,fraction) {
    const contact = activeContact
    const elapsed = contact && Number.isFinite(fraction) && fraction<=1 && fraction>contact.fraction ?
      (fraction-contact.fraction)/HZ : 0
    boot.withdraw(sampled,point,s.ball.pos,elapsed)
  }

  function sample(p, s, yawGoal, reset, tickFraction, advance) {
    // Simulation time, never the number of redraws, drives damping and strikes.
    // Repeated snapshots can still carry interpolated world positions.
    if (!reset && !advance && tick === s.tick && p.pos.x === root.position.x &&
      p.pos.z === root.position.z && facing === yawGoal && stride === p.stride) {
      // A retry can move the presentation cursor without advancing gait.
      // Reuse the immutable socket and target from the original solve.
      if (timedStrike && kicking) {
        displayOffset(s,tickFraction)
        if (!offset.equals(sampled)) kicking.solve(root,hips,displayedDrop,offset.copy(sampled))
      }
      return
    }
    if (shot || returning) for (let i=0;i<legs.length;i++) before[i].copy(legs[i].target)
    const dt = reset ? 0 : advance / HZ
    const blend = rate => reset ? 1 : 1 - exp(-rate * dt)
    facing = yawGoal
    const delta = reset ? 0 : clamp(wrap(yawGoal - root.rotation.y), -10 * dt, 10 * dt)
    const yaw = reset ? yawGoal : root.rotation.y + delta
    root.rotation.set(0, yaw, 0)
    root.position.set(p.pos.x, 0, p.pos.z)
    // During a goal hold the player record still describes the launch,
    // including the last nonzero velocity. Use the confirmed crossing
    // to finish that motion, even on a seek into the middle of the hold.
    const keeper=keeperRole(p,s)
    const holding = keeper && (s.phase==='goal' || s.phase==='kickoff')
    if (reset || !holding) goalTick = undefined
    if (holding) {
      const event = s.events.findLast(e=>e.type==='goal' && e.tick<=s.tick)
      if (event) goalTick = event.tick
    }
    const landing = goalTick===undefined ? 0 : (s.tick-goalTick)/HZ
    const momentum = 1-smooth(landing/.22)
    const vx = p.vel.x*momentum, vz = p.vel.z*momentum
    const response = dynamics(p, s.tick, yaw, dt, reset)
    const lateral = vx * cos(yaw) - vz * sin(yaw)
    const forward = vx * sin(yaw) + vz * cos(yaw)
    const velocity = hypot(vx, vz)
    const accel = reset || !dt ? 0 : clamp((velocity - speed) / dt, -11, 8)
    speed = velocity
    const run = smooth(speed / 8)
    const spin = dt ? delta / dt : 0
    turn += (spin - turn) * blend(16)
    brake += (accel / 10 - brake) * blend(9)
    load += (clamp(1 - p.balance + .56 * smooth(p.recovery / .35), 0, 1) - load) * blend(13)
    activity += (smooth(speed / .8 + Math.abs(turn) / 3) - activity) * blend(22)

    const ball = s.ball.pos
    const dx = ball.x - p.pos.x, dz = ball.z - p.pos.z
    const sideBall = dx * cos(yaw) - dz * sin(yaw)
    const near = smooth((1.55 - hypot(dx, dz)) / .94) * smooth((1.1 - ball.y) / .7)
    const onBall = s.possession === p.team && near > 0
    // Shield is an input, not a replicated flag. Infer the posture from a
    // close opponent, the ball and B03's sideways / planted movement.
    const pressure = onBall && s.players.some(other => other.team !== p.team && !other.red &&
      hypot(other.pos.x - p.pos.x, other.pos.z - p.pos.z) < 1.65)
    guard += ((pressure ? near * (1 - smooth(speed / 4)) : 0) - guard) * blend(11)
    const ahead = dx * sin(yaw) + dz * cos(yaw)
    const ready = smooth((1.55 - hypot(dx, dz)) / .65) *
      smooth((1.1 - ball.y) / .55) * smooth((ahead + .1) / .4)
    leanIn += (ready * (1 - run) * clamp(ahead - .73, 0, .105) - leanIn) * blend(15)
    anticipate += (ready * (1 - run) - anticipate) * blend(14)

    // B03 advances one stride per pair of footfalls. Add steps only when
    // turning faster than the travel cadence (including pivots in place).
    const hz = Math.max(.75, speed / (1.2 + .34 * speed), Math.abs(turn) * .29)
    const step = ((p.stride - stride + 1.5) % 1) - .5
    phase = reset ? (speed < .5 ? .25 : p.stride) : (phase + Math.max(step, Math.abs(turn) * dt * .29)) % 1
    stride = p.stride
    // Shorten the planted portion of a lateral step so the trailing boot
    // can lift before it crosses the leading leg.
    const shuffle = smooth(Math.abs(lateral) / Math.max(1, speed))
    const duty = clamp((.665 - .355 * shuffle) * hz / Math.max(.1, speed), .1, .55)
    const range = hypot(dx,dz)
    const cadence = keeper ? phase : gait.cadence(p,phase,step,dt,reset,range)
    const matched = matchPose(root, legs, cadence, duty, lateral, forward, brake * 10, turn, dt, reset)
    const wave = cos(2 * PI * (cadence - duty * .5)) * activity
    const weight = sin(2 * PI * cadence) * activity
    const width = .023 + (.041 * guard + .025 * load) * activity + .093 * shuffle
    for (const leg of legs) {
      // Contacts can read the support anchor before constrain runs.
      // A fall can restart gait without changing the movement cursor.
      if (reset) leg.resetSupport()
      leg.gait(root, (cadence + (leg.sign < 0 ? .5 : 0)) % 1, duty, 1 / hz, vx, vz, run, turn, width, reset || response.down > .12, matched[leg.side])
      const x = leg.sign * (leg.reach * .116 + width)
      target.set(p.pos.x + cos(yaw) * x, leg.sole, p.pos.z - sin(yaw) * x)
      leg.settle(target, yaw + leg.sign * .085, activity)
    }
    const transfer = recovery.regroup(p,root,landing,reset,s)

    if (reset) {
      activeContact = kicking = null
      reception.clear()
    }
    const event = shot ? shotAt(shot,shotTime) : latestContact(p,s)
    if (event && event.tick > shotClock.retired && event.tick >= contactFloor && s.tick - event.tick < 25 && (!activeContact || event.tick > activeContact.tick)) {
      weightBearing=undefined
      startContact(event, s, lateral, yaw, reset)
      approachEnd = 0
      if (shot && event===shot.events[0] && kicking) {
        approachStart = shotTime-advance
        approachEnd = event.tick-1+event.t
        approach.copy(before[kicking===legs[0]?0:1])
      }
    }
    // A replay, paused tick or repeated snapshot must never restart the swing.
    const contact = activeContact
    const abort = shot?.abortAt
    const fade = abort==null ? 0 : smooth((shotTime-abort)/9)
    const age = abort!=null ? 0 : !contact ? Infinity :
      Math.max(0,(shot ? shotTime : s.tick)-contact.tick+1-contact.fraction)/HZ
    const envelope = abort==null ? 1-smooth((age-.055)/.34) : 1-fade
    const dribble = contact?.kind === 'dribble'
    if (dribble && p.impact?.kind==='stumble') contact.stumble=p.impact.tick
    const regain=dribble && contact.stumble!=null ? (s.tick-contact.stumble+1)/HZ : 0
    const tackle = contact?.kind === 'tackle' || contact?.kind === 'slide'
    // Extend into a challenge over several ticks. The boot alone meets
    // confirmed kicks immediately, with torso and arm momentum trailing it.
    const attack = smooth((age + .014) / .075)
    const strike = contact?.foot ? envelope * contact.power * (.22 + .78 * attack) : 0
    const header = contact?.kind === 'header' ? envelope : 0
    const save = contact?.kind === 'save' ? envelope * contact.side : 0
    const throwing = contact?.kind === 'throw' ? envelope : 0
    const bump = contact && !contact.foot && !header && !save && !throwing ? envelope * contact.side : 0
    const held = s.ball.heldBy === p.id
    const hands = gloves.track(p, point, yaw, held, save, throwing, age, blend(24), ball, contact?.tick, contact?.fraction, dt,
      s.phase === 'goal' || s.phase === 'stoppage' || s.phase === 'fulltime',
      s.restart?.keeperId === p.id && s.restart.dive, landing)
    const follow = smooth((age - 1 / HZ) / .12)
    const kickSide = kicking?.sign ?? 1
    let wind = 0
    if (strike && contact && kicking) {
      const travel = origin.distanceTo(root.position)
      const release = contact.extended ? smooth((age-.213)/.103) : contact.transfer ?
        Math.max(smooth((age - .17) / .12), smooth((travel - .34) / .34)) :
        Math.max(smooth((age - .14) / .185), smooth((travel - .18) / .5))
      const standing = kicking === legs[0] ? legs[1] : legs[0]
      // Brace for a slow touch or strike. A running dribble instead
      // carries the support step through its natural toe-off.
      if (!dribble || !contact.running) {
        // A short backward shuffle toward the nominal stance would
        // lift the only support while the striking boot is still up.
        const shift = standing.target.distanceTo(support)
        if (shot?.phase==='recovering' && !dribble && release>0 && standing.loaded && travel<.18 &&
            standing.target.y<=standing.sole+.005 && shift<standing.toeLength &&
            (standing.target.x-support.x)*sin(yaw)+(standing.target.z-support.z)*cos(yaw)<0)
          weightBearing=standing
        const reposition = weightBearing===standing ? 0 : smooth(shift/.10)
        // Roll the loaded ankle onto its toe before the knee folds under
        // the hips. The ground solve blends the rest of the slide.
        const push = response.slide && contact.slidePlant && contact.tick===p.impact?.tick ? smooth(response.progress/.061) : 0
        standing.pose(support, supportYaw, .44*push, 1 - release)
        if (contact.skip) {
          const u = clamp((s.tick-contact.tick)/3,0,1)
          const lead = contact.skip*(1-(1-u)**2)*(1-release)
          standing.target.x += sin(contact.landingYaw)*lead
          standing.target.z += cos(contact.landingYaw)*lead
          standing.target.y += .129*sin(PI*u)
        }
        standing.target.y += push*.171
        standing.target.y += .038 * sin(PI*release) * reposition
      }
      // Meet the near face of a 22 cm ball with the boot, then sweep through
      // along the direction recorded at impact, even if the ball moves away.
      const sweep = follow * contact.power * (tackle ? .29 : 1)
      const angle = boot.sweep(target,kicking,sweep)
      // A wide tangent can lie beyond the root-centred radius after the
      // pelvis crosses the planted leg. IK still enforces the socket radius.
      target.sub(origin).clampLength(0,kicking.reach*(contact.extended ? 1.23 : 1.03)).add(origin)
      // When the runner overtakes a short dribble, recover the trailing
      // heel. Preserve the boot orientation through the actual ball touch.
      const behind = (p.pos.x-target.x)*sin(yaw) + (p.pos.z-target.z)*cos(yaw)
      const recover = contact.kind === 'dribble' ? smooth((age-.05)/.1) *
        smooth(behind/.32) * smooth((target.y-kicking.sole)/.14) * smooth(forward/3) : 0
      // Accelerate out of a rear strike into the next matched footfall.
      const returnStep = contact.extended ? smooth((age-.025)/.17) :
        contact.transfer ? smooth((age-.015)/.171) : smooth((travel-.26)/.72)
      kicking.pose(target, angle, -.24*sweep + .68*recover, envelope * (1 - returnStep))
      reception.clear()
    } else if (!held && hands < .01) {
      wind = reception.prepareFeet(p,ball,s.ball.vel,yaw,speed,forward,lateral,ahead,sideBall,
        anticipate,ready,guard,blend(15))
    } else reception.clear()

    // While the trap owns the ankle, a second carry prediction would
    // pull it off the confirmed tangent before the adjacent shot.
    const trapping = shot && dribble && age<1/HZ
    const preparing = (!strike || (dribble && !trapping)) && !held && hands < .01
    // A skipped frame shares the later ball snapshot unless it precedes
    // an impact. Align the local approach with the reconstructed runner.
    const lag = p === between && s.ball !== incoming ? ((frame.end ?? s.tick)-s.tick)/HZ : 0
    const front = ahead - lag*(s.ball.vel.x*sin(yaw)+s.ball.vel.z*cos(yaw))
    const across = sideBall - lag*(s.ball.vel.x*cos(yaw)-s.ball.vel.z*sin(yaw))
    // Retiming starts after impact. Retain the previous support target
    // through the transfer, then blend back to matched gait on turns.
    if (contact?.running && forward > 3 && !response.down && age < .57) {
      const travel = origin.distanceTo(root.position)
      const elapsed = (s.tick-contact.tick)/HZ
      const drive = smooth((forward-3)/1.8) * (1-smooth((age-.48)/.09)) * (1-smooth((Math.abs(wrap(yaw-contact.landingYaw))-.08)/.28))
      for (const leg of legs) {
        const first = leg === kicking
        const blend = smooth(elapsed/(first ? .021 : .15))
        if (!first && contact.oldYaw !== undefined && blend < 1) {
          runningStep(leg,previousStep,contact.oldYaw,previousStep.distanceTo(root.position),false,drive,contact.previousCycle)
        }
        runningStep(leg,origin,contact.landingYaw,travel,first,drive*blend,contact.cycle)
      }
    }
    let stretch = trapping ? 0 : carry.prepare(p,s.ball,yaw,forward,lateral,front,across,
      preparing ? age : 0,reset,dribble,kicking,accel,contact?.rear,contact?.heel,point,lag,contact?.fraction)
    // A heel trap sets the other boot from the actual collision. The
    // displayed ball can already be several centimetres past this point.
    const impact = dribble && contact.tick===s.tick && event?.contactPoint
    if (!trapping) carry.rear(p,s.ball,yaw,impact ? (point.x-p.pos.x)*sin(yaw)+(point.z-p.pos.z)*cos(yaw) : front,
      impact ? (point.x-p.pos.x)*cos(yaw)-(point.z-p.pos.z)*sin(yaw) : across,
      s.ball.vel.x*cos(yaw)-s.ball.vel.z*sin(yaw)-lateral,
      age,reset,dribble,kicking)
    if (!trapping) carry.circle(p,s.ball,yaw,front,across,s.ball.vel.x*cos(yaw)-s.ball.vel.z*sin(yaw)-lateral,
      s.ball.vel.x*sin(yaw)+s.ball.vel.z*cos(yaw)-forward,age,reset,dribble,kicking)
    reach.approach(p,s,yaw,front,across,spin,speed,contact,age,reset,dt)
    const moving = !keeper && !hands && !header && !throwing && !p.impact
    if (moving) gait.sample(p,s,yaw,cadence,dt,reset,activity,forward,lateral,turn,brake,range,age,contact)
    carry.backstep(p,s.ball,yaw,forward,lateral,front,across,age,reset || !moving,contact)
    if (moving && dribble && contact.named && !trapping) {
      stretch = carry.roll(p,yaw,front,across,spin,age,kicking,s.ball,stretch,lateral)
      if (s.ball.pos.y<.2) carry.brake(p,yaw,front,across,lateral,age,contact)
    }
    pivot.sample(p,yaw,spin,dt,reset,moving,gait.room,range,age,contact)
    const shortStep = moving && (gait.stepping || (Math.abs(turn)>2 && speed<2)) && !strike && range>1.3
    if (weightBearing) {
      // After a slow strike the bracing foot accepts weight through
      // the first touchdown. A real toe-off or turn can still release it.
      const plant=weightBearing, other=plant===legs[0] ? legs[1] : legs[0]
      const lift=plant.target.y-plant.sole
      if (!moving || speed>2.6 || lift>.06 || (!plant.loaded && !other.loaded) ||
          (!shot && s.tick-shotClock.retired>.7*HZ)) weightBearing=undefined
      else if (!other.loaded) plant.target.y=plant.sole
      // Limit sideways motion while the toe is just leaving the turf.
      else if (lift>0) plant.land(plant.target,1.35*lift*HZ*dt)
    }
    for (const leg of legs) {
      if (moving && dribble && contact.named && contact.cycle>1.8 &&
          leg!==kicking && age<=.045 && leg.loaded) {
        const planted=leg.anchor(nextStep)
        if (nextStep.distanceTo(root.position)<leg.reach*.62) leg.pose(nextStep,planted,0,1)
      }
      if (moving && dribble && contact.named && contact.running && leg!==kicking && age<.10) {
        // At the end of a sprint the hips may be almost perpendicular
        // to travel. Bring the free leg through beside the ball, clear
        // of a heel cushion, before releasing the step to normal gait.
        const lateralLoad=smooth((Math.abs(lateral)-.8*speed)/(.16*speed+.01))
        const support=lateralLoad*(1-smooth((age-.05)/.05))*
          smooth((.37-range)/.085)*smooth((speed-2.7)/.7)
        if (support) {
          // Leave room for the toe when the ball is crossing into
          // this lane and the other instep is still recovering.
          const x=leg.sign*(front>0 ? Math.max(.153,leg.sign*across+.19) : .153)
          if (front<0) {
            const arc=smooth((-front-.05)/.12)*support
            const follow=smooth((age-.012)/.05)
            const f=-.05-.33*follow
            nextStep.set(p.pos.x+cos(yaw)*x+sin(yaw)*f,leg.sole+.252*follow,
              p.pos.z-sin(yaw)*x+cos(yaw)*f)
            leg.pose(nextStep,yaw,0,arc)
            leg.target.y=Math.max(leg.target.y,leg.sole+.25*arc*follow)
          } else if (age>1/60) {
            nextStep.set(p.pos.x+cos(yaw)*x,leg.sole,p.pos.z-sin(yaw)*x)
            leg.pose(nextStep,yaw,0,support)
          }
        }
      }
      if (impact && leg!==kicking && contact.running && Math.abs(lateral)>.8*speed) {
        // Keep the outside ankle in its own lane on an abrupt transfer
        // across the roll. A loaded support still owns its anchor.
        const lane=(leg.target.x-p.pos.x)*cos(yaw)-(leg.target.z-p.pos.z)*sin(yaw)
        const shift=leg.sign*clamp(leg.sign*lane,.122,.41)-lane
        leg.target.x+=shift*cos(yaw)
        leg.target.z-=shift*sin(yaw)
        leg.clearBall(point,true)
      }
      if (preparing && !response.down && contact?.tick !== s.tick) {
        const recovering = age<.14 && leg===kicking
        leg.clearBall(ball, moving && dribble && contact.named && age<.4 && (contact.running || recovering))
      }
      // A stumbling runner may have rotated away from the previous
      // contact heading. Bring the free ankle back under the hip before
      // touchdown so that the new support survives the weight transfer.
      if (regain>0 && regain<.48 && age>.1) {
        const across=(leg.target.x-p.pos.x)*cos(yaw)-(leg.target.z-p.pos.z)*sin(yaw)
        const wide=Math.max(0,leg.sign*across-leg.reach*.34)
        const brace=smooth((age-.1)/.115)*smooth(regain/.083)*(1-smooth((regain-.315)/.165))
        const shift=leg.sign*wide*brace
        if (wide>0 && leg.loaded) leg.target.y-=Math.min(leg.target.y-leg.sole,.035)*brace*smooth(wide/.11)
        leg.target.x-=shift*cos(yaw)
        leg.target.z+=shift*sin(yaw)
      }
      // The whistle freezes the carrier and ball before the restart is
      // actually placed. Bring the recovering boot down behind the ball.
      if ((s.phase==='stoppage' || s.phase==='restart') && dribble &&
          !response.down && range<.62 && age>.05) {
        const shift=smooth((age-.05)/.12)*smooth((.62-range)/.24)*smooth((s.tick-(p.impact?.tick ?? s.tick-5)+1)/5)
        const f=front-.36
        if (leg.sign*sideBall>0) {
          const x=leg.sign*.125
          nextStep.set(p.pos.x+cos(yaw)*x+sin(yaw)*f,leg.sole,p.pos.z-sin(yaw)*x+cos(yaw)*f)
          leg.pose(nextStep,yaw,0,shift)
          leg.clearBall(ball,true)
        }
      }
      const firstStep = recovery.releasing(leg)
      const recoverMiss = contact?.missed && age<.1
      const releasingPlant=moving && dribble && contact.named && contact.cycle>1.8 && leg!==kicking && age<.10 && leg.loaded
      const limit = releasingPlant ? 8 : regain>.22 && regain<.48 && age>.32 ? 4.5 : recoverMiss ? 8 : (strike && (kicking===leg || dribble || contact?.exchange)) ||
        (contact?.running && age<.57) ? 15 : firstStep ? 3.4 :
        pivot.stance>.018 && speed<5.4 && !strike ? (speed<3.6 ? 5.7 : 9.6) : 0
      const replant = moving && dribble && ((contact.heel && age>.07 && leg.target.y<leg.sole+.006) ||
        (gait.marking>.85 && age>.065) ||
        (contact.named && (carry.planted===leg || (speed>3 && age>.04 &&
          (age<.11 || leg.target.y-leg.sole<.009)))))
      const swing = strike && kicking===leg && age<(contact?.extended ? .20 : .29) && !replant
      if (shot && leg===kicking) {
        if (abort!=null) {
          leg.target.lerp(withdrawn,1-fade)
          leg.target.y+=.028*sin(PI*fade)
        } else if (approachEnd>shotTime && approachEnd-approachStart>1.5 && !reset) {
          const aim=boot.sweep(nextStep,kicking,0)
          leg.pose(nextStep,aim,0,1)
          // Long swings need the entire approach. Ease through the
          // mid-point instead of spending the step budget at receipt.
          const span = approachEnd-approachStart
          const elapsed = shotTime-approachStart
          const early = (1-clamp(elapsed/(span-.6),0,1))**2
          const full = 1-smooth(elapsed/span)
          const distance = approach.distanceTo(leg.target)
          // Reserve the last swing for closing the remaining distance.
          const slack = .19*Math.max(0,approachEnd-shotTime-.4)/Math.max(.01,distance)
          const remaining = early+Math.max(0,Math.min(full,slack)-early)*smooth((distance-.18)/.20)
          leg.target.lerp(approach,remaining)
          leg.target.y+=Math.min(.035,distance*(1-remaining)*.13)*sin(PI*remaining)
        }
      }
      if (keeper) gloves.brace(leg)
      const settling = s.phase==='shootout' && gloves.returning && p.keeper?.mode==='set' && !p.keeper.penaltySide && !s.restart
      const resetSpeed = settling ? (leg.loaded ? 2.4 : 4.2) : 0
      const recoveryStep = gloves.recovering || landing ? 6.4 : resetSpeed
      if (returning===leg && (leg.loaded || swing || !moving || limit ||
          leg.target.distanceTo(before[leg===legs[0]?0:1])<3*returnStepTime)) returning=undefined
      const speedLimit = returning===leg ? (dt>0 ? 3*returnStepTime/dt : 3) :
        limit || (shortStep ? 5.7 : recoveryStep)
      leg.constrain(dt,speedLimit,reset,root,
        swing || response.down || response.slide || held, firstStep ? 8 : undefined)
    }

    const time = s.tick / HZ
    const scan = time * 2.7 + p.number * 1.71
    const look = clamp(atan2(Math.abs(sideBall) < 1e-8 ? 0 : sideBall, ahead), -.82, .82)
    gaze += ((look * (.42 + .33 * near) + sin(scan) * .28 * (1 - near)) - gaze) * blend(8)
    const lean = clamp(.052 * turn * run + .046 * lateral, -.29, .29)
    const stumble = response.roll * load
    const twist = strike * kickSide * (.16 + .28 * follow)
    const drive = .055 + .10 * run + .12 * brake + .52 * matched.pitch * activity + .135 * guard + .32 * load + .18 * strike + gloves.lean + response.pitch
    const roll = -lean - .18 * stumble - .24 * bump * attack - gloves.roll + response.roll
    const bob = activity * (.016 + .044 * run) * wave * wave
    hips.position.copy(rest)
    hips.position.x += .048*transfer
    hips.position.y -= .018*Math.abs(transfer) + .022*recovery.compression
    hips.position.y -= .025 + bob + .075 * load + .04 * guard + .02 * anticipate
    hips.position.y -= response.sink + .098*wind
    hips.position.x += .026 * wave - kickSide * strike * .048 + response.side * response.brace * .053
    hips.position.z += response.fore * response.brace * .065 + leanIn
    const overrun = contact?.braced && age < .24 ? smooth((forward-3)/2) *
      (1-smooth((age-.01)/.166)) : 0
    hips.position.z += stretch*.19 + .205*overrun
    hips.position.y -= .112*stretch*stretch + .024*overrun
    const {dive=0,side:diveSide=0,yaw:goalYaw=0,low=0} = gloves
    const bank = diveSide * dive
    const faceGoal = wrap(goalYaw-yaw)
    hips.position.z += dive*.14*cos(faceGoal) - bank*.25*sin(faceGoal)
    hips.position.x += dive*.14*sin(faceGoal) + bank*.25*cos(faceGoal)
    // A header may first arrive at contact. Bound takeoff and landing even
    // when the preceding trajectory was missing from the snapshot.
    const jump = header * smooth((age + 1 / HZ) / .16) * clamp(point.y - rest.y * 1.77, -.16, .38)
    hips.position.y += Math.min(jump, 0) - gloves.drop
    if (strike && contact && !contact.braced) {
      // A small weight shift extends reachable passes without moving the root.
      const reach = target.distanceTo(root.position)
      // Once a running player has travelled beyond the bracing step,
      // the old impact point is behind the hips. Release that weight
      // before loading the next stride.
      const retained = contact.running ? 1-smooth(origin.distanceTo(root.position)/.53) : 1
      const shift = clamp(reach - .46 - leanIn, 0, .125 - leanIn) * envelope * attack * retained
      const towards = atan2(target.x-root.position.x,target.z-root.position.z) - yaw
      hips.position.z += shift * cos(towards)
      hips.position.x += shift * sin(towards)
    }
    if (carry.loading) {
      hips.position.z += (-.128-hips.position.z)*carry.loading
      hips.position.y -= .09*carry.loading
    }
    if (carry.crouch) {
      hips.position.z += (-.151-hips.position.z)*carry.crouch
      hips.position.y += (rest.y*.836-hips.position.y)*carry.crouch
    }
    hips.rotation.set(.035 * run + gloves.hinge, -.1 * weight - twist * .48, .055 * wave, 'XYZ')
    if (dive) {
      hips.rotation.set(hips.rotation.x, hips.rotation.y*(1-dive) + faceGoal*dive,
        hips.rotation.z*(1-dive) - bank*.24, 'YXZ')
    }
    spine.rotation.set(drive * .57, .15 * weight + twist, roll * .58)
    chest.rotation.set(drive * .43 + .24 * header + .04 * sin(scan), .1 * weight + .055 * turn,
      roll * .42 + .14 * strike * kickSide)
    if (dive) {
      spine.rotation.set(spine.rotation.x*(1-dive)+.18*dive, spine.rotation.y*(1-dive),
        spine.rotation.z*(1-dive)-bank*(.48+.38*low))
      chest.rotation.set(chest.rotation.x*(1-dive)+.12*dive, chest.rotation.y*(1-dive),
        chest.rotation.z*(1-dive)-bank*(.22+.12*low))
    }
    neck.rotation.set(-drive * .43, .32 * gaze, -.21 * roll)
    head.rotation.set(-drive * .32 + .2 * near + .25 * header, .68 * gaze, -.25 * roll)

    // Keep keeper reach and the surface-constrained fall/slide solver
    // independent of outfield upper-body phases.
    const upright = !keeper && !hands && !header && !throwing &&
      !response.slide && p.impact?.kind !== 'fall'
    if (upright) {
      duel.sample(p,s,yaw,dt,reset || !duelActive,forward,lateral,spin,phase,front,across,contact,age,kickSide)
      duel.body()
      if (moving) gait.body()
      if (moving) pivot.body()
      reach.load(hips)
    }
    const compression = response.slide ? duel.transfer(response.progress,reset) : 0
    duelActive = upright

    let drop = 0
    for (const leg of legs) drop = Math.max(drop, leg.dropNeeded(root, hips))
    if (!reset) drop = Math.max(drop, hips.position.y - height - dt * 1.1)
    drop = Math.min(drop, rest.y * .165)
    if (!reset && strike && !overrun) drop = Math.min(drop, Math.max(0, hips.position.y - height + dt * 3.8))
    hips.position.y -= drop
    height = hips.position.y
    // Move the entire skeleton for aerial contact. The root stays on the pitch.
    hips.position.y += Math.max(jump, 0)
    timedStrike = upright && strike>0 && contact?.tick===s.tick &&
      Number.isFinite(event?.t) && event.t>=0 && event.t<1 && !!event.contactPoint
    if (timedStrike && kicking) {
      displayOffset(s,tickFraction)
      offset.copy(sampled)
      displayedDrop = drop
    }
    gloves.launch(yaw)
    for (const leg of legs) {
      leg.solve(root, hips, drop, timedStrike && leg===kicking ? offset : undefined)
      const { side, sign } = leg
      gloves.fold(side,sign)
    }
    // A landing can raise the whole body. Solve the arms only after the
    // folded legs have cleared both boot meshes.
    if (gloves.flight && !response.down) land()
    for (const {side,sign} of legs) {
      const arm = joints[side + 'Arm']
      const elbow = joints[side + 'ForeArm']
      previousArm.copy(arm.quaternion)
      previousElbow.copy(elbow.quaternion)
      const pump = sign * activity * (.75 * matched.pump + .25 * cos(2*PI*(phase+.115)) * clamp(forward/3,-1,1))
      const spread = .16 + .1 * run + .54 * guard + .53 * load + .49 * strike + .35 * Math.abs(save) + .13 * anticipate + .39 * response.brace
      joints[side + 'Shoulder'].rotation.set(.13 * pump, -.11 * sign * guard, .09 * sign * load)
      arm.rotation.set(.16 + pump + response.swing - Math.abs(save) * 1.75 + sign * twist * 1.35,
        -.19 * sign * run, sign * clamp(spread + sign * (response.spread + .15 * stumble), .105, 1.48))
      elbow.rotation.set(-.31 - .94 * run - .31 * guard - .16 * pump, 0, -.09 * sign)
      // Let the running wrist drop and turn in as the elbow drives forward.
      // Leave the glove solver and the weight-bearing hand brace independent.
      const relaxed = run * (1 - response.brace) * (1 - hands) * (1 - strike)
      joints[side + 'Hand'].rotation.set(.08*pump + relaxed*(.23 - .13*pump),
        sign*(.1 + .26*relaxed),sign*(.06*load - .18*relaxed))
      if (upright) duel.arm(side,sign)
      if (moving) gait.arm(side,sign)
      if (moving) pivot.arm(side,sign)
      if (hands > .001) gloves.aim(side, sign, yaw, hands,reset?null:previousArm,reset?null:previousElbow)
      if (!reset && hands > .001) {
        arm.quaternion.copy(previousArm.rotateTowards(arm.quaternion, 27 * dt))
        elbow.quaternion.copy(previousElbow.rotateTowards(elbow.quaternion, 30 * dt))
      }
    }
    releaseUpper(p.impact,s.tick,reset)
    const onset = contact?.tick===p.impact?.tick
    ground(response, speed, p, s.players, yaw, onset ? kicking?.sign : 0, reset, compression,
      onset && contact?.slidePlant,gloves.flight)
    tick = s.tick
    match = s.matchId
    player = p.id
  }

  function runningStep(leg, start, yaw, travel, first, strength, length) {
    // Distances in metres along the heading at contact. Each foot stays
    // fixed in world space over .56 m of travel, then swings to its next mark.
    const shift = first ? 0 : length*.5
    const cycle = Math.floor((travel-shift)/length)
    const phase = travel-shift-length*cycle
    const swing = smooth((phase-.56)/(length-.56))
    const mark = shift + .285 + length*(cycle+swing)
    // Keep the planted interval exact. During flight let the recovering
    // shin fold before the opposite heel comes forward under the pelvis.
    const delta = mark-travel
    const excess = Math.max(0, Math.abs(delta)-.32)
    const forwardStep = mark - Math.sign(delta)*excess*excess/(excess+.19)
    const lift = sin(PI*swing)**.69
    const width = leg.sign*(.136+.035*lift)
    nextStep.set(start.x + width*cos(yaw)+forwardStep*sin(yaw),
      leg.sole+(.162+.085*(length-1.8))*lift,
      start.z - width*sin(yaw)+forwardStep*cos(yaw))
    leg.pose(nextStep,yaw+leg.sign*.11,(.48+.42*(length-1.8))*lift*(1-swing),strength)
  }

  function dispose() {
    if (disposed) return
    disposed = true
    root.position.copy(initialPosition)
    root.quaternion.copy(initialRotation)
    hips.position.copy(rest)
    for (const joint of Object.values(joints)) joint.quaternion.identity()
  }

  return { update, dispose }
}
