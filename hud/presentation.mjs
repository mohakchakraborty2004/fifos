/**
 * @typedef {{kind:'keeper'|'throw'|'goalKick',team:0|1,seconds:number}} Countdown
 * @typedef {import('../contracts/index.mjs').State & {
 *   discipline?:{countdown?:Countdown|null}, winner?:0|1|null, endReason?:string|null,
 *   shootout?:{score:number[]}|null
 * }} State
 */
/** @typedef {import('../contracts/index.mjs').Event} MatchEvent */

/** @typedef {Map<string,import('../contracts/index.mjs').RosterPlayer>} Roster */

const periodNames = ['1H', '2H', 'ET1', 'ET2']
const startMinutes = [0, 45, 90, 105]
const restartNames = {
  kickoff: 'Kick-off', throw: 'Throw-in', goalKick: 'Goal kick', corner: 'Corner',
  drop: 'Dropped ball', direct: 'Free kick', indirect: 'Indirect free kick', penalty: 'Penalty'
}
const phaseNames = {
  setup: 'Warm-up', countdown: 'Starting soon', kickoff: 'Kick-off', stoppage: 'Stoppage',
  restart: 'Restart', goal: 'Goal', halftime: 'Half-time', extra: 'Extra time',
  fulltime: 'Full-time'
}

/** B12 supplies game seconds within a period. No client wall clock or speed multiplier.
 * @param {number} period @param {number} clock
 */
function clockText(period, clock) {
  const elapsed = startMinutes[period - 1] * 60 + Math.floor(clock)
  return [Math.floor(elapsed / 60), elapsed % 60].map(n => String(n).padStart(2, '0')).join(':')
}

/** @param {number} value */
const clamp = value => Math.max(0, Math.min(1, value))

/** Absolute pitch orientation on both seats, including after a change of ends.
 * @param {import('../contracts/index.mjs').V2} position
 */
function radarPoint({ x, z }) {
  return { left: clamp(0.5 + x / 105) * 100, top: clamp(0.5 + z / 68) * 100 }
}

/** @param {Roster} roster @param {string} [id] */
function nameOf(roster, id) {
  const player = id ? roster.get(id) : undefined
  return player?.shortName || player?.shirtName || player?.name
}

// Routine contacts and net movement aren't decisions. Never infer a goal from them.
// The event window is in simulation ticks so a dropped render frame cannot shift it.
/** @type {Record<string, {label:string, priority:number}>} */
const highlights = {
  goal: { label: 'Goal', priority: 5 }, card: { label: 'Card', priority: 4 },
  sub: { label: 'Substitution', priority: 3 }, save: { label: 'Save', priority: 2 },
  post: { label: 'Woodwork', priority: 2 }, whistle: { label: 'Whistle', priority: 1 },
  tackle: { label: 'Tackle', priority: 1 }
}

// Only the lifecycle's decision whistle settles a kick. The next taker's
// whistle can arrive in the same snapshot, so keep the result above it.
/** @param {MatchEvent} event */
function isShootoutResult({ type, shootout, decision }) {
  return type === 'whistle' && shootout === true && (decision === 'goal' || decision === 'miss')
}

/** @param {MatchEvent} event */
function priority(event) {
  return isShootoutResult(event) ? 6 : highlights[event.type]?.priority ?? 0
}

// On an award the team receives the kick, while playerId can identify an
// opponent. A taker's later whistle has no restart decision.
const directFouls = new Set([
  'charging the goalkeeper', 'careless challenge', 'reckless challenge', 'serious foul play',
  'handball', 'holding', 'pushing', 'obstruction', 'advantage recalled'
])

/** @param {MatchEvent} event @param {State} s @param {Roster} roster */
function eventText(event, s, roster) {
  const { type, color, team, playerId, reason } = event
  const club = team == null ? null : s.clubs[team]
  const name = nameOf(roster, playerId)
  if (type === 'whistle' && event.decision === 'restart' && !event.shootout) {
    const restart = /** @type {State['restart']} */ (event.restart)
    if (name && team != null && restart?.team === team && typeof reason === 'string') {
      const foul = restart.kind === 'indirect'
        ? ['dangerous play', 'obstruction', 'advantage recalled'].includes(reason)
        : (restart.kind === 'direct' || restart.kind === 'penalty') && directFouls.has(reason)
      const offender = s.players.find(p => p.id === playerId)
      if (foul && offender?.team === 1 - team) return `Foul by ${s.clubs[offender.team]} · ${name}`
    }
    return [highlights.whistle.label, club].filter(Boolean).join(' · ')
  }
  let label = highlights[type].label
  if (isShootoutResult(event)) label = 'Shootout ' + event.decision
  if (type === 'card' && (color === 'red' || color === 'yellow')) label = color + ' card'
  return [label, club, name].filter(Boolean).join(' · ')
}

