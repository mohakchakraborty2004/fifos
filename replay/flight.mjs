/** @typedef {import('../contracts/index.mjs').State & {eventSeq?:number}} Frame */
/** @typedef {import('../contracts/index.mjs').Ball} Ball */
/** @typedef {(ball:Ball, seconds:number, weather:string) => Ball} PredictFlight */

const HZ = 60
const FLOOR = 0.11 // B01 ball radius above level turf.
const fields = /** @type {const} */ (['pos', 'vel', 'spin'])
const axes = /** @type {const} */ (['x', 'y', 'z'])

/** @param {Ball} ball */
function free(ball) {
  return ball?.heldBy == null && ball?.pos?.y >= FLOOR &&
    fields.every(key => axes.every(axis => Number.isFinite(ball[key]?.[axis])))
}

/**
 * B02's free-flight solver includes turf, but excludes players, posts and nets.
 * As in C01, require all nine endpoint components to agree over at most two
 * replication intervals. Recheck on rewinds and selection switches since a
 * change of controlled player alone does not interrupt the ball path.
 * @param {Frame} a
 * @param {Frame} b
 * @param {number} tick
 * @param {Set<number>} eventTicks Includes accepted envelopes lost from snapshots.
 * @param {PredictFlight} predictFlight
 * @returns {Ball|undefined}
 */
export function flightView(a, b, tick, eventTicks, predictFlight) {
  const ticks = b.tick - a.tick
  if (!(a.tick < tick && tick < b.tick) || !Number.isSafeInteger(ticks) || ticks > 6) return
  if (a.phase !== 'live' || b.phase !== 'live' || a.restart || b.restart ||
      a.matchId !== b.matchId || a.seed !== b.seed || a.period !== b.period ||
      a.score.some((score, i) => score !== b.score[i] || a.attack[i] !== b.attack[i]) ||
      a.possession !== b.possession || a.eventSeq !== b.eventSeq ||
      (b.lastTouch && b.lastTouch.tick > a.tick) ||
      JSON.stringify(a.lastTouch) !== JSON.stringify(b.lastTouch)) return

  const weather = a.settings.weather
  if (weather !== b.settings.weather || !['dry', 'wet', 'rain'].includes(weather) ||
      !free(a.ball) || !free(b.ball) || (a.ball.pos.y === FLOOR && a.ball.vel.y <= 0)) return
  for (let i = 1; i <= ticks; i++) if (eventTicks.has(a.tick + i)) return

  const end = predictFlight(structuredClone(a.ball), ticks / HZ, weather)
  if (!free(end) || !fields.every(key => axes.every(axis =>
    Math.abs(end[key][axis] - b.ball[key][axis]) <= 1e-8))) return
  const pose = predictFlight(structuredClone(a.ball), (tick - a.tick) / HZ, weather)
  if (free(pose)) return {pos: {...pose.pos}, vel: {...pose.vel}, spin: {...pose.spin}}
}
