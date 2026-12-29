/** @typedef {import('../contracts/index.mjs').State} State */

const HZ = 60
const LOOKBACK = 150 // 2.5 seconds, leaving room for the goal in a 3 s hold.
const FRAME_TICKS = 3 // Show the final decision for one 20 Hz snapshot interval.
const CLOSE_MARGIN = 12 // 0.2 s on either side of contact within B12's 0.5 s stoppage.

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
    // C01 can confirm a B05 forfeit at the current, already recorded tick.
    if (latest && (s.tick < latest.tick || (s.tick === latest.tick && s.phase !== 'fulltime'))) return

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

    // Pin the original frames even as later snapshots age out of the window.
    if (s.phase === 'stoppage') {
      // The goal lookback would often end before the save was shown. Use the
      // latest impact tick, even when its event persists across many packets.
      let impact = -Infinity
      for (const frame of history) {
        for (const event of frame.events) {
          if (event.type === 'post' || event.type === 'save') impact = Math.max(impact, event.tick)
        }
      }
      if (impact < history[0].tick) return
      const frames = history.filter(frame => Math.abs(frame.tick - impact) <= CLOSE_MARGIN)
      if (!frames.some(frame => frame.tick >= impact)) return
      clip = frames
    } else {
      clip = history.slice()
    }
    startMs = null
  }

  /**
   * Hold the preceding snapshot across gaps. Never simulate a missing contact
   * or interpolate across a rebound. The caller owns the returned copy.
   * @param {number} nowMs Presentation time in ms. May seek within an active clip.
   * @returns {State|null}
   */
  function sample(nowMs) {
    if (!clip || !Number.isFinite(nowMs)) return null
    // Compare presentation deadlines directly. Rounding elapsed time up can
    // expose the next frame's impact before its actual onset.
    const firstMs = startMs ??= nowMs
    const firstTick = clip[0].tick
    /** @param {number} tick */
    const timeAt = tick => firstMs + (tick - firstTick) * 1000 / HZ
    // A save and whistle can share a tick. Hold that last frame long enough
    // to see the contact, still yielding immediately on an actual restart.
    const end = latest?.phase === 'stoppage' ? firstTick + 2 * CLOSE_MARGIN
      : clip[clip.length - 1].tick
    if (nowMs >= timeAt(end + FRAME_TICKS)) {
      clip = null
      return null
    }
    return structuredClone(clip.findLast(frame => timeAt(frame.tick) <= nowMs) ?? clip[0])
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
