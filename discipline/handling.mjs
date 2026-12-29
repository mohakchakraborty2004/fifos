import { corner, freeKick, inArea } from './offences.mjs'

/**
 * @import {Team, Touch, V2, Player, State, Context, Restart} from '../contracts/index.mjs'
 * @import {Call, Memory} from './index.mjs'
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

/** @param {State} s @param {Memory} m @param {Player} player @param {V2} pos @param {number} t */
function illegalHandling(s, m, player, pos, t) {
  if (!inArea(s, player.team, pos)) return freeKick(s, player, pos, t, 'handball')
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
  if (!inArea(s, keeper.team, pos)) return freeKick(s, keeper, pos, until, 'handball')
  if (left <= 5 + EPS) {
    m.countdown = { kind: 'keeper', team: keeper.team, seconds: Math.max(0, Math.ceil(left - EPS)) }
  }
  return null
}

/** Consume only confirmed touches, never speculative planned contacts.
 * @param {State} s @param {Context} ctx @param {Memory} m @param {KeeperTouch[]} touches */
export function handling(s, ctx, m, touches) {
  const held = s.ball.heldBy
  let throwTeam = s.restart?.kind === 'throw' ? s.restart.team : m.throwTeam
  if (m.delivery === undefined && s.lastTouch && s.lastTouch.tick < s.tick) {
    m.delivery = delivery(s.lastTouch, throwTeam)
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
    if (m.released !== playerId) m.released = null
    if (player?.position === 'GK' && HANDS.has(kind)) {
      const foul = illegalHandling(s, m, player, pos, t)
      if (foul) return foul
      if (kind === 'catch' && held === playerId && !m.control) {
        m.control = { id: playerId, start: s.tick - 1 + t }
      }
      m.delivery = null
    } else {
      // Trapping a teammate's pass with the foot does not lift the restriction.
      const trap = player?.position === 'GK' && m.delivery?.team === player.team &&
        !PASSES.has(kind) && !touch.attemptedClearance
      if (!trap) m.delivery = delivery(touch, throwTeam)
    }
    throwTeam = m.throwTeam = null
  }
  if (!held) return null
  if (!m.control) {
    const player = s.players.find(p => p.id === held && p.position === 'GK')
    if (!player) return null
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
  /** @type {(Restart & {taking?:boolean, delaySignalled?:boolean})|null} */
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
  if (m.delay?.kind !== kind || m.delay.team !== team) m.delay = null
  /** @type {{type?:string,t?:number}[]} */
  const evidence = ctx.evidence
  const signal = evidence.find(e => e.type === 'delay')
  if (!m.delay && (signal || r.delaySignalled)) {
    m.delay = { kind, team, start: s.tick - 1 + (signal?.t ?? 0) }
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
