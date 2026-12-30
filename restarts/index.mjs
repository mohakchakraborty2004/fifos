import { arrange, assign, assignPenaltyKeeper, available, distance, isAreaDrop, mark, refreshDefenders, refreshFreeKickWall, refreshTakingTeam } from './placement.mjs'
import { contact, intent, keeperInput, receiverRun } from './commands.mjs'
import { pitch } from '../pitch/index.mjs'

export { refreshFreeKickWall }

/**
 * @typedef {import('../contracts/index.mjs').V2} V2
 * @typedef {import('../contracts/index.mjs').Restart & {
 *   preparedTick?:number, plannedTick?:number, executedTick?:number,
 *   taking?:boolean, delaySignalled?:boolean,
 *   keeperId?:string, keeperZ?:number, dive?:number, wall?:{id:string,pos:V2}[],
 *   run?:{playerId:string,aim:V2,until:number}, released?:boolean,
 *   charge?:{action:string,aim:V2,held:number,power:number,curl:number},
 *   origin?:{tick:number,t:number}
 * }} PendingRestart
 * @typedef {import('../contracts/index.mjs').State & {
 *   restart:PendingRestart|null, shootout?:{takerId:string}|null,
 *   discipline?:{delay?:{team:number,kind:string,start:number}|null,
 *     countdown?:{kind:string,team:number,seconds:number}|null},
 *   lastRestart?:import('../contracts/index.mjs').Restart & {
 *     tick:number,t:number,otherTouched:boolean,dive?:number
 *   }|null
 * }} State
 */
/** @typedef {import('../contracts/index.mjs').Context & {disciplineEnabled?:boolean}} Context */

const delayable = r => r.kind === 'throw' || r.kind === 'goalKick'
// A released penalty needs no further placement, even on a restored snapshot.
const active = s => s.restart && !(s.restart.kind === 'penalty' && s.restart.released) &&
  (s.phase === 'kickoff' || s.phase === 'restart' ||
    (s.phase === 'shootout' && s.restart.kind === 'penalty'))
const end = (s,r) => s.phase === 'shootout' ? 1 : s.attack[r.team]
const zero = () => ({x:0,y:0,z:0})
const spot = r => ({kind:r.kind,team:r.team,pos:{...r.pos},takerId:r.takerId})

function announce(ctx,type,r,reason) {
  ctx.emit(type,{team:r.team,playerId:r.takerId,pos:{...r.pos},reason,restart:spot(r)})
}

function resetBall(s,r) {
  const y = r.kind === 'throw' ? 2.05 : r.kind === 'drop' ? 1.15 : 0.11
  Object.assign(s.ball,{pos:{...r.pos,y},vel:zero(),spin:zero(),heldBy:null})
}

/**
 * After an accepted substitution, refresh a prepared penalty before a
 * same-tick snapshot. B12 does not permit substitutions during a shootout.
 * @param {State} s
 * @returns {boolean} Whether a different keeper took over.
 */
export function refreshPenaltyKeeper(s) {
  const r = s.restart
  if (s.phase !== 'restart' || r?.kind !== 'penalty' || r.preparedTick == null || r.released) return false
  const previous = r.keeperId
  if (!assignPenaltyKeeper(s,r) || r.keeperId == null || r.keeperId === previous) return false
  const team = 1-r.team
  s.selected[team] = r.keeperId
  const changed = s.players.filter(p => p.id === previous || p.id === r.keeperId)
  const standIn = changed.find(p => p.id === previous)
  if (standIn) delete standIn.keeper
  // B12 substitutes the preview ID too when that outfielder comes off.
  /** @param {import('../contracts/index.mjs').Player} p */
  const alternate = p => p.team === team && p.id !== r.keeperId && available(s,p)
  if (!s.players.some(p => p.id === s.nextSelected[team] && alternate(p))) {
    s.nextSelected[team] = changed.find(alternate)?.id ?? s.players.find(alternate)?.id ?? ''
  }
  arrange(s,r,end(s,r),changed)
  return true
}

/**
 * Refresh after entry, before publishing the new squad.
 * @param {State} s
 * @param {string} [previousKeeperId] Effective keeper before the change.
 * @param {import('../contracts/index.mjs').Team} [team] Affected side, defaulting to the defending team.
 * @returns {boolean} Whether the keeper, taker or wall needed reassignment.
 */
export function refreshDefendingRestart(s,previousKeeperId,team) {
  const r = s.restart
  if (!r || !['stoppage','goal','kickoff','restart'].includes(s.phase)) return false
  // A dropped ball stays dead until it hits the ground. A substitution
  // during its descent can change the keeper entitled to receive it.
  if (r.released && !(s.phase === 'restart' && team === r.team && isAreaDrop(r))) return false
  if (team === r.team) return refreshTakingTeam(s,r,previousKeeperId)
  if (team !== undefined && team !== 1-r.team) return false
  if (r.kind === 'penalty') return refreshPenaltyKeeper(s)
  if (r.preparedTick != null && (r.kind === 'direct' || r.kind === 'indirect')) {
    return refreshFreeKickWall(s,previousKeeperId)
  }
  return refreshDefenders(s,r,previousKeeperId)
}

