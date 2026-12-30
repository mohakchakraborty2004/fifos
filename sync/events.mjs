/** @typedef {import('../contracts/index.mjs').Event} MatchEvent */

// The host keeps 64 priority survivors. Reserve another 128 slots for
// between-frame envelopes and recent rolloffs (3 ticks at 32 contacts/tick
// plus headroom). C16 records accepted contacts independently of live eviction.
// Allow late delivery across a full clip: 90 ticks of net memory before the
// 150-tick lead-in and an 84-tick tail. Stadium effects last at most 300 ticks.
const OFFICIAL = 64
const EXTRA = 128
const LIFETIME = 90 + 150 + 84
const RETIRED_IDS = 32 * (LIFETIME + 1)

/** Private to one match. Only the caller's detached sample escapes. */
export function createEventHistory() {
  /** @type {Map<string,MatchEvent>} */
  const records = new Map()
  const official = new Set()
  // Keep only IDs and ticks of overflow victims. A late unique contact can
  // still reach replay even when too old to displace a newer live effect.
  /** @type {Map<string,number>} */
  const retired = new Map()
  let floor = 0
  /** @type {MatchEvent[]|null} */
  let ordered = null

  /** @param {MatchEvent} event */
  function retire(event) {
    records.delete(event.id)
    ordered = null
    if (event.tick < floor) return
    retired.set(event.id, event.tick)
    if (retired.size > RETIRED_IDS) {
      // Only under sustained overload: close the oldest bucket to retries
      // before forgetting its IDs, regardless of envelope arrival order.
      floor = Math.max(floor, Math.min(...retired.values()) + 1)
      for (const [id, tick] of retired) if (tick < floor) retired.delete(id)
    }
  }

  function trim() {
    let excess = records.size - official.size - EXTRA
    if (excess <= 0) return
    for (const event of sample()) {
      if (official.has(event.id)) continue
      retire(event)
      if (--excess === 0) break
    }
  }

  /** @param {MatchEvent} event */
  function receive(event) {
    if (event.tick < floor || records.has(event.id) || retired.has(event.id)) return false
    records.set(event.id, structuredClone(event))
    ordered = null
    trim()
    return true
  }

  /** @param {number} tick @param {MatchEvent[]|undefined} changed */
  function confirm(tick, changed) {
    floor = Math.max(floor, tick - LIFETIME)
    if (changed) {
      official.clear()
      // Authoritative payloads and ordering win same-tick ties. Never modify
      // the decoder's baseline, including on an oversized foreign snapshot.
      for (const event of changed.slice(-OFFICIAL)) {
        if (!event) continue
        official.add(event.id)
        records.delete(event.id)
        records.set(event.id, event)
      }
      ordered = null
    }
    for (const event of records.values()) {
      if (event.tick < floor && !official.has(event.id)) retire(event)
    }
    trim()
  }

  function sample() {
    return ordered ??= [...records.values()].sort((a, b) => a.tick - b.tick)
  }

  return { receive, confirm, sample }
}
