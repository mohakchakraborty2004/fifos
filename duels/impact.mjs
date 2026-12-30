/** @typedef {import('../contracts/index.mjs').Player & {impact?:Impact}} Player */
/** @typedef {import('../contracts/index.mjs').V2} V2 */
/** @typedef {'pressure'|'stumble'|'fall'|'slide'} Kind */
/** @typedef {{tick:number,dx:number,dz:number,strength:number,kind:Kind,durationTicks:number}} Impact */

const clamp = x => Math.max(0, Math.min(1, x))
const dot = (a, b) => a.x*b.x + a.z*b.z
const priority = { pressure: 1, stumble: 2, fall: 3, slide: 4 }
const pressureSpeed = 0.5 // m/s of inward relative motion
const offBalance = p => p.recovery > 0 && p.impact && p.impact.kind !== 'pressure'
export const BODY = 0.28
const diameter = 2*BODY

/** First entry into a sphere in relative coordinates. Infinity means no hit. */
export function entry(x, y, z, dx, dy, dz, radius) {
  const c = x*x + y*y + z*z - radius*radius
  if (c <= 0) return 0
  const b = x*dx + y*dy + z*dz
  if (b >= 0) return Infinity
  const discriminant = b*b - (dx*dx + dy*dy + dz*dz) * c
  if (discriminant < 0) return Infinity
  const t = c / (Math.sqrt(discriminant) - b)
  return t <= 1 ? t : Infinity
}

/** Effective mass in kg includes the support of a planted, braced foot.
 * @param {Player} p
 * @param {boolean} shield
 */
function stance(p, shield) {
  const running = clamp(Math.hypot(p.vel.x, p.vel.z)/9)
  const plant = Math.abs(Math.cos(2*Math.PI*p.stride))
  const support = (1 - 0.55*running) * (0.6 + 0.4*plant) * (0.4 + 0.6*p.stamina) * p.balance
  const mass = (64 + 24*p.attributes.strength/99) * (1 + 0.22*support + (shield ? 0.38 : 0))
  return { p, mass, support, shield }
}

// The first loss of footing cuts off strikes. Only the strongest response
// drives the pose and balance loss, even with reciprocal commands.
function reaction(side, normal, load, t) {
  const { p, shield, support } = side
  const back = dot(p.facing, normal)
  const exposure = 1 + 0.2*Math.max(0, back) + 0.12*(1 - Math.abs(back))
  const strength = clamp(load * exposure * (1.22 - 0.4*support) * (shield ? 0.82 : 1))
  const kind = strength >= 0.72 ? 'fall' : strength >= 0.34 ? 'stumble' : 'pressure'
  if (kind !== 'pressure') side.interrupted = Math.min(t, side.interrupted ?? 1)
  if (strength === 0 || (side.hit && side.hit.strength >= strength)) return
  side.hit = { normal, strength, kind }
}

function apply(s, ctx, { p, hit }) {
  if (!hit) return
  const { normal, strength, kind } = hit
  if (p.impact && priority[p.impact.kind] >= priority[kind]) return
  let seconds = 0.1 + 0.2*strength
  if (kind === 'stumble') seconds = 0.12 + 0.4*strength
  if (kind === 'fall') seconds = 0.55 + 0.6*strength
  if (kind === 'slide') seconds = p.recovery
  const durationTicks = Math.ceil(seconds/ctx.dt)
  // Canonicalize signed zero so a JSON snapshot preserves the direction.
  p.impact = { tick: s.tick, dx: normal.x || 0, dz: normal.z || 0, strength, kind, durationTicks }
  if (kind !== 'slide') p.balance = clamp(p.balance - strength*(kind === 'pressure' ? 0.45 : 0.85))
  if (kind !== 'pressure') p.recovery = Math.max(p.recovery, durationTicks*ctx.dt)
}

