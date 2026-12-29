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
  const side = dot(delta(ball.pos, p.pos), right)
  const preferred = profile?.foot === 'L' ? -1 : 1
  const foot = Math.abs(side) > 0.18 ? Math.sign(side) : preferred
  // B03 freezes stride at rest. A planted player can set up either foot.
  const moving = clamp(length(p.vel) / 2)
  const timing = head ? 1 : 1 - moving * 0.5 * (1 - foot * Math.cos(2 * Math.PI * p.stride))
  const t = 0.15 + 0.45 * (1 - timing)
  const seconds = t * ctx.dt
  const at = offset(ball.pos, ball.vel, seconds)
  const y = Math.max(RADIUS, ball.pos.y + ball.vel.y * seconds)
  const relative = delta(at, offset(p.pos, p.vel, seconds))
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
  const weakFoot = !head && preferred !== foot
  // A clean ground pass needs almost the full 18 m/s to carry 14.42 m
  // in 54 ticks on B02 dry turf. Keep larger skill losses for harder kicks.
  const skillLoss = (c.action === 'pass' ? 0.02 : 0.19) * (1 - rating)
  const quality = clamp(1 - skillLoss - 0.22 * (1 - p.balance)
    - 0.09 * (1 - timing) - 0.1 * pressure - (weakFoot ? 0.09 : 0))
  const [min, max, degrees, backspin, curl] = strikes[c.action]
  const sideSpin = foot * curl * quality
  const charge = clamp(c.held / FULL_CHARGE)
  const assist = clamp(c.assist)
  let speed = min + charge * (max - min)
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

  // Blend a little of the player's momentum and the incoming ball into the
  // launch. Poorly planted strikes redirect less cleanly.
  const residual = 0.025 + 0.22 * (1 - quality)
  const angle = degrees * Math.PI / 180
  const horizontal = speed * quality * Math.cos(angle)
  const vertical = speed * quality * Math.sin(angle)
  const dx = aim.x * horizontal + 0.12 * p.vel.x - (1 - residual) * ball.vel.x
  const dy = vertical - (1 - residual) * ball.vel.y
  const dz = aim.z * horizontal + 0.12 * p.vel.z - (1 - residual) * ball.vel.z
  const scale = Math.min(MASS, MAX_IMPULSE / Math.hypot(dx, dy, dz))
  const back = backspin ?? -horizontal / RADIUS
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
  const vel = { ...offset(p.vel, aim, horizontal * 0.65), y: vertical * 0.65 }
  ctx.contacts.push({
    playerId: p.id, team: p.team, kind: c.action, t, pos, radius, vel,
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
  const restart = s.phase === 'kickoff' || s.phase === 'restart' || s.phase === 'shootout'
  const live = s.phase === 'live' || s.phase === 'extra'
  const blocked = s.ball.heldBy != null || ctx.contacts.some(k => k.kind === 'throw')
  for (const p of /** @type {Player[]} */ (s.players)) {
    const pending = p.pendingStrike
    if (pending) delete p.pendingStrike
    const input = ctx.commands[p.id]
    if (blocked || (!live && !restart) || !input || p.red || p.recovery > 0) continue
    // Context may be built just before or just after advancing the tick.
    if (input.matchId !== s.matchId || input.tick < s.tick || input.tick > s.tick + 1) continue
    if (restart && s.restart && (p.team !== s.restart.team ||
      (s.restart.takerId != null && p.id !== s.restart.takerId))) continue

    // Only idle input continues a tap. Cancel, a fresh action or an
    // opposing touch discards it immediately.
    const last = s.lastTouch
    const receiving = live && (s.possession == null || s.possession === p.team)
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
