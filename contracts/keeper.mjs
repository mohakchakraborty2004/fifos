/** @import {Player, State, Team} from './index.mjs' */

/**
 * Resolve the playing role from the field roster, including after a kick
 * clears s.restart. A red card leaves the dismissed player in s.players.
 * A late substitute waiting for admission is outside it. Both can explain
 * a genuine vacancy. A completed substitution can also remove the keeper
 * entirely. Only infer that from a full set of roster slots.
 *
 * @param {State & {personnel?:Array<{
 *   replaced?:string[],
 *   injuries?:Array<{playerId:string,clearedTick?:number|null}>,
 *   waiting?:Array<{player:Player}>
 * }>, shootout?:{eligible?:string[][]}|null}} s
 * @param {Team} team
 * @returns {Player|undefined}
 */
export function effectiveKeeper(s, team) {
  const squad = s.personnel?.[team]
  const eligible = s.phase === 'shootout' ? s.shootout?.eligible?.[team] : undefined
  let standIn
  let vacancy = false
  let slots = 0
  for (const p of s.players) {
    if (p.team !== team) continue
    slots++
    const natural = p.position === 'GK'
    if (p.red || (eligible && !eligible.includes(p.id)) ||
        squad?.injuries?.some(i => i.playerId === p.id && i.clearedTick == null)) {
      if (natural) vacancy = true
      continue
    }
    if (natural) return p
    standIn ??= p
  }
  const waiting = squad?.waiting
  if (vacancy || waiting?.some(change => change.player.position === 'GK')) return standIn
  if (squad?.replaced?.length && slots + (waiting?.length ?? 0) === 11) return standIn
}