/** @param {State} s @param {Roster} roster */
function callouts(s, roster) {
  /** @type {Map<string,MatchEvent>} */
  const recent = new Map()
  for (const event of s.events) {
    const age = s.tick - event.tick
    const rank = priority(event)
    if (!rank || age < 0 || age >= (rank >= 3 ? 180 : 90)) continue
    if (event.matchId != null && event.matchId !== s.matchId) continue
    if (event.type === 'goal' && s.phase !== 'goal') continue
    recent.set(event.id, event)
  }
  const ordered = [...recent.values()].sort((a, b) =>
    priority(b) - priority(a) || b.tick - a.tick || (a.id < b.id ? -1 : 1)
  )
  const lines = []
  const countdown = s.discipline?.countdown
  if (countdown) {
    // C10 can report zero while a restart is in motion. Wait for it to clear the cue.
    const { kind, team, seconds } = countdown
    const label = kind === 'keeper' ? 'Keeper hold' : restartNames[kind]
    const taker = s.restart?.kind === kind && s.restart.team === team ? s.restart.takerId : undefined
    lines.push([`${seconds}s`, label, s.clubs[team], nameOf(roster, taker)].filter(Boolean).join(' · '))
  } else if (s.restart && ['kickoff', 'stoppage', 'restart'].includes(s.phase)) {
    const { kind, team, takerId } = s.restart
    lines.push([restartNames[kind], s.clubs[team], nameOf(roster, takerId)].filter(Boolean).join(' · '))
  } else if (s.phase !== 'live' && s.phase !== 'shootout' && (s.phase !== 'goal' || ordered[0]?.type !== 'goal')) {
    lines.push(phaseNames[s.phase])
  }
  if (s.phase === 'live' && s.advantage) lines.push('Advantage')
  const limit = s.phase === 'shootout' ? 1 : 2
  for (const event of ordered.slice(0, limit - lines.length)) lines.push(eventText(event, s, roster))
  return lines
}

// Display order is part of the broadcast. The score already accounts for goals.
const statLabels = {
  shots: 'Shots', shotsOnTarget: 'Shots on target', saves: 'Saves',
  corners: 'Corners', fouls: 'Fouls', passes: 'Passes', tackles: 'Tackles',
  yellowCards: 'Yellow cards', redCards: 'Red cards'
}

/** @param {State} s */
function resultText(s) {
  if (s.phase === 'halftime') return 'Half-time'
  if (s.endReason === 'minimumPlayers') return 'Abandoned · Too few players'
  if (s.endReason === 'forfeit') {
    return s.winner == null ? 'Forfeit' : `${s.clubs[s.winner]} win by forfeit`
  }
  const [a, b] = s.shootout?.score ?? s.score
  const winner = s.winner ?? (a === b ? null : a > b ? 0 : 1)
  if (winner == null) return 'Full-time · Level'
  return 'Full-time · ' + s.clubs[winner] + ' win'
}

/**
 * B12's percentages use only the ticks on which C03 assigned control. Keep the
 * official rounding and convert ticks to real seconds, independent of match speed.
 * @param {State} s
 */
function controlShare(s) {
  const stats = /** @type {{possession?:number, possessionTicks?:number}[]|undefined} */ (s.stats)
  const ticks = [0, 1].map(team => stats?.[team]?.possessionTicks)
  const shares = [0, 1].map(team => stats?.[team]?.possession)
  if (!shares.some(Number.isFinite) && !ticks.some(Number.isFinite)) return null
  const [a, b] = ticks
  const total = a != null && b != null && Number.isFinite(a + b) ? a + b : null
  const noControl = total === 0 || (total == null && shares.every(n => n === 0))
  const [home, away] = shares.map(value => !noControl && value != null && Number.isFinite(value)
    ? value + '%' : '—')
  const times = ticks.map((n, team) => n != null && Number.isFinite(n)
    ? `${s.clubs[team]} ${(n / 60).toFixed(2)} s` : null).filter(Boolean)
  const basis = noControl ? 'No controlled time recorded.'
    : total == null ? 'Share of combined control time.' : `Share of ${(total / 60).toFixed(2)} s under control.`
  const detail = [times.join(' · '), basis, 'Loose-ball time excluded.'].filter(Boolean).join('\n')
  return { label: 'Control share', home, away, detail }
}

