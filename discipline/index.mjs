import { pitch, restartPosition } from '../pitch/index.mjs'
import { predictFlight } from '../ball/index.mjs'
import { updatePossession } from '../dribble/index.mjs'
import { classify, forcedApproaches } from './offences.mjs'
import { handling, restartDelay } from './handling.mjs'

/**
 * @import {Team, Card, Context, Touch, Decision, State, Restart} from '../contracts/index.mjs'
 * @import {Evidence} from './offences.mjs'
 * @typedef {Decision & {t:number, cards:Card[], offenceReason?:string, offenceTick?:number}} Call
 * @typedef {{decision:Call, delayed?:Card|null, clearChance?:boolean, advantage?:boolean}} Foul
 * @typedef {{team:Team, playerId?:string, tick:number, t:number, decision:Call, delayed:Card|null, shot:boolean}} Pending
 * @typedef {{t:number} & Pick<State['ball'], 'pos'|'vel'|'heldBy'>} BallSample
 * @typedef {Pick<Touch, 'tick'|'t'>} StrikeTime
 * @typedef {Context & {prevPossession?:Team|null, ballSampleAt?:number, ballSample?:BallSample,
 *   advantageAtStart?:{pending:Pending, cards:Card[]}}} FoulContext
 * @typedef {object} Memory
 * @property {{tick:number,ids:string[]}} [shove] Opponents pushed toward the current holder
 * @property {Card[]} cards
 * @property {StrikeTime} [flight] Original strike masked by a deflection or save
 * @property {{t:number,cards:Card[]}} [submitted] Deferred cards carried by a candidate until arbitration
 * @property {{kind:string,team:Team,seconds:number}|null} [countdown]
 * @property {{kind:string,team:Team,start:number,preparedTick:number|null,x:number,z:number}|null} [delay]
 * @property {{id:string,start:number}|null} [control]
 * @property {string|null} [released]
 * @property {Team|null} [throwTeam]
 * @property {{playerId:string, team:Team, throwIn:boolean, targetId:string|null}|null} [delivery]
 * @typedef {State & {discipline?:Memory, advantage:Pending|null,
 *   lastRestart?:(Restart & {tick:number,t:number})|null,
 *   shootout?:{team:Team,takerId:string,attempt:number}|null}} Match
 * @typedef {{type?:string,playerId?:string,t?:number,reason?:string,attempt?:number}} PenaltyReport
 */

const WINDOW_SECONDS = 2
const SHOTS = new Set(['shot', 'placed', 'power', 'chip', 'volley', 'header'])

/** Include cautions awaiting the next stoppage in the second-caution test.
 * @param {Match} s @param {Card[]} cards @returns {Card[]} */
function withDismissals(s, cards) {
  /** @type {Card[]} */
  const result = []
  const cautions = new Set(s.players.filter(p => p.yellow).map(p => p.id))
  for (const card of cards) {
    result.push(card)
    if (card.color !== 'yellow') continue
    if (cautions.has(card.playerId)) {
      result.push({ playerId: card.playerId, color: 'red', reason: 'second caution' })
    }
    cautions.add(card.playerId)
  }
  return result
}

/** @param {Match} s @param {Memory} m @param {Call} decision @param {Card|null} [deferred] */
function stop(s, m, decision, deferred) {
  // If an earlier ruling wins, keep the sanctions already earned before this
  // tick. The recall itself carries its original cards and any new misconduct.
  const earlier = deferred ? [...m.cards, deferred] : m.cards
  if (earlier.length) m.submitted = { t: decision.t, cards: earlier }
  decision.cards = withDismissals(s, [...m.cards, ...decision.cards])
  m.cards = []
  s.advantage = null
  return decision
}

/** @param {Match} s @param {Memory} m @param {Pending} pending */
function played(s, m, pending) {
  const { delayed } = pending
  if (delayed && !(delayed.reason === 'DOGSO' && s.phase === 'goal')) m.cards.push(delayed)
  s.advantage = null
}

