import { pitch } from '../pitch/index.mjs'
import { effectiveKeeper } from '../contracts/keeper.mjs'

/** @import { State, Context, Player, Contact, V2, V3, Touch, Decision, Team, Restart } from '../contracts/index.mjs' */
/**
 * @typedef {{pos:V3,t:number}} PathPoint
 * @typedef {{playerId:string, x:number}} Runner
 * @typedef {{tick:number, t:number, playerId:string, team:Team, ballX:number,
 *   opponentX:number|null, lineX:number, runners:Runner[], rebound?:string}} Frame
 * @typedef {{period:number, homeAttack:number, frames:(Frame|null)[]}} Memory
 */

const { halfLength, halfWidth, goalArea } = pitch
const eligible = ['hips', 'spine', 'chest', 'neck', 'head',
  'leftShoulder', 'leftUpLeg', 'leftLeg', 'leftFoot', 'leftToe',
  'rightShoulder', 'rightUpLeg', 'rightLeg', 'rightFoot', 'rightToe']

/** @param {number} x @param {number} bound */
const clamp = (x, bound) => Math.max(-bound, Math.min(x, bound))

// Movement precedes ball physics. Rewind from the end of this tick.
/** @param {Player} p @param {number} seconds */
function position(p, seconds) {
  return { x: p.pos.x - p.vel.x * seconds, z: p.pos.z - p.vel.z * seconds }
}

/**
 * Use the upright body axis in v1. Optional simulation joints are world positions
 * at tick end, translated with the player. Never sample the rendered skeleton.
 * @param {Player & {joints?:Record<string,V3>}} p
 * @param {number} sign
 * @param {number} seconds
 */
function leadingEdge(p, sign, seconds) {
  let edge = sign * p.pos.x
  if (p.joints) {
    for (const key of eligible) {
      const point = p.joints[key]
      if (point) edge = Math.max(edge, sign * point.x)
    }
  }
  return clamp(edge - sign * p.vel.x * seconds, halfLength)
}

/** @param {State} s @param {Touch} touch @param {number} dt @returns {Frame|null} */
function snapshot(s, touch, dt) {
  const { team, playerId, pos, tick, t } = touch
  const sign = s.attack[team]
  const seconds = (1 - t) * dt
  let last = -Infinity
  let second = -Infinity
  const attackers = []
  for (const p of s.players) {
    if (p.red || p.id === playerId) continue
    const x = leadingEdge(p, sign, seconds)
    if (p.team === team) {
      attackers.push({ playerId: p.id, x: x * sign })
    } else if (x >= last) {
      second = last
      last = x
    } else if (x > second) {
      second = x
    }
  }
  // Work in attacking coordinates. Ties at either edge keep the runner onside.
  const ball = sign * pos.x + pitch.ballRadius
  const line = Math.max(pitch.lineWidth / 2, ball, second)
  const runners = attackers.filter(r => sign * r.x > line + 1e-9)
  if (!runners.length) return null
  return {
    team, playerId, tick, t, runners, lineX: sign * line, ballX: sign * ball,
    opponentX: Number.isFinite(second) ? sign * second : null
  }
}

// Law 13. In the defending team's own goal area the exact spot is legal.
// For an attacker returning all the way to their own goal area, move the
// opponents' kick to the nearest point on the parallel goal-area line.
/** @param {V2} pos @param {number} sign */
function restartSpot(pos, sign) {
  let x = clamp(pos.x, halfLength)
  const z = clamp(pos.z, halfWidth)
  if (sign * x > goalArea.frontX && Math.abs(z) <= goalArea.halfWidth) {
    x = sign * goalArea.frontX
  }
  return { x, z }
}

/**
 * @param {State} s @param {Frame} frame @param {string} playerId
 * @param {number} t @param {V2} pos @param {string} involvement
 * @returns {Decision & {tick:number,pos:V2,involvement:string,snapshot:Frame}}
 */