/** @param {State} s @param {Roster} roster */
function summary(s, roster) {
  const full = s.phase === 'fulltime'
  const rows = []
  const share = controlShare(s)
  if (share) rows.push(share)
  for (const [key, label] of Object.entries(statLabels)) {
    const values = [0, 1].map(team => {
      const stats = /** @type {Record<string,number>|undefined} */ (s.stats?.[team])
      const value = stats?.[key]
      return Number.isFinite(value) ? value : null
    })
    const [home, away] = values
    if (home == null && away == null) continue
    rows.push({ label, home: home ?? '—', away: away ?? '—' })
    if (!full && rows.length === 4) break
  }
  // The snapshot event list is bounded. Never treat its contents as match totals.
  /** @type {Map<string,MatchEvent>} */
  const recent = new Map()
  if (full) {
    for (const event of s.events) {
      if (event.tick > s.tick || (event.matchId != null && event.matchId !== s.matchId)) continue
      if (priority(event) >= 2) recent.set(event.id, event)
    }
  }
  const events = [...recent.values()]
    .sort((a, b) => b.tick - a.tick || Number(isShootoutResult(b)) - Number(isShootoutResult(a)) ||
      (a.id < b.id ? -1 : 1))
    .map(event => eventText(event, s, roster))
  return { result: resultText(s), rows, events }
}

/**
 * Shared broadcast and seat-specific feedback are derived separately. Rebuilding
 * from the snapshot also handles reconnects without accumulating event counts.
 * @param {State} s
 * @param {Roster} roster
 * @param {0|1} seat
 * @param {{ping?:number,status?:string,power?:number,replayActive?:boolean}} options
 */
export function present(s, roster, seat, { ping = 0, status, power = 0, replayActive = false }) {
  const finished = s.phase === 'halftime' || s.phase === 'fulltime'
  // A kick in flight has no restart. Both tallies come from the snapshot,
  // including on reload, before the first kick and after the last one.
  const shootout = s.phase === 'shootout' || (s.phase === 'fulltime' && !!s.shootout)
  const penalties = shootout ? s.shootout?.score : null
  const broadcast = {
    teams: [...s.clubs], score: [...s.score], attack: [...s.attack],
    period: shootout ? 'Shootout' : periodNames[s.period - 1],
    penalties: penalties ? 'Penalties ' + penalties.join(' – ') : '',
    clock: clockText(s.period, s.clock),
    added: !shootout && s.added > 0 ? '+' + Math.ceil(s.added / 60) : '',
    countingDown: !finished && !!s.discipline?.countdown,
    lines: finished ? [] : callouts(s, roster),
    summary: finished ? summary(s, roster) : null
  }

  const players = finished || replayActive ? [] : s.players.filter(p => !p.red)
  const selected = players.find(p => p.team === seat && p.id === s.selected[seat])
  const next = players.find(p => p.team === seat && p !== selected && p.id === s.nextSelected[seat])
  const local = selected ? {
    id: selected.id, number: selected.number, name: nameOf(roster, selected.id) || selected.role,
    stamina: clamp(selected.stamina), power: clamp(power), next: next?.number,
    head: { x: selected.pos.x, y: (roster.get(selected.id)?.height ?? 1.8) + 0.18, z: selected.pos.z }
  } : null
  const warning = status && !['online', 'connected', 'ok', 'live', 'local'].includes(status)
    ? status : ping >= 150 && Number.isFinite(ping) ? `${Math.round(ping)} ms` : ''

  return {
    broadcast, local, warning, ball: radarPoint(s.ball.pos),
    dots: players.map(p => ({
      ...radarPoint(p.pos), id: p.id, team: p.team, selected: p === selected, next: p === next
    }))
  }
}
