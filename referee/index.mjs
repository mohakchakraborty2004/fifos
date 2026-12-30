import { pitch, restartPosition } from '../pitch/index.mjs'
import { recallForBoundary, recallForOffside } from '../discipline/index.mjs'
import { effectiveKeeper } from '../contracts/keeper.mjs'

/** @typedef {import('../contracts/index.mjs').Decision & {penaltyComplete?:boolean}} Decision */
/** @typedef {import('../contracts/index.mjs').Restart & {tick:number,t:number,touchId?:string,otherTouched:boolean,dropFirstPlayerId?:string}} LastRestart */
/** @typedef {{team:Team,takerId:string,attempt:number}} Shootout */
/** @typedef {{pendingPenalty?:{tick:number}|null}} PenaltyTracking */
/** @typedef {import('../contracts/index.mjs').State & {lastRestart?:LastRestart|null,shootout?:Shootout|null,penaltyExtended?:boolean,lifecycle?:PenaltyTracking}} State */
/** @typedef {{type:'goal'|'miss',team:Team,shootout:true,attempt:number,reason:string,cards?:Decision['cards']}} KickResult */
/** @typedef {import('../contracts/index.mjs').Context & PenaltyTracking & {prevLastTouch?:State['lastTouch'],penaltyExtended?:boolean}} Context */
/** @typedef {import('../contracts/index.mjs').Team} Team */

// Only compare event times with a tolerance. Line tangency remains strict.
const timeEpsilon = 1e-12
const { halfLength: end, halfWidth: side, goalArea } = pitch
const outX = end + pitch.ballRadius
const outZ = side + pitch.ballRadius

// The ball must go strictly beyond tangency. Only inspect the first exit,
// even if a net rebound brings the ball back in before the end of the tick.
/** @param {Context['path']} path */
function firstExit(path) {
  if (path.length < 2) return null
  const start = path[0].pos
  if (Math.abs(start.x) > outX || Math.abs(start.z) > outZ) return null

  for (let i = 1; i < path.length; i++) {
    const { pos: b, t: finish } = path[i]
    if (Math.abs(b.x) <= outX && Math.abs(b.z) <= outZ) continue

    const { pos: a, t: begin } = path[i - 1]
    const fx = Math.abs(b.x) > outX ? (Math.sign(b.x) * outX - a.x) / (b.x - a.x) : Infinity
    const fz = Math.abs(b.z) > outZ ? (Math.sign(b.z) * outZ - a.z) / (b.z - a.z) : Infinity
    const f = Math.min(fx, fz)
    return {
      goalLine: fx <= fz, // exact corner tie goes to the goal line
      t: begin + f * (finish - begin),
      pos: {
        x: a.x + f * (b.x - a.x),
        y: a.y + f * (b.y - a.y),
        z: a.z + f * (b.z - a.z)
      }
    }
  }
  return null
}

/** @param {State} s @param {Context} ctx @param {number} t */
function touchAtExit(s, ctx, t) {
  // Physics may already have overwritten lastTouch beyond the line. An
  // explicit null means no prior touch. Only older callers omit the snapshot.
  let last = ctx.prevLastTouch === undefined ? s.lastTouch : ctx.prevLastTouch
  if (last?.tick === s.tick && last.t > t + timeEpsilon) last = null
  for (const touch of ctx.touches) {
    if (touch.t <= t + timeEpsilon && (!last || last.tick !== s.tick || touch.t >= last.t)) {
      last = touch
    }
  }
  return last
}

/**
 * @param {State} s
 * @param {Context} ctx
 * @param {NonNullable<ReturnType<typeof firstExit>>} exit
 * @returns {Decision & {pos:import('../contracts/index.mjs').V3}}
 */
function boundary(s, ctx, exit) {
  const { t, pos } = exit
  const touch = touchAtExit(s, ctx, t)
  const direct = s.lastRestart?.otherTouched ? null : s.lastRestart
  // If every contact was too late, post-physics possession can be too late too.
  const lastTeam = touch?.team ?? direct?.team ?? (ctx.touches.length ? null : s.possession)
  if (!exit.goalLine) {
    const team = lastTeam === 0 ? 1 : 0
    return {
      type: 'restart', team, reason: 'touchline', t, pos,
      restart: { kind: 'throw', team, pos: restartPosition('throw', pos) }
    }
  }

  const direction = Math.sign(pos.x)
  const attacking = s.attack[0] === direction ? 0 : 1
  const defending = attacking === 0 ? 1 : 0
  // B02 resolves post and crossbar collisions. Test the clear opening at
  // the instant the trailing point leaves the outside edge of the line.
  const inside = inOpening(pos)
  const corner = lastTeam === defending
  const excluded = direct && (corner || ['throw', 'indirect', 'drop'].includes(direct.kind))
  // A keeper release and a throw-in share the touch kind. Only a throw-in
  // also excludes a direct own goal, via the active restart above.
  const keeperThrow = touch?.kind === 'keeperThrow' || (touch?.kind === 'throw' && direct?.kind !== 'throw')
  if (inside && !excluded && (corner || !keeperThrow)) {
    return {
      type: 'goal', team: attacking, reason: 'goal', t, pos,
      ...(touch?.team === attacking && !touch.save ? { playerId: touch.playerId } : {}),
      restart: { kind: 'kickoff', team: defending, pos: restartPosition('kickoff') }
    }
  }

  const team = corner ? attacking : defending
  const kind = corner ? 'corner' : 'goalKick'
  return {
    type: 'restart', team, reason: inside ? 'directGoalExcluded' : 'goalLine', t, pos,
    restart: { kind, team, pos: restartPosition(kind, pos) }
  }
}

