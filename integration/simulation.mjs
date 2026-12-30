import { emitEvent } from './events.mjs'
import { voteSkip } from '../replay/index.mjs'
import { effectiveKeeper } from '../contracts/keeper.mjs'
import { DT, TICK_HZ } from '../contracts/index.mjs'
import { clubs } from '../roster/index.mjs'
import { applyLineups, applyTactics } from '../lineup/index.mjs'
import { createMatch, trackPenalty, stepMatch, substitute, endGoalHold } from '../match/index.mjs'
import { prepareRestart, executeRestart, confirmRestart, refreshDefendingRestart } from '../restarts/index.mjs'
import { selectPlayers } from '../selection/index.mjs'
import { planAI } from '../tactics/index.mjs'
import { planKeepers, keeperContacts } from '../keeper/index.mjs'
import { movePlayer } from '../movement/index.mjs'
import { planStrikes } from '../strike/index.mjs'
import { planDuels, confirmDuels } from '../duels/index.mjs'
import { planTouches, updatePossession } from '../dribble/index.mjs'
import { stepBall } from '../ball/index.mjs'
import { evaluateOffside } from '../offside/index.mjs'
import { advantageExpiry, evaluateFouls, finalizeSanctions } from '../discipline/index.mjs'
import { decide } from '../referee/index.mjs'

const sides = /** @type {const} */ ([0,1])

// Each tick has a private random stream, independent of other matches and rendering.
function context(s) {
  let n = (s.seed ^ Math.imul(s.tick, 0x9e3779b1)) >>> 0
  return {
    tick:s.tick, dt: DT, clubs, substitute, disciplineEnabled:true, commands: Object.create(null),
    contacts: [], touches: [], evidence: [], path: [], prevBall: {...s.ball.pos},
    prevPossession: s.possession,
    prevLastTouch: structuredClone(s.lastTouch ?? null),
    rng() {
      n = (Math.imul(n, 1664525) + 1013904223) >>> 0
      return n / 4294967296
    },
    emit:(type,data) => emitEvent(s,type,data)
  }
}

/** Build only from public settings and roster IDs. B05 retains session data. */
export function create({matchId, seed, settings, clubs:ids, room, lineups}) {
  const teams = ids.map(id => clubs.find(c => c.id === id))
  if (teams.length !== 2 || !teams.every(Boolean) || teams[0] === teams[1]) {
    throw new RangeError('Choose two different registered clubs')
  }
  const s = createMatch({matchId, seed, settings, clubs:ids})
  s.eventSeq = 0
  const seats = teams.map((club, team) => {
    for (const id of club.xi) {
      // C17 supplies the actual position, ratings and formation anchors below.
      s.players.push({id, team, vel:{x:0,z:0}, facing:{x:s.attack[team],z:0},
        stamina:1, balance:1, stride:0, recovery:0, yellow:0, red:false})
    }
    s.selected[team] = club.xi[9]
    s.nextSelected[team] = club.xi[8]
    const lineup = (room ? room.seats[team]?.lineup : lineups?.[team]) ??
      {xi:club.xi, formation:club.formation, width:club.tactics.width}
    return {clubId:club.id, lineup}
  })
  const applied = applyLineups(s, {seats}, {clubs})
  if (!applied.ok) throw new RangeError(applied.reason)
  s.phase = 'countdown'
  s.countdown = 3
  return s
}

