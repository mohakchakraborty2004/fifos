import { pitch } from '../pitch/index.mjs'

/** @typedef {import('../contracts/index.mjs').State} State */
/** @typedef {import('../contracts/index.mjs').Ball} Ball */
/** @typedef {import('../contracts/index.mjs').V3} V3 */
/** @typedef {Pick<State,'tick'|'players'|'selected'|'ball'|'lastTouch'> & {weather?:string}} Frame */
/** @typedef {Pick<import('../contracts/index.mjs').Touch,'playerId'|'tick'|'t'>} SplitTouch */
/** @typedef {{touch:SplitTouch, start:number, end:number, hit:number, pos:V3, eventId:string, crossing?:number}} Pass */

const clearance = .28 + pitch.ballRadius
const floor = pitch.ballRadius - pitch.colliders.ground.constant

/** @param {Ball} b */
function rolling(b) {
  return b.heldBy == null && b.pos.y === floor && b.vel.y === 0 &&
    [b.pos, b.vel, b.spin].every(v => Number.isFinite(v?.x) && Number.isFinite(v?.z) && Number.isFinite(v?.y))
}

// Both short legs must agree with the corresponding measured velocity.
// Allow 2 cm for rolling deceleration over at most 50 ms.
/** @param {Ball} b @param {V3} pos @param {number} ticks */
function reaches(b, pos, ticks) {
  return Math.hypot(b.pos.x + b.vel.x * ticks / 60 - pos.x,
    b.pos.z + b.vel.z * ticks / 60 - pos.z) <= .02
}

/**
 * Use conservative swept bounds. Reject even a possible overlap between
 * the two legs and a player's path (28 cm body plus ball radius).
 * @param {Frame} a @param {Frame} b @param {V3} pos @param {State} [displayed]
 */
function clear(a, b, pos, displayed) {
  const u = a.ball.pos, v = b.ball.pos
  const left = Math.min(u.x, v.x, pos.x)
  const right = Math.max(u.x, v.x, pos.x)
  const back = Math.min(u.z, v.z, pos.z)
  const front = Math.max(u.z, v.z, pos.z)
  const players = displayed?.players ?? b.players
  return a.players.length === players.length && players.every(p => {
    const old = displayed ? p : a.players.find(q => q.id === p.id)
    if (!old || old.red !== p.red) return false
    const dx = Math.max(0, left - Math.max(old.pos.x, p.pos.x), Math.min(old.pos.x, p.pos.x) - right)
    const dz = Math.max(0, back - Math.max(old.pos.z, p.pos.z), Math.min(old.pos.z, p.pos.z) - front)
    return p.red || dx * dx + dz * dz > clearance * clearance
  })
}

/** Only an isolated unselected ground pass may stay on the player cursor.
 * @param {Frame} a @param {State} b @returns {Pass|undefined} */
export function groundPass(a, b) {
  const h = b.lastTouch
  if (!h || h.kind !== 'pass' || !h.deliberate || h.save || (h.foot !== 'L' && h.foot !== 'R') ||
      h.pos?.y !== floor || !Number.isFinite(h.t) ||
      !Number.isSafeInteger(h.tick) || h.t < 0 || h.t > 1 ||
      !a.weather || b.phase !== 'live' || b.restart || b.settings?.weather !== a.weather ||
      b.tick - a.tick > 3 || a.selected.includes(h.playerId) ||
      a.selected.some((id, i) => id !== b.selected[i]) ||
      !b.players.some(p => p.id === h.playerId && !p.red && p.team === h.team) ||
      !rolling(a.ball) || !rolling(b.ball)) return
  const hit = h.tick - 1 + h.t
  if (hit <= a.tick || hit >= b.tick || !reaches(a.ball, h.pos, hit - a.tick) ||
      !reaches(b.ball, h.pos, hit - b.tick) || !clear(a, b, h.pos)) return
  const evidence = b.events.filter(e => e.tick > a.tick && e.tick <= b.tick)
  const e = evidence[0]
  if (evidence.length !== 1 || !e || e.type !== 'kick' || e.kind !== h.kind ||
      e.playerId !== h.playerId || e.team !== h.team ||
      e.tick !== h.tick || e.t !== h.t || e.foot !== h.foot || e.pos?.x !== h.pos.x ||
      e.pos.z !== h.pos.z || !('y' in e.pos) || e.pos.y !== floor) return
  const { playerId, tick, t } = h
  return { touch: { playerId, tick, t }, start: a.tick, end: b.tick, hit, pos: h.pos, eventId: e.id }
}

/** A predicted local can step into an otherwise clear bracket.
 * @param {State} out @param {Frame} a @param {Frame} b @param {Pass} pass */
export function obstructed(out, a, b, pass) {
  // At a cursor tie the preceding bracket still owns the endpoint.
  // Rolling approach motion is linear, so check the entire segment
  // against the displayed roots without including empty box corners.
  // Keep the conservative bounds for the split itself and other motion.
  if (b.tick <= pass.start && rolling(a.ball) && rolling(b.ball)) {
    const u = a.ball.pos, v = b.ball.pos
    const dx = v.x - u.x, dz = v.z - u.z
    const lengthSq = dx * dx + dz * dz
    return a.players.length !== out.players.length || out.players.some(p => {
      if (p.red) return false
      const x = p.pos.x - u.x, z = p.pos.z - u.z
      const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, (x * dx + z * dz) / lengthSq))
      return Math.hypot(x - dx * t, z - dz * t) <= clearance
    })
  }
  const pos = b.tick === pass.end ? pass.pos : b.ball.pos
  return !clear(a, b, pos, out)
}

/** Split at the confirmed centre, never the boot's surface point. Keep
 * velocity and spin on their own side of the impulse.
 * @param {Pass} pass @param {Frame} a @param {Frame} b @param {number} tick @param {Ball} out */
export function drawPass(pass, a, b, tick, out) {
  const before = tick < pass.hit
  const source = before ? a.ball : b.ball
  const start = before ? a.ball.pos : pass.pos
  const end = before ? pass.pos : b.ball.pos
  const k = before ? (tick - a.tick) / (pass.hit - a.tick) : (tick - pass.hit) / (b.tick - pass.hit)
  for (const axis of /** @type {const} */ (['x', 'y', 'z'])) {
    out.pos[axis] = k === 1 ? end[axis] : start[axis] + (end[axis] - start[axis]) * k
  }
  Object.assign(out.vel, source.vel)
  Object.assign(out.spin, source.spin)
}
