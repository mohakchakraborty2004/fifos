// The first signal reduces resolution in online High. A single shader warmup or
// tab switch must not demote a capable renderer. Alternating long and short
// callbacks still starve the keyboard, even without consecutive long frames.
export function createRenderBudget() {
  let gaps = [], limited = false, fallback = false
  return function observe(ms) {
    if (fallback || !(ms>0)) return
    gaps.push(ms)
    if (gaps.length > 8) gaps.shift()
    const severe = gaps.slice(-4).filter(t=>t>650).length >= 2
    if (!severe && gaps.filter(t=>t>200).length < 4) return
    gaps = []
    if (!limited) {
      limited = true
      return 'reduce'
    }
    // Stay low for the room. Restoring High on each fast Low frame would
    // repeatedly recompile the stadium and interfere with input delivery.
    fallback = true
    return 'low'
  }
}

// Software Low can give up just the volume pass. Measure from a submitted
// live draw to the first callback, before ready() inserts its pacing delay.
// Keep the result until the room ends or the user explicitly changes views.
export function createLowBudget() {
  let observe, started, direct = false
  function interrupt() {
    started = undefined
    observe = undefined
  }
  return {
    get direct() { return direct },
    interrupt,
    submitted(now) { if (!direct) started = now },
    sample(now) {
      if (started === undefined) return false
      const elapsed = now-started
      started = undefined
      observe ??= createRenderBudget()
      if (observe(elapsed) !== 'low') return false
      direct = true
      return true
    }
  }
}