/** @param {Match} s @param {Memory} m @param {Pending} pending
 * @param {number} t @param {Card|null} [simultaneous] */
function recall(s, m, pending, t, simultaneous) {
  const original = pending.decision
  const cards = simultaneous && simultaneous.reason !== 'DOGSO'
    ? [...original.cards, simultaneous] : original.cards
  // B12 has already counted the foul only if advantage survived a prior tick.
  const prior = pending.tick < s.tick
  return stop(s, m, { ...original, cards, t, reason: 'advantage recalled',
    offenceReason: original.reason, ...(prior && { offenceTick: pending.tick }) }, prior ? pending.delayed : null)
}

/** @param {Ruling} ruling */
function isBoundary(ruling) {
  if (ruling.type === 'miss' || ruling.shootout) return false
  const kind = ruling.restart?.kind
  return ruling.type === 'goal' ||
    (ruling.type === 'restart' && (kind === 'throw' || kind === 'corner' || kind === 'goalKick'))
}

/**
 * C11 calls only after a boundary wins its timing checks. A shot after the
 * crossing cannot realize advantage, nor can a later foul replace it.
 * @param {State} state @param {Decision} ruling @param {FoulContext} ctx
 * @returns {Decision|null}
 */
export function recallForBoundary(state, ruling, ctx) {
  if (!isBoundary(ruling)) return null
  return recallAtStop(state, ruling, ctx, false)
}

/**
 * C11 has selected offside at involvement. An earlier unfulfilled foul
 * against that attacking team still supplies the restart (Laws 5 and 11).
 * @param {State} state @param {Decision} ruling @param {FoulContext} ctx
 * @returns {Decision|null}
 */
export function recallForOffside(state, ruling, ctx) {
  if (ruling.shootout || ruling.type !== 'restart' || ruling.reason !== 'offside' ||
      ruling.restart?.kind !== 'indirect') return null
  return recallAtStop(state, ruling, ctx, true)
}

/** @param {State} state @param {Decision} ruling @param {FoulContext} ctx @param {boolean} offside */
function recallAtStop(state, ruling, ctx, offside) {
  const s = /** @type {Match} */ (state)
  const m = s.discipline
  if (!m || s.phase !== 'live') return null
  const t = ruling.t ?? 1
  const current = s.advantage
  const prior = ctx.advantageAtStart
  const sameTick = current?.tick === s.tick && current.t <= t + 1e-12
  const pending = sameTick ? current : prior?.pending ?? current
  if (!pending) return null
  const elapsed = s.tick - pending.tick + t - pending.t
  if (elapsed < -1e-12 || elapsed * ctx.dt >= WINDOW_SECONDS) return null
  // Restore sanctions even when the ruling stands. A later foul may already
  // have queued a DOGSO caution that the beneficiary's goal cancels.
  if (!sameTick && prior) {
    s.advantage = pending
    m.cards = prior.cards
    delete m.submitted
  }
  delete ctx.advantageAtStart
  if (offside && pending.team === ruling.team) return null
  if (pending.decision.restart?.kind === 'penalty') {
    return ruling.type === 'goal' && ruling.team === pending.team ? null : recall(s, m, pending, t)
  }
  if (pending.team === ruling.team || (!sameTick && pending.shot)) return null
  // The touch constituting offside cannot itself realise advantage.
  if (ctx.touches.some(hit => hit.team === pending.team && SHOTS.has(hit.kind) &&
      (!sameTick || hit.t >= pending.t) && (offside ? hit.t < t - 1e-12 : hit.t <= t + 1e-12))) return null
  return recall(s, m, pending, t)
}

/** Compatibility for callers that resolve goals only.
 * @param {State} state @param {Decision} goal @param {FoulContext} ctx */
export function recallForGoal(state, goal, ctx) {
  return goal.type === 'goal' ? recallForBoundary(state, goal, ctx) : null
}

