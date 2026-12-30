import { flightView } from './flight.mjs'

/** @typedef {import('./flight.mjs').PredictFlight} PredictFlight */
/** @typedef {{ballTick?:number, ballView?:import('../contracts/index.mjs').Ball}} ReplayTiming */
/** @typedef {import('../contracts/index.mjs').State} State */
/** @typedef {import('../contracts/index.mjs').Event} MatchEvent */
/** @typedef {(frame: State, dt: number) => void} AdvanceReplay */

const HZ = 60
const LOOKBACK = 150
const APPROACH = 30 // Keep the last half-second before the goal at normal speed.
const TAIL = 84 // 120/2 + 30 + 84 + 3 = 177 ticks within B12's 180-tick hold.
const NET_MEMORY = 90
// B02 processes at most 32 contacts per tick. Bound even an event stream
// that keeps arriving while the client is missing a usable delta baseline.
const MAX_HITS = 32 * (NET_MEMORY + LOOKBACK + TAIL)
const FRAME_TICKS = 3 // Show the final decision for one 20 Hz snapshot interval.
const CLOSE_MARGIN = 12 // 0.2 s on either side of contact within B12's 0.5 s stoppage.

/**
 * Feed decoded, authoritative snapshots to record, including during playback.
 * Forward accepted event envelopes to recordEvent for contacts that drop out
 * of the server's 64-event window between snapshots. Audio uses live events.
 * Inject B02 predictFlight to opt in to display-only free-flight samples.
 * Render sample(nowMs) ?? liveState. A phase change always wins over local time.
 * @param {{send:(message:{v:1,type:'skip'})=>void, seat:0|1, predictFlight?:PredictFlight}} options
 */
