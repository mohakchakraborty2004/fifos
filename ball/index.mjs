import { pitch } from '../pitch/index.mjs'
import { effectiveKeeper } from '../contracts/keeper.mjs'

/** @typedef {import('../contracts/index.mjs').Ball} Ball */
/** @typedef {import('../contracts/index.mjs').State & {ball:{applied?:string[]}}} State */
/** @typedef {import('../contracts/index.mjs').Context & {
 *   ballSampleAt?:number, ballSample?:{t:number,pos:V3,vel:V3,heldBy:string|null}
 * }} Context */
/** @typedef {{s:State,ctx:Context,used:Set<string>,strikes:Set<string>,sampleAt?:number}} World */
/** @typedef {{a:V3,b:V3,radius:number}} Segment */
/** @typedef {{lo:V3,hi:V3,part:string,radius:number,type:'post'|'net'}} Surface */

/** @typedef {import('../contracts/index.mjs').V2} V2 */
/** @typedef {import('../contracts/index.mjs').V3} V3 */
/** @typedef {import('../contracts/index.mjs').Contact & {save?:boolean, deliberate?:boolean, foot?:'L'|'R'}} Contact */

const { ballRadius: R, ballMass: MASS, gravity: G, colliders } = pitch
const floor = R - colliders.ground.constant
const mesh = pitch.net
const SHELL = 2 / 3 // I / (mass * radius²)
const TANGENTIAL_MASS = SHELL / (1 + SHELL) // contact effective mass / ball mass
const DRAG = 0.5 * 1.225 * Math.PI * R * R / MASS
const MAGNUS = 0.003
const MAX_LIFT = 0.28
const MAX_DELTA_V = 60 // m/s, including reversals of incoming shots
const MAX_SPIN = MAX_DELTA_V / R // rad/s, above the fastest calibrated rolling pass
const footStrikes = new Set(['kick', 'pass', 'driven', 'through', 'loft', 'cross', 'cutback',
  'oneTwo', 'shot', 'placed', 'power', 'chip', 'volley', 'dribble'])
// Normal restitution falls with compression speed. The 2 m underside drop
// targets ~0.77 / 0.61 m on dry / rain-softened turf, within the Premier
// League Pitch Standards Framework (2025, pp.136–137) 0.60–1.00 m band.
// Loss coefficients (s²/m²) retain the harder 10 m/s impact calibration.
const DRY = { bounce: 0.68, loss: 0.0037, friction: 0.45, rolling: 1.12 }
const WET = { bounce: 0.66, loss: 0.0096, friction: 0.25, rolling: 0.82 }
const surface = (weather = 'dry') => weather === 'wet' || weather === 'rain' ? WET : DRY
const EPS = 1e-9
const SAMPLE_TIE = 1e-12 // Normalized tick fraction, independent of collision tolerances.
/** @type {(keyof V3)[]} */
const axes = ['x', 'y', 'z']
/** @type {['x'|'z', number][]} */
const boundaries = [['x', pitch.halfLength + R], ['z', pitch.halfWidth + R]]
const vec = (x = 0, y = 0, z = 0) => ({ x, y, z })
/** @param {V3} a @param {number} k */
const scale = (a, k) => vec(a.x * k, a.y * k, a.z * k)
/** @param {V3} a @param {V3} b @param {number} [k] */
const add = (a, b, k = 1) => vec(a.x + b.x * k, a.y + b.y * k, a.z + b.z * k)
/** @param {V3} a @param {V3} b */
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z
/** @param {V3} a @param {V3} b */
const cross = (a, b) => vec(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x)
/** @param {V3} a */
const length = a => Math.sqrt(dot(a, a))
/** @param {V3} v @param {number} max */
const limit = (v, max) => length(v) > max ? scale(v, max / length(v)) : { ...v }

// Coulomb impulse at the bottom of the shell. Slip couples translation and
// rotation. Limit the impulse to exactly rolling without reversing the slip.
/** @param {V3} v @param {V3} w @param {number} maxChange */
function friction(v, w, maxChange) {
  const x = v.x + R * w.z, z = v.z - R * w.x
  const slip = Math.hypot(x, z)
  if (slip <= EPS) return true
  const k = Math.min(TANGENTIAL_MASS, maxChange / slip)
  v.x -= k * x
  v.z -= k * z
  w.x += k * z / (SHELL * R)
  w.z -= k * x / (SHELL * R)
  return k === TANGENTIAL_MASS
}

