/** @typedef {import('../contracts/index.mjs').State} State */

// Keep a lost delta chain short even when the transport has no resync RPC.
const KEYFRAME_TICKS = 30

/** @param {string} key @param {unknown} value */
function publicValue(key, value) {
  return /(?:token|secret|password|credential)s?$/i.test(key) ? undefined : value
}

// Project both baselines before diffing so private edits alone cannot
// trigger replacements. Keep the public countdown and sanctions intact.
/** @param {State & {lifecycle?:Record<string,unknown>,discipline?:Record<string,unknown>}} state */
function publicState(state) {
  let view = state
  if (state.discipline && (Object.hasOwn(state.discipline, 'flight') || Object.hasOwn(state.discipline, 'shove'))) {
    const { flight, shove, ...discipline } = state.discipline
    view = { ...view, discipline }
  }
  if (state.lifecycle && Object.hasOwn(state.lifecycle, 'pendingPenalty')) {
    const { pendingPenalty, ...lifecycle } = state.lifecycle
    view = { ...view, lifecycle }
  }
  /** @type {(import('../contracts/index.mjs').Restart & {released?:boolean,charge?:unknown,run?:unknown})|null} */
  const award = state.restart
  if (award?.kind === 'penalty' && !award.released) {
    // A residual receiver run also carries aim. Penalties have no receiver.
    const { charge, run, ...restart } = award
    view = { ...view, restart }
  }
  return view
}

/** @param {State} s @param {State} base */
function needsSnapshot(s, base) {
  if (s.matchId !== base.matchId || s.tick <= base.tick ||
      Math.floor(s.tick / KEYFRAME_TICKS) !== Math.floor(base.tick / KEYFRAME_TICKS) ||
      s.phase !== base.phase || s.period !== base.period ||
      s.score[0] !== base.score[0] || s.score[1] !== base.score[1] ||
      s.restart?.kind !== base.restart?.kind || s.restart?.team !== base.restart?.team ||
      s.players.length !== base.players.length) return true

  // A shallow replacement cannot express deletion of a top-level field.
  if (Object.keys(base).some(key => !Object.hasOwn(s, key))) return true
  return s.players.some((player, i) => {
    const prior = base.players[i]
    return player.id !== prior.id || player.red !== prior.red || player.yellow !== prior.yellow
  })
}

/**
 * Pass null at join/recovery, otherwise a retained copy of the previous state
 * sent to this seat. Both the returned frame and its nested values are detached
 * from the mutable simulation. Deltas replace entire changed fields, arrays too.
 * @param {State} state
 * @param {State|null} previous
 * @param {number} ack Highest input sequence processed for this seat
 * @param {number} serverTime Epoch milliseconds
 * @returns {import('../contracts/index.mjs').Snapshot|import('../contracts/index.mjs').Delta}
 */
export function encodeSnapshot(state, previous, ack, serverTime) {
  state = publicState(state)
  if (previous) previous = publicState(previous)
  if (!previous || needsSnapshot(state, previous)) {
    return { v: 1, type: 'snapshot', ack, serverTime,
      state: JSON.parse(JSON.stringify(state, publicValue)) }
  }

  /** @type {Partial<State>} */
  const patch = {}
  for (const key of /** @type {(keyof State)[]} */ (Object.keys(state))) {
    const value = state[key]
    if (publicValue(key, value) === undefined || value === previous[key]) continue
    const json = JSON.stringify(value, publicValue)
    if (json !== JSON.stringify(previous[key], publicValue)) Object.assign(patch, { [key]: JSON.parse(json) })
  }
  return { v: 1, type: 'delta', matchId: state.matchId, tick: state.tick,
    baseTick: previous.tick, patch, ack, serverTime }
}
