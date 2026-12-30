import { effectiveKeeper } from '../contracts/keeper.mjs'
import { movePlayer } from '../movement/index.mjs'
import { createEventHistory } from './events.mjs'
import { createBuffer } from './interpolation.mjs'
export { encodeSnapshot } from './codec.mjs'

/** @typedef {import('../contracts/index.mjs').Command} Command */
/** @typedef {import('../contracts/index.mjs').State} State */
/** @typedef {import('../contracts/index.mjs').Restart & {preparedTick?:number,keeperId?:string,released?:boolean}} Restart */
/** @typedef {import('../contracts/index.mjs').Player} Player */
/** @typedef {import('../contracts/index.mjs').Event} MatchEvent */
/** @typedef {{seq:number,action:Command['action'],edge:Command['edge'],age:number}} KickCue */

const KICKS = new Set(['pass', 'driven', 'through', 'loft', 'cross', 'cutback',
  'oneTwo', 'shot', 'placed', 'power', 'chip', 'volley', 'header'])
const MAX_PENDING = 60
// Leave room for 180 ms RTT, jitter, host queueing and the next 20 Hz frame.
const MAX_REPLAY_MS = 500
const SMOOTH_MS = 100
/** @param {number} tick */
const validTick = tick => Number.isSafeInteger(tick) && tick >= 0
/** @param {unknown} id @returns {id is string} */
const validId = id => typeof id === 'string' && id.length > 0

// As on the host, use the consumption tick. Several wire commands can have
// the same tick. The baseline already includes any impulse applied by C05.
/** @param {Player} player @param {Command} command @param {number} tick */
function advance(player, command, tick) {
  movePlayer(player, command, { dt: 1 / 60, tick })
}

/** @param {State|null} a @param {State} b */
function continuous(a, b) {
  return a && a.phase === b.phase && a.period === b.period &&
    a.score[0] === b.score[0] && a.score[1] === b.score[1] &&
    a.restart?.kind === b.restart?.kind && a.restart?.team === b.restart?.team
}

// C12 can reassign a keeper or taker without changing the award clock.
// Keep unrelated motion on its cursor unless the whole setup changed.
/** @param {State} previous @param {State} next
 * @returns {{reset?:boolean, players?:string[]}|undefined}
 */
function restartPlacements(previous, next) {
  /** @type {Restart|null} */
  const before = previous.restart
  /** @type {Restart|null} */
  const after = next.restart
  if (!after || !before) return
  if (after.preparedTick != null && after.preparedTick !== before.preparedTick) return { reset: true }
  if (after.kind === 'penalty' && after.keeperId !== before.keeperId) return { reset: true }
  if (before.released) return
  const goal = next.phase === 'goal' && after.kind === 'kickoff'
  if (!goal && next.phase !== 'stoppage' && next.phase !== 'restart' && next.phase !== 'kickoff') return

  // Preserve the full placement cut for the defence and both kickoff sides.
  // A goal or quick throw can still have a moving ball at the lineup change.
  const setPiece = !goal && !after.released && (after.preparedTick != null || next.phase === 'stoppage')
  const players = []
  for (const team of /** @type {const} */ ([0, 1])) {
    const old = effectiveKeeper(previous, team)?.id
    const current = effectiveKeeper(next, team)?.id
    if (old === current) continue
    if (setPiece && (team !== after.team || after.kind === 'kickoff')) return { reset: true }
    if (old) players.push(old)
    if (current) players.push(current)
  }
  if (after.preparedTick != null && after.takerId !== before.takerId) {
    if (before.takerId) players.push(before.takerId)
    if (after.takerId) players.push(after.takerId)
  }
  if (players.length) return { players }
}

/**
 * One instance per client. Feed decoded v1 envelopes, including load on a
 * rematch and welcome on reconnect. send takes an object for the glue to
 * serialize. input and receive return false for ignored messages.
 *
 * @param {object} options
 * @param {(m:import('../contracts/index.mjs').ClientMessage)=>void} options.send
 * @param {0|1} options.seat
 * @param {()=>number} [options.now] Monotonic ms, also the clock for sample()
 * @param {(matchId:string)=>void} [options.onResync] Once per broken delta chain
 * @param {(metres:number)=>void} [options.onCorrection] Before visual smoothing
 */
