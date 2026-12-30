/**
 * @typedef {import('../contracts/index.mjs').V2} V2
 * @typedef {import('../contracts/index.mjs').State} State
 * @typedef {import('../contracts/index.mjs').Player & {
 *   pendingStrike?: { tick: number, command: Command }
 * }} Player
 * @typedef {import('../contracts/index.mjs').Command} Command
 * @typedef {import('../contracts/index.mjs').Context} Context
 */

const MASS = 0.43
const RADIUS = 0.11
const TAP_WINDOW = 0.15 // seconds, matching B04's short input window
const FULL_CHARGE = 0.7 // seconds
const AIR_RANGE = 0.065 // approximate loft/cross carry in metres per (m/s)^2
// Effective planted leg mass (kg) and normal restitution. The launch
// table calibrates the swing speed against a stationary ball.
const LEG_MASS = 3.44
const RESTITUTION = 0.62
const TRANSFER = (1 + RESTITUTION) * LEG_MASS / (LEG_MASS + MASS)
const MAX_IMPULSE = 16 // N s, including any reversal of incoming momentum
const PASS = new Set(['pass', 'driven', 'through', 'loft', 'cross', 'cutback', 'oneTwo'])

// Launch speed at tap/full charge (m/s), elevation (degrees), backspin and
// inside-foot curl (rad/s). Null backspin matches turf rolling speed.
/** @type {Record<string, [number, number, number, number|null, number]>} */
const strikes = {
  pass:    [8, 18, 0, null, 0],
  driven:  [14, 23, 2, -15, 0],
  through: [11, 21, 1, null, 0],
  loft:    [12, 25, 32, 24, 4],
  cross:   [15, 26, 23, 20, 32],
  cutback: [9, 17, 0, -22, 2],
  oneTwo:  [9, 16, 0, -24, 0],
  shot:    [20, 31, 8, 8, 12],
  placed:  [18, 26, 10, 12, 56],
  power:   [23, 33, 6, -6, 5],
  chip:    [10, 19, 39, 36, 3],
  volley:  [19, 32, 4, -10, 10],
  header:  [8, 17, -6, -5, 0]
}

/** @param {number} x */
const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x))
/** @param {V2} a @param {V2} b */
const dot = (a, b) => a.x * b.x + a.z * b.z
/** @param {V2} a @param {V2} b */
const delta = (a, b) => ({ x: a.x - b.x, z: a.z - b.z })
/** @param {V2} a @param {V2} v @param {number} t */
const offset = (a, v, t) => ({ x: a.x + v.x * t, z: a.z + v.z * t })
/** @param {V2} v */
const length = v => Math.hypot(v.x, v.z)
/** @param {V2} v @param {V2} fallback */
function unit(v, fallback) {
  const d = length(v)
  return d > 1e-6 ? { x: v.x / d, z: v.z / d } : fallback
}

/**
 * Normalized live kick load before assistance and contact adjustments.
 * @param {string} action
 * @param {number} held Seconds held
 * @returns {number} 0..1, or zero for non-strikes
 */
export function liveStrikePower(action, held) {
  if (!Object.hasOwn(strikes, action) || !(held > 0)) return 0
  const charge = clamp(held / FULL_CHARGE)
  // Chips use linear lift control to preserve their calibrated carry.
  return action === 'chip' ? charge : charge * (1 - 0.14 * (1 - charge) ** 2)
}

// Estimate how close each defender can get when the pass reaches their
// projection on the lane. Airborne balls are most vulnerable near the ends.
/**
 * @param {Player[]} opponents @param {V2} start @param {V2} lane
 * @param {number} distance @param {number} seconds @param {boolean} high
 */
function interceptionRisk(opponents, start, lane, distance, seconds, high) {
  let risk = 0
  for (const q of opponents) {
    const fraction = clamp(dot(delta(q.pos, start), lane) / distance)
    const time = fraction * seconds
    const at = offset(q.pos, q.vel, Math.min(time, 0.45))
    const gap = length(delta(at, offset(start, lane, fraction * distance)))
    const reach = 0.8 + 4 * Math.max(0, time - 0.2)
    const exposed = high ? (2 * fraction - 1) ** 2 : 1
    risk = Math.max(risk, exposed * clamp((reach + 1 - gap) / 2))
  }
  return risk
}