// Integrate a = k (omega x velocity) by rotating the velocity around omega.
// Limit the turn rate so lift never exceeds 1/2 rho A Cl |v|² / mass.
// Rodrigues' rotation preserves speed, even at the lift cap.
/** @param {V3} v @param {V3} spin @param {number} speed @param {number} dt */
function magnus(v, spin, speed, dt) {
  const omega = length(spin)
  if (omega <= EPS || !speed) return v
  const n = scale(spin, 1 / omega)
  const angle = Math.min(MAGNUS * omega, DRAG * MAX_LIFT * speed) * dt
  const c = Math.cos(angle)
  const rotated = add(scale(v, c), cross(n, v), Math.sin(angle))
  return add(rotated, n, dot(n, v) * (1 - c))
}

/** @param {Ball} ball @param {number} dt @param {typeof DRY} turf @param {boolean} support */
function forces({ vel, spin }, dt, turf, support) {
  const speed = length(vel)
  const cd = 0.23 + 0.14 / (1 + (speed / 14) ** 4)
  const v = scale(vel, 1 / (1 + DRAG * cd * speed * dt))
  const w = scale(spin, Math.exp(-0.18 * dt))
  if (support) {
    w.y = spin.y * Math.exp(-3 * dt)
    if (Math.abs(w.y) < 0.001) w.y = 0
    // Static friction preserves rolling when air and spin decay differ.
    if (friction(v, w, turf.friction * G * dt)) {
      const remaining = Math.max(0, 1 - turf.rolling * dt / (length(v) || 1))
      v.x *= remaining
      v.z *= remaining
      w.x = v.z / R
      w.z = -v.x / R
    }
    return { vel: v, spin: w }
  }

  v.y -= G * dt / 2
  const air = magnus(v, spin, speed, dt)
  air.y -= G * dt / 2
  return { vel: air, spin: w }
}

// A frame segment and a sheet of mesh are both axis-aligned boxes with
// zero extent on one or more axes. Sphere sweeps round their edges naturally.
/** @param {Segment} segment @param {string} part @returns {Surface} */
function frame({ a, b, radius }, part) {
  return { lo: a, hi: b, part, radius: R + radius, type: 'post' }
}

/** @param {number} sign */
function sheets(sign) {
  const { halfWidth: z, height: y } = mesh
  const x = sign * pitch.postX, back = sign * mesh.backX
  const a = Math.min(x, back), b = Math.max(x, back)
  /** @type {(lo:V3, hi:V3, part:string) => Surface} */
  const net = (lo, hi, part) => ({ lo, hi, part, radius: R, type: 'net' })
  return [
    net(vec(back, 0, -z), vec(back, y, z), 'back'),
    net(vec(a, 0, -z), vec(b, y, -z), 'side'),
    net(vec(a, 0, z), vec(b, y, z), 'side'),
    net(vec(a, y, -z), vec(b, y, z), 'roof')
  ]
}
const surfaces = [
  ...colliders.posts.map(/** @param {Segment} s */ s => frame(s, 'post')),
  ...colliders.crossbars.map(/** @param {Segment} s */ s => frame(s, 'bar')),
  ...colliders.flagposts.map(/** @param {Segment} s */ s => frame(s, 'flagpost')),
  ...sheets(-1), ...sheets(1)
]

// First inward root of |offset + velocity * t|² = radius².
/** @param {V3} offset @param {V3} velocity @param {number} radius */
function entry(offset, velocity, radius) {
  const b = dot(offset, velocity)
  if (b >= -EPS) return Infinity
  const c = dot(offset, offset) - radius * radius
  if (c <= 0) return 0
  const disc = b * b - dot(velocity, velocity) * c
  return disc <= 0 ? Infinity : c / (-b + Math.sqrt(disc))
}