/** @param {import('../contracts/index.mjs').V3} pos */
function inOpening(pos) {
  return Math.abs(pos.z) < pitch.goalWidth / 2 && pos.y < pitch.goalHeight
}

/**
 * Consume only touches while the ball is live. A shootout kicker cannot
 * play a rebound even after a save. A dropped ball needs two distinct
 * players to score, but permits repeated touches by the first player.
 * @param {State} s
 * @param {Context} ctx
 * @param {number} until
 * @param {boolean} tracking
 * @returns {Decision|null}
 */
function restartInterruption(s, ctx, until, tracking) {
  const origin = s.lastRestart
  const shootout = s.phase === 'shootout'
  if (!origin || (origin.otherTouched && !shootout && !tracking)) return null

  let skippedOrigin = false
  for (const touch of ctx.touches) {
    if (touch.t > until + timeEpsilon) break
    if (touch.tick < origin.tick) continue
    if (touch.tick === origin.tick && touch.t < origin.t - timeEpsilon) continue
    if (origin.kind === 'drop') {
      // The drop starts on ground contact. The nominee may never play it.
      origin.dropFirstPlayerId ??= touch.playerId
      if (touch.playerId === origin.dropFirstPlayerId) continue
      origin.otherTouched = true
      break
    }
    if (touch.tick === origin.tick) {
      const id = /** @type {{id?:string}} */ (touch).id
      const same = id && origin.touchId ? id === origin.touchId : Math.abs(touch.t - origin.t) <= timeEpsilon
      if (!skippedOrigin && touch.playerId === origin.takerId && same) {
        skippedOrigin = true
        continue
      }
    }
    // A keeper touch lifts the ordinary second-touch restriction but the
    // penalty can still score. Even the taker may legally play that rebound.
    if (touch.playerId !== origin.takerId || (origin.otherTouched && !shootout)) {
      origin.otherTouched = true
      if (tracking) {
        const keeper = effectiveKeeper(s, origin.team === 0 ? 1 : 0)
        if (touch.playerId !== keeper?.id) return { type: 'play', team: origin.team, reason: 'penaltyPlayed', t: touch.t }
      } else if (!shootout) break
      continue
    }
    const team = origin.team === 0 ? 1 : 0
    const pos = {
      x: Math.max(-end, Math.min(end, touch.pos.x)),
      z: Math.max(-side, Math.min(side, touch.pos.z))
    }
    // Law 13 moves an attacking indirect kick out to the goal area line.
    if (pos.x * s.attack[team] > goalArea.frontX && Math.abs(pos.z) <= goalArea.halfWidth) {
      pos.x = s.attack[team] * goalArea.frontX
    }
    return {
      type: 'restart', team, reason: 'secondTouch', playerId: touch.playerId, t: touch.t,
      restart: { kind: 'indirect', team, pos }
    }
  }
  return null
}

/**
 * @param {State} s
 * @param {Shootout} kick
 * @param {ReturnType<typeof firstExit>} exit
 * @param {Decision|null} offence
 * @returns {KickResult|Decision|null}
 */
function finishKick(s, kick, exit, offence) {
  if (offence?.restart?.kind === 'penalty') return offence
  const { team, attempt } = kick
  let reason
  if (offence) {
    reason = offence.reason
  } else if (exit) {
    // Both teams take shootout penalties at +X regardless of attack direction.
    reason = exit.goalLine && exit.pos.x > 0 && inOpening(exit.pos) ? 'goal' : 'out'
  } else {
    reason = stoppedReason(s.ball)
    if (!reason) return null
  }
  return { type: !offence && reason === 'goal' ? 'goal' : 'miss', team, shootout: true, attempt, reason }
}

/** @param {State['ball']} ball */
function stoppedReason(ball) {
  if (ball.heldBy) return 'caught'
  const { pos, vel } = ball
  // Ground tolerance of 1 mm and speed at most 1 cm/s. An apex is live.
  return pos.y <= pitch.ballRadius + 0.001 && Math.hypot(vel.x, vel.y, vel.z) <= 0.01
    ? 'settled' : null
}

/** B12 projects the boundary before the clock advances, including this tick.
 * @param {State} s @param {Context} ctx
 * @returns {'extended'|'live'|null}
 */
