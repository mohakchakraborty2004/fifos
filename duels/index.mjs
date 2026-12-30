import { BODY, entry, resolveImpacts } from './impact.mjs'

/** @typedef {import('../contracts/index.mjs').V2} V2 */
/** @typedef {import('../contracts/index.mjs').V3} V3 */

const BALL = 0.11
const MASS = 0.43
// Match the pressure threshold for settling motion (about 8 mm per 60 Hz tick).
const TRAP_SPEED = 0.5 // m/s
const KICKS = new Set(['pass', 'driven', 'through', 'loft', 'cross', 'cutback', 'oneTwo',
  'shot', 'placed', 'power', 'chip', 'volley'])
const clamp = x => Math.max(0, Math.min(1, x))
const dot = (a, b) => a.x * b.x + a.z * b.z
const sub = (a, b) => ({ x: a.x - b.x, z: a.z - b.z })
const offset = (a, b, d) => ({ x: a.x + b.x * d, z: a.z + b.z * d })
const length = a => Math.hypot(a.x, a.z)
const skill = p => p.attributes.tackling / 100
const power = p => p.attributes.strength / 100
const fitness = p => p.balance * (0.6 + 0.4 * p.stamina)

// Movement has advanced the player to the end of the tick. The ball is still at t=0.
const at = (p, t, dt) => offset(p.pos, p.vel, (t - 1) * dt)

/**
 * Sweep both ends and the side of a horizontal shin/boot capsule.
 * A zero span represents a body sphere.
 * @param {V3} origin
 * @param {V3} velocity
 * @param {V2} axis
 * @param {number} span
 * @param {V3} target
 * @param {V3} motion
 * @param {number} radius Combined radius in metres
 * @param {number} dt
 */
function sweep(origin, velocity, axis, span, target, motion, radius, dt) {
  const r = sub(target, origin)
  const v = sub(motion, velocity)
  const x = dot(r, axis), y = target.y - origin.y, z = r.z*axis.x - r.x*axis.z
  const dx = dot(v, axis)*dt, dy = (motion.y - velocity.y)*dt
  const dz = (v.z*axis.x - v.x*axis.z)*dt
  let t = entry(x, y, z, dx, dy, dz, radius)
  if (span > 0) {
    t = Math.min(t, entry(x - span, y, z, dx, dy, dz, radius))
    const side = entry(0, y, z, 0, dy, dz, radius)
    if (side < t && x + dx*side >= 0 && x + dx*side <= span) t = side
  }
  if (!Number.isFinite(t)) return null
  const along = x + dx*t
  const centre = offset(origin, axis, Math.min(span, Math.max(0, along)))
  const pos = { ...offset(centre, velocity, dt*t), y: origin.y + velocity.y*dt*t }
  return { t, pos, along }
}

function contact(s, p, kind, hit, radius, vel) {
  return { id: 'duel:' + s.tick + ':' + p.id, playerId: p.id, team: p.team,
    kind, t: hit.t, pos: hit.pos, radius, vel }
}

/** Limit steering to a planted player's forward arc. */
function direction(p, c) {
  const aim = length(c.aim) > 0.01 ? c.aim : c.move
  const d = offset(p.facing, aim, 0.45)
  const scale = 1 / length(d)
  return { x: d.x*scale, z: d.z*scale }
}