/** @param {V3} p @param {V3} v @param {number} duration @param {Surface} box */
function sweepBox(p, v, duration, box) {
  const { lo, hi, radius } = box
  const times = [0, duration]
  for (const axis of axes) {
    const end = p[axis] + v[axis] * duration
    if (Math.min(p[axis], end) > hi[axis] + radius ||
        Math.max(p[axis], end) < lo[axis] - radius) return
    if (!v[axis]) continue
    for (const bound of [lo[axis], hi[axis]]) {
      const t = (bound - p[axis]) / v[axis]
      if (t > 0 && t < duration) times.push(t)
    }
  }
  times.sort((a, b) => a - b)
  // Between slab crossings the closest feature stays fixed (face, edge
  // or corner). Only axes outside the box contribute to the distance.
  for (let i = 1; i < times.length; i++) {
    const start = times[i - 1], end = times[i]
    if (start === end) continue
    const mid = add(p, v, (start + end) / 2)
    const offset = vec(), relative = vec()
    for (const axis of axes) {
      if (mid[axis] >= lo[axis] && mid[axis] <= hi[axis]) continue
      const bound = mid[axis] < lo[axis] ? lo[axis] : hi[axis]
      offset[axis] = p[axis] + v[axis] * start - bound
      relative[axis] = v[axis]
    }
    const t = entry(offset, relative, radius)
    if (start + t > end) continue
    const d = add(offset, relative, t)
    return { time: start + t, normal: scale(d, 1 / length(d)), box }
  }
}

/** @param {V3} p @param {V3} v @param {number} elapsed @param {number} duration @param {number} dt @param {Contact} contact */
function sweepPlayer(p, v, elapsed, duration, dt, contact) {
  const c = contact
  const relative = add(v, c.vel, -1)
  // pos anchors the moving sphere at c.t. Passive shapes sweep the tick.
  // A planned action cannot impart an impulse before its activation time.
  const scheduled = c.t * dt - elapsed
  const active = c.impulse || c.spin || c.kind === 'catch'
  const start = active ? Math.max(0, scheduled) : 0
  if (start > duration + EPS) return
  const offset = add(add(p, c.pos, -1), c.vel, scheduled)
  const from = add(offset, relative, start)
  const radius = R + c.radius
  const t = active && dot(from, from) <= radius ** 2 + EPS ? 0 : entry(from, relative, radius)
  if (start + t > duration + EPS) return
  const d = add(from, relative, t)
  return { time: Math.min(duration, start + t), normal: scale(d, 1 / (length(d) || 1)), contact }
}

/** @param {Ball} ball @param {V3} velocity @param {number} elapsed @param {number} duration @param {World} [world] */
function firstHit(ball, velocity, elapsed, duration, world) {
  const p = ball.pos
  let hit
  if (velocity.y < 0 && p.y + velocity.y * duration <= floor) {
    // Solve the falling root of y(t) = gap + vy*t + a*t²/2 using
    // the same mean acceleration as this slice's trapezoidal drift.
    // The chord alone would report t=0 for a short arc off the turf.
    const gap = Math.max(0, p.y - floor)
    const vy = ball.vel.y
    const a = 2 * (velocity.y - vy) / duration
    const down = Math.sqrt(Math.max(0, vy * vy - 2 * a * gap))
    const time = vy > 0 ? (vy + down) / -a : 2 * gap / (down - vy)
    hit = { time: Math.min(duration, time), ground: true }
  }
  if (!world) return hit
  const { ctx, used } = world
  if (Math.abs(p.x) + Math.abs(velocity.x) * duration >= pitch.postX - R - pitch.postRadius) {
    for (const box of surfaces) {
      const candidate = sweepBox(p, velocity, duration, box)
      if (candidate && (!hit || candidate.time < hit.time)) hit = candidate
    }
  }
  for (const c of ctx.contacts) {
    if (used.has(c.id)) continue
    const candidate = sweepPlayer(p, velocity, elapsed, duration, ctx.dt, c)
    if (candidate && (!hit || candidate.time < hit.time ||
        (candidate.time === hit.time && 'contact' in hit && c.id < hit.contact.id))) hit = candidate
  }
  return hit
}