/** @param {Match} s @param {Context} ctx @param {Memory} m */
function deadBall(s, ctx, m) {
  delete m.flight
  delete m.shove
  if (s.advantage) played(s, m, s.advantage)
  m.control = m.released = null
  // A throw can spend several ticks in flight before crossing the touchline.
  if (s.restart?.kind !== 'throw' || !('released' in s.restart) || !s.restart.released) m.delivery = null
  const delay = restartDelay(s, ctx, m)
  if (delay) return stop(s, m, delay)
  if (s.restart?.kind === 'penalty' && (s.phase === 'restart' || s.phase === 'shootout')) {
    for (const e of ctx.evidence) {
      const penalty = retake(s, e)
      if (penalty) return stop(s, m, penalty)
    }
  }
  if (!m.cards.length) return null
  const { playerId } = m.cards[0]
  const team = s.players.find(p => p.id === playerId)?.team ?? 0
  return stop(s, m, { type: 'card', team, playerId, reason: 'delayed sanction', t: 0, cards: [] })
}

/**
 * C11 accepts an ordinary penalty restart for a retake. Require a resolved
 * infringement, since encroachment alone does not determine the outcome.
 * @param {Match} s @param {PenaltyReport} e @returns {Call|null}
 */
function retake(s, e) {
  if (e.type !== 'penaltyRetake') return null
  const shootout = s.phase === 'shootout'
  const origin = s.lastRestart
  // A pre-kick infringement belongs to the current award, even when the last
  // completed restart was a penalty at the other end.
  const current = s.restart?.kind === 'penalty' ? s.restart : null
  const previous = origin?.kind === 'penalty' ? origin : null
  const kick = current ?? (shootout ? s.shootout : previous)
  if (!kick || (e.attempt != null && e.attempt !== s.shootout?.attempt)) return null
  const { team } = kick
  const takerId = kick.takerId ?? (shootout ? s.shootout?.takerId : undefined)
  const t = e.t ?? (!current && origin?.tick === s.tick ? origin.t : 0)
  if (!Number.isFinite(t) || t < 0 || t > 1) return null
  const pos = restartPosition('penalty', { x: shootout ? 1 : s.attack[team], z: 0 })
  return { type: 'restart', team, reason: e.reason ?? 'encroachment', t, cards: [],
    ...(e.playerId && { playerId: e.playerId }),
    restart: { kind: 'penalty', team, pos, ...(takerId && { takerId }) } }
}

/** @param {Match} s @param {Context} ctx @param {Memory} m @param {Touch[]} touches */
function firstOffence(s, ctx, m, touches) {
  const shootout = s.phase === 'shootout'
  const blocked = forcedApproaches(s, ctx, m)
  const keeper = shootout ? null : handling(s, ctx, m, touches)
  /** @type {Foul|null} */
  let first = keeper ? { decision: keeper, advantage: false } : null
  /** @type {Evidence[]} */
  const reports = ctx.evidence
  for (const e of reports) {
    if (e.type === 'keeperApproach' ||
        (e.type === 'keeperContact' && e.playerId && blocked?.has(e.playerId))) continue
    const penalty = retake(s, e)
    const foul = penalty ? { decision: penalty, advantage: false } : shootout ? null : classify(s, ctx, e)
    if (!foul) continue
    const a = foul.decision
    const b = first?.decision
    if (!b || a.t < b.t || (a.t === b.t && priority(a) > priority(b))) first = foul
  }
  return first
}

/** @param {Call} d */
function priority(d) {
  return (d.cards[0]?.color === 'red' ? 4 : d.cards.length * 2) +
    (d.restart?.kind === 'penalty' ? 1 : d.restart?.kind === 'direct' ? 0.5 : 0)
}

/** A parry or passive block can leave the original shot heading in.
 * @param {Touch} hit */
