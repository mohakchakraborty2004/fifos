import { classify } from './offences.mjs'
import { handling, restartDelay } from './handling.mjs'

/**
 * @import {Team, Card, Context, Touch, Decision, State} from '../contracts/index.mjs'
 * @typedef {Decision & {t:number, cards:Card[], offenceReason?:string, offenceTick?:number}} Call
 * @typedef {{decision:Call, delayed?:Card|null, clearChance?:boolean, advantage?:boolean}} Foul
 * @typedef {{team:Team, playerId?:string, tick:number, t:number, decision:Call, delayed:Card|null, shot:boolean}} Pending
 * @typedef {object} Memory
 * @property {Card[]} cards
 * @property {{kind:string,team:Team,seconds:number}|null} [countdown]
 * @property {{kind:string,team:Team,start:number}|null} [delay]
 * @property {{id:string,start:number}|null} [control]
 * @property {string|null} [released]
 * @property {Team|null} [throwTeam]
 * @property {{playerId:string, team:Team, throwIn:boolean, targetId:string|null}|null} [delivery]
 * @typedef {State & {discipline?:Memory, advantage:Pending|null}} Match
 */

const WINDOW_SECONDS = 2
const SHOTS = new Set(['shot', 'placed', 'power', 'chip', 'volley'])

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

/** @param {Match} s @param {Memory} m @param {Call} decision */
function stop(s, m, decision) {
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

/** @param {Match} s @param {Context} ctx @param {Memory} m */
function deadBall(s, ctx, m) {
  if (s.advantage) played(s, m, s.advantage)
  m.control = m.released = null
  m.delivery = null
  const delay = restartDelay(s, ctx, m)
  if (delay) return stop(s, m, delay)
  if (!m.cards.length) return null
  const { playerId } = m.cards[0]
  const team = s.players.find(p => p.id === playerId)?.team ?? 0
  return stop(s, m, { type: 'card', team, playerId, reason: 'delayed sanction', t: 0, cards: [] })
}

/** @param {Match} s @param {Context} ctx @param {Memory} m @param {Touch[]} touches */
function firstOffence(s, ctx, m, touches) {
  const keeper = handling(s, ctx, m, touches)
  /** @type {Foul|null} */
  let first = keeper ? { decision: keeper, advantage: false } : null
  for (const e of ctx.evidence) {
    const foul = classify(s, ctx, e)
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

/** @param {Match} s @param {Memory} m @param {Foul} foul @param {boolean} shot */
function canContinue(s, m, foul, shot) {
  const { decision, advantage, clearChance } = foul
  if (advantage === false || decision.restart?.kind === 'penalty') return false
  if (s.possession !== decision.team && !clearChance && !shot) return false
  if (!decision.cards.length) return true
  const cards = withDismissals(s, [...m.cards, ...decision.cards])
  if (cards.some(c => c.color === 'red')) {
    return (clearChance || shot) && decision.cards[0]?.reason === 'DOGSO' && foul.delayed &&
      !withDismissals(s, [...m.cards, foul.delayed]).some(c => c.color === 'red')
  }
  return true
}

/**
 * Evaluate once per tick after ball physics, including during stoppages.
 * The referee arbitrates the returned fraction against lines and offside,
 * applies the returned cards once and owns all event emission.
 * @param {State} state
 * @param {Context} ctx
 * @returns {Decision|null}
 */
export function evaluateFouls(state, ctx) {
  const s = /** @type {Match} */ (state)
  /** @type {Memory} */
  const m = s.discipline ??= { cards: [] }
  m.countdown = null
  if (s.phase !== 'live') return deadBall(s, ctx, m)
  m.delay = null
  const touches = ctx.touches.length > 1 ? [...ctx.touches].sort((a, b) => a.t - b.t) : ctx.touches
  const foul = firstOffence(s, ctx, m, touches)
  const pending = s.advantage
  if (pending) {
    pending.shot ||= touches.some(t => t.team === pending.team && SHOTS.has(t.kind) &&
      (!foul || t.t < foul.decision.t))
    const expired = (s.tick - pending.tick - pending.t + 1) * ctx.dt >= WINDOW_SECONDS
    const lost = s.possession === 1 - pending.team || (expired && s.possession === null)
    if (!pending.shot && lost && (!foul || foul.decision.team !== pending.team)) {
      // The recall is now, not at the fractional time of the original contact.
      const original = pending.decision
      return stop(s, m, { ...original, t: 0, reason: 'advantage recalled',
        offenceReason: original.reason, offenceTick: pending.tick })
    }
    if (expired || foul) played(s, m, pending)
    else return null
  }
  if (!foul) return null
  const { decision, delayed } = foul
  const { team, playerId, reason, t } = decision
  const shot = touches.some(touch => touch.team === team && touch.t >= t && SHOTS.has(touch.kind))
  if (!canContinue(s, m, foul, shot)) return stop(s, m, decision)
  s.advantage = { team, playerId, tick: s.tick, t, decision, delayed: delayed ?? null, shot }
  return { type: 'advantage', team, playerId, reason, t, cards: [] }
}