export function createSync({
  send, seat, now = () => performance.now(), onResync, onCorrection
}) {
  const retired = new Set()
  let events = createEventHistory()
  /** @type {{command:Command,sentAt:number}[]} */
  const pending = []
  let disposed = false
  /** @type {string|null} */
  let matchId = null
  /** @type {State|null} */
  let latest = null
  let tickFloor = 0
  // B05 starts each seat at 1 per match and continues across reconnects.
  // Zero denotes a legacy stream with no revision metadata yet.
  let revision = 0
  let paused = false
  let ack = -1
  let lastSeq = -1
  let missingBase = false
  let buffer = createBuffer()
  /** @type {Player|null} */
  let prediction = null
  /** @type {{x:number,z:number,start:number}|null} */
  let correction = null
  /** @type {Omit<KickCue,'age'> & {start:number}|null} */
  let kick = null

  function clearPrediction() {
    pending.length = 0
    prediction = correction = kick = null
  }

  /** @param {string|null} id */
  function reset(id) {
    if (matchId !== id) {
      if (matchId) retired.add(matchId)
      events = createEventHistory()
      tickFloor = 0
      revision = 0
      lastSeq = ack = -1
    }
    matchId = id
    latest = null
    paused = false
    missingBase = false
    clearPrediction()
    buffer = createBuffer()
  }

  /** @param {MatchEvent} event */
  function remember(event) {
    if (!matchId || !validId(event?.id) || !validTick(event.tick) ||
        !event.id.startsWith(matchId)) return false
    // A prior ID may itself start with this match's ID.
    for (const id of retired) {
      if (id.length > matchId.length && event.id.startsWith(id)) return false
    }
    return events.receive(event)
  }

  /** @param {Player} player @param {number} time */
  function displayedPosition(player, time) {
    const { x, z } = player.pos
    if (!correction) return { x, z }
    const weight = Math.max(0, Math.min(1, 1 - (time - correction.start) / SMOOTH_MS))
    return { x: x + correction.x * weight, z: z + correction.z * weight }
  }

  /** @param {State} state @param {number} time */
  function reconcile(state, time) {
    const player = state.players.find(p => p.id === state.selected[seat] && p.team === seat)
    // B03 advances skid and braking while its recovery lock suppresses steering.
    if (!player || player.red || state.phase !== 'live' ||
        (player.recovery > 0 && !('impact' in player && player.impact))) {
      clearPrediction()
      return
    }
    if (prediction?.id !== player.id) clearPrediction()

    const before = prediction && pending.length ? displayedPosition(prediction, time) : null
    // A rejected or lost trailing input may never get a cumulative ACK.
    // Retire only old visual predictions on accepted authoritative frames.
    // Neither timeout nor an uncorrelated error advances the ACK.
    while (pending.length && (pending[0].command.seq <= ack ||
        time - pending[0].sentAt >= MAX_REPLAY_MS)) pending.shift()
    if (kick && (kick.seq <= ack || player.recovery > 0)) kick = null
    prediction = structuredClone(player)
    let tick = state.tick
    for (const { command } of pending) advance(prediction, command, ++tick)
    if (before) {
      const x = before.x - prediction.pos.x
      const z = before.z - prediction.pos.z
      const error = Math.hypot(x, z)
      correction = error < 1 ? { x, z, start: time } : null
      onCorrection?.(error)
    }
  }

  /** @param {import('../contracts/index.mjs').ServerMessage & {revision?:number}} msg */
  function receive(msg) {
    if (disposed || msg?.v !== 1) return false
    if (msg.type === 'load' || msg.type === 'welcome') {
      const id = msg.type === 'load' ? msg.matchId : msg.room?.matchId
      if (!validId(id) || retired.has(id)) return false
      if (id !== matchId || (msg.type === 'welcome' && latest?.phase !== 'fulltime')) reset(id)
      return true
    }
    if (msg.type === 'event') return remember(msg.event)
    if (latest?.phase === 'fulltime') return false
    if (msg.type === 'lobby') {
      if (!latest || msg.room?.matchId !== matchId || paused === (msg.room.phase === 'paused')) return false
      // B05 flushes pending controls on mutual pause. Resume can publish the
      // same tick before the lobby is updated, even without a revision.
      paused = msg.room.phase === 'paused'
      if (paused) {
        clearPrediction()
        buffer = createBuffer()
      } else reconcile(latest, now())
      return true
    }
    if (msg.type !== 'snapshot' && msg.type !== 'delta') return false

    const full = msg.type === 'snapshot'
    const id = full ? msg.state?.matchId : msg.matchId
    const tick = full ? msg.state?.tick : msg.tick
    if (!validId(id) || (matchId && id !== matchId) || !validTick(tick) ||
        tick < tickFloor || !Number.isFinite(msg.serverTime) ||
        !Number.isSafeInteger(msg.ack) || msg.ack < ack) return false

    // Simulation time can stand still across administrative decisions. Only
    // a full frame can replace a tick, ordered by host revision, never by
    // arrival or wall time. Legacy hosts can still end the match once.
    const sameTick = latest?.tick === tick
    if (msg.revision === undefined) {
      if (revision !== 0) return false
    } else if (!validTick(msg.revision) || msg.revision <= revision) return false
    if (sameTick && (!full || (msg.revision === undefined && msg.state.phase !== 'fulltime'))) return false

    if (!full && (!msg.patch || (msg.patch.tick !== undefined && msg.patch.tick !== tick))) return false
    if (!full && (!latest || msg.baseTick !== latest.tick)) {
      if (!missingBase) {
        missingBase = true
        onResync?.(id)
      }
      return false
    }

    const state = full ? structuredClone(msg.state) :
      latest && { ...latest, ...structuredClone(msg.patch), tick }
    if (!state || state.matchId !== id || !Array.isArray(state.players) ||
        !Array.isArray(state.events) || !state.selected || !state.ball || !Array.isArray(state.score)) return false
    if (latest && (state.period < latest.period || state.score[0] < latest.score[0] ||
        state.score[1] < latest.score[1] ||
        (state.phase === 'countdown' && latest.phase !== 'countdown' && latest.phase !== 'setup'))) return false
    const time = now()
    const samePlay = continuous(latest, state)
    if (!samePlay) clearPrediction()
    const placements = latest && samePlay ? restartPlacements(latest, state) : undefined
    // Equal timestamps cannot form an interpolation interval.
    if (!latest || !samePlay || sameTick || tick - latest.tick > 15 ||
        placements?.reset) buffer = createBuffer()
    matchId = id
    missingBase = false
    tickFloor = tick
    revision = msg.revision ?? revision
    ack = msg.ack
    lastSeq = Math.max(lastSeq, ack)
    events.confirm(tick, state.events !== latest?.events ? state.events : undefined)
    latest = state
    buffer.push(state, msg.serverTime, time, seat, placements?.players)
    reconcile(state, time)
    return true
  }

  /** @param {Command} command One B04 sample per input tick. */
  function input(command) {
    if (disposed || !latest || paused || latest.phase === 'fulltime' || command?.matchId !== matchId ||
        !validTick(command.tick) || !validTick(command.seq) || command.seq <= lastSeq ||
        !Number.isFinite(command.move?.x) || !Number.isFinite(command.move?.z)) return false

    lastSeq = command.seq
    if (prediction && pending.length < MAX_PENDING) {
      const sentAt = now()
      pending.push({ command: structuredClone(command), sentAt })
      const recovering = prediction.recovery > 0
      advance(prediction, command, latest.tick + pending.length)
      if (!recovering && KICKS.has(command.action) && command.edge !== 'hold') {
        kick = { seq: command.seq, action: command.action, edge: command.edge, start: sentAt }
      } else if (command.action === 'cancel') kick = null
    }
    send({ v: 1, type: 'input', command: structuredClone(command) })
    return true
  }

  /**
   * Match facts come from the newest authoritative frame. events includes
   * the host's 64 survivors plus up to 128 recent events outside that window.
   * Use it for live effects. A selected player's optional
   * predictedKick {seq,action,edge,age} is a local animation
   * cue in seconds, never an Event. Acknowledgement or expiry removes it.
   * @param {number} [nowMs] performance.now() or requestAnimationFrame time
   * @param {{ballTick?:number,playerTicks?:Record<string,number>,splitTouch?:import('./pass.mjs').SplitTouch}} [timing]
   * splitTouch identifies a delayed confirmed pass through the first
   * displayed crossing (including repeats). Absent after a cut or advance.
   * Optional caller-owned output. ballTick and playerTicks[id] describe the
   * displayed motion in simulation ticks, including interpolation or replay
   * of unacknowledged movement. The state tick remains the event clock.
   * @returns {State|null}
   */
  function sample(nowMs = now(), timing) {
    if (timing) delete timing.splitTouch
    if (disposed || !latest) {
      if (timing) {
        delete timing.ballTick
        delete timing.playerTicks
      }
      return null
    }
    const out = structuredClone({ ...latest, events: events.sample() })
    if (timing) timing.playerTicks = Object.fromEntries(out.players.map(p => [p.id, out.tick]))
    const player = prediction && out.players.find(p => p.id === out.selected[seat])
    if (prediction && player) {
      // Only overlay motion. Even if B03 expired the private impact, C06
      // needs the authoritative impact and presentation tick together.
      if (timing?.playerTicks) timing.playerTicks[player.id] = out.tick + pending.length
      player.pos = displayedPosition(prediction, nowMs)
      player.vel = { ...prediction.vel }
      player.facing = { ...prediction.facing }
      player.stride = prediction.stride
      if (kick && nowMs - kick.start < 250) {
        const { seq, action, edge } = kick
        const age = Math.max(0, nowMs - kick.start) / 1000
        Object.assign(player, { predictedKick: { seq, action, edge, age } })
      }
    }
    // The local overlay is excluded from interpolation, but its displayed
    // position matters when testing the clearance of a delayed ball.
    const ballTick = buffer.apply(out, seat, nowMs, timing?.playerTicks, timing)
    if (timing) timing.ballTick = Number.isFinite(ballTick) ? ballTick : undefined
    return out
  }

  function dispose() {
    disposed = true
    reset(null)
    retired.clear()
  }

  return { receive, input, sample, dispose }
}
