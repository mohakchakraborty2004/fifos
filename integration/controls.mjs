import {liveStrikePower} from '../strike/index.mjs'

/** HUD only. C04 and C12 still receive the original measured hold. */
export function chargePower(state,seat,command) {
  if (command.edge !== 'hold' || !state.selected[seat]) return 0
  const power = liveStrikePower(command.action,command.held)
  if (state.phase === 'live') return power
  const r = state.restart
  if (!power || !r || r.team !== seat || r.takerId !== state.selected[seat] ||
      r.released || r.kind === 'drop') return 0
  if (state.phase === 'kickoff' || state.phase === 'restart' ||
      (state.phase === 'shootout' && r.kind === 'penalty')) {
    return Math.min(1,command.held/.85)
  }
  return 0
}

/** Compare successive accepted frames during the probe. Any break is final. */
export function sameControl(a,b,seat) {
  if (!a || a.matchId !== b.matchId || a.period !== b.period || a.phase !== b.phase ||
      b.tick < a.tick || b.tick-a.tick > 3 || a.possession !== b.possession ||
      !a.selected[seat] || a.selected[seat] !== b.selected[seat] ||
      a.ball.heldBy !== b.ball.heldBy) return false
  if (a.phase === 'live') {
    return a.possession != null && !a.restart && !b.restart &&
      a.lastTouch?.team === b.lastTouch?.team
  }
  const r = a.restart, next = b.restart
  return !!r && !!next && ['kickoff','restart','shootout'].includes(a.phase) &&
    r.kind !== 'drop' && !r.released && !next.released &&
    r.preparedTick != null && r.preparedTick === next.preparedTick &&
    r.kind === next.kind && r.team === next.team && r.takerId === next.takerId &&
    a.shootout?.attempt === b.shootout?.attempt
}
