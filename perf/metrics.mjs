/** Ordinary median and nearest-rank p95. Empty captures have no percentiles.
 * @param {number[]} samples
 */
export function summarize(samples) {
  if (!samples.length) return null
  if (samples.some(x => !Number.isFinite(x) || x < 0)) throw new RangeError('Invalid sample')
  const xs = [...samples].sort((a, b) => a - b)
  const n = xs.length
  return {
    n, median: (xs[(n - 1) >> 1] + xs[n >> 1]) / 2,
    p95: xs[Math.ceil(n * 0.95) - 1], max: xs[n - 1],
    mean: xs.reduce((sum, x) => sum + x, 0) / n
  }
}

/** One tracker per match, fed in tick order. Keep only scalar evidence.
 * @returns {(state: import('../contracts/index.mjs').State) => object}
 */
export function createSceneTracker() {
  let team = null
  let turnover = -Infinity
  let corner = -Infinity
  let end = 0
  let period
  return s => {
    if (period !== s.period || s.phase !== 'live') {
      team = null
      turnover = corner = -Infinity
      period = s.period
    }
    if (s.restart?.kind === 'corner' && s.phase === 'restart') {
      corner = s.tick
      end = Math.sign(s.restart.pos.x)
    }
    if (s.phase === 'live' && s.possession != null) {
      if (team != null && team !== s.possession) turnover = s.tick
      team = s.possession
    }
    let inBox = 0
    let runners = 0
    const direction = team == null ? 0 : s.attack[team]
    for (const p of s.players) {
      if (p.red) continue
      if (p.pos.x * end >= 36 && Math.abs(p.pos.z) <= 20.16) inBox++
      if (p.team === team && p.vel.x * direction >= 5) runners++
    }
    const forward = s.ball.vel.x * direction
    const crowdedCorner = s.tick - corner <= 180 && inBox >= 8
    const fastCounter = s.tick - turnover <= 300 && runners >= 2 && forward >= 6
    return { crowdedCorner, fastCounter, inBox, runners, forward, phase: s.phase,
      cornerTick: Number.isFinite(corner) ? corner : null,
      turnoverTick: Number.isFinite(turnover) ? turnover : null,
      players: s.players.length, tick: s.tick, matchId: s.matchId, seed: s.seed }
  }
}
