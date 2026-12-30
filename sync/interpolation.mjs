import { recordPresentation } from './presentation.mjs'
import { confirmedShot, traceShot, drawShot } from './shot.mjs'
import { createFlight } from './flight.mjs'

/** @typedef {import('../contracts/index.mjs').State} State */
/** @typedef {import('../contracts/index.mjs').Player} Player */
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

/** @param {Player} out @param {Player} a @param {Player} b @param {number} weight */
function interpolatePlayer(out, a, b, weight) {
  interpolateBody(out, a, b, weight)
  const start = a.facing
  const end = b.facing
  if (weight === 0 || weight === 1 || (start.x === end.x && start.z === end.z)) {
    Object.assign(out.facing, weight === 1 ? end : start)
  } else {
    // Signed shorter arc, including turns across the atan2 seam.
    const angle = Math.atan2(start.x * end.z - start.z * end.x, start.x * end.x + start.z * end.z)
    const heading = Math.atan2(start.z, start.x) + weight * angle
    out.facing.x = Math.cos(heading)
    out.facing.z = Math.sin(heading)
  }
  // B03 accumulates forward distance even while backpedalling.
  const cycle = b.stride - a.stride + Number(b.stride < a.stride)
  out.stride = weight === 0 ? a.stride : weight === 1 ? b.stride : (a.stride + cycle * weight) % 1
}

/**
 * Track playout on the simulation timeline in ms. Epoch time is useful for
 * measuring packet spacing, but can't be subtracted from performance.now().
 * The server can pause. Never run beyond the newest observed position.
 */
export function createBuffer() {
  const flight = createFlight()
  /** @type {{state:Pick<State,'tick'|'players'|'ball'|'lastTouch'|'selected'> & {weather?:string},time:number,serverTime:number,arrival:number}[]} */
  const frames = []
  /** @type {Map<string,number>} First usable pose after a per-player cut. */
  const starts = new Map()
  let selected = ''
  let offset = Infinity
  let jitter = 0
  let cursor = -Infinity
  let ballStart = -Infinity
  let lastDraw = -Infinity
  /** @type {import('./shot.mjs').Shot|undefined} */
  let shot

  /** @param {State} state @param {number} serverTime @param {number} arrival @param {0|1} [seat]
   * @param {string[]} [placements] Players repositioned even if the distance is small. */
  function push(state, serverTime, arrival, seat = 0, placements) {
    const time = state.tick * TICK_MS
    const prev = frames.at(-1)
    if (prev && arrival - prev.arrival > 500) {
      // A shared pause or suspended tab breaks the previous clock mapping.
      shot = undefined
      lastDraw = ballStart = -Infinity
      frames.length = 0
      starts.clear()
      flight.reset()
      offset = Infinity
      jitter = 0
    } else if (prev) {
      if (selected !== state.selected[seat]) flight.reset()
      if (placements) for (const id of placements) starts.set(id, time)
      // A former local player must not rewind to a pre-switch position.
      // Match C06's 1.8 m placement cut without disturbing unrelated tracks.
      for (const p of state.players) {
        const old = prev.state.players.find(q => q.id === p.id)
        if (!old || old.team !== p.team || old.position !== p.position || old.role !== p.role ||
            old.red !== p.red || (selected === p.id && state.selected[seat] !== p.id) ||
            Math.hypot(p.pos.x - old.pos.x, p.pos.z - old.pos.z) > 1.8) starts.set(p.id, time)
      }
      const travelChange = (arrival - prev.arrival) - (serverTime - prev.serverTime)
      jitter += (Math.min(100, Math.abs(travelChange)) - jitter) / 8
      const touch = state.lastTouch
      if (touch?.tick !== prev.state.lastTouch?.tick ||
          touch?.playerId !== prev.state.lastTouch?.playerId ||
          state.ball.heldBy !== prev.state.ball.heldBy) {
        shot = prev.time >= ballStart ? confirmedShot(prev.state, state) : undefined
        if (!shot) ballStart = time
      }
    }
    // Follow the earliest arrival, drifting slowly towards a higher latency.
    offset = Math.min(offset + 1, arrival - time)
    const { tick, players, ball, lastTouch } = state
    selected = state.selected[seat]
    const weather = state.phase === 'live' && !state.restart ? state.settings?.weather : undefined
    frames.push({ state: { tick, players, ball, lastTouch, weather, selected: state.selected }, time, serverTime, arrival })
    if (frames.length > MAX_FRAMES) frames.shift()
    for (const [id, start] of starts) if (start <= frames[0].time) starts.delete(id)
  }

  /** @param {State} out @param {0|1} seat @param {number} now
   * @param {Record<string,number>} [playerTicks]
   * @returns {number|undefined} Simulation tick of the ball actually displayed.
   */
  function apply(out, seat, now, playerTicks) {
    if (frames.length < 2) return recordPresentation(out, out.tick)
    const delay = FRAME_MS + Math.min(100, 2 * jitter)
    cursor = Math.max(cursor, Math.min(frames[frames.length - 1].time, now - offset - delay))
    let i = 1
    while (i < frames.length - 1 && frames[i].time < cursor) i++
    const a = frames[i - 1]
    const b = frames[i]
    const weight = Math.max(0, (cursor - a.time) / (b.time - a.time))
    const poseTick = a.state.tick + (b.state.tick - a.state.tick) * weight
    for (const player of out.players) {
      if (player.id === out.selected[seat] || player.red) continue
      const since = starts.get(player.id)
      if (since !== undefined && a.time < since) {
        const source = frames.find(f => f.time === since)?.state
        const held = source?.players.find(p => p.id === player.id)
        if (held && source) {
          interpolatePlayer(player, held, held, 0)
          if (playerTicks) playerTicks[player.id] = source.tick
        }
        continue
      }
      const start = a.state.players.find(p => p.id === player.id)
      const end = b.state.players.find(p => p.id === player.id)
      if (start && end) {
        interpolatePlayer(player, start, end, weight)
        if (playerTicks) playerTicks[player.id] = poseTick
      }
    }

    if (shot?.finishAt !== undefined && poseTick !== shot.finishAt) shot = undefined
    const trace = shot && traceShot(shot, out, poseTick, poseTick - lastDraw, a.time < ballStart)
    lastDraw = poseTick
    if (shot && !trace) {
      // A missed entry takes the stock contact cut. After entry, cancel
      // the cue but finish the confirmed path unless authority took over.
      if (!shot.begun) ballStart = shot.to * TICK_MS
      if (!shot.begun || poseTick >= shot.to) shot = undefined
    }
    if (shot && a.time >= ballStart && drawShot(shot, out.ball, poseTick, a.state, b.state)) {
      return recordPresentation(out, poseTick, trace)
    }

    // Show an official contact immediately. Do not rewind the ball across it
    // when the rest of the delayed scene catches up.
    if (a.time >= ballStart) {
      if (!flight.apply(a.state, b.state, poseTick, out)) {
        interpolateBody(out.ball, a.state.ball, b.state.ball, weight)
      }
      return recordPresentation(out, poseTick, trace)
    }
    const contact = frames.find(f => f.time === ballStart)
    if (contact) {
      interpolateBody(out.ball, contact.state.ball, contact.state.ball, 0)
      return recordPresentation(out, contact.state.tick)
    }
  }

  return { push, apply, get size() { return frames.length } }
}
