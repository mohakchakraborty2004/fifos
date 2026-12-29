/** @typedef {import('../contracts/index.mjs').Player} Player */
/** @typedef {import('../contracts/index.mjs').V2} V2 */
/** @typedef {import('../contracts/index.mjs').V3} V3 */

const BALL = 0.11
const MASS = 0.43
const BODY = 0.28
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

/** First entry into a sphere in relative coordinates. Infinity means no hit. */
function entry(x, y, z, dx, dy, dz, radius) {
  const c = x*x + y*y + z*z - radius*radius
  if (c <= 0) return 0
  const b = x*dx + y*dy + z*dz
  if (b >= 0) return Infinity
  const discriminant = b*b - (dx*dx + dy*dy + dz*dz) * c
  if (discriminant < 0) return Infinity
  const t = c / (Math.sqrt(discriminant) - b)
  return t <= 1 ? t : Infinity
}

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
  return { p, victim, evidence }
}

// Apply costs only after every player has planned from the same movement poses.
function resolve(ctx, { p, victim, evidence }) {
  const { kind, outcome, force, dangerous, pos, t } = evidence
  const slide = kind === 'slide'
  const recovery = (slide ? 0.95 : kind === 'shoulder' ? 0.22 : 0.32) + (outcome === 'miss' ? 0.16 : 0)
  p.recovery = Math.max(p.recovery, recovery)
  p.balance = clamp(p.balance - (slide ? 0.36 : 0.08) - 0.14*force)
  if (victim) {
    const shield = ctx.commands[victim.id]?.shield ? 0.2 : 0
    const impact = force * (1.1 - 0.35*power(victim) - shield)
    victim.balance = clamp(victim.balance - impact)
    if (dangerous || victim.balance < 0.35) {
      victim.recovery = Math.max(victim.recovery, 0.25 + 0.65*impact)
    }
  }

  ctx.evidence.push(evidence)
  ctx.emit('tackle', { playerId: p.id, team: p.team, pos, kind, outcome, t })
}

function block(s, ctx, p, c) {
  const { ball } = s
  const start = at(p, 0, ctx.dt)
  const relative = sub(ball.vel, p.vel)
  const gap = sub(ball.pos, start)
  const reach = 0.8 + length(relative)*ctx.dt
  if (dot(gap, gap) > reach*reach) return null
  const heading = c?.action === 'header' && p.recovery <= 0
  const containing = c?.action === 'contain' && p.recovery <= 0
  const roster = ctx.clubs.find(club => club.id === s.clubs[p.team])
  const height = roster?.players.find(q => q.id === p.id)?.height ?? 1.8
  const vel = { ...p.vel, y: 0 }
  let best = null
  function test(kind, y, radius, forward) {
    const origin = { ...offset(start, p.facing, forward), y }
    const hit = sweep(origin, vel, p.facing, 0, ball.pos, ball.vel, radius + BALL, ctx.dt)
    if (!hit || (best && hit.t >= best.t)) return
    // Leaving or resting against the body cannot produce another rebound.
    if (!hit.t && kind !== 'header' &&
        dot(sub(ball.pos, origin), relative) + (ball.pos.y-y)*ball.vel.y >= 0) return
    best = contact(s, p, kind, hit, radius, vel)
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
  test('block', 0.21, 0.21, 0.05)
  test('block', 0.35*height, 0.22, 0)
  test('body', 0.55*height, 0.25, 0)
  test('body', 0.75*height, 0.24, 0)
  test('body', height - 0.12, 0.15, 0.04)
  return best
}

/**
 * Project overlapping pairs apart in stable order. Remove only inward normal
 * velocity so players can still run alongside each other after contact.
 * @param {Player[]} players
 * @param {Record<string, import('../contracts/index.mjs').Command>} commands
 */
function separate(players, commands) {
  const weight = p => (1 + power(p) + fitness(p)) * (commands[p.id]?.shield ? 1.4 : 1)
  for (let i = 0; i < players.length; i++) {
    const a = players[i]
    for (let j = i + 1; j < players.length; j++) {
      const b = players[j]
      const d = sub(b.pos, a.pos)
      if (dot(d, d) >= 4*BODY*BODY) continue
      const gap = length(d)
      const n = gap ? { x: d.x/gap, z: d.z/gap } : a.facing
      const share = weight(b)/(weight(a) + weight(b))
      const push = Math.min(0.16, 2*BODY - gap)
      a.pos = offset(a.pos, n, -push*share)
      b.pos = offset(b.pos, n, push*(1-share))
      const speed = Math.max(0, dot(sub(a.vel, b.vel), n))
      a.vel = offset(a.vel, n, -speed*share)
      b.vel = offset(b.vel, n, speed*(1-share))
    }
  }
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
  if (!s.ball.heldBy) {
    const busy = new Set(ctx.contacts.map(c => c.playerId))
    const start = ctx.contacts.length
    const challenges = []
    let header = null
    for (const p of players) {
      if (busy.has(p.id)) continue
      const c = ctx.commands[p.id]
      const departing = s.lastTouch?.playerId === p.id && s.tick - s.lastTouch.tick <= 8 &&
        dot(sub(s.ball.pos, p.pos), sub(s.ball.vel, p.vel)) >= 0
      if (p.recovery <= 0 && c?.edge === 'press' &&
          (c.action === 'tackle' || c.action === 'slide' || c.action === 'shoulder')) {
        const attempt = challenge(s, ctx, p, players, c, departing)
        challenges.push(attempt)
        if (attempt.evidence.ballFirst) continue
      }
      if (departing) continue
      const candidate = block(s, ctx, p, c)
      if (!candidate) continue
      if (candidate.kind === 'header') {
        const leverage = fitness(p) + power(p)
        if (!header || candidate.t < header.contact.t ||
            (candidate.t === header.contact.t && leverage > header.leverage)) {
          header = { contact: candidate, p, leverage }
        }
      } else {
        ctx.contacts.push(candidate)
      }
    }
    if (header) {
      ctx.contacts.push(header.contact)
      header.p.recovery = 0.28
    }
    challenges.sort((a, b) => a.evidence.t - b.evidence.t)
    for (const attempt of challenges) resolve(ctx, attempt)
    const planned = ctx.contacts.splice(start)
    planned.sort((a, b) => a.t - b.t)
    ctx.contacts.push(...planned)
  }
  separate(players, ctx.commands)
}
