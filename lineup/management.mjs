import { effectiveKeeper } from '../contracts/keeper.mjs'
import { formations, shape, widths } from './shape.mjs'

/** @typedef {import('../contracts/index.mjs').Club} Club */
/** @typedef {import('../contracts/index.mjs').State} State */
/** @typedef {import('../contracts/index.mjs').Room} Room */
/** @typedef {{formation:string, width:string}} Plan */
/** @typedef {{ok:boolean, reason?:string}} Result */
/** @typedef {import('../contracts/index.mjs').Context & {substitutionSignal?:{tick:number, exception?:'injury'|'safety'|'security'|'boundary'}}} TacticsContext */

const reject = reason => ({ ok: false, reason })

export function planFor(club, saved) {
  return {
    formation: saved?.formation ?? club.formation,
    width: saved?.width ?? club.tactics?.width ?? 'balanced'
  }
}

function validPlan({ formation, width }) {
  return formations.includes(formation) && typeof width === 'string' && Object.hasOwn(widths, width)
}

function validLineup(club, plan) {
  const xi = plan?.xi
  return Array.isArray(xi) && xi.length === 11 && new Set(xi).size === 11 &&
    xi.every((id, i) => club.players.some(p => p.id === id && (p.position === 'GK') === (i === 0))) &&
    validPlan(plan)
}

function setAnchors(players, plan, attack) {
  const anchors = shape(plan.formation, plan.width, attack).flat()
  players.forEach((p, i) => { p.home = anchors[i] })
}

function saveLobby(room, seat, msg, clubs) {
  const user = room.seats[seat]
  const club = clubs.find(c => c.id === user?.clubId)
  if (room.phase !== 'lobby' || room.locked || !user?.connected || msg.matchId !== null) {
    return reject('lobby-locked')
  }
  if (msg.seq <= (user.tacticsSeq ?? -1)) return reject('stale-sequence')
  if (!club || !validLineup(club, msg) || 'inId' in msg || 'outId' in msg) return reject('invalid-lineup')
  user.lineup = { xi: [...msg.xi], formation: msg.formation, width: msg.width }
  user.tacticsSeq = msg.seq
  for (const other of room.seats) if (other) other.ready = false
  return { ok: true }
}

/**
 * Run once after glue populates the starting XI in roster order, before play.
 * Remap references simultaneously, including when two starters trade places.
 * @param {State} s
 * @param {Room} room
 * @param {{clubs:Club[]}} ctx
 * @returns {Result}
 */
export function applyLineups(s, room, ctx) {
  if (s.tick !== 0 || !['setup', 'countdown', 'kickoff'].includes(s.phase) || s.lineup) {
    return reject('already-started')
  }
  const changes = []
  for (const seat of [0, 1]) {
    const user = room.seats[seat]
    const plan = user?.lineup
    if (!plan) continue
    const club = ctx.clubs.find(c => c.id === s.clubs[seat])
    const players = s.players.filter(p => p.team === seat)
    if (!club || user.clubId !== club.id || !validLineup(club, plan) || players.length !== 11) {
      return reject('invalid-lineup')
    }
    changes.push({ seat, plan, club, players })
  }
  s.lineup = [null, null]
  for (const { seat, plan, club, players } of changes) {
    const remap = new Map(players.map((p, i) => [p.id, plan.xi[i]]))
    setAnchors(players, plan, s.attack[seat])
    players.forEach((p, i) => {
      const { id, position, role, number, attributes } = club.players.find(q => q.id === plan.xi[i])
      Object.assign(p, { id, position, role, number, attributes: { ...attributes }, pos: { ...p.home } })
    })
    for (const ids of [s.selected, s.nextSelected]) ids[seat] = remap.get(ids[seat]) ?? ids[seat]
    if (s.restart?.team === seat && remap.has(s.restart.takerId)) {
      s.restart.takerId = remap.get(s.restart.takerId)
    }
    s.lineup[seat] = { ...planFor(club, plan), seq: -1 }
  }
  return { ok: true }
}

export function canManage(s) {
  if (s.shootout || s.lifecycle?.started === false) return false
  // B12 keeps started true for a kick-off following a goal only.
  if (s.phase === 'kickoff') return s.lifecycle?.started === true
  return ['stoppage', 'restart', 'goal', 'halftime', 'extra'].includes(s.phase)
}

/** @typedef {{id:string, position:string, red?:boolean}} Candidate */

/**
 * Waiting keepers reserve a squad slot but have no playing role until admitted.
 * @param {Candidate[]} players
 * @param {Candidate} off
 * @param {Candidate} on
 * @param {Candidate|undefined} keeper
 */
export function keeperMismatch(players, off, on, keeper) {
  if (on.position === 'GK') {
    return players.some(p => p.id !== off.id && !p.red && p.position === 'GK')
  }
  if (off.position === 'GK' || !keeper) return true
  if (keeper.position === 'GK') return false
  // B12 inserts at the outgoing slot. Only slots after the stand-in keep
  // that player first in effectiveKeeper's eligible outfield order.
  return players.findIndex(p => p.id === off.id) <= players.findIndex(p => p.id === keeper.id)
}

/**
 * Pass only the authenticated socket seat. A lobby packet has matchId:null
 * and a full XI. A match packet changes either a plan or one pair of players.
 * B12 has the final say on personnel, timing, windows and event emission.
 * @param {State|Room} s
 * @param {0|1} seat
 * @param {{v:1,type:'tactics',matchId:string|null,seq:number,xi?:string[],formation?:string,width?:string,outId?:string,inId?:string}} msg
 * @param {TacticsContext} ctx
 * @returns {Result}
 */
export function applyTactics(s, seat, msg, ctx) {
  if ((seat !== 0 && seat !== 1) || msg?.v !== 1 || msg.type !== 'tactics' ||
      !Number.isSafeInteger(msg.seq) || msg.seq < 0 || 'seat' in msg || 'team' in msg) {
    return reject('invalid-message')
  }
  if ('seats' in s) return saveLobby(s, seat, msg, ctx.clubs)
  if (typeof msg.matchId !== 'string' || s.matchId !== msg.matchId) return reject('stale-match')
  const saved = s.lineup?.[seat]
  if (msg.seq <= (saved?.seq ?? -1)) return reject('stale-sequence')
  if (!canManage(s)) return reject('play-in-progress')
  const club = ctx.clubs.find(c => c.id === s.clubs[seat])
  if (!club || 'xi' in msg) return reject('invalid-lineup')
  const players = s.players.filter(p => p.team === seat)
  let plan = planFor(club, saved)
  if ('inId' in msg || 'outId' in msg) {
    const off = players.find(p => p.id === msg.outId)
    const on = club.players.find(p => p.id === msg.inId)
    const waiting = s.personnel?.[seat].waiting ?? []
    if ('formation' in msg || 'width' in msg || !off || off.red || !on ||
        keeperMismatch([...players, ...waiting.map(c => c.player)], off, on, effectiveKeeper(s, seat)) ||
        s.players.some(p => p.id === on.id)) return reject('invalid-pair')
    if (!ctx.substitute) return reject('substitution-unavailable')
    const result = ctx.substitute(s, seat, off.id, on.id, ctx)
    if (!result.ok) return result
  } else {
    if (!validPlan(msg) || players.length !== 11) return reject('invalid-plan')
    plan = planFor(club, msg)
    setAnchors(players, plan, s.attack[seat])
  }
  s.lineup ??= [null, null]
  s.lineup[seat] = { ...plan, seq: msg.seq }
  return { ok: true }
}