// Exchange opposing normal momentum once. A boot can trip a runner without
// coupling both bodies as rigidly as shoulder-to-shoulder contact.
function collide({ a, b, normal, kind, mutualShoulder, bodies, t }) {
  const v = a.p.vel, w = b.p.vel
  const vn = dot(v, normal), wn = dot(w, normal)
  const closing = Math.max(0, vn - wn)
  // A leg can trip a runner before the bodies meet. If both are still
  // recovering, or only creeping together under friction, dissipate the
  // closing speed without a second push. A fresh charge still transfers
  // momentum. The common normal speed is the one closest to rest.
  const recovering = a.p.recovery > 0 && b.p.recovery > 0
  if (!kind && closing > 0 && (recovering || closing < pressureSpeed) &&
      (offBalance(a.p) || offBalance(b.p))) {
    const shared = Math.max(wn, Math.min(0, vn))
    a.p.vel = { x: v.x + normal.x*(shared-vn), z: v.z + normal.z*(shared-vn) }
    b.p.vel = { x: w.x + normal.x*(shared-wn), z: w.z + normal.z*(shared-wn) }
    return
  }
  const leg = kind === 'tackle' || kind === 'slide'
  const coupling = bodies ? 1 : kind === 'slide' ? 0.55 : 0.4
  const impulse = closing * coupling / (1/a.mass + 1/b.mass)
  const recoil = impulse/a.mass, push = impulse/b.mass
  a.p.vel = { x: v.x - normal.x*recoil, z: v.z - normal.z*recoil }
  b.p.vel = { x: w.x + normal.x*push, z: w.z + normal.z*push }

  // The trip load affects footing only. It adds no translational energy.
  const trip = leg ? (kind === 'slide' ? 0.22 : 0.08) + 0.05*closing : 0
  if (closing < pressureSpeed && !leg) return
  // When both players commit a shoulder into this pair, both are braced.
  // The order of their reports must not decide who takes the unbraced load.
  const initiatingLoad = kind ? 0.11 : 0.12
  const receivingLoad = kind && !mutualShoulder ? 0.22 : initiatingLoad
  reaction(a, { x: -normal.x, z: -normal.z }, recoil * initiatingLoad, t)
  reaction(b, normal, push * receivingLoad + trip, t)
}

// Resolve penetration independently of impact. Extra passes in a crowd
// only shift positions, never applying another impulse or reporting a foul.
function separate(players, side) {
  for (let pass = 0; pass < 10; pass++) {
    let moved = false
    for (let i = 0; i < players.length; i++) {
      const a = players[i]
      for (let j = i + 1; j < players.length; j++) {
        const b = players[j]
        const x = b.pos.x-a.pos.x, z = b.pos.z-a.pos.z
        const squared = x*x + z*z
        if (squared >= diameter*diameter) continue
        const gap = Math.sqrt(squared)
        const n = gap ? { x: x/gap, z: z/gap } : a.facing
        const left = side(a), right = side(b)
        const share = right.mass / (left.mass + right.mass)
        const depth = diameter - gap
        a.pos = { x: a.pos.x - n.x*depth*share, z: a.pos.z - n.z*depth*share }
        b.pos = { x: b.pos.x + n.x*depth*(1-share), z: b.pos.z + n.z*depth*(1-share) }
        if (depth > 0.0001) moved = true
      }
    }
    if (!moved) break
  }
}

/**
 * Called after every ball contact and challenge has been planned. No ball
 * writes. B03 owns subsequent braking, balance regain and recovery countdown.
 * @param {import('../contracts/index.mjs').State} s
 * @param {import('../contracts/index.mjs').Context & {recoveryLocked?:ReadonlySet<string>,keeperTargets?:ReadonlyMap<string,V2>}} ctx
 * @param {Player[]} players
 * @param {{p:Player,victim:Player|null,normal:V2,axis:V2,evidence:{kind:string,t:number}}[]} challenges
 * @returns {Map<string,number>} First disruptive contact fraction by player ID.
 */
