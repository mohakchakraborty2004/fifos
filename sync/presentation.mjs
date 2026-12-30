/** @typedef {import('../contracts/index.mjs').State} State */
/** @typedef {{id:string,kind:'shot'|'dribble',age:number}} Cue */
/** @typedef {{events:Cue[],end:boolean}} Trace */
/** @typedef {{ballTick:number,trace?:Trace}} Presentation */

// A sample owns its metadata by identity. No links back to a sample, a
// decoder or another draw. JSON, structured clones and replay omit it.
/** @type {WeakMap<State,Presentation>} */
const draws = new WeakMap()

/** @param {State} sample */
export function readPresentation(sample) {
  return draws.get(sample)
}

/** Internal to sync. Age and cursor are in simulation ticks.
 * @param {State} sample @param {number} ballTick @param {Trace} [trace] */
export function recordPresentation(sample, ballTick, trace) {
  if (Number.isFinite(ballTick)) {
    if (trace) {
      for (const e of trace.events) Object.freeze(e)
      Object.freeze(trace.events)
      Object.freeze(trace)
    }
    draws.set(sample, Object.freeze(trace ? { ballTick, trace } : { ballTick }))
  }
  return ballTick
}
