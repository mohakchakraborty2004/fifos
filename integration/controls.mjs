import {liveStrikePower} from '../strike/index.mjs'

/**
 * Project only the cursor at the drawn position. The HUD still supplies
 * the authoritative player's head height and owns all match information.
 * @param {import('../contracts/index.mjs').State} state
 * @param {import('../contracts/index.mjs').State|null|undefined} sampled
 * @param {Team} seat
 * @param {(head:import('../contracts/index.mjs').V3)=>{x:number,y:number}|null} project
 * @returns {typeof project}
 */
export function cursorProjector(state,sampled,seat,project) {
  const id = state.selected[seat]
  if (!id || !sampled || sampled.matchId !== state.matchId || sampled.tick !== state.tick ||
      sampled.selected[seat] !== id) return project
  const player = sampled.players.find(p => p.id === id && p.team === seat && !p.red)
  if (!player) return project
  const {x,z} = player.pos
  return head => project({x,y:head.y,z})
}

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

/**
 * @typedef {import('../contracts/index.mjs').State & {
 *   restart:import('../restarts/index.mjs').PendingRestart|null
 * }} Frame
 * @typedef {import('../contracts/index.mjs').Team} Team
 */

/** Match the host's control window, including the first placement after
 * kickoff and a selected receiver taking a teammate's pass.
 * @param {Frame} a @param {Frame} b @param {Team} seat */
function sameWindup(a,b,seat) {
  const player = b.selected[seat]
  if (a.matchId !== b.matchId || a.period !== b.period || a.phase !== b.phase) return false
  const r = a.restart, next = b.restart
  // The first public placement can assign a different taker and already
  // report that taker's earned charge. Never carry a local timer across it.
  const assigning = r && r.kind !== 'penalty' && !r.takerId && r.preparedTick == null &&
    next?.preparedTick != null && next.takerId === player
  if (a.selected[seat] !== player && !assigning) return false
  if (r) return next && next.team === seat && r.kind === next.kind && !next.released &&
    (r.preparedTick == null || r.preparedTick === next.preparedTick) &&
    (next.takerId === player || (!next.takerId && next.preparedTick == null)) &&
    a.shootout?.attempt === b.shootout?.attempt
  return !next && !b.ball.heldBy && a.lastTouch?.team === b.lastTouch?.team &&
    (a.possession === b.possession || (a.possession === null && b.possession === seat &&
      b.lastTouch?.team === seat && b.lastTouch.playerId === player))
}

/** HUD only. A physical key can stay down across several control windows. */
export function createOnlineMeter() {
  /** @type {{frame:Frame,team:Team,action:string,seq:number,start:number,power:number}|undefined} */
  let hold
  function reset() {
    hold = undefined
    return 0
  }

  /** Check every accepted frame, even between input polls.
   * @param {Frame} state @param {Team} seat @param {number} ack */
  function confirm(state,seat,ack) {
    if (!hold || hold.team !== seat || !sameWindup(hold.frame,state,seat)) return reset()
    hold.frame = state
    const r = state.restart
    if (r && r.kind !== 'penalty') {
      // Only trust the charge alongside its own ACK. An earlier press of
      // the same key can still be in the snapshot after a new gesture.
      const aerial = hold.action === 'header' || hold.action === 'volley'
      const action = aerial && r.kind !== 'throw' ? 'shot' : hold.action
      hold.power = ack >= hold.seq && r.takerId === state.selected[seat] &&
        r.charge?.action === action ? r.charge.power : 0
    }
    return hold.power
  }

  /** @param {Frame} state @param {Team} seat
   * @param {import('../contracts/index.mjs').Command} command @param {number} now */
  function sample(state,seat,command,now) {
    const {action,edge,seq} = command
    const {phase,restart:r} = state
    const player = state.selected[seat]
    const live = phase === 'live' && !r && !state.ball.heldBy
    const taking = r && r.team === seat && r.kind !== 'drop' && !r.released &&
      (phase === 'kickoff' || phase === 'restart' || phase === 'shootout') &&
      (r.takerId === player || (!r.takerId && r.preparedTick == null))
    if (!player || (!live && !taking) || edge === 'release' || !liveStrikePower(action,1)) return reset()
    if (!hold || action !== hold.action || edge === 'press') {
      hold = {frame:state,team:seat,action,seq,start:now,power:0}
    }
    // Live and private penalty charges have no wire value. Estimate from
    // the first eligible send, never from time spent in the previous phase.
    if (live || r?.kind === 'penalty') {
      const held = Math.min(command.held, Math.max(0,now-hold.start)/1000)
      hold.power = chargePower(state,seat,{...command,held})
    }
    return hold.power
  }
  return {confirm,sample,reset}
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