/**
 * @param {State} s @param {Player} p @param {Command} c
 * @param {V2} start @param {V2} aim @param {number} speed @param {Player[]} opponents
 */
function receiver(s, p, c, start, aim, speed, opponents) {
  const high = c.action === 'loft' || c.action === 'cross'
  const through = c.action === 'through'
  const range = high ? speed ** 2 * AIR_RANGE : speed * (0.45 + clamp(c.held, 0, FULL_CHARGE) * 1.4)
  let best
  let bestScore = -Infinity
  for (const q of s.players) {
    if (q.team !== p.team || q.id === p.id || q.red) continue
    const to = delta(q.pos, start)
    const dist = length(to)
    if (dist < 1 || dist > speed * (high ? 2.8 : 2.2) || dot(to, aim) < 0.45 * dist) continue

    // Lead a moving receiver, allowing extra time to accelerate into a through ball.
    const arrival = Math.min(2.2, dist / (0.85 * speed))
    const run = unit(q.vel, aim)
    const pace = Math.min(length(q.vel), 9)
    const lead = through ? Math.min(8.5, pace + 2.5) : pace * 0.78
    const target = offset(q.pos, run, lead * arrival)
    const lane = unit(delta(target, start), aim)
    const distance = length(delta(target, start))
    if (distance < 1 || dot(lane, aim) < 0.55) continue
    const risk = interceptionRisk(opponents, start, lane, distance, distance / (0.85 * speed), high)
    const score = 3 * dot(lane, aim) - Math.abs(distance - range) / Math.max(10, range)
      + 0.35 * dot(run, aim) * pace / 9 - 1.5 * risk
    if (!best || score > bestScore || (score === bestScore && q.id < best.id)) {
      best = { id: q.id, lane, distance }
      bestScore = score
    }
  }
  return best
}

/**
 * @param {State} s @param {Player} p @param {Command} c @param {Context} ctx
 * @returns {boolean} True only if contact is still pending on an approaching ball.
 */
