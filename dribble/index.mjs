import { effectiveKeeper } from '../contracts/keeper.mjs'

/**
 * @typedef {import('../contracts/index.mjs').Player & {nextDribbleTick?:number}} Player
 * @typedef {import('../contracts/index.mjs').V2} V2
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
 * @param {boolean} carrying
 */
function interception(p, {pos, vel}, dt, carrying) {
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
  // A planted foot can brake a close roll, but never reel in a loose ball.
  if (b > (carrying ? 2.6 : 0.35) * Math.sqrt(distance2)) return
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
    t: time / dt, distance, front: nx*p.facing.x + nz*p.facing.z, dx, dz, height, time,
    pos: { x: pos.x + vel.x*time - nx*inset, y: height - lift, z: pos.z + vel.z*time - nz*inset }
  }
}

/** @typedef {NonNullable<ReturnType<typeof interception>>} Hit */

/**
 * Use the nearer instep or outside edge. In the central lane cut across
 * the standing foot, otherwise use the foot advancing in this half stride.
 * @param {Player} p @param {Hit} hit @param {V2} move
 * @returns {import('../contracts/index.mjs').Foot}
 */
function footFor(p, hit, move) {
  const side = p.facing.x*hit.dz - p.facing.z*hit.dx
  const turn = p.facing.x*move.z - p.facing.z*move.x
  const sign = Math.abs(side) > 0.05 ? side :
    Math.abs(turn) > 0.15 ? -turn : Math.cos(2*Math.PI*p.stride)
  return sign < 0 ? 'L' : 'R'
}

/**
 * A braking step still travels down the old line. Carry that momentum
 * through the contact and add a short push into the requested exit.
 * @param {Player} p @param {Hit} hit @param {V2} dir
 * @param {number} input @param {boolean} shield
 */
function cut(p, hit, dir, input, shield) {
  const {x,z} = dir
  const speed = Math.hypot(p.vel.x,p.vel.z)
  const along = p.vel.x*x + p.vel.z*z
  const reversing = along < -0.5*speed
  // At a standing pivot the body has barely moved yet. Roll around the
  // loaded leg before pushing off, instead of driving through both shins.
  const behind = x*p.facing.x + z*p.facing.z < -0.5
  const braking = !input || reversing
  const run = shield ? 3 : 4.5 + 1.5*(p.attributes.pace-1)/98
  const target = braking ? 0 : run*input
  const ax = target*x - p.vel.x
  const az = target*z - p.vel.z
  const drive = Math.min(0.75, (braking ? 0.95 : 0.78) / (Math.hypot(ax,az) || 1))
  const lead = shield ? 0.32 : 0.41 + 0.14*clamp((along - 3)/2)
  const bias = reversing || behind ? 0.28 : 0
  const cross = hit.dx*z - hit.dz*x
  const side = Math.abs(cross) > 0.01 ? Math.sign(cross) : Math.sign(p.facing.x*z - p.facing.z*x || 1)
  const forward = input ? lead - bias : 0
  // Keep the outside foot's lane on a run. Bring an outstretched ball
  // inward a little each step, leaving space to plant the other foot.
  const across = bias ? side*bias : Math.max(-0.24,Math.min(0.24,cross))
  const offsetX = input ? forward*x + across*z : hit.dx
  const offsetZ = input ? forward*z - across*x : hit.dz
  // Partial roll loses speed on turf. Bound the adjustment per boot contact.
  const steer = 3.2 * (0.6 + 0.4*p.balance) * (0.8 + 0.2*p.attributes.control/99)
  const vx = p.vel.x + drive*ax + steer*(offsetX - hit.dx)
  const vz = p.vel.z + drive*az + steer*(offsetZ - hit.dz)
  const ux = vx*1.10 - p.vel.x
  const uz = vz*1.10 - p.vel.z
  const weight = Math.min(1, 3 / (Math.hypot(ux,uz) || 1))
  return {x:p.vel.x + ux*weight, z:p.vel.z + uz*weight}
}

/**
 * Cushion relative momentum, leaking more of it through a blind or rushed
 * reception. A runner leads the next step, a stationary receiver traps.
 * @param {Player} p @param {Command|undefined} command
 * @param {State} s @param {Hit} hit @param {boolean} carrying
 */
