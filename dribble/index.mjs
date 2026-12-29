/**
 * @typedef {import('../contracts/index.mjs').Player & {nextDribbleTick?:number}} Player
 * @typedef {import('../contracts/index.mjs').Command} Command
 * @typedef {import('../contracts/index.mjs').Ball} Ball
 * @typedef {import('../contracts/index.mjs').Context} Context
 * @typedef {import('../contracts/index.mjs').State} State
 * @typedef {import('../contracts/index.mjs').Contact} Contact
 */

const MASS = 0.43
const RADIUS = 0.11
const BOOT = 0.10
const TOE_OFFSET = 0.10
const MAX_IMPULSE = 8.6 // N s, at most 20 m/s change even for a driven shot
const strikes = new Set(['pass', 'driven', 'through', 'loft', 'cross', 'cutback',
  'oneTwo', 'shot', 'placed', 'power', 'chip', 'volley', 'header'])

/** @param {number} x */
const clamp = x => Math.max(0, Math.min(1, x))

/** @param {Command|undefined} command */
function strideDelay(command) {
  return command?.sprint && !command.shield ? 0.32 : 0.18
}

// Each half stride offers a leading foot. Offset the reachable volume towards
// the toes so a ball behind the hips has a shorter interception window.
/** @param {Player} p */
function reach(p) {
  const extension = Math.abs(Math.cos(2 * Math.PI * p.stride))
  const speed = Math.hypot(p.vel.x, p.vel.z)
  return 0.46 + 0.10 * p.balance + 0.09 * extension + 0.07 * clamp(speed / 8)
}

/**
 * Sweep relative to the moving player, whose position is already at tick end.
 * The vertical axis is shorter than the horizontal boot reach. Physics checks
 * the actual swept ball against this proposal, including any intervening hit.
 * @param {Player} p
 * @param {Ball} ball
 * @param {number} dt
 */
function interception(p, {pos, vel}, dt) {
  const x = pos.x - p.pos.x + p.vel.x * dt - p.facing.x * TOE_OFFSET
  const z = pos.z - p.pos.z + p.vel.z * dt - p.facing.z * TOE_OFFSET
  const y = (pos.y - RADIUS) * 2.5
  const vx = vel.x - p.vel.x
  const vz = vel.z - p.vel.z
  const vy = vel.y * 2.5
  const r = reach(p)
  const distance2 = x*x + y*y + z*z
  const c = distance2 - r*r
  const b = x*vx + y*vy + z*vz
  const a = vx*vx + vy*vy + vz*vz
  // A boot cannot reel a departing ball back in.
  if (b > 0.35 * Math.sqrt(distance2)) return
  let time = 0
  if (c > 0) {
    const discriminant = b*b - a*c
    if (b >= 0 || discriminant < 0) return
    time = c / (Math.sqrt(discriminant) - b)
    if (time > dt) return
  }
  const dx = x + vx*time + p.facing.x * TOE_OFFSET
  const dz = z + vz*time + p.facing.z * TOE_OFFSET
  const distance = Math.hypot(dx, dz)
  const nx = distance > 0 ? dx / distance : p.facing.x
  const nz = distance > 0 ? dz / distance : p.facing.z
  // Aim the inside of the boot just into the ball surface, allowing for
  // substep drag. Keep the centre near the ankle for balls above the turf.
  const height = pos.y + vel.y*time
  const lift = Math.max(0, height - 0.21)
  const inset = Math.sqrt((RADIUS + BOOT - 0.012)**2 - lift*lift)
  return {
    t: time / dt, distance, front: nx*p.facing.x + nz*p.facing.z,
    pos: { x: pos.x + vel.x*time - nx*inset, y: height - lift, z: pos.z + vel.z*time - nz*inset }
  }
}

/**
 * Cushion relative momentum, leaking more of it through a blind or rushed
 * reception. A runner leads the next step, a stationary receiver traps.
 * @param {Player} p
 * @param {Command|undefined} command
 * @param {Ball} ball
 * @param {number} front
 */