function endsFlight(hit) {
  return hit.kind === 'catch' || (hit.deliberate && !hit.save)
}

/**
 * Keep the original clock only while passive touches hide the strike from
 * lastTouch. A later play can end the flight without preceding this foul.
 * @param {State} s @param {Context} ctx @param {Memory} m
 * @param {Touch[]} touches @param {number} cutoff
 */
function trackFlight(s, ctx, m, touches, cutoff) {
  const prev = ctx.prevLastTouch === undefined ? s.lastTouch : ctx.prevLastTouch
  let strike = prev && prev.tick < s.tick && ctx.prevPossession == null
    ? endsFlight(prev) ? shotTime(prev) : m.flight
    : undefined
  let before = strike
  for (const hit of touches) {
    if (!endsFlight(hit)) continue
    strike = shotTime(hit)
    if (hit.t < cutoff) before = strike
  }
  const last = touches.at(-1) ?? prev
  if (strike && last && !endsFlight(last) && s.phase === 'live' && !s.ball.heldBy &&
      s.possession === null && (s.tick - strike.tick + 1 - strike.t) * ctx.dt < WINDOW_SECONDS) {
    m.flight = strike
  } else delete m.flight
  return before
}

/** @param {Touch} hit @returns {StrikeTime|undefined} */
function shotTime(hit) {
  if (hit.deliberate && !hit.save && SHOTS.has(hit.kind)) return { tick: hit.tick, t: hit.t }
}

/** @param {State} s @param {Context} ctx @param {Call} decision @param {Touch[]} touches
 * @param {StrikeTime|undefined} strike */
function shotInFlight(s, ctx, decision, touches, strike) {
  if (!strike) return false
  const { team, t } = decision
  const age = (s.tick - strike.tick + t - strike.t) * ctx.dt
  if (!(age > 0 && age < WINDOW_SECONDS)) return false
  const interrupted = decision.restart?.kind === 'penalty'
    ? touches.find(hit => hit.t >= t && endsFlight(hit)) : undefined
  return threatensGoal(s, ctx, team, interrupted?.t)
}

/**
 * Estimate an immediate chance, never a goal ruling. Use the actual swept
 * path first, since the ball can already be in the net or bouncing back.
 * @param {State} s @param {Context} ctx @param {Team} team @param {number} [until]
 */
function threatensGoal(s, ctx, team, until = Infinity) {
  // Direction determines who benefits, including a strike towards one's own goal.
  const sign = s.attack[team]
  const target = pitch.halfLength + pitch.ballRadius
  /** @param {Touch['pos']} a @param {Touch['pos']} b */
  function onTarget(a, b) {
    const u = (sign * target - a.x) / (b.x - a.x)
    return Math.abs(a.z + u * (b.z - a.z)) < pitch.goalWidth / 2 &&
      a.y + u * (b.y - a.y) < pitch.goalHeight
  }
  const path = ctx.path ?? []
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1].pos, b = path[i].pos
    if (sign * a.x <= target && sign * b.x > target) {
      const u = (sign * target - a.x) / (b.x - a.x)
      const t = path[i - 1].t + u * (path[i].t - path[i - 1].t)
      return t < until - 1e-12 && onTarget(a, b)
    }
  }

  // Only free flight can extend the opportunity into another tick. A prior
  // strike starts pending advantage but cannot itself realize it.
  let ball = s.ball
  if (until <= 1 || s.possession !== null || ball.heldBy || sign * ball.pos.x > target) return false
  for (let i = 0; i * ctx.dt < WINDOW_SECONDS && sign * ball.vel.x > 0; i++) {
    const next = predictFlight(ball, ctx.dt, s.settings.weather)
    if (sign * next.pos.x >= target) return onTarget(ball.pos, next.pos)
    ball = next
  }
  return false
}

/** @param {Match} s @param {Memory} m @param {Foul} foul @param {boolean} shot
 * @param {Context} ctx @param {Touch[]} touches @param {StrikeTime|undefined} strike */
