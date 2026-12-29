import { predictFlight } from '../ball/index.mjs'
import { pitch } from '../pitch/index.mjs'

/** @typedef {import('../contracts/index.mjs').Ball} Ball */
/** @typedef {import('../contracts/index.mjs').State} State */
/** @typedef {Pick<State,'tick'|'ball'|'lastTouch'> & {weather?:string}} Frame */

const floor = pitch.ballRadius - pitch.colliders.ground.constant
const fields = /** @type {const} */ (['pos', 'vel', 'spin'])
const axes = /** @type {const} */ (['x', 'y', 'z'])

/** @param {Ball} ball */
function free(ball) {
  return ball.heldBy == null && ball.pos?.y >= floor &&
    fields.every(key => axes.every(axis => Number.isFinite(ball[key]?.[axis])))
}

/**
 * Allow one missing 20 Hz frame. Require the same B02 solver to reproduce
 * all nine endpoint components, including the direction after turf impact.
 * Weather is supplied only for live frames outside restarts.
 * @param {Frame} a @param {Frame} b
 */
function matches(a, b) {
  const ticks = b.tick - a.tick
  if (!Number.isSafeInteger(ticks) || ticks < 1 || ticks > 6 ||
      !a.weather || a.weather !== b.weather || !['dry', 'wet', 'rain'].includes(a.weather) ||
      (a.ball.pos.y === floor && a.ball.vel.y <= 0) || !free(a.ball) || !free(b.ball) ||
      (b.lastTouch && b.lastTouch.tick > a.tick) ||
      JSON.stringify(a.lastTouch) !== JSON.stringify(b.lastTouch)) return false

  const end = predictFlight(a.ball, ticks / 60, a.weather)
  return fields.every(key => axes.every(axis => Math.abs(end[key][axis] - b.ball[key][axis]) <= 1e-8))
}

/**
 * Memoize one verdict per playout buffer, retaining no snapshots or poses.
 * Accepted ticks strictly increase within a buffer. Recheck event evidence
 * even on a repeated draw since reliable notifications can arrive late.
 */
export function createFlight() {
  let checked = -1
  let verified = false

  /** @param {Frame} a @param {Frame} b @param {number} tick @param {State} out */
  function apply(a, b, tick, out) {
    if (!Number.isFinite(tick) || tick < a.tick || tick > b.tick) return false
    if (checked !== b.tick) {
      checked = b.tick
      verified = matches(a, b)
    }
    if (!verified) return false
    if (out.events.some(event => event.tick > a.tick && event.tick <= b.tick)) {
      verified = false
      return false
    }
    const pose = predictFlight(a.ball, (tick - a.tick) / 60, a.weather)
    if (!free(pose)) return false
    Object.assign(out.ball, pose)
    return true
  }

  return { apply, reset() { checked = -1 } }
}