export function resolveImpacts(s, ctx, players, challenges) {
  const sides = new Map()
  const pairs = []
  let overlap = false
  function side(p) {
    if (!sides.has(p)) sides.set(p, stance(p, !!ctx.commands[p.id]?.shield))
    return sides.get(p)
  }

  // Detect before projection so moving a crowded player out of overlap
  // cannot manufacture a new impact. Stable player IDs break exact ties.
  for (let i = 0; i < players.length; i++) {
    const a = players[i]
    if (a.impact && (s.tick < a.impact.tick || s.tick - a.impact.tick >= a.impact.durationTicks)) {
      delete a.impact
    }
    for (let j = i + 1; j < players.length; j++) {
      const b = players[j]
      const x = b.pos.x-a.pos.x, z = b.pos.z-a.pos.z
      const bodies = x*x + z*z <= diameter*diameter
      if (!bodies && !challenges.length) continue
      overlap ||= bodies
      const contact = challenges.find(c =>
        (c.p === a && c.victim === b) || (c.p === b && c.victim === a))
      if (contact) {
        const { p, victim, normal, evidence } = contact
        const mutualShoulder = evidence.kind === 'shoulder' && challenges.some(c =>
          c.p === victim && c.victim === p && c.evidence.kind === 'shoulder')
        pairs.push({ a: side(p), b: side(victim), normal, kind: evidence.kind, mutualShoulder, bodies, t: evidence.t })
      } else if (bodies) {
        const dx = (b.vel.x - a.vel.x)*ctx.dt, dz = (b.vel.z - a.vel.z)*ctx.dt
        const t = Math.min(1, entry(x-dx, 0, z-dz, dx, 0, dz, diameter))
        const gap = Math.hypot(x, z)
        const normal = gap ? { x: x/gap, z: z/gap } : a.facing
        pairs.push({ a: side(a), b: side(b), normal, kind: null, bodies, t })
        // C08 has already cleared heldBy on release. Observe each opposing
        // pair once, before any impulse, recovery change or crowd projection.
        const holder = s.ball.heldBy
        if (holder && a.team !== b.team && (a.id === holder || b.id === holder)) {
          const keeper = a.id === holder ? a : b
          const p = keeper === a ? b : a
          // Point from opponent to keeper. Coincident centres have no inward axis.
          const sign = !gap ? 0 : keeper === a ? -1 : 1
          const locked = ctx.recoveryLocked?.has(p.id) || p.recovery > 0
          const move = locked ? null : ctx.commands[p.id]?.move
          const magnitude = move ? Math.hypot(move.x, move.z) : 0
          const drive = move ? clamp(sign * dot(move, normal) / Math.max(1, magnitude)) : 0
          ctx.evidence.push({ type: 'keeperContact', playerId: p.id, team: p.team, victimId: keeper.id,
            pos: { ...p.pos }, t, depth: Math.max(0, diameter - gap),
            playerIn: sign * dot(p.vel, normal) || 0, keeperIn: -sign * dot(keeper.vel, normal) || 0,
            speed: Math.hypot(p.vel.x, p.vel.z), drive, moveStrength: Math.min(1, magnitude) })
        }
      }
    }
  }
  // Only actual pairs populate sides. An earlier push can outlast contact.
  const keeper = s.ball.heldBy && players.find(p => p.id === s.ball.heldBy)
  if (keeper && ctx.keeperTargets) for (const p of players) {
    if (p.team === keeper.team) continue
    const target = ctx.keeperTargets.get(p.id)
    if (!target) continue
    const x = keeper.pos.x-p.pos.x, z = keeper.pos.z-p.pos.z
    const gap = Math.hypot(x, z)
    const axis = gap ? { x: x/gap, z: z/gap } : { x: 0, z: 0 }
    const report = { type: 'keeperApproach', playerId: p.id, team: p.team, victimId: keeper.id,
      preIn: dot(p.vel, axis) || 0, targetIn: dot(target, axis) || 0, deltaIn: 0 }
    ctx.evidence.push(report)
    const state = sides.get(p)
    if (state) state.approach = { axis, report }
  }
  for (const pair of pairs.sort((a, b) => a.t - b.t)) {
    const { a, b } = pair
    const left = b.p !== keeper && a.approach
    const right = a.p !== keeper && b.approach
    // Capture scalar velocities before each exchange, even for in-place updates.
    const u = left && dot(a.p.vel, left.axis)
    const v = right && dot(b.p.vel, right.axis)
    collide(pair)
    if (left) left.report.deltaIn += dot(a.p.vel, left.axis) - u
    if (right) right.report.deltaIn += dot(b.p.vel, right.axis) - v
  }
  // A committed slide describes the slider's own motion even on a miss.
  // No opponent reaction is inferred from that motion.
  for (const { p, axis, evidence } of challenges) {
    if (evidence.kind !== 'slide') continue
    const speed = Math.hypot(p.vel.x, p.vel.z)
    const normal = speed > 0.1 ? { x: p.vel.x/speed, z: p.vel.z/speed } : axis
    side(p).hit = { normal, strength: clamp(0.35 + speed/10), kind: 'slide' }
    side(p).interrupted = 0
  }
  if (overlap) separate(players, side)
  const interrupted = new Map()
  for (const state of sides.values()) {
    apply(s, ctx, state)
    if (state.interrupted != null) {
      delete state.p.pendingStrike
      interrupted.set(state.p.id, state.interrupted)
    }
  }
  return interrupted
}