function penaltyMode(s, ctx) {
  if (s.phase !== 'live' || s.restart || s.lastRestart?.kind !== 'penalty') return null
  if (s.penaltyExtended) return 'extended'
  const pending = ctx.pendingPenalty === undefined ? s.lifecycle?.pendingPenalty : ctx.pendingPenalty
  if (!pending || pending.tick !== s.lastRestart.tick) return null
  return ctx.penaltyExtended ? 'extended' : 'live'
}

/**
 * Before expiry the kick can finish without interrupting play. A later
 * crossing or offence in that tick still decides the match ruling.
 * @param {State} s @param {Decision|null} ruling @param {Decision|null} played
 * @param {Decision|null} continuing @returns {Decision|null}
 */
function finishPeriodPenalty(s, ruling, played, continuing) {
  if (ruling?.restart?.kind === 'penalty') return ruling // retake
  if (ruling) return { ...ruling, penaltyComplete: true }
  const reason = played?.reason ?? stoppedReason(s.ball)
  if (!reason || !s.lastRestart) return null
  const decision = continuing ?? played
  if (decision) return { ...decision, penaltyComplete: true }
  const last = s.lastTouch
  const caught = reason === 'caught' && last?.tick === s.tick && last.playerId === s.ball.heldBy
  return { type: 'play', team: s.lastRestart.team, reason, penaltyComplete: true,
    ...(caught ? { t: last.t } : {}) }
}

/**
 * Return one ruling for B12. C09 and C10 own their snapshots and recalls.
 * Lifecycle records events, applies sanctions and changes the score/phase.
 * An offence at tangency is still in play. For simultaneous offences prefer
 * the foul over offside (Law 5). A pending advantage does not stop play.
 *
 * @param {State} s
 * @param {Context} ctx
 * @param {Decision|null} offsideDecision
 * @param {Decision|null} foulDecision
 * @returns {Decision|KickResult|null}
 */
export function decide(s, ctx, offsideDecision = null, foulDecision = null) {
  const kick = s.phase === 'shootout' ? s.shootout : null
  // C12 clears restart on legal contact. Until then C10 can still order a
  // turnover or retake, but the ball path cannot decide a goal or miss.
  if (s.phase === 'restart' || s.phase === 'kickoff' || s.phase === 'stoppage' ||
      s.phase === 'goal' || (kick && s.restart)) {
    return foulDecision?.type === 'restart' || foulDecision?.type === 'card' ? foulDecision : null
  }
  if (s.phase !== 'live' && !kick) return null

  const penalty = penaltyMode(s, ctx)
  let exit = firstExit(ctx.path)
  let until = exit?.t ?? 1
  // A secure catch can finish a penalty before the keeper carries it over
  // the line. In normal open play a held ball can still cross for a goal.
  const last = s.lastTouch
  if ((kick || penalty === 'extended') && last && last.playerId === s.ball.heldBy &&
      last.tick === s.tick && last.t <= until + timeEpsilon) {
    until = last.t
    exit = null
  }
  /** @type {Decision|null} */
  let offence = null
  for (const candidate of [offsideDecision, foulDecision]) {
    if (!candidate || (candidate.t ?? 0) > until + timeEpsilon) continue
    if (candidate.type === 'restart' || (candidate.type === 'card' && candidate.restart)) {
      offence = candidate
      until = candidate.t ?? 0
    }
  }

  const interruption = restartInterruption(s, ctx, until, !!penalty)
  const played = interruption?.type === 'play' && penalty === 'live' ? interruption : null
  if (interruption && !played && (!offence || (interruption.t ?? 0) < until - timeEpsilon)) {
    offence = interruption
    until = interruption.t ?? 0
  }
  // Law 14.1: if a defending offence stops the extended kick without a
  // goal, retake it. C10's explicit penalty retakes already have this form.
  if (penalty === 'extended' && offence && offence === foulDecision &&
      offence.team === s.lastRestart?.team &&
      (offence.restart?.kind === 'direct' || offence.restart?.kind === 'indirect')) {
    const { team, pos, takerId } = s.lastRestart
    return { ...offence, restart: { kind: 'penalty', team, pos: { ...pos }, takerId } }
  }
  let ruling = kick ? finishKick(s, kick, exit, offence) : offence
  if (!kick && offence && offence === offsideDecision) {
    // Offside involvement can end an earlier advantage before it materialises.
    ruling = recallForOffside(s, offence, ctx) ?? offence
  }
  if (!kick && !offence && exit) {
    // Only the winning crossing can resolve advantage. Its team is the
    // scorer or restart recipient, independent of who touched the ball last.
    const outcome = boundary(s, ctx, exit)
    ruling = recallForBoundary(s, outcome, ctx) ?? outcome
  }
  if (penalty) {
    const continuing = penalty === 'live' ? foulDecision ?? offsideDecision : null
    ruling = finishPeriodPenalty(s, ruling, played, continuing)
  }
  if (!ruling) return kick ? null : foulDecision ?? offsideDecision
  if (ruling !== foulDecision && foulDecision?.cards?.length && (foulDecision.t ?? 0) <= until + timeEpsilon) {
    return { ...ruling, cards: foulDecision.cards }
  }
  return ruling
}