function touch(p, command, {vel}, front) {
  const move = command?.move ?? {x:0, z:0}
  const input = Math.hypot(move.x, move.z)
  const moving = input > 0.05
  const x = moving ? move.x / input : 0
  const z = moving ? move.z / input : 0
  const sprint = command?.sprint && !command.shield
  const vx = vel.x - p.vel.x
  const vz = vel.z - p.vel.z
  const incoming = Math.hypot(vx, vz)
  if (!moving && Math.hypot(vel.x, vel.z, vel.y) < 0.35) return

  const closed = Math.max(0, -front, -x*p.facing.x - z*p.facing.z)
  const skill = p.balance * p.attributes.control / 99
  const leak = (0.10 * (1 - skill) + 0.18 * closed + (sprint ? 0.17 : 0))
    * clamp((incoming - 2) / 8)
  const forward = Math.max(0, p.vel.x*x + p.vel.z*z)
  const pace = clamp(forward / 8)
  const lead = sprint ? 3.2 - 1.5 * pace : command?.shield ? 0.52 : 1.1 - 0.45 * pace
  const speed = forward + lead * clamp(input)
  const dx = x*speed + vx*leak - vel.x
  const dz = z*speed + vz*leak - vel.z
  const dy = -0.85 * vel.y
  const change = Math.hypot(dx, dy, dz)
  if (change < 0.15) return
  const scale = Math.min(MASS, MAX_IMPULSE / change)
  const impulse = { x: dx*scale, y: dy*scale, z: dz*scale }
  // Start with partial forward roll about the horizontal axis. Leave skid,
  // settling and the resulting travel distance to stepBall.
  const roll = 0.75 / RADIUS
  return {
    impulse,
    spin: { x: (vel.z + impulse.z/MASS)*roll, y: 0, z: -(vel.x + impulse.x/MASS)*roll }
  }
}

/**
 * After movement, strikes and challenges, before stepBall. A single earliest
 * reception may be planned against the incoming trajectory. Never write a
 * touch, move the ball or assume that a scheduled contact actually landed.
 * @param {State} s
 * @param {Context} ctx
 */
export function planTouches(s, ctx) {
  if ((s.phase !== 'live' && s.phase !== 'extra') || s.ball.heldBy != null ||
      ctx.contacts.some(c => c.kind === 'throw' || c.kind === 'dribble')) return

  /** @type {Contact|undefined} */
  let best
  let nearest = Infinity
  for (const p of /** @type {Player[]} */ (s.players)) {
    if (p.red || p.recovery > 0 || ctx.contacts.some(c => c.playerId === p.id)) continue
    if (p.nextDribbleTick != null && s.tick < p.nextDribbleTick) continue
    const command = ctx.commands[p.id]
    if (command?.action === 'slide' || command?.action === 'tackle') continue
    // A missed release must not silently turn into a successful dribble.
    if (command?.edge === 'release' && strikes.has(command.action)) continue
    if (s.lastTouch?.playerId === p.id) {
      const elapsed = (s.tick - s.lastTouch.tick) * ctx.dt
      if (elapsed < strideDelay(command)) continue
    }
    const hit = interception(p, s.ball, ctx.dt)
    if (!hit) continue
    if (best && hit.t > best.t) continue
    if (best && hit.t === best.t) {
      if (hit.distance > nearest || (hit.distance === nearest && p.id > best.playerId)) continue
    }
    const effect = touch(p, command, s.ball, hit.front)
    if (!effect) continue
    nearest = hit.distance
    best = {
      id: `dribble:${s.tick}:${p.id}`, playerId: p.id, team: p.team, kind: 'dribble',
      t: hit.t, pos: hit.pos, radius: BOOT, vel: { ...p.vel, y: 0 }, ...effect
    }
  }
  if (best) ctx.contacts.push(best)
}

/**
 * After stepBall. Control requires a confirmed touch and a playable next
 * step. A loose ball remains available to either team, even after a touch.
 * @param {State} s
 * @param {Context} ctx
 */
export function updatePossession(s, ctx) {
  // Only a confirmed touch commits the foot. Store its recovery on the
  // player so another player's touch cannot reset it, even across snapshots.
  for (const touch of ctx.touches) {
    if (touch.kind !== 'dribble') continue
    /** @type {Player|undefined} */
    const player = s.players.find(p => p.id === touch.playerId)
    if (player) {
      const delay = strideDelay(ctx.commands[player.id])
      player.nextDribbleTick = touch.tick + Math.ceil(delay / ctx.dt)
    }
  }
  const {heldBy, pos, vel} = s.ball
  if (heldBy != null) {
    s.possession = s.players.find(p => p.id === heldBy && !p.red)?.team ?? null
    return
  }
  if (s.phase !== 'live' && s.phase !== 'extra') return
  const last = ctx.touches.at(-1) ?? s.lastTouch
  const p = last && s.players.find(player => player.id === last.playerId)
  s.possession = null
  if (!p || p.red || p.recovery > 0 || pos.y > 0.38 || last.save || last.kind === 'throw') return
  const distance = Math.hypot(pos.x - p.pos.x, pos.z - p.pos.z)
  const speed = Math.hypot(vel.x - p.vel.x, vel.z - p.vel.z, vel.y)
  if (distance <= reach(p) + 0.30 && speed <= 3.5) s.possession = p.team
}