/** @param {string[] | null} owners */
function route(s, inputs, connected, carry, ctx, owners) {
  let shieldAim
  const previous = [...s.selected]
  const active = sides.map(i => connected[i] && inputs[i]?.matchId === s.matchId ? inputs[i] : null)
  selectPlayers(s, active, ctx)
  for (const team of sides) {
    if (s.restart?.keeperId && team !== s.restart.team) s.selected[team] = s.restart.keeperId
    const id = s.selected[team]
    if (id !== previous[team] || !connected[team]) {
      const old = s.players.find(p => p.id === previous[team])
      if (old) delete old.pendingStrike
    }
    if (!connected[team] || !id) continue
    // B05 validates wire tick and sequence. Apply the accepted edge on its consumption tick.
    if (active[team]) {
      const command = {...active[team],tick:s.tick}
      // A server-timed wind-up belongs to the player who held control at
      // receipt. Restart assignment and automatic selection can both change it.
      if (owners) {
        if (owners[team] !== id) command.held = 0
        if (s.restart?.team === team && s.restart.takerId === id) ctx.authoritativeHeld = true
      }
      ctx.commands[id] = command
      continue
    }
    // C13 can change control in this very tick. Only bridge movement for
    // the same player, never selection, action edges or a restart charge.
    const gap = s.phase === 'live' && !s.restart && inputs[team] == null && id === previous[team] &&
      carry?.[team]?.playerId === id ? carry[team] : null
    if (gap?.shield && gap.aim) (shieldAim ??= {})[id] = gap.aim
    ctx.commands[id] = {
      matchId:s.matchId,tick:s.tick,seq:0,move:gap?.move ?? {x:0,z:0},aim:{x:0,z:0},action:'none',
      edge:'hold',held:0,sprint:gap?.sprint ?? false,shield:false,assist:0.5
    }
  }
  return shieldAim
}

function play(s, inputs, connected, carry, ctx, authoritativeHeld=false) {
  const owners = authoritativeHeld ? [...s.selected] : null
  const prepared = prepareRestart(s,ctx)
  const penaltyTaker = prepared?.kind === 'penalty' && !prepared.released ? prepared.takerId : null
  // A wind-up belongs to the human taker. A connected input gap keeps
  // it, but a handoff must leave the AI free to take its own restart.
  if (s.restart?.charge && !connected[s.restart.team]) delete s.restart.charge
  const shieldAim = route(s,inputs,connected,carry,ctx,owners)
  planAI(s,ctx)
  planKeepers(s,ctx)
  if (s.phase === 'live' && s.ball.heldBy) ctx.keeperTargets = new Map()
  for (const p of s.players) if (!p.red) {
    // Movement ignores input even on the tick it counts recovery down to zero.
    // Preserve that fact for held-ball contacts without changing the command.
    if (s.ball.heldBy && p.recovery > 0) (ctx.recoveryLocked ??= new Set()).add(p.id)
    // The taker is fixed on the mark. Tick recovery at rest without turning
    // private input into a visible stride. executeRestart still gets the command.
    const command = p.id === penaltyTaker ? null : ctx.commands[p.id]
    // Only locomotion sees the held stance. Keep the neutral gap command for
    // touches, contests and strikes, and respect any keeper override.
    const aim = shieldAim?.[p.id]
    const stance = aim && command?.seq === 0 && command.action === 'none' &&
      p.position !== 'GK' && effectiveKeeper(s,p.team)?.id !== p.id
    movePlayer(p,stance ? {...command,shield:true,aim} : command,ctx)
  }
  executeRestart(s,ctx)
  keeperContacts(s,ctx)
  // C12 owns all dead-ball deliveries. A shootout never allows a second strike.
  if (s.phase === 'live') {
    planStrikes(s,ctx)
    planDuels(s,ctx)
    planTouches(s,ctx)
  }
  const expiry = advantageExpiry(s,ctx)
  if (expiry !== undefined) ctx.ballSampleAt = expiry
  stepBall(s,ctx)
  if (s.phase === 'live') confirmDuels(s,ctx)
  confirmRestart(s,ctx)
  trackPenalty(s,ctx)
  updatePossession(s,ctx)
}

/** An interval can admit a late substitute without a ruling or a restart.
 * @param {Parameters<typeof effectiveKeeper>[0]} s
 */
function waitingKeepers(s) {
  if (s.phase !== 'live') return
  let pending
  for (const team of sides) {
    const waiting = s.personnel?.[team]?.waiting
    if (waiting?.length) {
      pending ??= []
      pending.push({team,waiting,count:waiting.length,keeperId:effectiveKeeper(s,team)?.id})
    }
  }
  return pending
}

/** Hand over the role before the next snapshot, even during a goal hold.
 * @param {Parameters<typeof effectiveKeeper>[0]} s
 * @param {import('../contracts/index.mjs').Team} team
 * @param {string|undefined} previous
 */