function plan(s, p, c, ctx) {
  const ball = s.ball
  const head = c.action === 'header'
  const volley = c.action === 'volley'
  const profile = ctx.clubs?.find(club => club.id === s.clubs[p.team])?.players.find(q => q.id === p.id)
  const facing = unit(p.facing, { x: s.attack[p.team], z: 0 })
  const right = { x: -facing.z, z: facing.x }
  // Prepare the swing from the approach. Inside the stance width keep
  // the planned stride timing even when the nearer boot takes the ball.
  const preferred = profile?.foot === 'L' ? -1 : 1
  const preferenceKnown = profile?.foot === 'L' || profile?.foot === 'R'
  const approach = dot(delta(ball.pos, p.pos), right)
  const strideFoot = Math.abs(approach) > 0.18 ? Math.sign(approach) : preferred
  const moving = clamp(length(p.vel) / 2)
  const timing = head ? 1 : 1 - moving * 0.5 * (1 - strideFoot * Math.cos(2 * Math.PI * p.stride))
  const t = 0.15 + 0.45 * (1 - timing)
  const seconds = t * ctx.dt
  const at = offset(ball.pos, ball.vel, seconds)
  const y = Math.max(RADIUS, ball.pos.y + ball.vel.y * seconds)
  // B03 has advanced to tick end. Check physical reach at contact time,
  // then choose the boot on the ball's side of the rendered body (C06).
  const relative = delta(at, offset(p.pos, p.vel, seconds - ctx.dt))
  const side = dot(delta(at, p.pos), right)
  const outside = Math.abs(side) > 0.1
  const foot = outside ? Math.sign(side) : preferred
  const height = profile?.height ?? 1.8
  const reach = head ? 0.65 : 0.92 + 0.13 * timing
  const low = head ? height - 0.52 : volley ? 0.28 : RADIUS
  const high = head ? height + 0.45 : volley ? 1.36 : 0.56
  if (length(relative) > reach || dot(relative, facing) < -0.5 || y < low || y > high) {
    // At most one short tap may wait for an incoming ball. Check relative
    // motion now, then test actual reach again on each subsequent tick.
    const velocity = delta(ball.vel, p.vel)
    const closing = dot(relative, velocity) < 0
    const vertical = (y > high && ball.vel.y < 0) || (y < low && ball.vel.y > 0)
    return (closing || vertical) && length(relative) <= reach + length(velocity) * TAP_WINDOW
      && Math.max(low - y, y - high) <= Math.abs(ball.vel.y) * TAP_WINDOW
  }

  const opponents = s.players.filter(q => q.team !== p.team && !q.red)
  let pressure = 0
  for (const q of opponents) {
    pressure = Math.max(pressure, clamp(1 - length(delta(q.pos, p.pos)) / 2.5))
  }
  const pass = PASS.has(c.action)
  const rating = (pass ? p.attributes.passing : p.attributes.shooting) / 99
  const weakFoot = !head && preferenceKnown && preferred !== foot
  const weakRating = profile && 'weakFoot' in profile ? Number(profile.weakFoot) : 3
  const weakLoss = weakFoot ? 0.03 + 0.02 * (5 - clamp(weakRating, 1, 5)) : 0
  const charge = clamp(c.held / FULL_CHARGE)
  const relativeSpeed = length(delta(ball.vel, p.vel))
  const rushed = (1 - charge) * clamp((Math.max(relativeSpeed, length(p.vel)) - 4) / 8)
  const stretch = head ? 0 : clamp((length(relative) / reach - 0.75) / 0.25)
  const wide = head ? 0 : clamp((Math.abs(side) - 0.4) / 0.45)
  // A clean ground pass needs almost the full 18 m/s to carry 14.42 m
  // in 54 ticks on B02 dry turf. Keep larger skill losses for harder kicks.
  const skillLoss = (c.action === 'pass' ? 0.02 : 0.19) * (1 - rating)
  const quality = clamp(1 - skillLoss - 0.22 * (1 - p.balance)
    - 0.09 * (1 - timing) - 0.1 * pressure - weakLoss
    - 0.12 * rushed - 0.11 * stretch - 0.08 * wide, 0.15, 1)
  const [min, max, degrees, backspin, curl] = strikes[c.action]
  // More glancing contact trades forward momentum for spin.
  const sideSpin = foot * (curl * (0.85 + 0.15 * charge) + 18 * wide) * quality
  const assist = clamp(c.assist)
  const load = liveStrikePower(c.action, c.held)
  let speed = min + load * (max - min)
  let aim = unit(c.aim, facing)
  if (pass && assist > 0) {
    const pick = receiver(s, p, c, at, aim, speed, opponents)
    if (pick) {
      aim = unit(offset(aim, delta(pick.lane, aim), assist), aim)
      const high = c.action === 'loft' || c.action === 'cross'
      const weight = high ? Math.sqrt(pick.distance / AIR_RANGE) : 6 + 0.85 * pick.distance
      speed += 0.6 * assist * (clamp(weight, min, max) - speed)
      if (c.action === 'cross') {
        // Aim against half of the estimated Magnus turn over the flight.
        // This is a launch correction only, scaled by the user's assistance.
        const flight = pick.distance / (0.8 * speed * quality)
        const correction = assist * 0.5 * 0.003 * sideSpin * flight
        aim = unit(offset(aim, { x: -aim.z, z: aim.x }, correction), aim)
      }
    }
  }

  // Solve the normal collision from closing speed and reduced mass. A
  // poorly planted leg couples less body mass. Track a slow ball with the
  // swing, but a fast incoming pass rebounds and a faster escape can miss.
  const angle = degrees * Math.PI / 180
  const horizontal = Math.cos(angle)
  const n = { x: aim.x * horizontal, y: Math.sin(angle), z: aim.z * horizontal }
  const incoming = dot(n, ball.vel) + n.y * ball.vel.y
  const run = dot(n, p.vel)
  const support = 1 - 0.45 * (1 - p.balance) - 0.15 * stretch
  const mass = LEG_MASS * support
  const transfer = (1 + RESTITUTION) * mass / (mass + MASS)
  const residual = 0.025 + 0.22 * (1 - quality)
  const tracking = clamp(incoming, -5, 5) * (1 - (1 - residual) / TRANSFER)
  const swing = speed * quality / TRANSFER + tracking
  const drive = 0.12 + 0.15 * clamp((run - 3) / 5)
  const carry = drive / TRANSFER
  const vel = {
    x: n.x * swing + carry * p.vel.x,
    y: n.y * swing,
    z: n.z * swing + carry * p.vel.z
  }
  const normalChange = transfer * (swing + carry * run - incoming)
  if (normalChange <= 0) return false

  // Redirect across the boot face only as far as the normal impulse
  // allows. B02 adds this single net momentum change to the incoming ball.
  const tx = drive * (p.vel.x - run * n.x) - (1 - residual) * (ball.vel.x - incoming * n.x)
  const ty = -drive * run * n.y - (1 - residual) * (ball.vel.y - incoming * n.y)
  const tz = drive * (p.vel.z - run * n.z) - (1 - residual) * (ball.vel.z - incoming * n.z)
  const grip = Math.min(1, normalChange / Math.hypot(tx, ty, tz))
  const dx = n.x * normalChange + grip * tx
  const dy = n.y * normalChange + grip * ty
  const dz = n.z * normalChange + grip * tz
  const scale = Math.min(MASS, MAX_IMPULSE / Math.hypot(dx, dy, dz))
  const back = backspin ?? -horizontal * speed * quality / RADIUS
  const spin = { x: -aim.z * back, y: sideSpin, z: aim.x * back }

  // Sphere centre at t, just touching the ball on the striking side. Let
  // the bottom of the boot overlap the turf when getting under a chip.
  const radius = head ? 0.14 : 0.115
  const gap = RADIUS + radius - 0.005
  const below = Math.min(y - 0.02, gap * Math.sin(angle))
  // An inside-foot strike meets the ball off centre, on the side
  // opposite the resulting curve (spin cross velocity).
  const lateral = 0.0007 * spin.y
  const behind = Math.sqrt(gap ** 2 - below ** 2 - lateral ** 2)
  const pos = {
    x: at.x - behind * aim.x - lateral * aim.z,
    y: y - below,
    z: at.z - behind * aim.z + lateral * aim.x
  }
  ctx.contacts.push({
    playerId: p.id, team: p.team, kind: c.action, t, pos, radius, vel,
    ...(!head && (outside || preferenceKnown) && { foot: foot > 0 ? 'R' : 'L' }),
    impulse: { x: dx * scale, y: dy * scale, z: dz * scale }, spin,
    id: 'strike:' + s.matchId + ':' + p.id + ':' + c.seq
  })
  return false
}

