import { effectiveKeeper } from '../contracts/keeper.mjs'
import { pitch } from '../pitch/index.mjs'
import { corner, freeKick } from './offences.mjs'

/**
 * @import {Team, Touch, V2, Player, State, Context, Restart} from '../contracts/index.mjs'
 * @import {Call, Match, Memory} from './index.mjs'
 * @typedef {Touch & {targetId?:string, attemptedClearance?:boolean}} KeeperTouch
 */

const HANDS = new Set(['catch', 'parry', 'tip', 'punch'])
const PASSES = new Set(['pass', 'driven', 'through', 'loft', 'cross', 'cutback', 'oneTwo', 'kick'])
const EPS = 1e-8

/** Track the incoming delivery even after physics replaces lastTouch with the save.
 * @param {KeeperTouch} touch @param {Team|null|undefined} throwTeam */
function delivery(touch, throwTeam) {
  const { playerId, team, kind, deliberate, targetId } = touch
  const throwIn = kind === 'throwIn' || (kind === 'throw' && team === throwTeam)
  if (throwIn || (deliberate && PASSES.has(kind))) {
    return { playerId, team, throwIn, targetId: targetId ?? null }
  }
  return null
}

/**
 * B02 tests the ball against the closest point of the penalty area, including
 * at corners. C11 owns whole-ball exits. Player foul locations stay points.
 * @param {State} s @param {Team} team @param {V2} pos
 */
function handLocation(s, team, pos) {
  const { halfLength, halfWidth, penaltyArea, ballRadius } = pitch
  if (Math.abs(pos.x) > halfLength + ballRadius || Math.abs(pos.z) > halfWidth + ballRadius) {
    return 'out'
  }
  const x = -s.attack[team] * pos.x
  const dx = Math.max(0, penaltyArea.frontX - x, x - halfLength)
  const dz = Math.max(0, Math.abs(pos.z) - penaltyArea.halfWidth)
  return dx * dx + dz * dz <= ballRadius * ballRadius ? 'area' : 'field'
}

/** @param {State} s @param {Memory} m @param {Player} player @param {V2} pos @param {number} t */
function illegalHandling(s, m, player, pos, t) {
  const location = handLocation(s, player.team, pos)
  if (location === 'out') return null
  if (location === 'field') return freeKick(s, player, pos, t, 'handball')
  if (m.released === player.id) return freeKick(s, player, pos, t, 'keeper rehandling', true)
  const from = m.delivery
  if (from && from.team === player.team && from.playerId !== player.id &&
      (!from.targetId || from.targetId === player.id)) {
    return freeKick(s, player, pos, t, from.throwIn ? 'teammate throw-in' : 'back-pass', true)
  }
  return null
}

/** Time is measured in fractional simulation ticks. Control through exactly 8 s is legal.
 * @param {State} s @param {Context} ctx @param {Memory} m @param {number} until @param {V2} pos
 * @returns {Call|null} */
function checkControl(s, ctx, m, until, pos) {
  if (!m.control) return null
  const { id, start } = m.control
  const keeper = s.players.find(p => p.id === id)
  if (!keeper) return null
  const left = 8 - (s.tick - 1 + until - start) * ctx.dt
  if (left < -EPS) {
    const team = keeper.team === 0 ? 1 : 0
    const t = Math.max(0, until + left / ctx.dt)
    return { type: 'restart', team, reason: 'keeper delay', playerId: id, cards: [],
      t, restart: corner(s, team, keeper.pos.z) }
  }
  const location = handLocation(s, keeper.team, pos)
  if (location === 'out') return null
  if (location === 'field') return freeKick(s, keeper, pos, until, 'handball')
  if (left <= 5 + EPS) {
    m.countdown = { kind: 'keeper', team: keeper.team, seconds: Math.max(0, Math.ceil(left - EPS)) }
  }
  return null
}

/** Consume only confirmed touches, never speculative planned contacts.
 * @param {Match} s @param {Context} ctx @param {Memory} m @param {KeeperTouch[]} touches */