/** @param {Ball} b @param {typeof DRY} turf */
function groundImpact(b, turf) {
  b.pos.y = floor
  const speed = Math.max(0, -b.vel.y)
  // Sliding stretches the turf during compression. Model half of the
  // available shear energy as additional loading, using the contact
  // point's effective tangential mass (2/5 m). True roll has zero slip.
  const slipX = b.vel.x + R * b.spin.z
  const slipZ = b.vel.z - R * b.spin.x
  const load = speed * speed + 0.5 * TANGENTIAL_MASS * (slipX * slipX + slipZ * slipZ)
  const rebound = turf.bounce * speed / Math.sqrt(1 + turf.loss * load)
  // Below a few millimetres of free rise, settle into continuous support.
  b.vel.y = rebound < 0.32 ? 0 : rebound
  friction(b.vel, b.spin, turf.friction * (speed + b.vel.y))
}

// A rigid surface grips the moving point of the shell. Only the tangential
// impulse changes spin, and the Coulomb cap can stop slip but never reverse it.
/** @param {V3} tangent @param {V3} spin @param {V3} normal @param {number} maxChange */
function grip(tangent, spin, normal, maxChange) {
  const slip = add(tangent, cross(normal, spin), R)
  return limit(scale(slip, -TANGENTIAL_MASS), maxChange)
}

/** @param {V3} spin @param {V3} normal @param {V3} delta */
function angularImpulse(spin, normal, delta) {
  return limit(add(spin, cross(normal, delta), -1 / (SHELL * R)), MAX_SPIN)
}

/** @param {Ball} b @param {{normal:V3, box:Surface}} hit @param {number} t @param {Context} ctx */
function goalImpact(b, hit, t, ctx) {
  const { normal, box: { part, type } } = hit
  // Cloth receives only the incoming normal speed, in m/s. The normal points
  // from the sheet toward the ball for both inside and outside strikes.
  const speed = Math.max(0, -dot(b.vel, normal))
  const net = type === 'net'
  const tangent = add(b.vel, normal, speed)
  if (net) {
    b.vel = add(scale(tangent, 0.32), normal, speed * 0.022)
    b.spin = scale(b.spin, 0.08)
  } else {
    const rebound = speed * 0.72
    // A smooth painted frame only takes up a tenth of full grip. With
    // zero spin this recovers the calibrated 4% tangential speed loss.
    const spin = scale(b.spin, 0.92)
    const drag = scale(grip(tangent, spin, normal, 0.2 * (speed + rebound)), 0.1)
    b.vel = add(add(tangent, drag), normal, rebound)
    b.spin = angularImpulse(spin, normal, drag)
  }
  if (normal.y > 1 - EPS && b.vel.y < 0.15) b.vel.y = 0
  ctx.emit(type, { part, pos: add(b.pos, normal, -R), normal, speed, t })
  // Separate by roundoff tolerance so tangential gravity cannot retrigger
  // a zero-time impact at a curved edge.
  b.pos = add(b.pos, normal, EPS / 2)
  b.pos.y = Math.max(floor, b.pos.y)
}

/**
 * Local displacement in metres for a net vertex, sampled from a 'net' event.
 * Sum per-impact offsets in presentation. No mesh state or render clock in play.
 * @param {{pos: V3, normal: V3, speed: number}} event
 * @param {V3} point World-space resting vertex
 * @param {number} age Simulation seconds since impact
 * @returns {V3}
 */
export function netDisplacement(event, point, age) {
  if (age <= 0 || age >= 1.5) return vec()
  const d = add(point, event.pos, -1)
  const amplitude = Math.min(0.6, event.speed * 0.02) * Math.exp(-dot(d, d) / 0.8)
  return scale(event.normal, -amplitude * Math.sin(17 * age) * Math.exp(-5 * age))
}

/** @param {State} s @param {Contact} c */
function canCatch(s, c) {
  if (s.phase === 'shootout' && s.shootout?.team === c.team) return false
  if (!c.playerId || effectiveKeeper(s, c.team)?.id !== c.playerId) return false
  const p = s.ball.pos
  // Both teams shoot towards +X in a shootout.
  const sign = s.phase === 'shootout' ? -1 : s.attack[c.team]
  const depth = pitch.halfLength + sign * p.x
  const dx = Math.max(0, -depth, depth - pitch.penaltyArea.depth)
  const dz = Math.max(0, Math.abs(p.z) - pitch.penaltyArea.halfWidth)
  return dx * dx + dz * dz <= R * R
}

/**
 * A planner's impulse is already the complete change in momentum, including
 * the player's motion and the intended weight of the kick. Only a passive
 * collision needs a restitution impulse in the moving collider's frame.
 * @param {Ball} b @param {Contact} c @param {V3} normal
 */