/**
 * Consume B04 release edges after B03 movement. A short tap can wait in
 * player state until receiving the ball. Only B02 confirms a touch.
 * No queued trajectory or speculative kick events.
 * @param {State} s
 * @param {Context} ctx
 * @returns {void}
 */
export function planStrikes(s, ctx) {
  // C12 exclusively owns dead-ball deliveries.
  const blocked = s.phase !== 'live' || s.ball.heldBy != null || ctx.contacts.some(k => k.kind === 'throw')
  for (const p of /** @type {Player[]} */ (s.players)) {
    const pending = p.pendingStrike
    if (pending) delete p.pendingStrike
    if (blocked || p.red || p.recovery > 0) continue
    const input = ctx.commands[p.id]
    if (!input) continue
    // Context may be built just before or just after advancing the tick.
    if (input.matchId !== s.matchId || input.tick < s.tick || input.tick > s.tick + 1) continue

    // Only idle input continues a tap. Cancel, a fresh action or an
    // opposing touch discards it immediately.
    const last = s.lastTouch
    const receiving = s.possession == null || s.possession === p.team
    const waiting = pending && input.action === 'none'
    if (waiting && (!receiving || pending.command.matchId !== s.matchId ||
      (s.tick - pending.tick) * ctx.dt > TAP_WINDOW ||
      (last && last.team !== p.team && last.tick >= pending.tick))) continue
    const c = waiting ? pending.command : input
    if (c.edge !== 'release' || !Object.hasOwn(strikes, c.action)) continue
    if (last?.playerId === p.id && last.kind === c.action && last.tick >= c.tick - 1) continue
    if (ctx.contacts.some(k => k.playerId === p.id && Object.hasOwn(strikes, k.kind))) continue
    const approaching = plan(s, p, c, ctx)
    if (approaching && receiving && c.held <= TAP_WINDOW) {
      p.pendingStrike = waiting ? pending : { tick: s.tick, command: structuredClone(c) }
    }
  }
}