function refreshAfterEntry(s,team,previous) {
  if (s.restart) {
    refreshDefendingRestart(s,previous,team)
  } else if (previous && previous !== effectiveKeeper(s,team)?.id) {
    // No placement at period end. The next keeper planning pass can be
    // several seconds away, so retire the former keeper's pose now.
    const former = s.players.find(p=>p.id===previous)
    if (former) delete former.keeper
  }
}

/** Advance one 60 Hz tick in place. A connected null input defaults to idle.
 * @param {import('../contracts/index.mjs').State} s
 * @param {(import('../contracts/index.mjs').Command|null)[]} [inputs]
 * @param {boolean[]} [connected]
 * @param {({playerId:string,move:import('../contracts/index.mjs').V2,sprint:boolean,shield?:true,aim?:import('../contracts/index.mjs').V2}|null)[]} [carry] Host only.
 * @param {boolean} [authoritativeHeld] The host bounded human charge times before delivery.
 */
export function step(s, inputs = [null,null], connected = [true,true], carry, authoritativeHeld=false) {
  if (s.phase === 'fulltime') return
  s.tick++
  // Dismissed players and dead ticks bypass movement. Expire the visual
  // metadata on the same timeline for all players, independent of recovery.
  for (const p of s.players) {
    const hit = p.impact
    if (!hit || s.tick-hit.tick < hit.durationTicks) continue
    // An interval can outlast the fall without a single movement step.
    // Retire that lock here while its source is still known.
    if (!p.red && (s.phase === 'halftime' || s.phase === 'extra') &&
        (hit.kind === 'fall' || hit.kind === 'slide') && p.recovery <= hit.durationTicks*DT) {
      p.recovery = 0
    }
    delete p.impact
  }
  if (s.phase === 'countdown') {
    s.countdown = Math.max(0, 3 - s.tick / TICK_HZ)
    if (!s.countdown) s.phase = 'kickoff'
    return
  }
  const ctx = context(s)
  const period = s.period
  if (['live','kickoff','restart','shootout'].includes(s.phase)) play(s,inputs,connected,carry,ctx,authoritativeHeld)
  else if (s.phase === 'goal') stepBall(s,ctx) // The shot can still reach the net.
  const offside = evaluateOffside(s,ctx)
  const foul = evaluateFouls(s,ctx)
  const ruling = decide(s,ctx,offside,foul)
  const decision = finalizeSanctions(s,ruling,ctx)
  const pending = waitingKeepers(s)
  stepMatch(s,decision,ctx)
  if (pending) {
    for (const {team,waiting,count,keeperId} of pending) {
      if (waiting.length < count) refreshAfterEntry(s,team,keeperId)
    }
  }
  if (s.period !== period) {
    for (const p of s.players) {
      if (p.impact?.kind === 'fall' || p.impact?.kind === 'slide') p.recovery = 0
      delete p.impact
      p.home = {x:-p.home.x,z:-p.home.z}
      p.pos = {...p.home}
      p.vel = {x:0,z:0}
      p.facing = {x:s.attack[p.team],z:0}
    }
    // A replacement may have inherited an outfield slot. Exchange only
    // starting positions so a later recovery retains the original formation.
    for (const team of sides) {
      const keeper = effectiveKeeper(s,team)
      if (!keeper) continue
      const x = -49*s.attack[team]
      const occupant = s.players.find(p=>p.team===team && !p.red && p.pos.x===x && p.pos.z===0)
      if (occupant === keeper) continue
      if (occupant) occupant.pos = keeper.pos
      keeper.pos = {x,z:0}
    }
  }
  if (s.phase !== 'live') for (const p of s.players) delete p.pendingStrike
}

export function lobbyMessage(room,seat,msg) {
  return applyTactics(room,seat,msg,{clubs})
}

export function message(s,seat,msg) {
  if (msg.type === 'tactics') {
    const previousKeeper = msg.inId ? effectiveKeeper(s,seat)?.id : undefined
    const result = applyTactics(s,seat,msg,context(s))
    // A reconnect can publish the changed squad before the next simulation tick.
    if (result.ok && msg.inId) refreshAfterEntry(s,seat,previousKeeper)
    return result
  }
  if (msg.type === 'skip' && voteSkip(s,seat)) return endGoalHold(s)
  return {ok:false,reason:'unsupported'}
}
