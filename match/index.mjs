import { settlePeriodSanctions } from '../discipline/index.mjs'
import { admitWaiting, createPersonnel, updatePersonnel } from './personnel.mjs'
import { createStats, recordStats } from './stats.mjs'
import { startShootout, stepShootout } from './shootout.mjs'

export { substitute, recordInjury } from './personnel.mjs'

/** Actual gameplay seconds. Kickoff and restart wait for the restart planner. */
export const PHASE_SECONDS = Object.freeze({ goal: 3, stoppage: 0.5, halftime: 5, extra: 5 })
const defaults = { halfSeconds: 360, knockout: false, weather: 'dry', stadium: 'Harbour' }
const kickoff = team => ({ kind: 'kickoff', team, pos: { x: 0, z: 0 } })

/**
 * @param {{matchId:string,seed:number,settings?:object,clubs:[string,string],
 *   competition?:{firstKick?:0|1,extraKick?:0|1,shootoutKick?:0|1,subs?:number,windows?:number}}} options
 * @returns {import('../contracts/index.mjs').State & Record<string,any>} A fresh JSON state.
 */
export function createMatch({ matchId, seed, settings, clubs, competition }) {
  const config = { ...defaults, ...settings }
  if (!Number.isFinite(config.halfSeconds) || config.halfSeconds <= 0) {
    throw new RangeError('halfSeconds must be positive')
  }
  const rules = { firstKick: 0, extraKick: 0, shootoutKick: 0, subs: 5, windows: 3, ...competition }
  return {
    matchId, seed: seed >>> 0, tick: 0, phase: 'kickoff', period: 1, clock: 0, added: 0,
    score: [0, 0], attack: [1, -1], settings: config, clubs: [...clubs], players: [],
    ball: { pos: { x: 0, y: 0.11, z: 0 }, vel: { x: 0, y: 0, z: 0 }, spin: { x: 0, y: 0, z: 0 } },
    lastTouch: null, lastRestart: null, possession: null, selected: ['', ''], nextSelected: ['', ''],
    restart: kickoff(rules.firstKick), advantage: null, offside: null, events: [], stats: [createStats(), createStats()],
    competition: rules, personnel: [createPersonnel(), createPersonnel()],
    penaltyExtended: false, shootout: null, winner: null, endReason: null,
    lifecycle: { lastTick: -1, elapsed: 0, started: false, stop: 0, stoppedAt: 0,
      goalIds: [], shotTeam: null, pendingPenalty: null }
  }
}

function transition(s, phase, restart = null) {
  s.phase = phase
  s.lifecycle.elapsed = 0
  s.lifecycle.pendingPenalty = null
  s.restart = restart
  s.possession = s.advantage = s.offside = null
}

function finish(s, reason, ctx) {
  const total = s.shootout?.score ?? s.score
  s.winner = reason === 'minimumPlayers' || total[0] === total[1] ? null : Number(total[1] > total[0])
  s.penaltyExtended = false
  s.endReason = reason
  transition(s, 'fulltime')
  ctx.emit('fulltime', { reason, period: s.period, winner: s.winner, score: [...s.score],
    shootout: s.shootout ? [...s.shootout.score] : null })
}

function endPeriod(s, ctx) {
  s.lifecycle.shotTeam = null
  const tied = s.score[0] === s.score[1]
  if (s.period % 2 === 0 && !(s.settings.knockout && tied)) {
    finish(s, 'time', ctx)
    return
  }
  if (s.period === 4) {
    transition(s, 'shootout')
    startShootout(s, ctx)
    return
  }
  if (s.phase === 'live') admitWaiting(s, ctx)
  transition(s, s.period === 2 ? 'extra' : 'halftime')
  ctx.emit('half', { period: s.period, clock: s.clock, added: s.added, score: [...s.score] })
}