function transfer(b, c, normal) {
  let delta
  if (c.impulse) {
    delta = scale(limit(c.impulse, MASS * MAX_DELTA_V), 1 / MASS)
  } else {
    const relative = add(b.vel, c.vel, -1)
    const approach = dot(relative, normal)
    if (approach >= 0) return false
    const rebound = -1.42 * approach
    const tangent = add(relative, normal, -approach)
    delta = add(grip(tangent, b.spin, normal, 0.2 * rebound), normal, rebound)
  }
  b.vel = add(b.vel, delta)
  // An explicit world-space target includes the strike's spin already.
  // Duel planners prescribe centre-of-mass changes for the whole challenge.
  // Their extended leg volumes don't identify a point of application.
  if (c.spin) b.spin = limit(c.spin, MAX_SPIN)
  else if (!c.impulse || footStrikes.has(c.kind)) {
    // Angular impulse is (-R n) x J, with I = SHELL m R².
    b.spin = angularImpulse(b.spin, normal, delta)
  }
  return true
}

/** @param {State} s @param {{normal:V3, contact:Contact}} hit @param {number} t @param {Context} ctx */
function playerImpact(s, hit, t, ctx) {
  const { contact: c, normal } = hit
  const b = s.ball
  const save = c.save ?? ['save', 'catch', 'parry', 'punch', 'tip'].includes(c.kind)
  if (c.kind === 'catch') {
    // The keeper planner owns handling restrictions such as back-passes.
    if (!canCatch(s, c)) return
    b.heldBy = c.playerId
    b.vel = vec()
    b.spin = vec()
  } else if (!transfer(b, c, normal)) return
  /** @type {import('../contracts/index.mjs').Touch & {foot?:'L'|'R', contactPoint?:V3}} */
  const touch = {
    playerId: c.playerId, team: c.team, kind: c.kind, tick: s.tick, t,
    pos: { ...b.pos }, deliberate: c.deliberate ?? (!!c.impulse && !save), save
  }
  if (c.impulse && !save && footStrikes.has(c.kind)) {
    if (c.foot === 'L' || c.foot === 'R') touch.foot = c.foot
    // The sweep normal points from the moving boot to the ball centre.
    // Exactly coincident centres have no well-defined surface direction.
    if (length(normal) > EPS) touch.contactPoint = add(b.pos, normal, -R)
  }
  ctx.touches.push(touch)
  s.lastTouch = touch
  const tackle = c.kind === 'tackle' || c.kind === 'slide'
  ctx.emit(save ? 'save' : tackle ? 'tackle' : c.impulse ? 'kick' : 'touch', { ...touch })
}

// Keep exact whole-ball boundary samples even on a shot that crosses and
// rebounds in one tick. Referee alone decides which crossing counts.
/** @param {Context['path']} path @param {V3} pos @param {number} t */
function sample(path, pos, t) {
  const last = path[path.length - 1]
  if (t <= last.t) return
  const crossings = []
  for (const [axis, edge] of boundaries) {
    if (Math.abs(pos[axis]) <= edge || Math.abs(last.pos[axis]) >= edge) continue
    const line = Math.sign(pos[axis]) * edge
    const u = (line - last.pos[axis]) / (pos[axis] - last.pos[axis])
    const point = add(last.pos, add(pos, last.pos, -1), u)
    point[axis] = line
    crossings.push({ pos: point, t: last.t + (t - last.t) * u })
  }
  for (const point of crossings.sort((a, b) => a.t - b.t)) {
    if (point.t > path[path.length - 1].t && point.t < t) path.push(point)
  }
  path.push({ pos: { ...pos }, t })
}

/** @param {Ball} b @param {boolean} includeGoal */
function supported(b, includeGoal) {
  if (b.vel.y !== 0) return false
  if (b.pos.y <= floor) return true
  if (!includeGoal) return false
  const { x, y, z } = b.pos
  if (Math.abs(y - mesh.height - R) < EPS && Math.abs(z) <= mesh.halfWidth &&
      Math.abs(x) >= pitch.postX && Math.abs(x) <= mesh.backX) return true
  return Math.abs(y - pitch.barY - pitch.postRadius - R) < EPS &&
    Math.abs(Math.abs(x) - pitch.postX) < EPS && Math.abs(z) <= pitch.postZ
}

