import { createGloves } from './gloves.mjs'
import { clamp, createLeg, smooth, wrap } from './legs.mjs'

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
 * simulation state, including its tick (also during replays). No ball prediction
 * or visual joint position is ever sent back to simulation.
 * @param {typeof import('three')} THREE
 * @param {{root:import('three').Group,joints:Record<string,import('three').Bone>}} athlete
 */
export function createMotion(THREE, { root, joints }) {
  const { hips, spine, chest, neck, head } = joints
  const rest = hips.position.clone()
  const legs = [createLeg(THREE, joints, 'left', 1), createLeg(THREE, joints, 'right', -1)]
  const gloves = createGloves(THREE, root, joints)
  const point = new THREE.Vector3()
  const support = new THREE.Vector3()
  const target = new THREE.Vector3()
  const origin = new THREE.Vector3()
  const initialPosition = root.position.clone()
  const initialRotation = root.quaternion.clone()
  let match, player, tick, contact, supportYaw, kickYaw, kicking, facing
  let height = 0, stride = 0, phase = 0, speed = 0, turn = 0, load = 0, brake = 0
  let guard = 0, anticipate = 0, activity = 0, gaze = 0, disposed = false

  function startContact(event, s, lateral, yaw) {
    const kind = event.save || event.type === 'save' ? 'save' : event.kind ?? event.action ?? event.type
    const pos = event.pos ?? s.ball.pos
    point.set(pos.x, pos.y ?? .11, pos.z)
    origin.copy(root.position)
    const side = (point.x - origin.x) * cos(yaw) - (point.z - origin.z) * sin(yaw)
    kicking = Math.abs(side) > .05 ? legs[Number(side < 0)] :
      legs[Number(legs[0].target.y <= legs[1].target.y)]
    const standing = kicking === legs[0] ? legs[1] : legs[0]
    support.copy(standing.target)
    support.y = standing.sole
    supportYaw = standing.yaw
    const fore = (point.x - origin.x) * sin(yaw) + (point.z - origin.z) * cos(yaw)
    kickYaw = yaw + clamp(atan2(side - kicking.sign * .095, Math.max(.22, fore)), -.94, .94)
    const power = shots.has(kind) ? 1 : passes.has(kind) || kind === 'kick' ? .74 :
      kind === 'slide' || kind === 'tackle' ? .85 : .36
    contact = {
      tick: event.tick, fraction: event.t ?? 1, power, kind,
      foot: !upperBody.has(kind) && !(kind === 'block' && point.y > .45),
      side: Math.sign(side || lateral || 1)
    }
  }

  /** @param {import('../contracts/index.mjs').Player & {keeper?:{mode:string,hand:import('../contracts/index.mjs').V3}}} p
   * @param {import('../contracts/index.mjs').State} s
   * @param {number} dt Rendered seconds since last update.
   */
  function update(p, s, dt) {
    if (disposed) return
    const distance = hypot(p.pos.x - root.position.x, p.pos.z - root.position.z)
    const reset = match !== s.matchId || player !== p.id || tick === undefined ||
      s.tick < tick || s.tick - tick > 12 || distance > 1.8
    const yawGoal = atan2(p.facing.x, p.facing.z)
    const paused = !reset && tick === s.tick && !distance && facing === yawGoal && stride === p.stride
    dt = paused ? 0 : clamp(dt, 0, .2)
    const blend = rate => reset ? 1 : 1 - exp(-rate * dt)
    facing = yawGoal
    const delta = reset ? 0 : clamp(wrap(yawGoal - root.rotation.y), -10 * dt, 10 * dt)
    const yaw = reset ? yawGoal : root.rotation.y + delta
    root.rotation.set(0, yaw, 0)
    root.position.set(p.pos.x, 0, p.pos.z)
    const vx = p.vel.x, vz = p.vel.z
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
    const ready = near * smooth((dx * sin(yaw) + dz * cos(yaw) + .1) / .4)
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
    const duty = clamp((.59 - .28 * shuffle) * hz / Math.max(.1, speed), .1, .55)
    const wave = cos(2 * PI * (phase - duty * .5)) * activity
    const weight = sin(2 * PI * phase) * activity
    const width = .023 + .041 * guard + .025 * load + .093 * shuffle
    for (const leg of legs) {
      leg.gait(root, (phase + (leg.sign < 0 ? .5 : 0)) % 1, duty, 1 / hz, vx, vz, run, turn, width, reset || activity < .02)
      const x = leg.sign * (leg.reach * .116 + width)
      target.set(p.pos.x + cos(yaw) * x, leg.sole, p.pos.z - sin(yaw) * x)
      leg.pose(target, yaw + leg.sign * .085, 0, 1 - activity)
    }

    if (reset) contact = null
    const event = latestContact(p, s)
    if (event && s.tick - event.tick < 25 && (!contact || event.tick > contact.tick)) {
      startContact(event, s, lateral, yaw)
    }
    // A replay, paused tick or repeated snapshot must never restart the swing.
    const age = contact ? (s.tick - contact.tick + 1 - contact.fraction) / HZ : Infinity
    const envelope = 1 - smooth((age - .055) / .34)
    const strike = contact?.foot ? envelope * contact.power : 0
    const header = contact?.kind === 'header' ? envelope : 0
    const save = contact?.kind === 'save' ? envelope * contact.side : 0
    const throwing = contact?.kind === 'throw' ? envelope : 0
    const bump = contact && !contact.foot && !header && !save && !throwing ? envelope * contact.side : 0
    const held = s.ball.heldBy === p.id
    const hands = gloves.track(p, s, point, yaw, held, save, throwing, age, blend(24))
    const follow = smooth((age - 1 / HZ) / .12)
    const kickSide = kicking?.sign ?? 1
    if (strike) {
      const travel = origin.distanceTo(root.position)
      const release = Math.max(smooth((age - .105) / .21), smooth((travel - .18) / .5))
      const standing = kicking === legs[0] ? legs[1] : legs[0]
      standing.pose(support, supportYaw, 0, 1 - release)
      // Meet the near face of a 22 cm ball with the boot, then sweep through
      // along the direction recorded at impact, even if the ball moves away.
      const sweep = follow * contact.power
      // B10's upper toe box extends .027 body heights beyond its pivot.
      // At .04 m below centre, the ball surface is .102 m behind centre.
      const setback = kicking.toeLength * (1 + .027 / .09) + .102 - sweep * .39
      target.set(point.x - sin(kickYaw) * setback,
        Math.max(kicking.sole, point.y - kicking.toeHeight - .05) + sweep * .28,
        point.z - cos(kickYaw) * setback)
      target.sub(origin).clampLength(0, kicking.reach * 1.03).add(origin)
      kicking.pose(target, kickYaw, -.24 * sweep, envelope * (1 - smooth((travel - .26) / .72)))
    } else if (anticipate > .01 && !held && hands < .01) {
      // Anticipate a possible reception without playing a kick on proximity.
      const leg = legs[Number(sideBall <= .025)]
      const lead = clamp(dx * sin(yaw) + dz * cos(yaw) - .49, -.09, .2)
      target.copy(leg.target)
      target.x += sin(yaw) * lead
      target.z += cos(yaw) * lead
      target.y += .044
      leg.pose(target, yaw + leg.sign * .18, .1, anticipate * (1 - guard))
    }

    const time = s.tick / HZ
    const scan = time * 2.7 + p.number * 1.71
    const look = clamp(wrap(atan2(dx, dz) - yaw), -.82, .82)
    gaze += ((look * (.42 + .33 * near) + sin(scan) * .28 * (1 - near)) - gaze) * blend(8)
    const lean = clamp(.052 * turn * run + .046 * lateral, -.29, .29)
    const stumble = load * sin(time * 16 + p.number)
    const twist = strike * kickSide * (.16 + .28 * follow)
    const drive = .055 + .19 * run + .19 * brake + .135 * guard + .32 * load + .18 * strike + gloves.lean
    const roll = -lean - .18 * stumble - .24 * bump - gloves.roll
    const bob = activity * (.016 + .044 * run) * wave * wave
    hips.position.copy(rest)
    hips.position.y -= .025 + bob + .075 * load + .04 * guard + .02 * anticipate
    hips.position.x += .026 * wave - kickSide * strike * .048
    const jump = header * clamp(point.y - rest.y * 1.77, -.16, .38)
    hips.position.y += Math.min(jump, 0) - gloves.drop
    if (strike) {
      // A small weight shift extends reachable passes without moving the root.
      const reach = target.distanceTo(root.position)
      const shift = clamp(reach - .46, 0, .115) * envelope
      hips.position.z += shift * cos(kickYaw - yaw)
      hips.position.x += shift * sin(kickYaw - yaw)
    }
    hips.rotation.set(.035 * run, -.1 * weight - twist * .48, .055 * wave)
    spine.rotation.set(drive * .57, .15 * weight + twist, roll * .58)
    chest.rotation.set(drive * .43 + .24 * header + .04 * sin(scan), .1 * weight + .055 * turn,
      roll * .42 + .14 * strike * kickSide)
    neck.rotation.set(-drive * .43, .32 * gaze, -.21 * roll)
    head.rotation.set(-drive * .32 + .2 * near + .25 * header, .68 * gaze, -.25 * roll)

    let drop = 0
    for (const leg of legs) drop = Math.max(drop, leg.dropNeeded(root, hips))
    if (!reset) drop = Math.max(drop, hips.position.y - height - dt * 1.1)
    drop = Math.min(drop, rest.y * .165)
    hips.position.y -= drop
    height = hips.position.y
    // Move the entire skeleton for aerial contact. The root stays on the pitch.
    hips.position.y += Math.max(jump, 0)
    for (const leg of legs) {
      leg.solve(root, hips, drop)
      const { side, sign } = leg
      const pump = sign * cos(2 * PI * (phase + .115)) * activity * (.28 + .56 * run) * clamp(forward / 2, -1, 1)
      const spread = .16 + .1 * run + .54 * guard + .53 * load + .49 * strike + .35 * Math.abs(save) + .13 * anticipate
      joints[side + 'Shoulder'].rotation.set(.13 * pump, -.11 * sign * guard, .09 * sign * load)
      joints[side + 'Arm'].rotation.set(.16 + pump - Math.abs(save) * 1.75 + sign * twist * 1.35,
        -.19 * sign * run, sign * spread + .15 * stumble)
      joints[side + 'ForeArm'].rotation.set(-.31 - .94 * run - .31 * guard - .16 * pump, 0, -.09 * sign)
      joints[side + 'Hand'].rotation.set(.08 * pump, sign * .1, sign * .06 * load)
      if (hands > .001) gloves.aim(side, sign, yaw, hands)
    }
    tick = s.tick
    match = s.matchId
    player = p.id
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
