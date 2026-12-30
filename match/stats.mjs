const passes = new Set(['pass', 'driven', 'through', 'loft', 'cross', 'cutback', 'oneTwo'])
const shots = new Set(['shot', 'placed', 'power', 'chip', 'volley', 'header'])
const actions = new Set(['kick', 'touch', 'tackle', 'save'])

export function createStats() {
  return {
    goals: 0, shots: 0, shotsOnTarget: 0, saves: 0, passes: 0, tackles: 0,
    corners: 0, fouls: 0, yellowCards: 0, redCards: 0, possessionTicks: 0, possession: 0
  }
}

// B02 emits a matching event for each touch. C05 also emits tackle attempts
// without a ball touch. Merge only this tick, never replay the rolling event log.
function confirmed(s, ctx, until) {
  const plays = []
  function add(play) {
    if (play.tick !== s.tick || play.t > until || (play.team !== 0 && play.team !== 1)) return
    if (plays.some(p => (play.id && p.id === play.id) ||
        (p.playerId === play.playerId && p.team === play.team && p.kind === play.kind &&
          p.t === play.t && (p.kind || p.type === play.type)))) return
    plays.push(play)
  }
  for (const touch of ctx.touches ?? []) add(touch)
  for (let i = s.events.length - 1; i >= 0 && s.events[i].tick === s.tick; i--) {
    if (actions.has(s.events[i].type)) add(s.events[i])
  }
  return plays.sort((a, b) => a.t - b.t)
}

function recordPlay(s, play) {
  const { team, kind } = play
  const side = s.stats[team]
  const m = s.lifecycle
  if (play.save || play.type === 'save') {
    side.saves++
    if (m.shotTeam === 1 - team) s.stats[m.shotTeam].shotsOnTarget++
    m.shotTeam = null
  } else if (play.type === 'tackle' || kind === 'tackle' || kind === 'slide') {
    side.tackles++
    if (!play.outcome) m.shotTeam = null
  } else if (shots.has(kind)) {
    side.shots++
    m.shotTeam = team
  } else {
    if (passes.has(kind)) side.passes++
    if (passes.has(kind) || play.deliberate) m.shotTeam = null
  }
}

/** Called inside stepMatch's once-per-tick guard, before transitions clear control. */
export function recordStats(s, decision, ctx) {
  const live = s.phase === 'live'
  const restart = decision?.type === 'restart' || decision?.type === 'card' ? decision.restart : null
  if (restart?.kind === 'corner') s.stats[restart.team].corners++
  for (const team of [0, 1]) {
    s.stats[team].yellowCards = s.personnel[team].cautions.length
    s.stats[team].redCards = s.personnel[team].dismissed.length
  }
  if (!live) return

  const goal = decision?.type === 'goal'
  // An ordinary penalty rebound stays live. On the expiry tick only the
  // projected extension is visible until stepMatch commits the clock.
  const penaltyEndsPeriod = decision?.penaltyComplete && (s.penaltyExtended || ctx.penaltyExtended)
  const until = goal || restart || penaltyEndsPeriod ? decision.t ?? 1 : 1
  const plays = confirmed(s, ctx, until)
  for (const play of plays) recordPlay(s, play)

  // C05 can confirm body contact in play while B02's only event is a later
  // ball touch. Count the attempt alone, leaving the touch outside play.
  if (until < 1) {
    const counted = plays.slice()
    /** @type {import('../contracts/index.mjs').Event[]} */
    const events = s.events
    for (const e of ctx.evidence ?? []) {
      if (e.type !== 'challenge' || e.outcome !== 'playerFirst' || e.ballFirst !== false ||
          (e.kind !== 'tackle' && e.kind !== 'slide') || (e.team !== 0 && e.team !== 1) ||
          !e.playerId || e.t !== e.playerT || !Number.isFinite(e.playerT) ||
          e.playerT < 0 || e.playerT > until || !(e.ballT > until && e.ballT <= 1)) continue
      if (counted.some(p => p.playerId === e.playerId && p.team === e.team && p.kind === e.kind)) continue
      if (!events.some(p => p.tick === s.tick && p.type === 'tackle' && !p.outcome &&
          p.playerId === e.playerId && p.team === e.team && p.kind === e.kind && p.t === e.ballT)) continue
      s.stats[e.team].tackles++
      counted.push(e)
    }
  }

  if (s.possession === 0 || s.possession === 1) {
    s.stats[s.possession].possessionTicks++
    const [home, away] = s.stats
    home.possession = Math.round(100 * home.possessionTicks / (home.possessionTicks + away.possessionTicks))
    away.possession = 100 - home.possession
  }

  // A standing boundary ruling replaces the same-tick advantage. The team
  // receiving the restart can be the offender, so use C10's attribution.
  const offender = ctx.advantageFoulTeam
  const boundary = goal || (decision?.type === 'restart' &&
    ['throw', 'corner', 'goalKick'].includes(restart?.kind))
  if (boundary && (offender === 0 || offender === 1)) {
    s.stats[offender].fouls++
  } else if (decision?.type === 'advantage' || (restart && decision.offenceTick == null &&
      (restart.kind === 'direct' || restart.kind === 'penalty' ||
        (restart.kind === 'indirect' && ['dangerous play', 'obstruction'].includes(decision.reason))))) {
    s.stats[1 - decision.team].fouls++
  }
  if (goal && s.lifecycle.shotTeam === decision.team) s.stats[decision.team].shotsOnTarget++
  if (goal || restart || decision?.penaltyComplete) s.lifecycle.shotTeam = null
}
