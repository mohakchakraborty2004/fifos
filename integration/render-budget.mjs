// Only the online High view uses this budget. A single shader warmup or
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
