import { pitch } from '../pitch/index.mjs'

/** @typedef {import('../contracts/index.mjs').Ball} Ball */
/** @typedef {import('../contracts/index.mjs').State & {ball:{applied?:string[]}}} State */
/** @typedef {import('../contracts/index.mjs').Context} Context */
/** @typedef {{a:V3,b:V3,radius:number}} Segment */
/** @typedef {{lo:V3,hi:V3,part:string,radius:number,type:'post'|'net'}} Surface */

/** @typedef {import('../contracts/index.mjs').V3} V3 */
/** @typedef {import('../contracts/index.mjs').Contact & {save?:boolean, deliberate?:boolean}} Contact */

const { ballRadius: R, ballMass: MASS, gravity: G, colliders } = pitch
const floor = R - colliders.ground.constant
const mesh = pitch.net
const SHELL = 2 / 3 // I / (mass * radius²)
const DRAG = 0.5 * 1.225 * Math.PI * R * R / MASS
const DRY = { bounce: 0.58, friction: 0.45, rolling: 1.12 }
const WET = { bounce: 0.46, friction: 0.25, rolling: 0.82 }
const EPS = 1e-9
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
  const stop = SHELL / (1 + SHELL)
  const k = Math.min(stop, maxChange / slip)
  v.x -= k * x
  v.z -= k * z
  w.x += k * z / (SHELL * R)
  w.z -= k * x / (SHELL * R)
  return k === stop
}

// Free motion over a short interval. Magnus is a rotation about omega, so
// even large spin cannot add translational energy.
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
  const omega = length(spin)
  if (omega > EPS) {
    const n = scale(spin, 1 / omega)
    const angle = Math.min(0.003 * omega, DRAG * 0.28 * speed) * dt
    const cross = vec(n.y * v.z - n.z * v.y, n.z * v.x - n.x * v.z, n.x * v.y - n.y * v.x)
    const c = Math.cos(angle)
    const rotated = add(scale(v, c), cross, Math.sin(angle))
    Object.assign(v, add(rotated, n, dot(n, v) * (1 - c)))
  }
  v.y -= G * dt / 2
  return { vel: v, spin: w }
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

/** @param {Ball} ball @param {V3} velocity @param {number} elapsed @param {number} duration @param {Context} ctx @param {Set<string>} used */
function firstHit(ball, velocity, elapsed, duration, ctx, used) {
  const p = ball.pos
  let hit
  if (velocity.y < 0 && p.y + velocity.y * duration <= floor) {
    hit = { time: Math.max(0, (floor - p.y) / velocity.y), ground: true }
  }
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
  const rebound = turf.bounce * speed
  b.vel.y = rebound < 0.42 ? 0 : rebound
  friction(b.vel, b.spin, turf.friction * (speed + b.vel.y))
}