function offence(s, frame, playerId, t, pos, involvement) {
  const team = frame.team === 0 ? 1 : 0
  s.offside = null
  return {
    type: 'restart', reason: 'offside', team, playerId, tick: s.tick, t,
    pos: { x: pos.x, z: pos.z }, involvement, snapshot: frame,
    restart: { kind: 'indirect', team, pos: restartSpot(pos, s.attack[team]) }
  }
}

/** @param {Frame|null} frame @param {string} id */
function isRunner(frame, id) {
  return frame?.runners.some(r => r.playerId === id)
}

/** @param {Context} ctx @param {number} t */
function ballAt(ctx, t) {
  const path = ctx.path
  if (!path?.length) return null
  for (let i = 1; i < path.length; ++i) {
    const a = path[i - 1], b = path[i]
    if (b.t < t || b.t === a.t) continue
    const f = (t - a.t) / (b.t - a.t)
    return {
      x: a.pos.x + (b.pos.x - a.pos.x) * f,
      y: a.pos.y + (b.pos.y - a.pos.y) * f,
      z: a.pos.z + (b.pos.z - a.pos.z) * f
    }
  }
  return path[path.length - 1].pos
}

// A purposeful near miss must also contest an opponent's playing space.
// Merely standing next to the ball or running towards it is insufficient.
/** @param {State} s @param {Context} ctx @param {Frame} frame @param {Contact} contact */
function challenge(s, ctx, frame, contact) {
  if (!isRunner(frame, contact.playerId)) return null
  const ball = ballAt(ctx, contact.t)
  const c = contact.pos
  if (!ball || Math.hypot(c.x - ball.x, c.y - ball.y, c.z - ball.z)
      > contact.radius + pitch.ballRadius + 0.2) return null
  const seconds = (1 - contact.t) * ctx.dt
  const runner = s.players.find(p => p.id === contact.playerId && !p.red)
  if (!runner) return null
  const pos = position(runner, seconds)
  for (const opponent of s.players) {
    if (opponent.team === frame.team || opponent.red) continue
    const other = position(opponent, seconds)
    if (Math.hypot(other.x - ball.x, other.z - ball.z) <= 1.2 &&
        Math.hypot(other.x - c.x, other.z - c.z) <= 0.8 && ball.y <= 2.2) {
      return offence(s, frame, runner.id, contact.t, pos, 'challenge')
    }
  }
  return null
}

// Conservative line-of-sight test. A goal-bound segment must be screened
// between ball and keeper, within 3 m of the keeper and 20 cm of the sightline.
/**
 * @param {State} s @param {Context} ctx @param {Frame} frame
 * @param {PathPoint} a @param {PathPoint} b
 */
function screen(s, ctx, frame, a, b) {
  const sign = s.attack[frame.team]
  const dx = b.pos.x - a.pos.x
  if (b.t <= a.t || sign * dx < 5 * (b.t - a.t) * ctx.dt) return null
  const f = (sign * halfLength - a.pos.x) / dx
  const height = a.pos.y + f * (b.pos.y - a.pos.y)
  if (f < 0 || Math.abs(a.pos.z + f * (b.pos.z - a.pos.z)) > pitch.goalWidth / 2 ||
      height < 0 || height > pitch.goalHeight) return null
  const keeper = effectiveKeeper(s, frame.team === 0 ? 1 : 0)
  if (!keeper) return null
  const seconds = (1 - a.t) * ctx.dt
  const eye = position(keeper, seconds)
  const x = a.pos.x - eye.x, z = a.pos.z - eye.z
  if (sign * x >= 0) return null
  for (const runner of frame.runners) {
    const p = s.players.find(p => !p.red && p.id === runner.playerId)
    if (!p) continue
    const pos = position(p, seconds)
    const u = pos.x - eye.x, v = pos.z - eye.z
    const k = (u * x + v * z) / (x * x + z * z)
    if (k > 0 && k < 1 && Math.hypot(u, v) <= 3 &&
        Math.hypot(u - k * x, v - k * z) <= 0.2 &&
        1.65 + k * (a.pos.y - 1.65) <= 1.85) {
      return offence(s, frame, runner.playerId, a.t, pos, 'screen')
    }
  }
  return null
}

