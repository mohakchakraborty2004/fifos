import { effectiveKeeper } from '../contracts/keeper.mjs'
import { pitch, restartPosition } from '../pitch/index.mjs'

/**
 * @import {V2, Team, State, Context, Player, Restart, Card} from '../contracts/index.mjs'
 * @import {Call, Foul, Memory} from './index.mjs'
 * @typedef {object} Report
 * @property {string} [type]
 * @property {string} [kind]
 * @property {string} [playerId]
 * @property {Team} [team]
 * @property {string|null} [victimId]
 * @property {number|null} [ballT]
 * @property {number|null} [playerT]
 * @property {V2} [pos]
 * @property {V2} [endPos]
 * @property {number} [t]
 * @property {number} [speed]
 * @property {number} [force]
 * @property {number} [depth]
 * @property {number} [drive]
 * @property {number} [moveStrength]
 * @property {number} [preIn]
 * @property {number} [targetIn]
 * @property {number} [deltaIn]
 * @property {number} [playerIn]
 * @property {number} [keeperIn]
 * @typedef {Report & Partial<Record<
 *   'ballFirst'|'reckless'|'dangerous'|'dangerousFollowThrough'|'excessive'|'careless'|
 *   'behind'|'fromBehind'|'late'|'highContact'|'canPlayBall'|'opportunityToPlay'|'attemptToPlay'|
 *   'handball'|'deliberate'|'unnatural'|'immediateGoal'|'attemptToScore'|'holding'|'pushing'|
 *   'obstruction'|'withinPlayingDistance'|'contact'|'control'|'towardsGoal'|'dogso'|'deniedGoal'|
 *   'promisingAttack'|'spa'|'clearChance'|'advantage',boolean>>} Evidence
 */

const { halfLength: GOAL, halfWidth: WIDTH, penaltyArea, goalArea } = pitch
/** @param {number} n @param {number} limit */
const clamp = (n, limit) => Math.min(limit, Math.max(-limit, n))

/** Lines belong to the area. Test the offence location, not the player's feet.
 * @param {State} s @param {Team} team @param {V2} pos */
export function inArea(s, team, pos) {
  const depth = -s.attack[team] * pos.x
  return depth >= penaltyArea.frontX && depth <= GOAL && Math.abs(pos.z) <= penaltyArea.halfWidth
}

/** @param {State} s @param {Team} team @param {number} z @returns {Restart} */
export function corner(s, team, z) {
  return { kind: 'corner', team, pos: restartPosition('corner', { x: s.attack[team], z }) }
}

/** Law 13 placement, including the attacking indirect kick goal-area exception.
 * @param {State} s @param {Player} player @param {V2} spot @param {number} t @param {string} reason
 * @param {boolean} [indirect] @returns {Call & {restart:Restart, pos:V2}} */
export function freeKick(s, player, spot, t, reason, indirect = false) {
  const team = player.team === 0 ? 1 : 0
  const side = s.attack[team]
  const pos = { x: clamp(spot.x, GOAL), z: clamp(spot.z, WIDTH) }
  /** @type {Restart} */
  const restart = { kind: indirect ? 'indirect' : 'direct', team, pos: { ...pos } }
  if (!indirect && inArea(s, player.team, pos)) {
    restart.kind = 'penalty'
    restart.pos = restartPosition('penalty', { x: side, z: 0 })
  } else if (indirect && pos.x * side > goalArea.frontX && Math.abs(pos.z) <= goalArea.halfWidth) {
    restart.pos.x = side * goalArea.frontX
  }
  return { type: 'restart', team, reason, playerId: player.id, pos, t, restart, cards: [] }
}

/** Geometry is a fallback when a planner has not supplied a tactical assessment.
 * @param {State} s @param {Context} ctx @param {Evidence} e @param {Player|undefined} victim
 * @param {Call & {pos:V2}} decision */
function opportunity(s, ctx, e, victim, decision) {
  const { team, pos, playerId } = decision
  const sign = s.attack[team]
  const ball = ctx.prevBall ?? s.ball.pos
  const gap = Math.hypot(ball.x - pos.x, ball.z - pos.z)
  const controls = e.control ?? (gap <= 2 && ball.y <= 2 &&
    (s.possession === team || s.lastTouch?.team === team || gap <= 1))
  const forward = e.towardsGoal ?? (victim && victim.vel.x * sign > 0.5)
  const distance = Math.hypot(GOAL - pos.x * sign, pos.z)
  let dogso = e.dogso ?? e.deniedGoal
  if (dogso == null && controls && forward && distance < 35 && Math.abs(pos.z) < 18) {
    // Count cover between the attacker and goal in a corridor around the shooting line.
    const ahead = s.players.filter(p => {
      if (p.team === team || p.red || p.id === playerId || (p.pos.x - pos.x) * sign <= 0) return false
      const lineZ = pos.z * (GOAL - sign * p.pos.x) / (GOAL - sign * pos.x)
      return Math.abs(p.pos.z - lineZ) <= 7
    })
    dogso = ahead.length <= 1
  }
  const promising = e.promisingAttack ?? e.spa ?? (controls && forward && distance <= 52)
  return { dogso, promising }
}