function canContinue(s, m, foul, shot, ctx, touches, strike) {
  const { decision, advantage, clearChance } = foul
  if (advantage === false) return false
  // Only let a penalty wait for a shot already on its way. Possession, a
  // promising attack or a new strike after the foul cannot replace it.
  const penalty = decision.restart?.kind === 'penalty'
  if ((penalty || (s.possession !== decision.team && !clearChance && !shot)) &&
      !shotInFlight(s, ctx, decision, touches, strike)) return false
  if (!decision.cards.length) return true
  const cards = withDismissals(s, [...m.cards, ...decision.cards])
  if (cards.some(c => c.color === 'red')) {
    return (clearChance || shot) && decision.cards[0]?.reason === 'DOGSO' && foul.delayed &&
      !withDismissals(s, [...m.cards, foul.delayed]).some(c => c.color === 'red')
  }
  return true
}

/** @param {Pending} pending @param {number} tick @param {number} dt */
function deadline(pending, tick, dt) {
  return WINDOW_SECONDS / dt - (tick - pending.tick) + pending.t
}

/**
 * Before physics, request a ball sample only on the live expiry tick.
 * @param {State} state @param {Context} ctx @returns {number|undefined}
 */
export function advantageExpiry(state, ctx) {
  const s = /** @type {Match} */ (state)
  if (!s.advantage || s.phase !== 'live' || s.restart) return
  const t = deadline(s.advantage, s.tick, ctx.dt)
  if (t >= 0 && t <= 1) return t
}

/**
 * Reuse C03's control test at the sampled instant. Expose only the holder or
 * last player to touch the ball, rewound like C05, with no timer updates.
 * @param {State} s @param {Context} ctx @param {Touch|null} hit @param {BallSample} sample
 */
function sampledPossession(s, ctx, hit, sample) {
  const id = sample.heldBy ?? hit?.playerId
  const p = s.players.find(player => player.id === id)
  if (!p) return null
  const dt = (sample.t - 1) * ctx.dt
  const player = { ...p, pos: { x: p.pos.x + p.vel.x * dt, z: p.pos.z + p.vel.z * dt } }
  const ball = { pos: sample.pos, vel: sample.vel, heldBy: sample.heldBy ?? null, spin: s.ball.spin }
  const view = { ...s, players: [player], lastTouch: hit, ball }
  updatePossession(view, { ...ctx, touches: [] })
  return view.possession
}

/**
 * Legacy contexts without an entering possession use the final result, as
 * does an expiry at the very end of a tick. For fractional expiry a stale
 * or missing requested sample cannot establish a change of possession.
 * @param {State} s @param {FoulContext} ctx @param {Touch[]} touches @param {number} expiry
 */
function controlAtExpiry(s, ctx, touches, expiry) {
  const { prevPossession, ballSample: sample } = ctx
  const final = touches.at(-1)
  if (expiry >= 1 || prevPossession === undefined) return { possession: s.possession, last: final }
  let count = touches.length
  while (count && touches[count - 1].t > expiry + 1e-12) count--
  const last = touches[count - 1]
  if (sample && Math.abs(sample.t - expiry) <= 1e-12) {
    // Only the touching player's identity and eligibility carry over. The
    // prior fraction belongs to a different tick and cannot time a takeover.
    const hit = last ?? ctx.prevLastTouch
    if (hit !== undefined || sample.heldBy != null) {
      return { possession: sampledPossession(s, ctx, hit ?? null, sample), last }
    }
  }
  // Direct probes predating sampling may only use a timely final contact.
  if (last && last === final && !sample && ctx.ballSampleAt === undefined) {
    return { possession: s.possession, last }
  }
  return { possession: prevPossession, last: undefined }
}

/**
 * Evaluate once per tick after ball physics, including during stoppages.
 * C11 arbitrates the returned fraction against lines and offside.
 * Lifecycle applies the winning cards and emits the official events.
 * @param {State} state
 * @param {FoulContext} ctx
 * @returns {Decision|null}
 */
