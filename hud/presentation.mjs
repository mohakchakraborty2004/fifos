/**
 * @typedef {{kind:'keeper'|'throw'|'goalKick',team:0|1,seconds:number}} Countdown
 * @typedef {import('../contracts/index.mjs').State & {discipline?:{countdown?:Countdown|null}}} State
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
  shootout: 'Shootout', fulltime: 'Full-time'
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

/** @param {State} s @param {Roster} roster */
function callouts(s, roster) {
  /** @type {Map<string,MatchEvent>} */
  const recent = new Map()
  for (const event of s.events) {
    const age = s.tick - event.tick
    const cue = highlights[event.type]
    if (!cue || age < 0 || age >= (cue.priority >= 3 ? 180 : 90)) continue
    if (event.matchId != null && event.matchId !== s.matchId) continue
    if (event.type === 'goal' && s.phase !== 'goal') continue
    recent.set(event.id, event)
  }
  const ordered = [...recent.values()].sort((a, b) =>
    highlights[b.type].priority - highlights[a.type].priority || b.tick - a.tick || (a.id < b.id ? -1 : 1)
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
  } else if (s.phase !== 'live' && (s.phase !== 'goal' || ordered[0]?.type !== 'goal')) {
    lines.push(phaseNames[s.phase])
  }
  if (s.phase === 'live' && s.advantage) lines.push('Advantage')
  for (const { type, team, playerId, color } of ordered.slice(0, 2 - lines.length)) {
    let label = highlights[type].label
    if (type === 'card' && (color === 'red' || color === 'yellow')) label = color + ' card'
    const club = team == null ? null : s.clubs[team]
    lines.push([label, club, nameOf(roster, playerId)].filter(Boolean).join(' · '))
  }
  return lines
}

const statLabels = {
  shots: 'Shots', shotsOnTarget: 'On target', saves: 'Saves', corners: 'Corners',
  fouls: 'Fouls', passes: 'Passes', tackles: 'Tackles', yellowCards: 'Yellow cards',
  redCards: 'Red cards'
}

/** Show only paired counts supplied by the snapshot, including explicit zeroes.
 * @param {State} s
 */
function summary(s) {
  const [a, b] = s.score
  const result = s.phase === 'halftime' ? 'Half-time'
    : a === b ? 'Full-time · Level' : `Full-time · ${s.clubs[a > b ? 0 : 1]} win`
  const rows = []
  for (const [key, label] of Object.entries(statLabels)) {
    const [home, away] = s.stats.map(stats => /** @type {Record<string,number>} */ (stats)[key])
    if (Number.isFinite(home) && Number.isFinite(away)) rows.push({ label, home, away })
  }
  return { result, rows: rows.slice(0, 4) }
}

/**
 * Shared broadcast and seat-specific feedback are derived separately. Rebuilding
 * from the snapshot also handles reconnects without accumulating event counts.
 * @param {State} s
 * @param {Roster} roster
 * @param {0|1} seat
 * @param {{ping?:number,status?:string,power?:number}} options
 */
export function present(s, roster, seat, { ping = 0, status, power = 0 }) {
  const finished = s.phase === 'halftime' || s.phase === 'fulltime'
  const broadcast = {
    teams: [...s.clubs], score: [...s.score], attack: [...s.attack], period: periodNames[s.period - 1],
    clock: clockText(s.period, s.clock),
    added: s.added > 0 ? '+' + Math.ceil(s.added / 60) : '',
    countingDown: !finished && !!s.discipline?.countdown,
    lines: finished ? [] : callouts(s, roster),
    summary: finished ? summary(s) : null
  }

  const players = finished ? [] : s.players.filter(p => !p.red)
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