/** @param {Evidence} e @param {Player} offender @param {Player|undefined} victim @param {boolean} canPlay */
function severity(e, offender, victim, canPlay) {
  const { force = 0, speed = 0 } = e
  if (e.dangerous || e.excessive || e.dangerousFollowThrough || force >= 0.9) {
    return 'serious foul play'
  }
  const behind = e.behind ?? e.fromBehind ?? (victim &&
    (offender.pos.x - victim.pos.x) * victim.facing.x +
    (offender.pos.z - victim.pos.z) * victim.facing.z < -0.3)
  const risky = behind || e.late || e.highContact || !canPlay
  if (e.reckless || force >= 0.7 || (risky && force >= 0.5 && speed >= 5)) {
    return 'reckless challenge'
  }
  // A fair shoulder charge need not touch the ball at all.
  const fairCharge = e.kind === 'shoulder' && !risky && force < 0.5
  if (e.careless || e.late || (!fairCharge && e.ballFirst === false && force >= 0.12) ||
      (risky && force >= 0.42)) return 'careless challenge'
  return null
}

const PRESSURE = 0.5 // C05 pressure threshold in m/s
const EPS = 1e-12

/**
 * A third-party impulse can put a slow opponent over the charge threshold.
 * C05 measured this tick's keeper contact before those impulses. Only a
 * prior shove can excuse it, and only while speed exceeds commanded pace.
 * Check the previous holder before handling() can replace control.
 * @param {State} s @param {Context} ctx @param {Memory} m
 */
export function forcedApproaches(s, ctx, m) {
  const prior = m.shove
  delete m.shove
  const holder = s.ball.heldBy
  if (!holder || m.control?.id !== holder || ctx.touches.length || s.phase !== 'live') return
  const keeper = s.players.find(p => p.id === holder)
  if (!keeper || effectiveKeeper(s, keeper.team)?.id !== holder) return
  const previous = prior?.tick === s.tick - 1 && Array.isArray(prior.ids) &&
    prior.ids.every(id => typeof id === 'string') ? prior.ids : []
  /** @type {Set<string>} */
  const blocked = new Set()
  const ids = []
  /** @type {Evidence[]} */
  const reports = ctx.evidence
  for (const e of reports) {
    if (e.type !== 'keeperApproach' || e.victimId !== holder || e.team === keeper.team) continue
    const { playerId, preIn, targetIn, deltaIn } = e
    if (!playerId || preIn == null || targetIn == null || deltaIn == null ||
        !Number.isFinite(preIn) || !Number.isFinite(targetIn) || !Number.isFinite(deltaIn)) continue
    const closing = preIn + EPS >= PRESSURE
    const excess = closing && previous.includes(playerId) && preIn > targetIn + EPS
    const pushed = !closing && preIn + deltaIn + EPS >= PRESSURE
    if (!excess && !pushed) continue
    const p = s.players.find(p => p.id === playerId && p.team === e.team && !p.red)
    if (!p) continue
    if (excess) blocked.add(playerId)

    // Keeper collisions also affect the outgoing velocity. Never carry the
    // exemption past a break in inward motion, even on a crowded tick.
    if (preIn + deltaIn + EPS < PRESSURE) continue
    const x = keeper.pos.x - p.pos.x, z = keeper.pos.z - p.pos.z
    const gap = Math.hypot(x, z)
    if (gap && (p.vel.x * x + p.vel.z * z) / gap + EPS >= PRESSURE) ids.push(playerId)
  }
  if (ids.length) m.shove = { tick: s.tick, ids }
  return blocked
}

/**
 * C05 measures the pair before impulses and separation. Drive already
 * accounts for recovery at movement entry. A new stumble can start here.
 * Require both intent and travel within 45 degrees of the inward normal,
 * with the opponent contributing at least C05's pressure margin (m/s).
 * @param {Report} e
 */
function activeCharge(e) {
  const { t, pos, depth, drive, moveStrength, playerIn, keeperIn, speed } = e
  if (t == null || !pos || depth == null || drive == null || moveStrength == null ||
      playerIn == null || keeperIn == null || speed == null) return false
  return t >= 0 && t <= 1 && Number.isFinite(pos.x) && Number.isFinite(pos.z) &&
    depth > 0 && Number.isFinite(moveStrength) && moveStrength <= 1 && drive <= moveStrength + EPS &&
    // Even at maximum sprint pace, less inward input cannot sustain 0.5 m/s.
    drive * 9.5 + EPS >= PRESSURE && drive + EPS >= moveStrength * Math.SQRT1_2 &&
    speed > 0 && playerIn + EPS >= speed * Math.SQRT1_2 &&
    playerIn + EPS >= Math.abs(keeperIn) + PRESSURE
}