/**
 * Called before selection, commands and movement. Awarded restarts stay dormant
 * through stoppage, goal and countdown. A drop in flight must never be re-spotted.
 * @param {State} s
 * @param {Context} ctx
 */
export function prepareRestart(s,ctx) {
  const r = s.restart
  if (!r || !active(s)) return null
  const sign = end(s,r)
  const first = r.preparedTick == null
  if (first) {
    r.pos = mark(r.kind,r.pos,sign)
    if (s.phase === 'shootout') r.takerId = s.shootout.takerId
    s.offside = null
    // A replacement may be another throw for the very same team. Only the
    // preceding restart timer expires here, never advantage or pending cards.
    if (s.discipline?.delay) {
      s.discipline.delay = null
      if (s.discipline.countdown?.kind !== 'keeper') s.discipline.countdown = null
    }
  }
  // Keeper changes must not restart the taker's wind-up or the award clock.
  if (r.kind === 'penalty' && !assignPenaltyKeeper(s,r)) return null
  if (!first && isAreaDrop(r)) refreshTakingTeam(s,r)
  // An injury or dismissal can also promote a wall member to keeper.
  if (!first && r?.wall?.length) refreshFreeKickWall(s)
  const eligible = id => s.players.some(p => p.id === id && available(s,p))
  if (first || !eligible(r.takerId)) {
    // B12 alone can change a shoot-out rotation.
    if (s.phase === 'shootout' && !eligible(r.takerId)) return null
    if (!assign(s,r,sign)) return null
    delete r.charge
    if (first) {
      r.preparedTick = s.tick
      announce(ctx,'restart',r,'ready')
      if (r.kind === 'kickoff' || r.kind === 'penalty' || r.kind === 'indirect') {
        announce(ctx,'whistle',r,r.kind)
      }
    }
  }
  s.selected[r.team] = r.takerId
  if (r.keeperId) s.selected[1-r.team] = r.keeperId
  s.possession = r.kind === 'drop' ? null : r.team
  if (!r.released) resetBall(s,r)
  arrange(s,r,sign)
  receiverRun(s,r,ctx)
  return r
}

/**
 * Explicit referee signal. Repeated signals never extend a countdown.
 * @param {State} s
 * @param {Context} ctx
 */
export function signalDelay(s,ctx) {
  if (!active(s)) return false
  const r = s.restart
  if (!delayable(r) || r.released || r.taking || r.delaySignalled) return false
  r.delaySignalled = true
  // At the end of this tick. C10 owns the five seconds and any sanction.
  ctx.evidence.push({type:'delay',t:1})
  announce(ctx,'whistle',r,'unfairDelay')
  return true
}

function replace(s,r,ctx,reason) {
  const {kind,team} = r
  const next = {kind,team,pos:mark(kind,r.pos,s.phase === 'shootout' ? 1 : s.attack[team])}
  if (s.phase === 'shootout') next.takerId = r.takerId
  s.restart = next
  s.possession = null
  ctx.emit('restart',{reason,playerId:r.takerId,team,pos:{...next.pos},
    restart:{...next,pos:{...next.pos}}})
}

function delayExpired(s,r,ctx) {
  const signal = ctx.evidence.find(e => e.type === 'delay')
  if (signal) r.delaySignalled = true
  // At expiry prevent C04 from offering a late release. C10 returns the
  // decision after physics, C11 arbitrates it and only B12 changes sides.
  const delay = s.discipline?.delay
  return delay?.kind === r.kind && delay.team === r.team &&
    (s.tick-delay.start)*ctx.dt >= 5-1e-9
}

/**
 * After movement, before other contact planners. Only the taker's command can
 * release the ball. A pending contact may safely be replayed from a JSON snapshot.
 * @param {State} s
 * @param {Context} ctx
 */
