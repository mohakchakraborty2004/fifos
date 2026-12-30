/** @typedef {import('../contracts/index.mjs').Touch} Touch */
/** @typedef {import('../contracts/index.mjs').State} State */
/** @typedef {import('../contracts/index.mjs').V3} V3 */
/** @typedef {Pick<Touch,'tick'|'playerId'|'t'>} SplitTouch */

/** @param {SplitTouch} h */
const impact = h => h.tick - 1 + h.t

/** @param {SplitTouch} a @param {SplitTouch} b */
const same = (a,b) => a.tick===b.tick && a.playerId===b.playerId && a.t===b.t

// Sync verifies the rolling segments and clearance. Its marker is the only
// permission to defer an accepted kick. Keep at most one undisplayed pass.
export function createSplit() {
  /** @type {Touch | undefined} */
  let pending
  /** @type {{touch:Touch, now:number} | undefined} */
  let playing
  /** @type {number | undefined} */
  let last
  let start = 0, end = 0, shown = 0, consumed = -Infinity
  let match = '', actor = '', period = 0, remote = false

  /** @param {import('../contracts/index.mjs').Player & {predictedKick?:unknown}} p
   * @param {State} s @param {boolean} reset @param {number|undefined} pose
   * @param {number|undefined} ball @param {boolean} selected
   * @param {SplitTouch|undefined} marker */
  function begin(p,s,reset,pose,ball,selected,marker) {
    remote = Number.isFinite(pose) && Number.isFinite(ball) && !selected && !p.predictedKick &&
      s.phase==='live' && !s.restart && !s.ball.heldBy && !p.red
    const changed = match!==s.matchId || actor!==p.id || period!==s.period
    const cut = reset || changed || (last!==undefined && ball!==undefined && (ball<last || ball-last>12))
    if (changed) {
      consumed = -Infinity
      match = s.matchId
      actor = p.id
      period = s.period
    } else if (pending && (!remote || cut)) consumed = Math.max(consumed,impact(pending))
    if (!remote || cut) {
      pending = playing = last = undefined
    }
    if (!remote || ball===undefined) return
    start = last ?? ball
    end = last = ball
    const h = s.lastTouch
    const next = marker && h && same(marker,h) && h.kind==='pass' && h.playerId===p.id &&
      h.tick<=s.tick && h.pos && Number.isFinite(h.t) && h.t>=0 && h.t<=1 ? h : undefined
    // A replacement or cancellation must also retire the copy in s.events.
    if (pending && (!next || !same(next,pending) || next.foot!==pending.foot)) {
      consumed = Math.max(consumed,impact(pending))
      pending = undefined
    }
    if (next && !pending && impact(next)>consumed) {
      if (impact(next)>start) pending = next
      else consumed = impact(next) // cold restore already past the strike
    }
  }

  /** @param {number} fraction @param {number} step Movement ticks in this substep. */
  function advance(fraction,step) {
    if (last===undefined) return
    shown = fraction===1 ? end : start+(end-start)*fraction
    // After crossing, follow the player's clock even if the ball changes hands.
    if (playing) {
      playing.now += Math.max(0,step)
      if (playing.now-impact(playing.touch)>30) playing = undefined
    }
    if (pending && impact(pending)<=shown) {
      consumed = impact(pending)
      playing = {touch:pending,now:shown}
      pending = undefined
    }
  }

  /** @param {Touch | import('../contracts/index.mjs').Event | null} event */
  function select(event) {
    if (event?.kind==='pass' && event.t!==undefined) {
      if (event.tick-1+event.t<=consumed || (pending && event.tick===pending.tick && event.t===pending.t)) event=null
    }
    if (playing && event && event.tick>playing.touch.tick) playing = undefined
    return playing?.touch ?? event
  }

  // Fill a skipped draw from the previous displayed centre to the current
  // centre, stopping at the known impact if the ball has already departed.
  /** @param {Pick<State['ball'],'pos'|'vel'|'heldBy'>} out
   * @param {V3} prior @param {State} s @param {number} fraction */
  function approach(out,prior,s,fraction) {
    if (!pending) return false
    const hit = impact(pending)
    const to = end>hit ? pending.pos : s.ball.pos
    const weight = end>hit ? (shown-start)/(hit-start) : fraction
    out.heldBy = null
    for (const axis of /** @type {const} */ (['x','y','z'])) {
      out.pos[axis] = prior[axis]+(to[axis]-prior[axis])*weight
    }
    return true
  }
  return {begin,advance,select,approach,
    get now() { return playing?.now },
    get pending() { return pending },
    get remote() { return remote }}
}