function touch(p, command, s, hit, carrying) {
  const {vel} = s.ball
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

  const closed = Math.max(0, -hit.front, -x*p.facing.x - z*p.facing.z)
  const skill = p.balance * p.attributes.control / 99
  const bounce = clamp((hit.height-RADIUS)*3 + Math.abs(vel.y)*0.12)
  const windingUp = strikes.has(command?.action ?? 'none')
  const pressure = !windingUp && !carrying && incoming > 2 &&
    s.players.some(q => q.team !== p.team && !q.red &&
      Math.hypot(p.pos.x-q.pos.x,p.pos.z-q.pos.z) < 1.5)
  const leak = (0.10 * (1 - skill) + 0.18 * closed + (sprint ? 0.17 : 0)
    + bounce*(0.19 - 0.12*skill) + (pressure && !command?.shield ? 0.055*(1-skill) : 0))
    * clamp((incoming - 2) / 8)
  const forward = Math.max(0, p.vel.x*x + p.vel.z*z)
  const pace = clamp(forward / 8)
  // At top speed the next stride already supplies most of a long push.
  const fast = carrying && !windingUp ? clamp((forward - 5) / 3) : 0
  const lead = sprint ? 3.2 - 1.5*pace - 0.4*fast : command?.shield ? 0.52 : 1.1 - 0.45*pace
  const speed = forward + lead * clamp(input)
  const turning = !moving || forward < 0.97*Math.hypot(p.vel.x,p.vel.z) ||
    (!sprint && x*p.facing.x + z*p.facing.z < 0 && hit.front > 0)
  // Let a straight roll travel freely while there's still room for the
  // next step. A wind-up needs a little extra space to swing through.
  const room = windingUp ? 0.55 : 0.48
  if (carrying && !sprint && !command?.shield && !turning && forward > 3 &&
      hit.distance < 0.7 && hit.dx*x + hit.dz*z > room &&
      vx*x + vz*z > -0.85 && Math.abs(vx*z - vz*x) < 0.6) return
  const close = carrying && !windingUp &&
    (turning || command?.shield || (!sprint && hit.front > 0.5))
  const out = close ? cut(p,hit,{x,z},moving ? clamp(input) : 0,!!command?.shield)
    : {x:x*speed + vx*leak, z:z*speed + vz*leak}
  // A fast runner's stretched boot can guide the ball toward the instep
  // but cannot add the full push of a ball already under the body.
  if (sprint && fast > 0 && !turning) {
    const cross = hit.dx*z - hit.dz*x
    const inside = Math.sign(cross)*Math.max(0,Math.abs(cross) - 0.10)
    const stretch = Math.max(0,hit.distance - 0.45)
    out.x -= fast*(3*inside*z + 2.5*stretch*x)
    out.z -= fast*(-3*inside*x + 2.5*stretch*z)
  }
  const dx = out.x - vel.x
  const dz = out.z - vel.z
  const dy = -(0.85 - bounce*(0.20-0.26*skill))*vel.y
  const change = Math.hypot(dx, dy, dz)
  if (change < 0.15) return
  const scale = Math.min(MASS, MAX_IMPULSE / change)
  const impulse = { x: dx*scale, y: dy*scale, z: dz*scale }
  // Strike the side facing into the cut. Only get around a ball when the
  // boot centre is within the leg span. A stretched toe stays on the near face.
  const push = Math.hypot(dx,dz)
  if (close && turning && push > 0) {
    const gap = RADIUS + BOOT - 0.012
    const bx = -gap*dx/push
    const bz = -gap*dz/push
    if (Math.hypot(hit.dx+bx,hit.dz+bz) <= reach(p)) {
      hit.pos.x = s.ball.pos.x + vel.x*hit.time + bx
      hit.pos.z = s.ball.pos.z + vel.z*hit.time + bz
    }
  }
  // Start with partial forward roll about the horizontal axis. Leave skid,
  // settling and the resulting travel distance to stepBall.
  const roll = 0.75 / RADIUS
  return {
    foot: footFor(p,hit,move), impulse,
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
    // A committed dive leaves passive collisions and glove saves to their planners.
    if (p.keeper?.mode === 'dive' && effectiveKeeper(s,p.team)?.id === p.id) continue
    if (p.red || p.recovery > 0 || ctx.contacts.some(c => c.playerId === p.id)) continue
    const locked = p.nextDribbleTick != null && s.tick < p.nextDribbleTick
    const command = ctx.commands[p.id]
    if (command?.action === 'slide' || command?.action === 'tackle') continue
    // A missed release must not silently turn into a successful dribble.
    if (command?.edge === 'release' && strikes.has(command.action)) continue
    const previous = s.lastTouch?.playerId === p.id ? s.lastTouch : null
    const windingUp = strikes.has(command?.action ?? 'none')
    // The delay of a committed dribble is set by the step that made it.
    // Switching sprint during a cut cannot retroactively lengthen the step.
    if (previous && (previous.kind !== 'dribble' || p.nextDribbleTick == null || windingUp)) {
      const elapsed = (s.tick - previous.tick) * ctx.dt
      if (elapsed < strideDelay(command)) continue
    }
    const carrying = previous?.kind === 'dribble' &&
      s.ball.pos.y < 0.18 &&
      Math.hypot(s.ball.vel.x-p.vel.x,s.ball.vel.z-p.vel.z,s.ball.vel.y) <= 3.5
    if (locked) {
      // Only a continuous carry can use the other foot to brake or cut.
      // Estimate the next plant from B03's stride length (two footfalls).
      // At least one close step must pass, so an intervening touch cannot
      // recycle the foot that made the longer sprint push.
      if (!carrying || windingUp || !command || !previous?.foot) continue
      const speed = Math.hypot(p.vel.x,p.vel.z)
      const age = (s.tick - previous.tick)*ctx.dt
      const {x,z} = s.ball.vel
      const roll = Math.hypot(x,z)
      const along = command.move.x*x + command.move.z*z
      if (age < 0.18 || speed*age < 0.45*(1.2 + 0.34*speed) ||
          roll < 5 || x*p.vel.x + z*p.vel.z < 0.8*speed*roll ||
          (command.sprint && along > 0.94*roll)) continue
    }
    const hit = interception(p, s.ball, ctx.dt, carrying && !windingUp && !locked)
    if (!hit || (locked && footFor(p,hit,command.move) === previous?.foot)) continue
    if (best && hit.t > best.t) continue
    if (best && hit.t === best.t) {
      if (hit.distance > nearest || (hit.distance === nearest && p.id > best.playerId)) continue
    }
    const effect = touch(p, command, s, hit, carrying)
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
      const command = ctx.commands[player.id]
      const move = command?.move
      const braking = move && !strikes.has(command.action) &&
        move.x*player.vel.x + move.z*player.vel.z < 0.8*Math.hypot(player.vel.x,player.vel.z)
      const delay = braking ? 0.18 : strideDelay(command)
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