function prepare(s, phase, restart, ctx) {
  transition(s, phase, restart)
  ctx.emit('restart', { team: restart.team, pos: { ...restart.pos }, reason: restart.kind,
    restart: structuredClone(restart) })
}

function nextPeriod(s, ctx) {
  s.period++
  s.clock = s.added = 0
  s.lifecycle.started = s.penaltyExtended = false
  s.attack = s.attack.map(sign => -sign)
  const first = s.period <= 2 ? s.competition.firstKick : s.competition.extraKick
  prepare(s, 'kickoff', kickoff(s.period % 2 ? first : 1 - first), ctx)
}

/** Glue calls after a mutual skip. stepMatch still owns the transition and events. */
export function endGoalHold(s) {
  if (s.phase !== 'goal' || s.lifecycle.elapsed >= PHASE_SECONDS.goal) return false
  s.lifecycle.elapsed = PHASE_SECONDS.goal
  return true
}

function beginStop(s, ctx) {
  s.lifecycle.stop++
  s.lifecycle.stoppedAt = s.tick
  admitWaiting(s, ctx)
}

function confirmGoal(s, decision, ctx, endsPeriod) {
  const { team, id, reason, playerId } = decision
  if (id != null) s.lifecycle.goalIds.push(id)
  s.score[team]++
  s.stats[team].goals = s.score[team]
  transition(s, 'goal', endsPeriod ? null : kickoff(1 - team))
  ctx.emit('goal', {
    team, ...(playerId != null && { playerId }), pos: { ...(decision.pos ?? s.ball.pos) },
    decision: 'goal', reason, score: [...s.score], period: s.period,
    restart: structuredClone(s.restart)
  })
}

// The referee needs the same expiry boundary as the clock, including on the
// tick the ball first becomes live. Only stepMatch commits this projection.
function projectClock(s, dt) {
  const length = s.period <= 2 ? 2700 : 900
  const delta = dt * 2700 / s.settings.halfSeconds
  const nextClock = s.phase === 'live' ? s.clock + delta : s.clock
  return { length, delta, nextClock, expired: nextClock - s.added >= length - 1e-8 }
}

/**
 * After confirmRestart and before arbitration. A retained lastRestart can
 * outlive the kick, so only its release tick may open a new attempt.
 * @param {ReturnType<typeof createMatch>} s
 * @param {import('../contracts/index.mjs').Context} ctx
 */
export function trackPenalty(s, ctx) {
  const m = s.lifecycle
  const origin = s.lastRestart
  const active = s.phase === 'live' && !s.shootout && !s.restart && origin?.kind === 'penalty'
  if (!active || m.pendingPenalty?.tick !== origin.tick) m.pendingPenalty = null
  if (active && origin.tick === s.tick && s.tick > m.lastTick && !m.pendingPenalty) {
    m.pendingPenalty = { tick: origin.tick }
  }
  ctx.pendingPenalty = m.pendingPenalty
  ctx.penaltyExtended = active && (s.penaltyExtended ||
    (m.pendingPenalty != null && s.tick > m.lastTick && projectClock(s, ctx.dt).expired))
}

/**
 * Consume the single ruling for this tick. Glue advances tick before this call.
 * The restart planner changes phase to live when the ball is in play.
 * @param {ReturnType<typeof createMatch>} s
 * @param {(import('../contracts/index.mjs').Decision & {id?:string,tick?:number,matchId?:string,
 *   pos?:object,penaltyComplete?:boolean,shootout?:boolean,attempt?:number}) |
 *   {type:'miss',team:0|1,shootout:true,attempt:number,reason:string} | null} decision
 * @param {import('../contracts/index.mjs').Context} ctx
 * @returns {import('../contracts/index.mjs').Decision|undefined} Only a penalty
 * recalled at period expiry supersedes the caller's ruling.
 */
