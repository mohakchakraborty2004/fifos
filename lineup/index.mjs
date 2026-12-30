import { effectiveKeeper } from '../contracts/keeper.mjs'
import { canManage, planFor } from './management.mjs'
import { screen } from './screen.mjs'
export { applyLineups, applyTactics } from './management.mjs'

const phaseLabels = {
  setup: 'Setting up', countdown: 'Countdown', kickoff: 'Kick-off', live: 'In play',
  stoppage: 'Stoppage', restart: 'Restart', goal: 'Goal', halftime: 'Half-time',
  extra: 'Extra time', shootout: 'Shoot-out', fulltime: 'Full-time'
}

function squad(s, clubs, seat, side) {
  const pre = 'seats' in s
  const teams = pre ? s.seats.map(user => user?.clubId) : s.clubs
  const club = clubs.find(c => c.id === teams[side])
  if (!club) return null
  const saved = pre ? s.seats[side].lineup : s.lineup?.[side]
  const roster = new Map(club.players.map(p => [p.id, p]))
  const starters = pre
    ? (saved?.xi ?? club.xi).map(id => ({ ...roster.get(id), stamina: 1 }))
    : s.players.filter(p => p.team === side).map(p => ({ ...roster.get(p.id), ...p }))
  const personnel = s.personnel?.[side]
  // B12 removes late exits until a later stoppage. Keep their slots marked
  // as waiting and exclude the incoming players from the available reserves.
  const waiting = personnel?.waiting ?? []
  for (const { player, index } of waiting) {
    const slot = s.players.slice(0, index).filter(p => p.team === side).length
    starters.splice(slot, 0, { ...roster.get(player.id), ...player, waiting: true })
  }
  const unavailable = new Set(starters.map(p => p.id))
  for (const id of personnel?.replaced ?? []) unavailable.add(id)
  for (const id of personnel?.dismissed ?? []) unavailable.add(id)
  const reserves = club.players.filter(p => !unavailable.has(p.id))
  const locked = pre ? s.phase !== 'lobby' || !!s.locked : !canManage(s)
  const used = personnel?.used ?? 0
  const windows = personnel?.opportunities ?? 0
  const limit = s.competition?.subs ?? 5
  const maxWindows = s.competition?.windows ?? 3
  const interval = s.phase === 'halftime' || s.phase === 'extra'
  const sameStop = personnel && personnel.lastStop === s.lifecycle?.stop
  let reason = ''
  if (locked) reason = pre ? 'Lobby locked.' : 'Changes require a stoppage or interval.'
  else if (!pre && used >= limit) reason = 'All substitutions used.'
  else if (!pre && !interval && !sameStop && windows >= maxWindows) reason = 'No substitution windows left.'

  return {
    ...planFor(club, saved), starters, reserves, locked, reason, club, teams, seat, side, pre,
    keeper: pre ? starters[0] : effectiveKeeper(s, side),
    captain: personnel?.captain ?? club.captain, own: side === seat,
    phase: pre ? 'Before kick-off' : phaseLabels[s.phase],
    waiting: waiting.length, counts: pre ? 'Edits reset both ready checks' :
      `${used}/${limit} substitutions · ${windows}/${maxWindows} windows used`
  }
}

/**
 * Feed public rooms during the lobby, then authoritative snapshots or merged
 * deltas. Only drafts live in the dialog. Successful edits arrive via update.
 * @param {{root:HTMLElement,send:(message:object)=>void,clubs:import('../contracts/index.mjs').Club[],seat:0|1}} options
 */
export function createLineup({ root, send, clubs, seat }) {
  const ui = screen(root)
  let state, model, draft, outId, inId, lastDraw
  let side = seat
  let seq = 0

  function refresh() {
    if (!state || !ui.dialog.open) return
    const next = squad(state, clubs, seat, side)
    if (!next || next.starters.length === 0) {
      ui.dialog.close()
      return
    }
    if (model?.club.id !== next.club.id || model?.side !== side || model?.pre !== next.pre) {
      outId = inId = undefined
      draft = undefined
    }
    if (!draft || model?.formation !== next.formation || model?.width !== next.width) {
      draft = { formation: next.formation, width: next.width }
    }
    model = next
    if (!model.starters.some(p => p.id === outId && !p.red && !p.waiting)) outId = undefined
    if (!model.reserves.some(p => p.id === inId)) inId = undefined
    // Keep native controls and scrolling stable at 20 Hz.
    const key = JSON.stringify([model.teams, side, model.phase, model.counts, model.reason,
      model.formation, model.width, model.captain, model.keeper?.id, draft, outId, inId,
      model.starters.map(p => [p.id, p.red, p.yellow, p.waiting, Math.round(p.stamina * 100)]),
      model.reserves.map(p => p.id)])
    if (lastDraw !== key) ui.draw(model, draft, outId, inId)
    lastDraw = key
  }

  function submit(swap) {
    if (!ui.dialog.open || side !== seat || model.locked || (swap ? ui.confirm : ui.apply).disabled) return
    const msg = { v: 1, type: 'tactics', matchId: model.pre ? null : state.matchId, seq: ++seq }
    if (model.pre) {
      msg.xi = model.starters.map(p => swap && p.id === outId ? inId : p.id)
      Object.assign(msg, draft)
    } else {
      Object.assign(msg, swap ? { outId, inId } : draft)
    }
    send(msg)
  }

  ui.nav.onclick = event => {
    const button = event.target.closest('[data-team]')
    if (button) {
      side = Number(button.dataset.team)
      refresh()
    }
  }
  ui.formation.onchange = ui.width.onchange = () => {
    draft = { formation: ui.formation.value, width: ui.width.value }
    refresh()
  }
  ui.pitch.onclick = event => {
    const button = event.target.closest('[data-id]')
    if (!button || button.disabled) return
    outId = button.dataset.id === outId ? undefined : button.dataset.id
    refresh()
  }
  ui.bench.onclick = event => {
    const button = event.target.closest('[data-id]')
    if (!button) return
    inId = button.dataset.id === inId ? undefined : button.dataset.id
    refresh()
  }
  ui.apply.onclick = () => submit(false)
  ui.confirm.onclick = () => submit(true)
  return {
    update(s) {
      if (state?.matchId !== s.matchId || state?.code !== s.code) {
        side = seat
        model = undefined
      }
      state = s
      seq = Math.max(seq, s.seats?.[seat]?.tacticsSeq ?? s.lineup?.[seat]?.seq ?? 0)
      refresh()
    },
    open() {
      if (!state || !ui.host.isConnected || ui.dialog.open) return
      side = seat
      model = lastDraw = undefined
      ui.dialog.showModal()
      refresh()
    },
    isOpen() { return ui.dialog.open },
    close() { ui.dialog.close() },
    dispose() {
      ui.dialog.close()
      ui.host.remove()
      state = model = undefined
    }
  }
}