export function handling(s, ctx, m, touches) {
  const held = s.ball.heldBy
  const origin = s.lastRestart
  let throwTeam = origin?.kind === 'throw' && origin.tick === s.tick ? origin.team : m.throwTeam
  if (m.delivery === undefined && s.lastTouch && s.lastTouch.tick < s.tick) {
    const previousThrow = origin?.kind === 'throw' && origin.tick === s.lastTouch.tick &&
      origin.takerId === s.lastTouch.playerId
    m.delivery = delivery(s.lastTouch, previousThrow ? origin.team : throwTeam)
  }
  if (m.control && m.control.id !== held) {
    const release = touches.find(t => t.playerId === m.control?.id)
    const foul = checkControl(s, ctx, m, release?.t ?? 0, release?.pos ?? ctx.prevBall)
    m.released = m.control.id
    m.control = null
    m.countdown = null
    if (foul) return foul
  }

  for (const touch of touches) {
    const { playerId, kind, pos, t } = touch
    const player = s.players.find(p => p.id === playerId)
    const keeper = player && effectiveKeeper(s, player.team)?.id === player.id
    if (m.released !== playerId) m.released = null
    if (keeper && HANDS.has(kind)) {
      const foul = illegalHandling(s, m, player, pos, t)
      if (foul) return foul
      if (kind === 'catch' && held === playerId && !m.control) {
        m.control = { id: playerId, start: s.tick - 1 + t }
      }
      m.delivery = null
    } else {
      // Trapping a teammate's pass with the foot does not lift the restriction.
      const trap = keeper && m.delivery?.team === player.team &&
        !PASSES.has(kind) && !touch.attemptedClearance
      const taker = origin?.kind === 'throw' && origin.tick === s.tick ? origin.takerId : null
      if (!trap) m.delivery = delivery(touch, taker && taker !== playerId ? null : throwTeam)
    }
    throwTeam = m.throwTeam = null
  }
  if (!held) return null
  if (!m.control) {
    const player = s.players.find(p => p.id === held)
    if (!player || effectiveKeeper(s, player.team)?.id !== player.id) return null
    const foul = illegalHandling(s, m, player, s.ball.pos, 0)
    if (foul) return foul
    m.control = { id: held, start: s.tick - 1 }
    m.delivery = null
  }
  return checkControl(s, ctx, m, 1, s.ball.pos)
}

/** The five-second clock needs an explicit referee signal, never mere inactivity.
 * @param {State} s @param {Context} ctx @param {Memory} m @returns {Call|null} */
export function restartDelay(s, ctx, m) {
  /** @type {(Restart & {taking?:boolean, delaySignalled?:boolean, preparedTick?:number, released?:boolean})|null} */
  const r = s.restart
  m.throwTeam = r?.kind === 'throw' ? r.team : null
  if (s.phase !== 'restart' || !r || (r.kind !== 'throw' && r.kind !== 'goalKick')) {
    m.delay = null
    return null
  }
  const { kind, team, pos } = r
  // Some referees change phase after evaluating the restart tick.
  const taken = ctx.touches.find(t => t.team === team && t.deliberate)
  if (taken) {
    m.delivery = delivery(taken, m.throwTeam)
    m.throwTeam = m.delay = null
    return null
  }
  const preparedTick = r.preparedTick ?? null
  if (m.delay && (m.delay.kind !== kind || m.delay.team !== team || m.delay.preparedTick !== preparedTick ||
      m.delay.x !== pos.x || m.delay.z !== pos.z)) m.delay = null
  if (r.released) {
    m.delay = null
    return null
  }
  /** @type {{type?:string,t?:number}[]} */
  const evidence = ctx.evidence
  const signal = evidence.find(e => e.type === 'delay')
  if (!m.delay && (signal || r.delaySignalled)) {
    const start = s.tick - 1 + (signal?.t ?? 0)
    m.delay = { kind, team, start, preparedTick, x: pos.x, z: pos.z }
  }
  if (!m.delay) return null
  const left = 5 - (s.tick - m.delay.start) * ctx.dt
  if (left > EPS || r.taking) {
    m.countdown = { kind, team, seconds: Math.max(0, Math.ceil(left - EPS)) }
    return null
  }
  m.delay = null
  const opponent = team === 0 ? 1 : 0
  /** @type {Restart} */
  const restart = kind === 'throw' ? { kind, team: opponent, pos: { ...pos } } : corner(s, opponent, pos.z)
  return { type: 'restart', team: opponent, reason: 'restart delay', cards: [],
    t: Math.max(0, Math.min(1, 1 + left / ctx.dt)), restart }
}