export function createReplay({ send, seat, predictFlight }) {
  /** @type {State[]} */
  let history = []
  /** @type {State[] | null} */
  let clip = null
  /** @type {State | undefined} */
  let latest
  /** @type {Map<string, MatchEvent>} */
  const netHits = new Map()
  // Keep only the ticks of possible obstructions, including late envelopes.
  /** @type {Set<number>} */
  const eventTicks = new Set()
  /** @type {Set<string>} */
  const retired = new Set()
  // A replacement scene has empty pose caches, even during the same clip.
  /** @type {WeakMap<AdvanceReplay, number>} */
  let nextFrame = new WeakMap()
  let startMs = null
  let goalTick = 0
  let voted = false
  let disposed = false

  /** @param {MatchEvent} event */
  function recordEvent(event) {
    if (!latest || !event.id?.startsWith(latest.matchId)) return
    const earliest = clip?.[0].tick ?? latest.tick - LOOKBACK
    if (predictFlight && Number.isSafeInteger(event.tick) && event.tick >= earliest &&
        event.tick <= latest.tick + LOOKBACK) eventTicks.add(event.tick)
    if (event.type !== 'net' || netHits.has(event.id)) return
    if (earliest - event.tick >= NET_MEMORY) return
    if (clip && latest.phase === 'goal' && event.tick > goalTick + TAIL) return
    if (netHits.size >= MAX_HITS) {
      const oldest = netHits.keys().next()
      if (!oldest.done) netHits.delete(oldest.value)
    }
    netHits.set(event.id, structuredClone(event))
  }

  /** @param {State} frame */
  function presentationCopy(frame) {
    const copy = structuredClone(frame)
    // On a direct seek B08 has no prior frames. Restore only confirmed hits
    // evicted from this snapshot, preserving distinct sub-tick hits by ID.
    const present = new Set()
    copy.events = copy.events.filter(e => {
      if (e.type !== 'net') return true
      if (e.tick > frame.tick || present.has(e.id)) return false
      present.add(e.id)
      return true
    })
    const missing = []
    for (const hit of netHits.values()) {
      const age = frame.tick - hit.tick
      if (age >= 0 && age < NET_MEMORY && !present.has(hit.id)) {
        missing.push(structuredClone(hit))
      }
    }
    if (missing.length) {
      // Merge by contact time without reordering other decisions on a tick.
      for (const hit of missing) {
        const index = copy.events.findIndex(e => e.tick > hit.tick ||
          (e.tick === hit.tick && e.type === 'net' && Number(e.t) > Number(hit.t)))
        if (index < 0) copy.events.push(hit)
        else copy.events.splice(index, 0, hit)
      }
    }
    return copy
  }

  /** @param {State} s */
  function record(s) {
    if (disposed || retired.has(s.matchId)) return
    if (latest && latest.matchId !== s.matchId) {
      retired.add(latest.matchId)
      latest = undefined
    }
    // C01 can confirm a B05 forfeit at the current, already recorded tick.
    if (latest && (s.tick < latest.tick || (s.tick === latest.tick && s.phase !== 'fulltime'))) return

    const entering = latest?.phase !== s.phase || latest.period !== s.period
    if (entering) {
      clip = null
      voted = false
    }
    if (latest?.period !== s.period) {
      netHits.clear()
      eventTicks.clear()
      history = []
    } else if (entering && s.phase === 'live') history = []
    latest = structuredClone(s)
    for (const e of s.events) recordEvent(e)
    const earliest = clip?.[0].tick ?? s.tick - LOOKBACK
    for (const tick of eventTicks) if (tick < earliest) eventTicks.delete(tick)
    for (const [id, hit] of netHits) {
      if (earliest - hit.tick >= NET_MEMORY) netHits.delete(id)
    }
    if (s.phase === 'goal' && !entering) {
      // Never recreate a skipped or completed clip. The ball keeps moving
      // during the goal hold, so append the actual physics results as received.
      if (clip && s.tick <= goalTick + TAIL) clip.push(latest)
      return
    }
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
      goalTick = s.tick
      clip = history.slice()
    }
    startMs = null
    nextFrame = new WeakMap()
  }

  /**
   * Hold the preceding snapshot across gaps. Never simulate a missing contact
   * or interpolate across a rebound. The caller owns the returned copy.
   * @param {number} nowMs Presentation time in ms. May seek within an active clip.
   * @param {AdvanceReplay} [advance] Stable function per scene. Synchronously
   * update only replay motion and ball rotation for missed confirmed frames.
   * Draw the returned frame once as usual. Never send these samples to audio.
   * @param {ReplayTiming} [timing] Optional display output. The frame and all
   * hidden advances remain confirmed. Only the visible ball and its shadow
   * may consume ballView, after updating the confirmed pose at frame.tick.
   * @returns {State|null}
   */
  function sample(nowMs, advance, timing) {
    if (timing) {
      delete timing.ballTick
      delete timing.ballView
    }
    if (!clip || !Number.isFinite(nowMs)) return null
    // Compare presentation deadlines directly. Rounding elapsed time up can
    // expose the next frame's impact before its actual onset.
    const firstMs = startMs ??= nowMs
    const firstTick = clip[0].tick
    const goal = latest?.phase === 'goal'
    const fastTicks = goal ? Math.max(0, goalTick - APPROACH - firstTick) : 0
    /** @param {number} tick */
    const timeAt = tick => {
      const elapsed = tick - firstTick
      return firstMs + (elapsed - Math.min(elapsed, fastTicks) / 2) * 1000 / HZ
    }
    // A save and whistle can share a tick. Hold that last frame long enough
    // to see the contact, still yielding immediately on an actual restart.
    const end = goal ? goalTick + TAIL : firstTick + 2 * CLOSE_MARGIN
    if (nowMs >= timeAt(end + FRAME_TICKS)) {
      clip = null
      return null
    }
    const target = Math.max(0, clip.findLastIndex(frame => timeAt(frame.tick) <= nowMs))
    if (advance) {
      // C06 and B02 retain solved poses across rewinds. Each confirmed frame
      // needs at most one forward update per scene. A full clip spans at most
      // LOOKBACK + TAIL + 1 distinct ticks, including the displayed target.
      const frames = clip
      const next = nextFrame.get(advance) ?? 0
      for (let i = next; i < target; i++) {
        const dt = i ? (frames[i].tick - frames[i - 1].tick) / HZ : 1 / HZ
        advance(presentationCopy(frames[i]), dt)
        if (clip !== frames) return null
      }
      if (target >= next) nextFrame.set(advance, target + 1)
    }
    const frame = clip[target]
    if (timing) {
      timing.ballTick = frame.tick
      const next = clip[target + 1]
      if (predictFlight && next && nowMs > timeAt(frame.tick)) {
        // Invert the same piecewise clock, including gaps spanning the speed
        // change. Only the existing deadline search can advance the frame.
        const elapsed = (nowMs - firstMs) * HZ / 1000
        const tick = firstTick + elapsed + Math.min(elapsed, fastTicks / 2)
        const view = flightView(frame, next, tick, eventTicks, predictFlight)
        if (view) {
          timing.ballTick = tick
          timing.ballView = view
        }
      }
    }
    return presentationCopy(frame)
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
    netHits.clear()
    eventTicks.clear()
    retired.clear()
  }

  return { record, recordEvent, sample, skip, dispose }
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