/**
 * Evaluate once after ball physics. Return the earliest Law 11 candidate to
 * the referee for comparison with fouls and line crossings. No event emission.
 * @param {State & {lastRestart?:Restart & {tick:number,t:number}}} s
 * @param {Context} ctx
 * @returns {Decision|null}
 */
export function evaluateOffside(s, ctx) {
  if (s.phase !== 'live' && s.phase !== 'extra') {
    s.offside = null
    return null
  }
  const origin = s.lastRestart
  const memory = /** @type {Memory|null} */ (s.offside)
  const continuing = memory && memory.period === s.period && memory.homeAttack === s.attack[0]
    && origin?.tick !== s.tick
  if (!continuing) s.offside = null
  if (!continuing && !ctx.touches.length) return null
  const frames = continuing ? memory.frames : [null, null]

  // Consecutive samples of one play use first contact, except goalkeeper
  // distribution (kind 'throw'), which B02 timestamps at release.
  const touches = [...ctx.touches].sort((a, b) => a.tick - b.tick || a.t - b.t)
  /** @type {Touch[]} */
  const plays = []
  for (const touch of touches) {
    const prev = plays.at(-1)
    if (prev && prev.playerId === touch.playerId && prev.kind === touch.kind &&
        prev.tick === touch.tick && prev.save === touch.save && prev.deliberate === touch.deliberate) {
      if (touch.kind === 'throw') plays[plays.length - 1] = touch
    } else plays.push(touch)
  }

  // At equal times check a challenge before the defender's clearance and
  // check the outgoing ball's sightline after updating the touch snapshot.
  /** @type {({t:number,contact:Contact}|{t:number,touch:Touch}|{t:number,a:PathPoint,b:PathPoint})[]} */
  const timeline = []
  for (const contact of ctx.contacts ?? []) {
    if (contact.impulse) timeline.push({ t: contact.t, contact })
  }
  for (const touch of plays) timeline.push({ t: touch.t, touch })
  for (let i = 1; i < (ctx.path?.length ?? 0); ++i) {
    const a = ctx.path[i - 1], b = ctx.path[i]
    timeline.push({ t: a.t, a, b })
  }
  timeline.sort((a, b) => a.t - b.t)
  for (const event of timeline) {
    if ('contact' in event) {
      const frame = frames[event.contact.team]
      if (!frame) continue
      const call = challenge(s, ctx, frame, event.contact)
      if (call) return call
    } else if ('touch' in event) {
      const touch = event.touch
      const { playerId, team, deliberate, save, pos, t } = touch
      // C12 has already cleared s.restart on legal delivery. A retained
      // lastRestart is relevant only at the exact originating contact.
      const restart = origin && origin.tick === touch.tick && origin.t === t &&
        origin.team === team && origin.takerId === playerId ? origin : null
      const own = frames[team]
      if (own && isRunner(own, playerId)) {
        return offence(s, own, playerId, t, pos, 'play')
      }
      const other = team === 0 ? 1 : 0
      if (deliberate && !save) frames[other] = null
      else if (frames[other]) frames[other].rebound = save ? 'save' : 'deflection'

      // Even an accidental touch starts a phase for the player's own side.
      // An opponent's unresolved snapshot may therefore coexist with it.
      const exempt = restart && ['throw', 'corner', 'goalKick'].includes(restart.kind)
      frames[team] = exempt ? null : snapshot(s, touch, ctx.dt)
    } else {
      for (const frame of frames) {
        if (!frame) continue
        const call = screen(s, ctx, frame, event.a, event.b)
        if (call) return call
      }
    }
  }
  s.offside = frames.some(Boolean) ? { period: s.period, homeAttack: s.attack[0], frames } : null
  return null
}