/** @param {Ball} b @param {{normal:V3, box:Surface}} hit @param {number} t @param {Context} ctx */
function goalImpact(b, hit, t, ctx) {
  const { normal, box: { part, type } } = hit
  const speed = Math.max(0, -dot(b.vel, normal))
  const net = type === 'net'
  const tangent = add(b.vel, normal, speed)
  const rebound = net ? 0.022 : 0.72
  b.vel = add(scale(tangent, net ? 0.32 : 0.96), normal, speed * rebound)
  if (normal.y > 1 - EPS && b.vel.y < 0.15) b.vel.y = 0
  b.spin = scale(b.spin, net ? 0.08 : 0.92)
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
  const keeper = s.players.find(p => p.id === c.playerId)
  if (keeper?.position !== 'GK' || keeper.team !== c.team || keeper.red) return false
  const p = s.ball.pos
  // C08 selects the defending keeper. Both teams shoot towards +X in a shootout.
  const sign = s.phase === 'shootout' ? -1 : s.attack[c.team]
  const depth = pitch.halfLength + sign * p.x
  const dx = Math.max(0, -depth, depth - pitch.penaltyArea.depth)
  const dz = Math.max(0, Math.abs(p.z) - pitch.penaltyArea.halfWidth)
  return dx * dx + dz * dz <= R * R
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
  } else {
    if (c.impulse) {
      // N s. The planner already accounts for incoming momentum.
      b.vel = add(b.vel, limit(c.impulse, MASS * 60), 1 / MASS)
    } else {
      const approach = dot(add(b.vel, c.vel, -1), normal)
      if (approach >= 0) return
      b.vel = add(b.vel, normal, -1.42 * approach)
    }
    if (c.spin) b.spin = { ...c.spin }
  }
  const touch = {
    playerId: c.playerId, team: c.team, kind: c.kind, tick: s.tick, t,
    pos: { ...b.pos }, deliberate: c.deliberate ?? (!!c.impulse && !save), save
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

/** @param {Ball} b */
function supported(b) {
  if (b.vel.y !== 0) return false
  if (b.pos.y <= floor) return true
  const { x, y, z } = b.pos
  if (Math.abs(y - mesh.height - R) < EPS && Math.abs(z) <= mesh.halfWidth &&
      Math.abs(x) >= pitch.postX && Math.abs(x) <= mesh.backX) return true
  return Math.abs(y - pitch.barY - pitch.postRadius - R) < EPS &&
    Math.abs(Math.abs(x) - pitch.postX) < EPS && Math.abs(z) <= pitch.postZ
}

/**
 * Advance an independent ball for one fixed tick. Mutates only ball,
 * lastTouch and the per-tick outputs. Contact IDs identify individual actions.
 * @param {State} s
 * @param {Context} ctx
 */
export function stepBall(s, ctx) {
  const b = s.ball
  const { dt, contacts } = ctx
  const turf = ['wet', 'rain'].includes(s.settings?.weather) ? WET : DRY
  b.heldBy ??= null
  b.pos.y = Math.max(floor, b.pos.y)
  ctx.path = [{ t: 0, pos: { ...b.pos } }]
  if (b.heldBy !== null) {
    delete b.applied
    const keeper = s.players.find(p => p.id === b.heldBy)
    if (keeper) {
      b.pos = vec(keeper.pos.x + keeper.facing.x * 0.36, 1.1, keeper.pos.z + keeper.facing.z * 0.36)
    }
    b.vel = vec()
    b.spin = vec()
    sample(ctx.path, b.pos, 1)
    return
  }

  // Retain only continuously offered strike IDs, so snapshots can resume
  // mid-kick without a second impulse or an unbounded history.
  const used = new Set(b.applied?.filter(id => contacts.some(c => c.id === id)))
  const strikes = new Set(used)
  let elapsed = 0
  // Guard against pathological coincident surfaces. Exhaustion leaves the
  // ball at the last safe point instead of advancing through an obstacle.
  for (let i = 0; i < 32 && dt - elapsed > EPS && !b.heldBy; i++) {
    const duration = Math.min(1 / 240, dt - elapsed)
    const support = supported(b)
    const end = forces(b, duration, turf, support)
    const velocity = scale(add(b.vel, end.vel), 0.5)
    const hit = firstHit(b, velocity, elapsed, duration, ctx, used)
    const h = hit ? hit.time : duration
    const next = hit ? forces(b, h, turf, support) : end
    b.pos = add(b.pos, velocity, h)
    b.vel = next.vel
    b.spin = next.spin
    elapsed += h
    const t = Math.min(1, elapsed / dt)
    if (hit && 'ground' in hit) groundImpact(b, turf)
    if (hit && 'box' in hit) goalImpact(b, hit, t, ctx)
    if (hit && 'contact' in hit) {
      const c = hit.contact
      used.add(c.id)
      if (c.impulse) strikes.add(c.id)
      playerImpact(s, hit, t, ctx)
    }
    sample(ctx.path, b.pos, t)
  }
  if (strikes.size) b.applied = [...strikes]
  else delete b.applied
  sample(ctx.path, b.pos, 1)
}