function challenge(s, ctx, p, players, c, departing) {
  const { dt } = ctx
  const slide = c.action === 'slide'
  const shoulder = c.action === 'shoulder'
  const axis = direction(p, c)
  const extension = (slide ? 1.17 : 0.81) * (0.78 + 0.12*skill(p) + 0.1*fitness(p))
  const drive = shoulder ? 0 : (slide ? 10 : 7) * (0.7 + 0.3*fitness(p))
  const vel = { ...offset(p.vel, axis, drive), y: 0 }
  const radius = shoulder ? BODY : 0.12
  const base = shoulder ? 0 : 0.13
  const span = shoulder ? 0 : Math.max(0, extension - drive*dt - base)
  const origin = { ...offset(at(p, 0, dt), axis, base), y: shoulder ? 1.35 : 0.13 }
  const hit = shoulder || departing ? null : sweep(origin, vel, axis, span,
    s.ball.pos, s.ball.vel, radius + BALL, dt)

  // Simultaneous initial overlaps are ordered along the extended leg.
  let victim = null, body = null
  for (const q of players) {
    if (q.team === p.team) continue
    const target = { ...at(q, 0, dt), y: origin.y }
    const candidate = sweep(origin, vel, axis, span, target, { ...q.vel, y: 0 },
      radius + (shoulder ? BODY : 0.21), dt)
    if (!candidate || (!shoulder && candidate.along < -base)) continue
    if (!body || candidate.t < body.t ||
        (candidate.t === body.t && candidate.along < body.along)) {
      victim = q
      body = candidate
    }
  }

  const ballFirst = !!hit && (!body || hit.t < body.t ||
    (hit.t === body.t && hit.along < body.along))
  if (ballFirst) {
    const planned = contact(s, p, c.action, hit, radius, vel)
    // Send a loose ball into the challenge direction. Physics can still miss
    // this contact if another player plays the ball earlier in the tick.
    const delta = Math.min(10, Math.max(0, 3 + 3*skill(p) + (slide ? 2 : 0)
      + 0.4*dot(p.vel, axis) - dot(s.ball.vel, axis)))
    planned.impulse = { x: MASS*delta*axis.x, y: 0, z: MASS*delta*axis.z }
    ctx.contacts.push(planned)
  }

  const t = body?.t ?? hit?.t ?? 1
  const centre = at(p, t, dt)
  const other = victim && at(victim, t, dt)
  const toOther = other && sub(other, centre)
  const distance = other ? length(toOther) : 0
  const speed = victim ? Math.max(0, dot(sub(p.vel, victim.vel), toOther) /
    Math.max(0.001, distance)) : length(p.vel)
  const behind = !!victim && dot(toOther, victim.facing) > 0.55*distance
  const force = victim ? clamp((slide ? 0.32 : 0.08) + speed/12 + 0.08*power(p)) : 0
  const dangerous = !!victim && (force >= 0.94 || (slide && behind && force >= 0.76))
  const reckless = dangerous || (!!victim && (force >= 0.7 || (slide && behind)))
  const outcome = !body ? (ballFirst ? 'win' : 'miss') :
    shoulder ? 'shoulder' : ballFirst ? 'followThrough' : 'playerFirst'

  const point = body ? offset(body.pos, sub(other, body.pos), 0.5) : hit?.pos ?? centre
  const evidence = { type: 'challenge', kind: c.action, outcome, playerId: p.id,
    team: p.team, victimId: victim?.id ?? null, pos: { x: point.x, z: point.z }, t,
    ballFirst, ballT: ballFirst ? hit.t : null, playerT: body?.t ?? null,
    speed, force, behind, reckless, dangerous }
  // Preserve the victim's approach for C10's scoring-opportunity check.
  if (victim) evidence.towardsGoal = victim.vel.x * s.attack[victim.team] > 0.5
  const normal = distance ? { x: toOther.x/distance, z: toOther.z/distance } : axis
  return { p, victim, evidence, normal, axis }
}

/** @param {string} kind @param {string} outcome */
function challengeRecovery(kind, outcome) {
  const base = kind === 'slide' ? 0.95 : kind === 'shoulder' ? 0.22 : 0.32
  return base + (outcome === 'miss' ? 0.16 : 0)
}

/** @param {import('../contracts/index.mjs').Context} ctx
 * @param {ReturnType<typeof challenge>['evidence']} evidence */
function emitAttempt(ctx, { playerId, team, pos, kind, outcome, t }) {
  ctx.emit('tackle', { playerId, team, pos, kind, outcome, t })
}

// Apply costs only after every player has planned from the same movement poses.
function commitChallenge(ctx, { p, evidence }) {
  const { kind, outcome, force } = evidence
  const slide = kind === 'slide'
  p.recovery = Math.max(p.recovery, challengeRecovery(kind, outcome))
  delete p.pendingStrike
  p.balance = clamp(p.balance - (slide ? 0.36 : 0.08) - 0.14*force)
  ctx.evidence.push(evidence)
  // B02 emits the tackle event on actual boot contact.
  if (!evidence.ballFirst) emitAttempt(ctx, evidence)
}

/**
 * Confirm predicted boot contacts after stepBall and before adjudication.
 * A redirected ball can still reach the boot, even before a later deflection.
 * @param {import('../contracts/index.mjs').State} s
 * @param {import('../contracts/index.mjs').Context} ctx
 */