export function executeRestart(s,ctx) {
  if (!active(s)) return null
  const r = s.restart
  if (r.preparedTick == null || r.executedTick === s.tick) return null
  r.executedTick = s.tick
  if (!s.players.some(p => p.id === r.takerId && available(s,p))) return null
  if (r.keeperId && !s.players.some(p => p.id === r.keeperId && available(s,p))) return null
  const sign = end(s,r)
  if (r.keeperId && !r.released) keeperInput(s,r,ctx)
  arrange(s,r,sign)
  if (r.kind === 'drop') {
    // Movement has finished. Do not let C04 turn an AI pass into an early
    // strike while the referee's drop is still above the grass.
    delete ctx.commands[r.takerId]
    if (!r.released) resetBall(s,r)
    r.released = true
    return null
  }
  if (r.released) return null
  r.taking = false
  if (delayable(r) && delayExpired(s,r,ctx)) {
    delete ctx.commands[r.takerId]
    return null
  }
  resetBall(s,r)
  const input = intent(s,r,sign,ctx)
  if (!input) {
    // Judge delay only after giving a legal release on this tick priority.
    if (delayable(r) && s.tick-r.preparedTick >= 480) signalDelay(s,ctx)
    return null
  }
  const planned = contact(s,r,input)
  ctx.contacts.push(planned)
  r.plannedTick = s.tick
  r.taking = true
  delete r.charge
  return planned
}

function grounded(ctx,s) {
  return ctx.path?.find(sample => sample.pos.y <= 0.11001)?.t ??
    (s.ball.pos.y <= 0.11001 ? 1 : null)
}

// Clip the segment to the goal lines before checking for movement inside
// the touchline. Near a corner both endpoints can be outside the field.
function crossesField(a,b) {
  const {halfLength,halfWidth} = pitch
  const dx = b.x-a.x
  let start = 0, finish = 1
  if (dx) {
    const left = (-halfLength-a.x)/dx
    const right = (halfLength-a.x)/dx
    start = Math.max(0,Math.min(left,right))
    finish = Math.min(1,Math.max(left,right))
    if (start > finish) return false
  } else if (Math.abs(a.x) > halfLength) return false
  const z0 = a.z + start*(b.z-a.z)
  const z1 = a.z + finish*(b.z-a.z)
  return Math.min(z0,z1) < halfWidth && Math.max(z0,z1) > -halfWidth
}

function throwEntered(s,r,ctx) {
  const releasedNow = r.origin.tick === s.tick
  const path = ctx.path ?? []
  let from = releasedNow ? r.pos : path[0]?.pos ?? s.ball.pos
  for (const {pos,t} of path) {
    if (releasedNow && t <= r.origin.t) continue
    if (crossesField(from,pos)) return true
    if (pos.y <= 0.11001) return false
    from = pos
  }
  return crossesField(from,s.ball.pos)
}

/**
 * After physics, before offside/foul/referee. C11 consumes lastRestart in touch
 * order (including the remainder of this tick). B12 owns scores and attempts.
 * @param {State} s
 * @param {Context} ctx
 */
export function confirmRestart(s,ctx) {
  if (!active(s)) return false
  const r = s.restart
  if (r.preparedTick == null) return false
  if (r.kind === 'drop') {
    if (!r.released) return false
    const ground = grounded(ctx,s)
    if (ctx.touches.some(t => ground == null || t.t < ground)) {
      replace(s,r,ctx,'dropTouchedEarly')
      return false
    }
    if (ground == null) return false
    r.origin = {tick:s.tick,t:ground}
  } else {
    if (!r.released && r.plannedTick !== s.tick) return false
    if (!r.released) {
      const touch = ctx.touches[0]
      if (!touch || touch.tick !== s.tick) return false
      if (r.kind === 'penalty' && touch.team !== r.team) {
        // A defender actually played the ball before the taker. A projected
        // position or a possible infringement alone never triggers a retake.
        if (r.taking) ctx.evidence.push({type:'penaltyRetake',reason:'encroachment',
          t:touch.t,playerId:touch.playerId})
        r.taking = false
        return false
      }
      if (touch.playerId !== r.takerId || touch.team !== r.team) {
        replace(s,r,ctx,'interference')
        return false
      }
      r.origin = {tick:touch.tick,t:touch.t}
      r.released = true
    }
    const ball = s.ball.pos
    if (r.kind === 'throw') {
      if (!throwEntered(s,r,ctx)) {
        if (grounded(ctx,s) != null) replace(s,r,ctx,'throwOutside')
        return false
      }
    } else if (distance(ball,r.pos) < 0.001) {
      replace(s,r,ctx,'stationary')
      return false
    } else if (r.kind === 'penalty' && (ball.x-r.pos.x)*end(s,r) <= 0) {
      // Commands always face forward. Reject an invalid physical delivery.
      replace(s,r,ctx,'invalidDelivery')
      return false
    }
  }
  // Finish the delivery before the live planner can offer another strike
  // on the departing ball. B03 counts recovery down in gameplay seconds.
  const taker = s.players.find(p => p.id === r.takerId)
  if (taker && r.kind !== 'drop') taker.recovery = Math.max(taker.recovery,0.2)
  s.lastRestart = {...spot(r),...r.origin,otherTouched:false}
  if (r.dive != null) s.lastRestart.dive = r.dive
  s.restart = null
  if (s.phase !== 'shootout') s.phase = 'live'
  announce(ctx,'restart',r,'taken')
  return true
}
