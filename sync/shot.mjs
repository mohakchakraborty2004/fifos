import { predictFlight } from '../ball/index.mjs'

/** @typedef {import('../contracts/index.mjs').State} State */
/** @typedef {import('../contracts/index.mjs').Event} MatchEvent */
/** @typedef {import('../contracts/index.mjs').V3} V3 */
/** @typedef {Pick<State,'tick'|'ball'|'selected'> & {weather?:string}} Frame */
/** @typedef {MatchEvent & {kind:'shot'|'dribble',pos:V3,t:number}} Hit */
/** @typedef {{from:number,to:number,hits:Hit[],old:State['ball'],end:State['ball'],
 *   begun?:boolean,cancelled?:boolean,finishAt?:number}} Shot */

const contacts = new Set(['kick', 'touch', 'tackle', 'save', 'net', 'post'])
const fields = /** @type {const} */ (['pos', 'vel', 'spin'])
const axes = /** @type {const} */ (['x', 'y', 'z'])

/** @param {Hit} e */
const instant = e => e.tick - 1 + e.t

/** @param {MatchEvent} e @returns {e is Hit} */
function validHit(e) {
  const pos = e.pos
  return e.type === 'kick' && (e.kind === 'shot' || e.kind === 'dribble') &&
    typeof e.id === 'string' && !!e.id && Number.isSafeInteger(e.tick) &&
    typeof e.t === 'number' && e.t >= 0 && e.t <= 1 &&
    !!pos && typeof pos === 'object' && 'y' in pos && axes.every(k => Number.isFinite(pos[k]))
}

// At the confirmed endpoint, check closest relative approach for nine
// ticks. A keeper can reach beyond the ordinary player clearance.
/** @param {State} s @param {string} shooter */
function clear(s, shooter) {
  const { pos, vel } = s.ball
  for (const p of s.players) {
    if (p.id === shooter || p.red) continue
    const x = p.pos.x - pos.x, z = p.pos.z - pos.z
    const vx = vel.x - p.vel.x, vz = vel.z - p.vel.z
    const t = Math.min(.15, Math.max(0, (x * vx + z * vz) / (vx * vx + vz * vz || 1)))
    const distance = Math.hypot(x - vx * t, z - vz * t)
    if (!(distance - (p.position === 'GK' ? 1.5 : 0) > 1.6)) return false
  }
  return true
}

/** One confirmed 20 Hz interval, optionally with a colocated first touch.
 * @param {Frame} a @param {State} s @returns {Shot|undefined} */
export function confirmedShot(a, s) {
  const h = s.lastTouch
  if (h?.kind !== 'shot' || s.tick !== a.tick + 3 || s.phase !== 'live' || s.restart ||
      !a.weather || a.weather !== s.settings.weather || a.ball.heldBy || s.ball.heldBy ||
      a.ball.pos.y > .111 || !(Math.hypot(a.ball.vel.x, a.ball.vel.z) > 1) ||
      !h.playerId || (h.team !== 0 && h.team !== 1) ||
      s.selected[h.team] !== h.playerId || a.selected[h.team] !== h.playerId) return

  const hits = s.events.filter(e => e?.tick > a.tick && e.tick <= s.tick && contacts.has(e.type))
  if (!hits.length || hits.length > 2 || !hits.every(validHit) ||
      hits.some(e => e.playerId !== h.playerId || e.team !== h.team || !e.id.startsWith(s.matchId))) return
  const shot = hits[hits.length - 1], first = hits[0]
  if (shot.kind !== 'shot' || shot.tick !== h.tick || shot.t !== h.t ||
      axes.some(k => shot.pos[k] !== h.pos?.[k]) || shot.foot !== h.foot) return
  if (hits.length === 2 && (first.kind !== 'dribble' || first.id === shot.id ||
      instant(first) > instant(shot) || Math.hypot(first.pos.x - h.pos.x, first.pos.z - h.pos.z) >= .005)) return
  if (!clear(s, h.playerId)) return
  return { from: a.tick, to: s.tick, hits, old: a.ball, end: s.ball }
}

/** Reliable events may arrive between draws, including at a held cursor.
 * @param {Shot} shot @param {State} out */
function conflict(shot, out) {
  let count = 0
  for (const e of out.events) {
    if (e.tick <= shot.from || !contacts.has(e.type)) continue
    const h = shot.hits.find(hit => hit.id === e.id)
    if (!h || !validHit(e) || e.kind !== h.kind || e.playerId !== h.playerId ||
        e.team !== h.team || e.tick !== h.tick || e.t !== h.t || e.foot !== h.foot ||
        axes.some(k => e.pos[k] !== h.pos[k])) return true
    count++
  }
  return count !== shot.hits.length
}

/** Never start past the strike. Report the first crossing of B and repeats
 * of that exact cursor. A cancelled cue cannot rearm on a subsequent draw.
 * @param {Shot} shot @param {State} out @param {number} tick @param {number} step
 * @param {boolean} cut @returns {import('./presentation.mjs').Trace|undefined} */
export function traceShot(shot, out, tick, step, cut) {
  if (shot.cancelled) return
  if (cut || out.restart || !Number.isFinite(step) || step < 0 || step > 2.25 ||
      (!shot.begun && (tick > instant(shot.hits[0]) || shot.to - tick > 9.00001 ||
        out.tick > shot.to + 6)) || conflict(shot, out)) {
    shot.cancelled = true
    return
  }
  shot.begun = true
  const end = tick >= shot.to - 1e-6
  if (end) shot.finishAt = tick
  return { end, events: shot.hits.map(h => ({ id: h.id, kind: h.kind, age: tick - instant(h) })) }
}

/** Piecewise interpolation through confirmed points only. Before the
 * bracket, use free rolling motion only if all endpoint components agree.
 * @param {Shot} shot @param {State['ball']} ball @param {number} tick
 * @param {Frame} a @param {Frame} b */
export function drawShot(shot, ball, tick, a, b) {
  if (tick >= shot.to || tick < a.tick) return false
  if (tick < shot.from) {
    const expected = predictFlight(a.ball, (b.tick - a.tick) / 60, a.weather)
    if (!fields.every(k => axes.every(j => Math.abs(expected[k][j] - b.ball[k][j]) < 1e-8))) return false
    Object.assign(ball, predictFlight(a.ball, (tick - a.tick) / 60, a.weather))
    return true
  }
  let start = shot.from, stop = shot.to
  let left = shot.old.pos, right = shot.end.pos
  for (const hit of shot.hits) {
    const at = instant(hit)
    if (tick < at) {
      stop = at
      right = hit.pos
      break
    }
    start = at
    left = hit.pos
  }
  const w = (tick - start) / (stop - start)
  for (const k of axes) ball.pos[k] = left[k] + w * (right[k] - left[k])
  const source = tick < instant(shot.hits[0]) ? predictFlight(shot.old, (tick - shot.from) / 60, b.weather)
    : tick < instant(shot.hits[shot.hits.length - 1]) ? undefined : shot.end
  ball.vel = source ? { ...source.vel } : { x: 0, y: 0, z: 0 }
  ball.spin = source ? { ...source.spin } : { x: 0, y: 0, z: 0 }
  return true
}