export function confirmDuels(s, ctx) {
  for (const item of ctx.evidence) {
    const e = /** @type {ReturnType<typeof challenge>['evidence']} */ (item)
    if (e.type !== 'challenge' || !e.ballFirst || e.ballT == null ||
        (e.kind !== 'tackle' && e.kind !== 'slide')) continue
    const hit = ctx.touches.find(t => t.tick === s.tick && t.playerId === e.playerId &&
      t.team === e.team && t.kind === e.kind)
    e.ballT = hit?.t ?? null
    e.ballFirst = !!hit && (e.playerT == null || hit.t <= e.playerT)
    if (e.playerT != null) {
      // The physical challenge still happened at playerT, even if the ball escaped.
      if (!e.ballFirst) e.outcome = 'playerFirst'
    } else if (hit) {
      e.t = hit.t
      e.pos = { x: hit.pos.x, z: hit.pos.z }
    } else {
      const p = s.players.find(p => p.id === e.playerId)
      if (!p) continue
      e.outcome = 'miss'
      e.t = 1
      e.pos = { ...p.pos }
      const recovery = challengeRecovery(e.kind, e.outcome)
      p.recovery = Math.max(p.recovery, recovery)
      if (e.kind === 'slide' && p.impact?.kind === 'slide' && p.impact.tick === s.tick) {
        p.impact.durationTicks = Math.max(p.impact.durationTicks, Math.ceil(recovery / ctx.dt))
        p.recovery = Math.max(p.recovery, p.impact.durationTicks * ctx.dt)
      }
    }
    // Physics already emitted every confirmed touch. Clearing ballFirst above
    // makes an unconfirmed attempt safe to reconcile a second time.
    if (!hit) emitAttempt(ctx, e)
  }
}

// A stationary ball can cross a nearby defender within the release tick.
// Predict the lane solely to offer a passive sphere. B02 sweeps that sphere
// against the actual ball even if the strike is interrupted.
function releaseLane(ball, contacts, dt) {
  let first
  for (const c of contacts) {
    if (c.impulse && (!first || c.t < first.t)) first = c
  }
  if (!first) return null
  const { t, impulse } = first
  const pos = { ...offset(ball.pos, ball.vel, dt*t), y: Math.max(BALL, ball.pos.y + dt*t*ball.vel.y) }
  const vel = { ...offset(ball.vel, impulse, 1/MASS), y: ball.vel.y + impulse.y/MASS }
  return { pos, vel, t }
}

function block(s, ctx, p, c, lane = null) {
  const ball = lane ?? s.ball
  const from = lane?.t ?? 0
  const dt = (1 - from)*ctx.dt
  const start = at(p, from, ctx.dt)
  const relative = sub(ball.vel, p.vel)
  const gap = sub(ball.pos, start)
  const reach = 0.8 + length(relative)*dt
  if (dot(gap, gap) > reach*reach) return null
  const heading = !lane && c?.action === 'header' && p.recovery <= 0
  const containing = c?.action === 'contain' && p.recovery <= 0
  const last = s.lastTouch
  const roster = ctx.clubs.find(club => club.id === s.clubs[p.team])
  const height = roster?.players.find(q => q.id === p.id)?.height ?? 1.8
  const vel = { ...p.vel, y: 0 }
  let best = null
  function test(kind, y, radius, forward) {
    const origin = { ...offset(start, p.facing, forward), y }
    const hit = sweep(origin, vel, p.facing, 0, ball.pos, ball.vel, radius + BALL, dt)
    if (!hit) return
    // A containing toe can already overlap a ball the player just trapped.
    // Keep fresh entries, moving rebounds and all passive body shapes live.
    if (!lane && kind === 'interception' && hit.t === 0 && s.possession === p.team &&
        last?.playerId === p.id && last.kind === 'dribble' && last.deliberate &&
        ball.pos.y <= BALL && ball.vel.x === 0 && ball.vel.y === 0 && ball.vel.z === 0 &&
        length(p.vel) <= TRAP_SPEED) return
    // Leaving or resting against the body cannot produce another rebound.
    if (!hit.t && kind !== 'header' &&
        dot(sub(ball.pos, origin), relative) + (ball.pos.y-y)*ball.vel.y >= 0) return
    hit.t = from + (1 - from)*hit.t
    if (!best || hit.t < best.t) best = contact(s, p, kind, hit, radius, vel)
  }

  if (heading) {
    const lift = (0.19 + 0.24*power(p)) * fitness(p)
    test('header', height - 0.1 + lift, 0.15, 0.16)
    if (best) {
      const axis = direction(p, c)
      const impulse = MASS * (4 + 4*fitness(p) + 2*power(p))
      best.impulse = { x: impulse*axis.x, y: 0.4, z: impulse*axis.z }
      return best
    }
  }
  if (containing) test('interception', 0.14, 0.14, 0.32 + 0.09*skill(p))
  // During a close-control wind-up the striking foot can step around the ball.
  // Keep the torso and fast incoming balls live for genuine collisions.
  const windingUp = !lane && s.possession === p.team && KICKS.has(c?.action) &&
    c.edge !== 'release' && p.recovery <= 0 && length(relative) < 5
  // An ankle block resets the dribble timer. Leave a ball travelling with
  // its carrier to planTouches, within updatePossession's height/speed limits.
  const carrying = !lane && p.recovery <= 0 && s.possession === p.team &&
    last?.playerId === p.id && (last.kind === 'dribble' || last.kind === 'block') &&
    ball.pos.y <= 0.38 && Math.hypot(relative.x, relative.z, ball.vel.y) <= 3.5 &&
    dot(p.vel, ball.vel) > 0
  if (!windingUp && !carrying) test('block', 0.21, 0.21, 0.05)
  test('block', 0.35*height, 0.22, 0)
  test('body', 0.55*height, 0.25, 0)
  test('body', 0.75*height, 0.24, 0)
  test('body', height - 0.12, 0.15, 0.04)
  return best
}