// A secured ball can still cross a line, but cannot pass through a post.
// Slide along the frame without adding a free-ball rebound or a second save.
/** @param {V3} from @param {V3} to @param {Context['path']} path */
function carryPath(from, to, path) {
  if (Math.max(Math.abs(from.x), Math.abs(to.x)) < pitch.postX - R - pitch.postRadius) return to
  let elapsed = 0
  for (let i = 0; i < 2; i++) {
    const delta = add(to, from, -1)
    let hit
    for (const box of surfaces) {
      if (box.type !== 'post') continue
      const next = sweepBox(from, delta, 1, box)
      if (next && (!hit || next.time < hit.time)) hit = next
    }
    if (!hit) return to
    from = add(from, delta, hit.time)
    elapsed += (1 - elapsed) * hit.time
    sample(path, from, elapsed)
    to = add(to, hit.normal, -(1 - hit.time) * dot(delta, hit.normal))
    to.y = Math.max(floor, to.y)
  }
  return from
}

/**
 * The previous held centre is the entire gather state. C08 records the
 * keeper's feet before movement, so translation does not use up arm reach.
 * @param {State} s
 * @param {State['players'][number]} keeper
 * @param {Context} ctx
 */
function gather(s, keeper, ctx) {
  const { pos, facing } = keeper
  const target = vec(pos.x + facing.x * 0.36, 1.1, pos.z + facing.z * 0.36)
  const touch = s.lastTouch
  if (touch?.kind !== 'catch' || touch.playerId !== keeper.id || !touch.pos ||
      !Number.isInteger(touch.tick) || touch.tick > s.tick) return target
  const from = s.ball.pos
  if (touch.tick === s.tick || ctx.dt <= 0) return from

  const feet = /** @type {V2|undefined} */ (keeper.keeper?.feet)
  const carried = feet ? add(from, vec(pos.x - feet.x, 0, pos.z - feet.z)) : from
  const reach = add(target, carried, -1)
  // Match C08's maximum glove speed, with a separate world-space bound
  // for a simultaneous sprint and turn. Return the exact target at rest.
  const armStep = 7.5 * ctx.dt
  const hand = length(reach) <= armStep ? target : add(carried, limit(reach, armStep))
  const travel = add(hand, from, -1)
  const maxStep = 12 * ctx.dt
  const next = length(travel) <= maxStep ? hand : add(from, limit(travel, maxStep))
  return carryPath(from, next, ctx.path)
}

/** @param {Ball} b @param {number} t @param {V3} [pos] */
function snapshot(b, t, pos = b.pos) {
  return { t, pos: { ...pos }, vel: { ...b.vel }, heldBy: b.heldBy ?? null }
}

// A carry can slide around a post. Follow its actual segments, retaining
// the keeper's zero free-ball velocity even while the centre moves.
/** @param {Context['path']} path @param {number} t */
function carriedPosition(path, t) {
  let a = path[0]
  for (const b of path) {
    if (t === b.t) return b.pos
    if (t < b.t) return add(a.pos, add(b.pos, a.pos, -1), (t - a.t) / (b.t - a.t))
    a = b
  }
  return a.pos
}

/**
 * Advance an independent ball for one fixed tick. Mutates only ball,
 * lastTouch and the per-tick outputs. Contact IDs identify individual actions.
 * Request a detached motion sample with ctx.ballSampleAt in [0, 1].
 * @param {State} s
 * @param {Context} ctx
 */