export function evaluateFouls(state, ctx) {
  const s = /** @type {Match} */ (state)
  delete ctx.advantageFoulTeam
  /** @type {Memory} */
  const m = s.discipline ??= { cards: [] }
  m.countdown = null
  delete m.submitted
  if (s.restart || (s.phase !== 'live' && s.phase !== 'shootout')) return deadBall(s, ctx, m)
  m.delay = null
  const touches = ctx.touches.length > 1 ? [...ctx.touches].sort((a, b) => a.t - b.t) : ctx.touches
  const foul = firstOffence(s, ctx, m, touches)
  const strike = trackFlight(s, ctx, m, touches, foul?.decision.t ?? 0)
  const pending = s.advantage
  delete ctx.advantageAtStart
  if (pending) {
    const expiresAt = deadline(pending, s.tick, ctx.dt)
    if (pending.decision.restart?.kind === 'penalty') {
      // Only a legal goal from this flight can improve on the spot kick.
      // C11 can still select an earlier crossing or a preceding interruption.
      const playedAt = touches.find(endsFlight)?.t ?? Infinity
      const stopAt = Math.min(expiresAt, playedAt, foul?.decision.t ?? Infinity)
      if (stopAt > 1 && threatensGoal(s, ctx, pending.team)) return null
      ctx.advantageAtStart = { pending, cards: m.cards.slice() }
      const t = Math.max(0, Math.min(1, stopAt))
      return recall(s, m, pending, t, foul?.decision.t === t ? foul.delayed : null)
    }
    const cutoff = expiresAt + 1e-12
    const shot = touches.some(t => t.team === pending.team && SHOTS.has(t.kind) &&
      t.t <= cutoff && (!foul || t.t < foul.decision.t))
    const expired = expiresAt <= 1
    const { possession, last } = controlAtExpiry(s, ctx, touches, expiresAt)
    // Without a new touch, control gained from a loose ball is first
    // observable at the deadline. Existing opposition control starts at zero.
    const gained = expired && ctx.prevPossession === null && possession !== null
    const takeover = last?.team === possession ? last.t : gained ? expiresAt : 0
    const lost = possession === null ? expired
      : possession !== pending.team && takeover <= cutoff
    // A crossing can precede this tick's shot, foul or expiry. Keep the prior
    // call and queued sanctions only while C11 orders those events.
    if (foul || expired || (!pending.shot && (shot || lost))) {
      ctx.advantageAtStart = { pending: { ...pending }, cards: m.cards.slice() }
    }
    pending.shot ||= shot
    const lossT = Math.max(0, possession === null ? expiresAt : Math.min(takeover, expiresAt))
    // A second foul against the beneficiary takes priority at or before the loss.
    const fouledAgain = foul?.decision.team === pending.team && foul.decision.t <= lossT
    if (!pending.shot && lost && !fouledAgain) {
      const t = Math.min(lossT, foul?.decision.t ?? 1)
      // The original restart stands. At the whistle only independent misconduct
      // survives, since the new challenge cannot deny an attack already stopped.
      const simultaneous = foul?.decision.t === t ? foul.delayed : null
      return recall(s, m, pending, t, simultaneous)
    }
    if (expired || foul) played(s, m, pending)
    else return null
  }
  if (!foul) return null
  const { decision, delayed } = foul
  const { team, playerId, reason, t } = decision
  const shot = decision.restart?.kind !== 'penalty' &&
    touches.some(touch => touch.team === team && touch.t >= t && SHOTS.has(touch.kind))
  if (!canContinue(s, m, foul, shot, ctx, touches, strike)) return stop(s, m, decision)
  s.advantage = { team, playerId, tick: s.tick, t, decision, delayed: delayed ?? null, shot }
  return { type: 'advantage', team, playerId, reason, t, cards: [] }
}

