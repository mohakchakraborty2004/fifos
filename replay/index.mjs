/** @typedef {import('../contracts/index.mjs').State} State */

const HZ = 60
const LOOKBACK = 150 // 2.5 seconds, leaving room for the goal in a 3 s hold.
const FRAME_TICKS = 3 // Show the final decision for one 20 Hz snapshot interval.

/**
 * Feed decoded, authoritative snapshots to record, including during playback.
 * Render sample(nowMs) ?? liveState. A phase change always wins over local time.
 * @param {{send:(message:{v:1,type:'skip'})=>void, seat:0|1}} options
 */
export function createReplay({ send, seat }) {
  /** @type {State[]} */
  let history = []
  /** @type {State[] | null} */
  let clip = null
  /** @type {State | undefined} */
  let latest
  /** @type {Set<string>} */
  const retired = new Set()
  let startMs = null
  let voted = false
  let disposed = false

  /** @param {State} s */
  function record(s) {
    if (disposed || retired.has(s.matchId)) return
    if (latest && latest.matchId !== s.matchId) {
      retired.add(latest.matchId)
      history = []
      latest = undefined
    }
    if (latest && s.tick <= latest.tick) return

    const entering = latest?.phase !== s.phase || latest.period !== s.period
    if (entering) {
      clip = null
      voted = false
    }
    if (latest?.period !== s.period || (entering && s.phase === 'live')) history = []
    latest = structuredClone(s)
    if (s.phase !== 'live' && s.phase !== 'goal' && s.phase !== 'stoppage') {
      history = []
      return
    }

    while (history.length && history[0].tick < s.tick - LOOKBACK) history.shift()
    history.push(latest)
    if (!entering || history.length < 2 || s.phase === 'live') return

    // A save or post can rebound into play. Only replay it during a stoppage.
    if (s.phase === 'stoppage' && !history.some(frame => frame.events.some(event =>
      event.tick >= history[0].tick && (event.type === 'post' || event.type === 'save')
    ))) return

    // Pin the original frames even as later snapshots age out of the window.
    clip = history.slice()
    startMs = null
  }

  /**
   * Hold the preceding snapshot across gaps. Never simulate a missing contact
   * or interpolate across a rebound. The caller owns the returned copy.
   * @param {number} nowMs Monotonic presentation time in milliseconds.
   * @returns {State|null}
   */
  function sample(nowMs) {
    if (!clip || !Number.isFinite(nowMs)) return null
    startMs ??= nowMs
    // Allow a microsecond of clock roundoff at 1/60 s boundaries.
    const tick = clip[0].tick + (nowMs - startMs + 0.001) * HZ / 1000
    if (tick >= clip[clip.length - 1].tick + FRAME_TICKS) {
      clip = null
      return null
    }
    return structuredClone(clip.findLast(frame => frame.tick <= tick) ?? clip[0])
  }

  function skip() {
    clip = null
    if (latest?.phase !== 'goal' || voted || (seat !== 0 && seat !== 1)) return
    voted = true
    send({ v: 1, type: 'skip' })
  }

  function dispose() {
    disposed = true
    clip = null
    latest = undefined
    history = []
    retired.clear()
  }

  return { record, sample, skip, dispose }
}

// Server-side only. B05 mutates a stable state object for the match's lifetime.
// Keep ballots private and independent of the replicated, plain JSON state.
/** @type {WeakMap<State, {key:string, mask:number}>} */
const ballots = new WeakMap()

/**
 * Call with the authenticated seat. True exactly once per goal, on consensus.
 * Lifecycle may then end its goal hold early using its normal restart path.
 * @param {State} s
 * @param {0|1} seat
 * @returns {boolean}
 */
export function voteSkip(s, seat) {
  if (s.phase !== 'goal' || (seat !== 0 && seat !== 1)) return false
  const key = JSON.stringify([s.matchId, s.period, ...s.score])
  const prior = ballots.get(s)
  const mask = prior?.key === key ? prior.mask : 0
  const bit = 1 << seat
  if (mask & bit) return false
  ballots.set(s, { key, mask: mask | bit })
  return (mask | bit) === 3
}
