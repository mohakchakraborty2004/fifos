import { readPresentation } from '../sync/presentation.mjs'

/**
 * @typedef {import('../contracts/index.mjs').State} State
 * @typedef {import('../contracts/index.mjs').V3} V3
 * @typedef {import('../contracts/index.mjs').Event & {
 *   kind:string, foot:'L'|'R', t:number, pos:V3, contactPoint:V3
 * }} Kick
 * @typedef {NonNullable<ReturnType<typeof readPresentation>>} Presentation
 * @typedef {{events:Kick[], end:boolean, time:number, phase:'tracking'|'recovering'|'aborting', abortAt?:number}} Path
 */

/** @param {Kick} e */
function timeOf(e) {
  return e.tick - 1 + e.t
}

/** @param {V3|{x:number,z:number}|undefined} v */
function finite(v) {
  return v && 'y' in v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)
}

/** Resolve the complete ordered set, including a trap before a shot.
 * A later lastTouch alone cannot identify a presented segment.
 * @param {State} s @param {string} actor @param {Presentation} sample
 */
function resolve(s, actor, {ballTick,trace}) {
  if (!trace?.events.length) return
  /** @type {Kick[]} */
  const events = []
  for (const tag of trace.events) {
    const e = s.events.find(item => item.id === tag.id)
    if (!e || e.playerId !== actor || e.type !== 'kick' || e.kind !== tag.kind ||
        !Number.isInteger(e.tick) || e.tick > s.tick || !(e.foot === 'L' || e.foot === 'R') ||
        !finite(e.pos) || !finite(e.contactPoint) || e.t == null ||
        !(e.t >= 0 && e.t <= 1) || !Number.isFinite(tag.age) ||
        Math.abs(ballTick - (e.tick - 1 + e.t) - tag.age) > 1e-5) return
    const kick = /** @type {Kick} */ (e)
    if (events.length && timeOf(kick) <= timeOf(events[events.length-1])) return
    events.push(kick)
  }
  return events
}

/** @param {V3} a @param {V3} b */
function samePoint(a,b) {
  return a.x===b.x && a.y===b.y && a.z===b.z
}

/** @param {Kick[]} a @param {Kick[]} b */
function sameSegment(a,b) {
  return a.length===b.length && a.every((e,i) => {
    const h=b[i]
    return e.id===h.id && e.kind===h.kind && e.foot===h.foot && e.tick===h.tick &&
      e.t===h.t && samePoint(e.pos,h.pos) && samePoint(e.contactPoint,h.contactPoint)
  })
}

/** Live only. One confirmed segment per athlete, then one bounded release.
 * The authoritative tick still owns all other actions.
 * @param {typeof readPresentation} [read]
 */
export function createShotClock(read=readPresentation) {
  /** @type {Path | undefined} */
  let path
  /** @type {number|undefined} */
  let cursor
  /** @type {number|undefined} */
  let period
  let retired = -1

  /** @param {State} s @param {string} actor @param {boolean} live
   * @param {boolean} cut @param {boolean} switched @param {boolean} canTransfer
   * @param {number|undefined} activeTick
   */
  function update(s,actor,live,cut,switched,canTransfer,activeTick) {
    const sample = live ? read(s) : undefined
    const from = cursor
    const old = path
    const changed = period !== s.period
    period = s.period
    cursor = Number.isFinite(sample?.ballTick) ? sample?.ballTick : undefined
    if (cut || changed || !sample || cursor==null || from==null || cursor<from) {
      retired = -1
      path = undefined
      return
    }
    if (!old && !sample.trace) return
    const now = cursor
    // A later tackle, block or post can snap the ball clock forward
    // while the player clock remains continuous. A fresh rig would
    // read the old strike from the retained event list a second time.
    // End the cue and let the free ankle settle on the player clock.
    if (now-from>2.25) {
      if (!old) return
      retired = Math.max(retired,old.events[old.events.length-1].tick)
      path = undefined
      return {path,from,now,transfer:false,first:false,release:true,abort:false}
    }
    const events = resolve(s,actor,sample)
    const previous = old?.events.find(e=>e.tick===activeTick)
    const continued = old?.phase==='tracking' && events && sameSegment(old.events,events)
    const transfer = Boolean(switched && canTransfer && continued && previous)
    if (switched && !transfer) {
      path = undefined
      return
    }
    if (events && events[0].tick > retired) {
      // A replacement or a cold start past the impact uses normal motion.
      if ((old && !continued) || (!old && now>timeOf(events[0]))) {
        path = undefined
        return
      }
      path = {events,end:sample.trace?.end===true,time:now,phase:'tracking'}
    } else if (old && previous) {
      // The first missing sample can already contain a rebound. Only
      // the last displayed age tells whether a strike actually happened.
      if (old.phase==='tracking') {
        retired = old.events[old.events.length-1].tick
        const abort = !old.end && old.time < timeOf(previous)
        path = {events:[previous],time:now,end:old.end,
          phase:abort?'aborting':'recovering',abortAt:abort?old.time:undefined}
      }
      const superseded = s.events.some(e=>e.playerId===actor && e.tick>retired && e.tick<=s.tick &&
        (e.type==='kick'||e.type==='touch'||e.type==='save'||e.type==='tackle'))
      if (superseded || now-timeOf(previous)>=24 ||
          (path?.abortAt!=null && now-path.abortAt>10)) path=undefined
    } else path=undefined
    if (!path && !old) return
    return {path,from,now,transfer,first:!old,
      release:!!old && !path, abort:path?.phase==='aborting' && old?.phase==='tracking'}
  }

  return {update, get cursor(){return cursor}, get retired(){return retired}}
}

/** Begin a confirmed approach once. A second touch close behind the
 * first waits for the trapping foot to get to the ball.
 * @param {Path} path @param {number} time */
export function shotAt(path,time) {
  return path.events.findLast((event,i) => {
    const lead = i===0 ? 10 : event.tick-path.events[i-1].tick<3 ? .45 : 1.2
    return time >= timeOf(event)-lead
  })
}