/** @typedef {(Decision & {penaltyComplete?:boolean}) | {type:'miss',team:Team,t?:number,cards?:Card[]}} Ruling */

/** @param {Ruling} ruling @param {boolean} [atBoundary] */
function resolvesPlay(ruling, atBoundary) {
  return ruling.type === 'goal' || ruling.type === 'restart' || ruling.type === 'miss' ||
    (ruling.type === 'card' && ruling.restart) || (atBoundary && ruling.penaltyComplete)
}

/**
 * Attach sanctions only to a stoppage adjudicated by C11. An outstanding
 * advantage still has time to develop until B12 actually ends the period.
 * @template {Ruling|null} D
 * @param {State} state @param {D} ruling @param {Context} ctx @returns {D}
 */
export function finalizeSanctions(state, ruling, ctx) {
  // A penalty can finish in live play. B12 settles a newly reached boundary
  // itself, even when the extension has only been projected for this tick.
  if (!ruling || !resolvesPlay(ruling, state.penaltyExtended)) return ruling
  return /** @type {D} */ (settlePeriodSanctions(state, ruling, ctx))
}

/**
 * B12 calls at actual expiry before personnel and stats. Keep the referee's
 * ruling and its cutoff. Without a prior stoppage, settle through tick end.
 * @param {State} state @param {Ruling|null} ruling @param {Context} ctx
 * @returns {Ruling|null}
 */
export function settlePeriodSanctions(state, ruling, ctx) {
  const s = /** @type {Match} */ (state)
  const m = s.discipline
  if (!m) return ruling
  delete m.flight
  delete m.shove
  // Retire the hold on the whistle tick, after referee arbitration. Restart
  // delays share the countdown field and have their own clock.
  if (m.control) m.control = null
  if (m.countdown?.kind === 'keeper') m.countdown = null
  const until = ruling && resolvesPlay(ruling, true) ? ruling.t ?? 1 : 1
  if (m.submitted && until < m.submitted.t - 1e-12) m.cards.push(...m.submitted.cards)
  delete m.submitted
  const pending = s.advantage
  if (pending) {
    const inPlay = pending.tick < s.tick || pending.t <= until + 1e-12
    const scored = ruling?.type === 'goal' && ruling.team === pending.team
    // B12 calls here before a period would end. Keep the original penalty
    // alive if the flight is unresolved and C11 has not stopped play.
    if (inPlay && pending.decision.restart?.kind === 'penalty' &&
        (!ruling || ruling.type === 'play' || ruling.type === 'advantage')) {
      return recall(s, m, pending, until)
    }
    // A standing boundary ruling replaces this tick's advantage before B12
    // counts fouls. A second settlement at period end must retain the team.
    if (inPlay && pending.tick === s.tick && s.phase === 'live' && ruling && isBoundary(ruling)) {
      ctx.advantageFoulTeam = pending.team === 0 ? 1 : 0
    }
    if (inPlay && pending.delayed && !(scored && pending.delayed.reason === 'DOGSO')) {
      m.cards.push(pending.delayed)
    }
    s.advantage = null
  }
  if (!m.cards.length) return ruling
  const cards = withDismissals(s, m.cards)
  m.cards = []
  if (!ruling) {
    const { playerId } = cards[0]
    const team = s.players.find(p => p.id === playerId)?.team ?? 0
    return { type: 'card', team, playerId, reason: 'delayed sanction', t: 1, cards }
  }
  // C11 may have carried a sanction into its ruling. Consume one match at a
  // time so two distinct cautions for the same player remain two cautions.
  const existing = [...(ruling.cards ?? [])]
  for (const card of cards) {
    const index = existing.findIndex(c => c.playerId === card.playerId &&
      c.color === card.color && c.reason === card.reason)
    if (index >= 0) existing.splice(index, 1)
  }
  return { ...ruling, cards: [...cards, ...existing] }
}
