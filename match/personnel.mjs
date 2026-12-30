const intervals = ['halftime', 'extra']
const deadBall = ['goal', 'stoppage', 'restart', 'kickoff', ...intervals]

export function createPersonnel() {
  return { captain: null, used: 0, opportunities: 0, lastStop: -1,
    replaced: [], waiting: [], injuries: [], dismissed: [], cautions: [] }
}

function clubFor(s, team, ctx) {
  return ctx.clubs?.find(c => c.id === s.clubs[team])
}

function appoint(s, team, ctx) {
  const squad = s.personnel[team]
  const available = s.players.filter(p => p.team === team && !p.red)
  const preferred = squad.captain ?? clubFor(s, team, ctx)?.captain
  squad.captain = available.find(p => p.id === preferred)?.id ?? available[0]?.id ?? null
}

/** Record the medical decision. Clearing an injury retains its history. */
export function recordInjury(s, { playerId, reason, cleared = false }) {
  const p = s.players.find(p => p.id === playerId)
  if (!p || p.red || s.phase === 'fulltime') return false
  const injuries = s.personnel[p.team].injuries
  const active = injuries.find(i => i.playerId === playerId && i.clearedTick == null)
  if (cleared && active) active.clearedTick = s.tick
  else if (!cleared && !active) injuries.push({ playerId, reason, tick: s.tick, clearedTick: null })
  else return false
  return true
}

function enter(s, change, ctx) {
  const { player, index, outId, attack } = change
  const { team, id } = player
  // Waiting players were outside s.players when the formation changed ends.
  if (attack !== s.attack[team]) {
    player.home.x *= -1
    player.home.z *= -1
    player.pos.x *= -1
    player.pos.z *= -1
    player.facing.x *= -1
  }
  s.players.splice(index, 0, player)
  ctx.emit('sub', { team, playerId: id, outId, pos: { ...player.pos }, reason: 'entered' })
}

/**
 * Called on exit, after the official's last signal at this stoppage. Supply
 * ctx.substitutionSignal to time the exit. A late change is locked until entry.
 * @param {object} s
 * @param {0|1} team
 * @param {string} outId
 * @param {string} inId
 * @param {import('../contracts/index.mjs').Context & {substitutionSignal?:{tick:number,
 *   exception?:'injury'|'safety'|'security'|'boundary'}}} ctx
 * @returns {{ok:boolean,reason?:string}}
 */
export function substitute(s, team, outId, inId, ctx) {
  const { tick: signalTick, exception } = ctx.substitutionSignal ?? { tick: s.tick }
  if (![0, 1].includes(team)) return { ok: false, reason: 'team' }
  if (!deadBall.includes(s.phase) || s.shootout || !s.lifecycle.started) {
    return { ok: false, reason: 'notStopped' }
  }
  const squad = s.personnel[team]
  const interval = intervals.includes(s.phase)
  const newWindow = !interval && squad.lastStop !== s.lifecycle.stop
  if (squad.used >= s.competition.subs) return { ok: false, reason: 'subLimit' }
  if (newWindow && squad.opportunities >= s.competition.windows) return { ok: false, reason: 'windowLimit' }
  const index = s.players.findIndex(p => p.team === team && p.id === outId && !p.red)
  const incoming = clubFor(s, team, ctx)?.players.find(p => p.id === inId)
  if (index < 0 || !incoming || s.players.some(p => p.id === inId) ||
      squad.replaced.includes(inId) || squad.dismissed.includes(inId) ||
      squad.waiting.some(c => c.player.id === inId)) return { ok: false, reason: 'ineligible' }
  if (!Number.isInteger(signalTick) || signalTick < s.lifecycle.stoppedAt || signalTick > s.tick) {
    return { ok: false, reason: 'signal' }
  }
  const out = s.players[index]
  const player = {
    id: inId, team, number: incoming.number, position: incoming.position, role: incoming.role,
    attributes: { ...incoming.attributes }, home: { ...out.home }, pos: { ...out.pos },
    vel: { x: 0, z: 0 }, facing: { x: s.attack[team], z: 0 },
    stamina: 1, balance: 1, stride: 0, recovery: 0, yellow: 0, red: false
  }
  const exempt = ['injury', 'safety', 'security', 'boundary'].includes(exception)
  const late = !interval && !exempt && (s.tick - signalTick) * ctx.dt > 10
  const change = { player, index, outId, attack: s.attack[team], elapsed: null }
  squad.used++
  squad.replaced.push(outId)
  if (newWindow) {
    squad.opportunities++
    squad.lastStop = s.lifecycle.stop
  }
  s.players.splice(index, 1)
  if (late) squad.waiting.push(change)
  else enter(s, change, ctx)
  appoint(s, team, ctx)
  for (const selection of [s.selected, s.nextSelected]) {
    if (selection[team] === outId) selection[team] = late ? squad.captain ?? '' : inId
  }
  if (s.restart?.takerId === outId) delete s.restart.takerId
  return { ok: true }
}

function applyCards(s, decision, ctx) {
  for (const card of decision?.cards ?? []) {
    const p = s.players.find(p => p.id === card.playerId)
    if (!p) continue
    const squad = s.personnel[p.team]
    // Referee implementations may already have applied this card.
    if (card.color === 'red') p.red = true
    if (card.color === 'yellow') {
      const previous = squad.cautions.filter(c => c.playerId === p.id && c.shootout === !!s.shootout).length
      p.yellow = Math.max(p.yellow, previous + 1)
      if (p.yellow >= 2) p.red = true
      squad.cautions.push({ playerId: p.id, tick: s.tick, shootout: !!s.shootout })
    }
    if (!s.events.some(e => e.tick === s.tick && e.type === 'card' &&
        e.playerId === p.id && e.color === card.color)) {
      ctx.emit('card', { ...card, team: p.team, pos: { ...p.pos }, decision: 'card', dismissed: p.red })
    }
  }
}

export function updatePersonnel(s, decision, ctx) {
  applyCards(s, decision, ctx)
  for (const team of [0, 1]) {
    const squad = s.personnel[team]
    // Running seconds start on the restart and include later interruptions.
    if (!intervals.includes(s.phase) && !s.shootout) {
      for (const change of squad.waiting) {
        if (change.elapsed === null && s.phase !== 'live') continue
        change.elapsed = (change.elapsed ?? 0) + ctx.dt
      }
    }
    for (const p of s.players) {
      if (p.team === team && p.red && !squad.dismissed.includes(p.id)) squad.dismissed.push(p.id)
    }
    appoint(s, team, ctx)
  }
  // An empty state awaits glue. A populated lineup must meet Law 3.
  return s.players.length === 0 || [0, 1].every(team => s.players.filter(p => p.team === team && !p.red).length >= 7)
}


// Called once on entering a new stoppage. Reaching 60 during an existing
// stoppage is insufficient. The first qualifying stop serves as the signal.
export function admitWaiting(s, ctx) {
  for (const squad of s.personnel) {
    for (const change of [...squad.waiting]) {
      if (change.elapsed !== null && change.elapsed + 1e-9 >= 60) {
        enter(s, change, ctx)
        squad.waiting.splice(squad.waiting.indexOf(change), 1)
      }
    }
  }
}
