/** @typedef {import('../contracts/index.mjs').State} State */
/** @typedef {{pos:Vector, vel:Vector}} Body */
/** @typedef {{x:number,y?:number,z:number}} Vector */
const FRAME_MS = 1000 / 20
const TICK_MS = 1000 / 60
// 550 ms at 20 Hz, still 183 ms at 60 Hz for the 150 ms maximum delay.
// Keep only motion inputs here. Event payloads live in one presentation window.
const MAX_FRAMES = 12

/** @param {Body} out @param {Body} a @param {Body} b @param {number} weight */
function interpolateBody(out, a, b, weight) {
  for (const field of /** @type {const} */ (['pos', 'vel'])) {
    const start = a[field]
    const end = b[field]
    out[field].x = start.x + (end.x - start.x) * weight
    out[field].z = start.z + (end.z - start.z) * weight
    if (start.y !== undefined && end.y !== undefined) {
      out[field].y = start.y + (end.y - start.y) * weight
    }
  }
}

/**
 * Track playout on the simulation timeline in ms. Epoch time is useful for
 * measuring packet spacing, but can't be subtracted from performance.now().
 * The server can pause. Never run beyond the newest observed position.
 */
export function createBuffer() {
  /** @type {{state:Pick<State,'tick'|'players'|'ball'|'lastTouch'>,time:number,serverTime:number,arrival:number}[]} */
  const frames = []
  let offset = Infinity
  let jitter = 0
  let cursor = -Infinity
  let ballStart = -Infinity

  /** @param {State} state @param {number} serverTime @param {number} arrival */
  function push(state, serverTime, arrival) {
    const time = state.tick * TICK_MS
    const prev = frames.at(-1)
    if (prev && arrival - prev.arrival > 500) {
      // A shared pause or suspended tab breaks the previous clock mapping.
      frames.length = 0
      offset = Infinity
      jitter = 0
    } else if (prev) {
      const travelChange = (arrival - prev.arrival) - (serverTime - prev.serverTime)
      jitter += (Math.min(100, Math.abs(travelChange)) - jitter) / 8
      const touch = state.lastTouch
      if (touch?.tick !== prev.state.lastTouch?.tick ||
          touch?.playerId !== prev.state.lastTouch?.playerId ||
          state.ball.heldBy !== prev.state.ball.heldBy) {
        ballStart = time
      }
    }
    // Follow the earliest arrival, drifting slowly towards a higher latency.
    offset = Math.min(offset + 1, arrival - time)
    const { tick, players, ball, lastTouch } = state
    frames.push({ state: { tick, players, ball, lastTouch }, time, serverTime, arrival })
    if (frames.length > MAX_FRAMES) frames.shift()
  }

  /** @param {State} out @param {0|1} seat @param {number} now
   * @returns {number|undefined} Simulation tick of the ball actually displayed.
   */
  function apply(out, seat, now) {
    if (frames.length < 2) return out.tick
    const delay = FRAME_MS + Math.min(100, 2 * jitter)
    cursor = Math.max(cursor, Math.min(frames[frames.length - 1].time, now - offset - delay))
    let i = 1
    while (i < frames.length - 1 && frames[i].time < cursor) i++
    const a = frames[i - 1]
    const b = frames[i]
    const weight = Math.max(0, (cursor - a.time) / (b.time - a.time))
    for (const player of out.players) {
      if (player.id === out.selected[seat] || player.red) continue
      const start = a.state.players.find(p => p.id === player.id)
      const end = b.state.players.find(p => p.id === player.id)
      if (start && end) interpolateBody(player, start, end, weight)
    }

    // Show an official contact immediately. Do not rewind the ball across it
    // when the rest of the delayed scene catches up.
    if (a.time >= ballStart) {
      interpolateBody(out.ball, a.state.ball, b.state.ball, weight)
      return a.state.tick + (b.state.tick - a.state.tick) * weight
    }
    const contact = frames.find(f => f.time === ballStart)
    if (contact) {
      interpolateBody(out.ball, contact.state.ball, contact.state.ball, 0)
      return contact.state.tick
    }
  }

  return { push, apply, get size() { return frames.length } }
}