/**
 * Classify one C05 report. Return a restart and the independent misconduct
 * that survives successful advantage. No player or event mutations here.
 * @param {State} s @param {Context} ctx @param {Evidence} e @returns {Foul|null}
 */
export function classify(s, ctx, e) {
  if (e.type === 'challenge' && e.victimId === null) return null
  const player = s.players.find(p => p.id === e.playerId)
  if (!player || player.red) return null
  const victim = s.players.find(p => p.id === e.victimId)
  if (victim?.team === player.team) return null
  const keeperCharge = e.type === 'keeperContact'
  if (keeperCharge) {
    if (!victim || victim.red || player.team !== e.team || s.ball.heldBy !== victim.id ||
        effectiveKeeper(s, victim.team)?.id !== victim.id || ctx.touches.length || !activeCharge(e)) return null
    // Continuing to hold the ball supplies no new benefit by itself.
    e = { ...e, type: 'challenge', careless: true, canPlayBall: false,
      advantage: e.advantage ?? (e.clearChance === true) }
  }
  const kind = e.type === 'challenge' ? e.kind : e.type
  const hand = kind === 'handball' || e.handball
  const hold = kind === 'hold' || kind === 'holding' || e.holding
  const push = kind === 'push' || kind === 'pushing' || e.pushing
  const impedes = kind === 'obstruction' || e.obstruction
  if (e.type !== 'challenge' && !hand && !hold && !push && !impedes) return null

  // C05 sweeps are predictions. A different contact can divert the ball first.
  const t = e.playerT ?? e.t ?? 0
  if (e.ballT != null && e.ballFirst) {
    const confirmed = ctx.touches.some(hit => hit.playerId === e.playerId &&
      hit.kind === e.kind && hit.t <= t)
    if (!confirmed) e = { ...e, ballFirst: false }
  }
  let pos = e.pos ?? player.pos
  if (hold && e.endPos && inArea(s, player.team, e.endPos)) pos = e.endPos
  // A missed challenge well beyond playing distance cannot earn penalty mitigation.
  const ball = ctx.prevBall ?? s.ball.pos
  const canPlay = e.canPlayBall ?? e.opportunityToPlay ??
    (e.ballFirst || Math.hypot(pos.x - ball.x, pos.z - ball.z) <= 2.5)
  const level = severity(e, player, victim, canPlay)
  // A body or block report alone does not establish an active challenge.
  if ((kind === 'body' || kind === 'block') && !hold && !push && !hand && !impedes &&
      !e.careless && !e.late && level === 'careless challenge') return null
  let reason = keeperCharge && level === 'careless challenge' ? 'charging the goalkeeper' : level
  let indirect = false
  if (hand) {
    if (effectiveKeeper(s, player.team)?.id === player.id && inArea(s, player.team, pos)) return null
    if (!e.deliberate && !e.unnatural && !e.immediateGoal) return null
    reason = 'handball'
  } else if (hold) reason = 'holding'
  else if (push) reason = 'pushing'
  else if (impedes) {
    if (e.withinPlayingDistance) return null
    indirect = e.contact === false
    reason = 'obstruction'
  } else if (e.contact === false) {
    if (!e.dangerous) return null
    reason = 'dangerous play'
    indirect = true
  }
  if (!reason) return null

  const decision = freeKick(s, player, pos, t, reason, indirect)
  const { dogso, promising } = opportunity(s, ctx, e, victim, decision)
  const mitigated = decision.restart.kind === 'penalty' &&
    (hand ? !e.deliberate : !hold && !push && !impedes && canPlay && e.attemptToPlay !== false)

  /** @param {Card['color']} color @param {string} why @returns {Card} */
  const card = (color, why) => ({ playerId: player.id, color, reason: why })
  let misconduct = null
  if (!hand && !indirect && level === 'serious foul play') misconduct = card('red', level)
  else if (!hand && !indirect && level === 'reckless challenge') misconduct = card('yellow', level)
  else if (hand && e.deliberate && e.attemptToScore) misconduct = card('yellow', 'attempt to score by hand')
  let sanction = misconduct
  if (dogso && misconduct?.color !== 'red' && (!mitigated || !misconduct)) {
    sanction = card(mitigated ? 'yellow' : 'red', 'DOGSO')
  } else if (promising && !mitigated && !sanction) {
    sanction = card('yellow', 'stopping a promising attack')
  }
  if (sanction) decision.cards.push(sanction)
  // A DOGSO caution after advantage is conditional on no resulting goal (2026/27).
  const delayed = misconduct ?? (dogso ? card('yellow', 'DOGSO') : null)
  return { decision, delayed, clearChance: e.clearChance === true, advantage: e.advantage }
}