export function stepMatch(s, decision, ctx) {
  const m = s.lifecycle
  if (s.tick <= m.lastTick || ['setup', 'countdown', 'fulltime'].includes(s.phase)) return
  m.lastTick = s.tick
  if (decision && ((decision.shootout && !s.shootout) ||
      (decision.attempt != null && decision.attempt !== s.shootout?.attempt) ||
      (decision.matchId != null && decision.matchId !== s.matchId) ||
      (decision.tick != null && decision.tick !== s.tick) ||
      (decision.type === 'goal' && (m.goalIds.includes(decision.id) || ![0, 1].includes(decision.team))))) {
    decision = null
  }

  const live = s.phase === 'live'
  const preparing = s.phase === 'kickoff' || s.phase === 'restart'

  // Use the referee's clock boundary for sanctions and the whistle.
  // C10 owns pending advantage and queued sanctions. Settle them before a
  // transition clears advantage, freezes stats or picks shoot-out participants.
  const { length, delta, nextClock, expired } = projectClock(s, ctx.dt)
  // Advantage may carry a provisional restart for a later recall.
  let restart = decision?.type === 'restart' || decision?.type === 'card' ? decision.restart : null
  const unresolved = (m.pendingPenalty != null || s.penaltyExtended) &&
    !restart && !decision?.penaltyComplete && decision?.type !== 'goal'
  let endsPeriod = live && expired && restart?.kind !== 'penalty' && !unresolved
  const activeDecision = live || preparing || s.shootout ? decision : null
  const settled = endsPeriod ? settlePeriodSanctions(s, activeDecision, ctx) : activeDecision
  // An unfulfilled advantage can turn into a penalty at the whistle. Use the
  // same ruling for personnel, stats and the restart, including its original cards.
  const recalled = endsPeriod && settled?.type === 'restart' && settled.restart?.kind === 'penalty'
  if (recalled) {
    decision = settled
    restart = settled.restart
    endsPeriod = false
  }
  const enough = updatePersonnel(s, settled, ctx)
  if (s.shootout) {
    if (stepShootout(s, decision, ctx)) finish(s, 'shootout', ctx)
    return
  }
  recordStats(s, enough ? settled : null, ctx)
  if (!enough) {
    finish(s, 'minimumPlayers', ctx)
    return
  }

  m.elapsed += ctx.dt
  const ready = m.elapsed + 1e-9 >= PHASE_SECONDS[s.phase]
  if (s.phase === 'halftime' || s.phase === 'extra') {
    if (ready) nextPeriod(s, ctx)
    return
  }

  if (live) {
    if (decision?.penaltyComplete) m.pendingPenalty = null
    s.penaltyExtended = expired && !endsPeriod
    m.started = true
    s.clock = expired ? length + s.added : nextClock
  } else if (m.started && !expired) {
    // Every interruption after the opening kick also extends added time.
    s.clock += delta
    s.added += delta
  }

  if (preparing && decision?.type === 'restart' && decision.restart) {
    // Referee-ordered turnover or retake before the ball became live.
    prepare(s, 'restart', structuredClone(decision.restart), ctx)
    return
  }
  if (!live) {
    if (s.phase === 'goal' && ready) {
      if (expired) endPeriod(s, ctx)
      else prepare(s, 'kickoff', s.restart, ctx)
    } else if (s.phase === 'stoppage' && ready) {
      prepare(s, 'restart', s.restart, ctx)
    }
    return
  }

  s.restart = null
  if (decision?.type === 'goal') {
    beginStop(s, ctx)
    confirmGoal(s, decision, ctx, endsPeriod)
    return
  }

  if (endsPeriod) {
    endPeriod(s, ctx)
    return
  }
  if (restart) {
    beginStop(s, ctx)
    transition(s, 'stoppage', structuredClone(restart))
    ctx.emit('whistle', {
      decision: decision.type, team: decision.team, reason: decision.reason,
      ...(decision.playerId != null && { playerId: decision.playerId }),
      pos: { ...(decision.pos ?? restart.pos) }, restart: structuredClone(restart)
    })
    if (recalled) return settled
  }
}