// Backward kicks can travel towards the kicker's centre before clearing
// their legs. Measure departure from the strike point until a rebound.
function leavingPlayer(s, p, dt) {
  const last = s.lastTouch
  if (last?.playerId !== p.id) return false
  const age = s.tick - last.tick
  if (last.deliberate && age*dt <= 0.2 && dot(sub(s.ball.pos, last.pos), s.ball.vel) >= 0) return true
  return age <= 8 && dot(sub(s.ball.pos, p.pos), sub(s.ball.vel, p.vel)) >= 0
}

/**
 * Run after movement and dedicated kick/keeper planners, before stepBall.
 * Referee evidence is geometric. Only physics confirms a touch. A null
 * victimId means no opponent was hit, even on a missed challenge.
 * @param {import('../contracts/index.mjs').State} s
 * @param {import('../contracts/index.mjs').Context} ctx
 */
export function planDuels(s, ctx) {
  if (s.phase !== 'live' && s.phase !== 'extra') return
  const players = s.players.filter(p => !p.red).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  const challenges = []
  if (!s.ball.heldBy) {
    const busy = new Set(ctx.contacts.map(c => c.playerId))
    const lane = releaseLane(s.ball, ctx.contacts, ctx.dt)
    const start = ctx.contacts.length
    let header = null
    for (const p of players) {
      if (busy.has(p.id)) continue
      const c = ctx.commands[p.id]
      const departing = leavingPlayer(s, p, ctx.dt)
      if (p.recovery <= 0 && c?.edge === 'press' &&
          (c.action === 'tackle' || c.action === 'slide' || c.action === 'shoulder')) {
        const attempt = challenge(s, ctx, p, players, c, departing)
        challenges.push(attempt)
        if (attempt.evidence.ballFirst) continue
      }
      if (departing) continue
      const candidate = block(s, ctx, p, c) ?? (lane && block(s, ctx, p, c, lane))
      if (!candidate) continue
      if (candidate.kind === 'header') {
        const leverage = fitness(p) + power(p)
        // Both jumpers must land before a release can trigger another strike.
        p.recovery = 0.28
        if (!header || candidate.t < header.contact.t ||
            (candidate.t === header.contact.t && leverage > header.leverage)) {
          header = { contact: candidate, leverage }
        }
      } else {
        ctx.contacts.push(candidate)
      }
    }
    if (header) ctx.contacts.push(header.contact)
    challenges.sort((a, b) => a.evidence.t - b.evidence.t)
    for (const attempt of challenges) commitChallenge(ctx, attempt)
    const planned = ctx.contacts.splice(start)
    planned.sort((a, b) => a.t - b.t)
    ctx.contacts.push(...planned)
  }
  const interrupted = resolveImpacts(s, ctx, players, challenges)
  // C04 runs before us. Keep an earlier release, plus the attacking boot
  // of a committed slide. Only B02 can confirm the surviving contacts.
  for (let i = ctx.contacts.length - 1; i >= 0; i--) {
    const c = ctx.contacts[i]
    const hit = interrupted.get(c.playerId)
    if (hit != null && c.t > hit && (KICKS.has(c.kind) || c.kind === 'header')) {
      ctx.contacts.splice(i, 1)
    }
  }
}