export function stepBall(s, ctx) {
  const b = s.ball
  const { dt, contacts, ballSampleAt } = ctx
  const sampleAt = typeof ballSampleAt === 'number' && ballSampleAt >= 0 && ballSampleAt <= 1
    ? ballSampleAt : undefined
  if (ctx.ballSample !== undefined) delete ctx.ballSample
  const turf = surface(s.settings?.weather)
  b.heldBy ??= null
  b.pos.y = Math.max(floor, b.pos.y)
  ctx.path = [{ t: 0, pos: { ...b.pos } }]
  if (b.heldBy !== null) {
    delete b.applied
    const keeper = s.players.find(p => p.id === b.heldBy)
    if (keeper) b.pos = gather(s, keeper, ctx)
    b.vel = vec()
    b.spin = vec()
    sample(ctx.path, b.pos, 1)
    if (sampleAt !== undefined) ctx.ballSample = snapshot(b, sampleAt, carriedPosition(ctx.path, sampleAt))
    return
  }

  // Retain only continuously offered strike IDs, so snapshots can resume
  // mid-kick without a second impulse or an unbounded history.
  const used = new Set(b.applied?.filter(id => contacts.some(c => c.id === id)))
  const strikes = new Set(used)
  advance(b, dt, turf, { s, ctx, used, strikes, sampleAt })
  // A catch or the iteration limit can end motion before the requested time.
  if (sampleAt !== undefined && !ctx.ballSample) ctx.ballSample = snapshot(b, sampleAt)
  if (strikes.size) b.applied = [...strikes]
  else delete b.applied
  sample(ctx.path, b.pos, 1)
}

/** @param {Ball} b @param {number} dt @param {typeof DRY} turf @param {World} [world] */
function advance(b, dt, turf, world) {
  let elapsed = 0
  // Guard against pathological coincident surfaces. Exhaustion leaves the
  // ball at the last safe point instead of advancing through an obstacle.
  for (let i = 0; i < 32 && dt - elapsed > EPS && !b.heldBy; i++) {
    const duration = Math.min(1 / 240, dt - elapsed)
    const support = supported(b, !!world)
    const end = forces(b, duration, turf, support)
    const velocity = scale(add(b.vel, end.vel), 0.5)
    const hit = firstHit(b, velocity, elapsed, duration, world)
    const h = hit ? hit.time : duration
    // Wait until the first span ending strictly after all tied impacts.
    // Integrate only the requested prefix from the real slice start. The
    // sweep chord can depend on a later ground hit and loses precision on
    // very short spans. Never split the actual solver step for a sample.
    if (world?.sampleAt !== undefined && (elapsed + h) / dt > world.sampleAt + SAMPLE_TIE) {
      const t = world.sampleAt
      if (elapsed / dt >= t - SAMPLE_TIE) {
        world.ctx.ballSample = snapshot(b, t)
      } else {
        const partial = t * dt - elapsed
        const vel = forces(b, partial, turf, support).vel
        const pos = add(b.pos, add(b.vel, vel), partial * 0.5)
        pos.y = Math.max(floor, pos.y)
        world.ctx.ballSample = { t, pos, vel, heldBy: null }
      }
      world.sampleAt = undefined
    }
    const next = hit ? forces(b, h, turf, support) : end
    const drift = hit && 'ground' in hit ? scale(add(b.vel, next.vel), 0.5) : velocity
    b.pos = add(b.pos, drift, h)
    b.vel = next.vel
    b.spin = next.spin
    elapsed += h
    if (hit && 'ground' in hit) groundImpact(b, turf)
    if (!world) continue
    const { s, ctx, used, strikes } = world
    const t = Math.min(1, elapsed / dt)
    if (hit && 'box' in hit) goalImpact(b, hit, t, ctx)
    if (hit && 'contact' in hit) {
      const c = hit.contact
      used.add(c.id)
      if (c.impulse) strikes.add(c.id)
      playerImpact(s, hit, t, ctx)
    }
    sample(ctx.path, b.pos, t)
  }
}

/**
 * Project a free ball through air and turf, excluding players, frame and nets.
 * The same tick boundaries as live play matter after a fractional bounce.
 * Never writes game state, generates contacts or emits events.
 * @param {Ball} ball
 * @param {number} seconds
 * @param {string} [weather]
 * @returns {{pos: V3, vel: V3, spin: V3}}
 */
export function predictFlight(ball, seconds, weather = 'dry') {
  const b = { pos: { ...ball.pos }, vel: { ...ball.vel }, spin: { ...ball.spin } }
  if (ball.heldBy || !Number.isFinite(seconds) || seconds <= 0) return b
  const turf = surface(weather)
  const ticks = seconds * 60
  for (let i = 0; i < ticks; i++) {
    advance(b, Math.min(1, ticks - i) / 60, turf)
    if (!length(b.vel) && !length(b.spin) && b.pos.y === floor) break
  }
  return b
}
