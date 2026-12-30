import { effectiveKeeper } from '../contracts/keeper.mjs'
import { check, elapsedMs, limiter, validateInput } from './protocol.mjs'

const QUEUE_LIMIT = 8
const BURST = 10
const RAW_BURST = BURST + QUEUE_LIMIT
const MAX_BORROW = 2
const CARRY_TICKS = 6
const CARRY_MS = 100
const KICKS = new Set(['pass', 'driven', 'through', 'loft', 'cross', 'cutback', 'oneTwo',
  'shot', 'placed', 'power', 'chip', 'volley', 'header'])
const LIVE_SECONDS = 0.7
const RESTART_SECONDS = 0.85

/** @typedef {import('../contracts/index.mjs').Command} Command */
/** @param {() => number} clock */
function controls(clock) {
  return {
    seq: -1, tick: 0, ack: -1, revision: 0, pending: /** @type {Command[]} */ ([]), previous: null, motion: null,
    clock, limit: limiter(60, BURST, clock),
    charge: /** @type {{action:string,now:number,tick:number}|null} */ (null),
    control: /** @type {(()=>boolean)|null} */ (null),
    credit: RAW_BURST, refilledAt: clock(), replaced: 0
  }
}

// Replace only adjacent continuous controls. A different action, a new press,
// a release or a cancel always separates runs, even within the same wire tick.
function continuous(c) {
  return c && c.edge === 'hold' && c.action !== 'cancel'
}

// Charge every ordinary sample before validation as usual. After coalescing,
// at most two action edges can spend future refills. They incur debt only
// after validation and admission to the same bounded queue as other actions.
function needsLoan(stream, command) {
  const now = Math.max(stream.clock(), stream.refilledAt)
  stream.credit = Math.min(RAW_BURST, stream.credit + (now - stream.refilledAt) * 60 / 1000)
  stream.refilledAt = now
  if (stream.credit === RAW_BURST) stream.replaced = 0
  if (stream.credit >= 1) {
    stream.credit--
    return false
  }
  const edge = command?.action === 'cancel' || (command?.action !== 'none' &&
    (command?.edge === 'press' || command?.edge === 'release'))
  check(edge && stream.replaced > 0 && stream.credit >= 1 - MAX_BORROW,
    'RATE_LIMITED', 'Slow down and retry.')
  return true
}

function admit(stream, command, state) {
  const borrow = needsLoan(stream, command)
  validateInput(command, state, stream.seq, stream.tick)
  const queue = stream.pending
  const last = queue.at(-1)
  const replace = continuous(last) && continuous(command) && last.action === command.action
  if (replace) {
    stream.replaced = Math.min(MAX_BORROW, stream.replaced + 1)
  } else {
    stream.limit()
    check(queue.length < QUEUE_LIMIT, 'RATE_LIMITED', 'Too many queued actions.')
    if (borrow) {
      stream.credit--
      stream.replaced--
    }
  }
  stream.seq = command.seq
  stream.tick = command.tick
  return replace
}

/**
 * Each loaded match owns its clock, queues, event IDs and delta baselines.
 * Seat order is locked by the lobby until this instance is discarded.
 * @param {object} config
 */
export function createMatch({ simulation, createLoop, codec, config, seats, send, changed, failed, onStepMs,
  monotonicNow = elapsedMs }) {
  const state = simulation.create(structuredClone(config))
  const streams = [controls(monotonicNow), controls(monotonicNow)]
  const delivered = new Set()
  let eventCount = 0
  let lastEvent
  let stopped = false
  let paused = false

  // Keep the control check until even a queued release has drained. A
  // handoff invalidates earned time without changing edge order or ACKs.
  /** @param {ReturnType<typeof controls>} stream */
  function checkControl(stream) {
    if (!stream.control || stream.control()) return
    stream.control = stream.charge = null
    for (const command of stream.pending) {
      if (KICKS.has(command.action)) command.held = 0
    }
  }

  /** @param {number} side @param {Command} command */
  function boundKick(side, command) {
    const stream = streams[side]
    const { action, edge } = command
    if (!KICKS.has(action)) {
      stream.charge = null
      return command
    }

    // Only accepted receipts start or advance a wind-up. The limiter
    // sampled the host's monotonic clock for this exact admission.
    const now = stream.refilledAt
    const { tick, phase, period, restart } = state
    const playerId = state.selected[side]
    const live = phase === 'live' && !restart && !state.ball.heldBy
    const taking = (phase === 'kickoff' || phase === 'restart' || phase === 'shootout') &&
      restart?.team === side && !restart.released && restart.kind !== 'drop' &&
      ((restart.preparedTick == null && !restart.takerId) || restart.takerId === playerId)
    if (!playerId || (!live && !taking)) {
      stream.charge = null
      return { ...command, held: 0 }
    }
    if (!stream.control) {
      let possession = state.possession
      const lastTeam = state.lastTouch?.team
      const attempt = state.shootout?.attempt
      const kind = restart?.kind
      const prepared = restart?.preparedTick
      stream.control = () => {
        if (state.phase !== phase || state.period !== period ||
            state.selected[side] !== playerId || state.restart !== restart) return false
        if (!live) return restart.team === side && restart.kind === kind && !restart.released &&
          (prepared == null || prepared === restart.preparedTick) &&
          (restart.preparedTick == null || restart.takerId === playerId) && state.shootout?.attempt === attempt
        if (state.ball.heldBy || state.lastTouch?.team !== lastTeam) return false
        // The selected receiver may wind up while a teammate's pass travels.
        // Remember the gain so losing the ball again ends this same wind-up.
        if (possession === null && state.possession === side && lastTeam === side &&
            state.lastTouch.playerId === playerId) possession = side
        return state.possession === possession
      }
    }
    const start = edge !== 'press' && stream.charge?.action === action ? stream.charge : null
    stream.charge = edge === 'release' ? null : start ?? { action, now, tick }
    // Neither stalled simulation time, queued drain time, client ticks
    // nor a same-instant burst can buy extra power. A tap still fires.
    const held = start ? Math.max(0, Math.min(command.held, live ? LIVE_SECONDS : RESTART_SECONDS,
      (now - start.now) / 1000, (tick - start.tick) / 60)) : 0
    return { ...command, held }
  }

  function input(side, command) {
    check(!stopped && !paused, 'NOT_PLAYING', 'Wait for play to resume.')
    const stream = streams[side]
    checkControl(stream)
    const replace = admit(stream, command, state)
    const accepted = boundKick(side, command)
    if (replace) stream.pending[stream.pending.length - 1] = accepted
    else stream.pending.push(accepted)
  }

  function consume(stream) {
    checkControl(stream)
    const command = stream.pending.shift()
    if (!command) return null
    if (!stream.pending.length && !stream.charge) stream.control = null
    stream.ack = command.seq
    return command
  }

  function canCarryStance(side, playerId) {
    return state.players.some(p => p.id === playerId && p.team === side && !p.red && p.position !== 'GK') &&
      effectiveKeeper(state, side)?.id !== playerId
  }

  // Only movement survives a brief gap. Keep it separate from the input
  // stream so selection, action planning and ACKs see only real samples.
  function movement(stream, side, command, now) {
    const playerId = state.selected[side]
    if (!seats[side]?.socket || !playerId || state.phase !== 'live' || state.restart) {
      stream.motion = null
      return null
    }
    if (command) {
      const { move, sprint, aim } = command
      // Only B03 may use this stance. Never retain the aim of an action
      // or a keeper. A stationary player can still turn toward explicit aim.
      const stance = command.shield && command.action === 'none' && command.edge === 'hold' &&
        canCarryStance(side, playerId)
      stream.motion = move.x || move.z || (stance && (aim.x || aim.z)) ? {
        playerId, move: { ...move }, sprint, aim: stance ? { ...aim } : null,
        tick: state.tick, time: now,
        period: state.period, possession: state.possession, heldBy: state.ball.heldBy,
        lastTeam: state.lastTouch?.team
      } : null
      return null
    }
    const m = stream.motion
    if (!m) return null
    if (state.tick - m.tick > CARRY_TICKS || now - m.time >= CARRY_MS || now < m.time ||
        playerId !== m.playerId || state.period !== m.period || state.possession !== m.possession ||
        state.ball.heldBy !== m.heldBy || state.lastTouch?.team !== m.lastTeam) {
      stream.motion = null
      return null
    }
    // A stand-in can take over without changing ID or roster position.
    // Retire the stance permanently, preserving ordinary keeper movement.
    if (m.aim && !canCarryStance(side, playerId)) {
      m.aim = null
      if (!m.move.x && !m.move.z) {
        stream.motion = null
        return null
      }
    }
    return { playerId, move: { ...m.move }, sprint: m.sprint,
      ...(m.aim && { shield: true, aim: { ...m.aim } }) }
  }

  function clear(side) {
    streams[side].pending.length = 0
    streams[side].control = streams[side].charge = null
    streams[side].motion = null
    streams[side].replaced = 0
    streams[side].previous = null
    // A consumed tap can still be waiting for contact. Pause and same-tick
    // reconnect can both skip the simulation's disconnected step.
    for (const player of state.players) {
      if (player.team === side && player.id === state.selected[side]) {
        delete player.pendingStrike
        break
      }
    }
  }

  function replicate(full, target = null) {
    const time = Date.now()
    // The encoder needs the previous values even though step mutates in place.
    const baseline = structuredClone(state)
    streams.forEach((stream, side) => {
      const player = seats[side]
      if (!player?.socket || (target !== null && side !== target)) return
      const packet = codec.encodeSnapshot(state, full ? null : stream.previous, stream.ack, time)
      // Two authoritative frames can share a tick. Reconnect preserves this
      // seat's envelope order while a new match starts a new stream.
      const frame = { ...packet, revision: ++stream.revision }
      // A disconnect drops queued inputs but their sequence numbers stay used.
      // Let a fresh client continue above them without acknowledging them.
      if (frame.type === 'snapshot') frame.inputSeq = stream.seq
      send(player.socket, frame)
      stream.previous = baseline
    })
  }

  function events() {
    // Events are append-ordered. A sliding history can discard the oldest entries.
    const first = state.events[eventCount - 1]?.id === lastEvent ? eventCount : 0
    eventCount = state.events.length
    lastEvent = state.events.at(-1)?.id
    for (let i = first; i < eventCount; i++) {
      const event = state.events[i]
      if (delivered.has(event.id)) continue
      delivered.add(event.id)
      for (const player of seats) send(player?.socket, { v: 1, type: 'event', event })
    }
  }

  function stop() {
    stopped = true
    loop.stop()
  }

  function publish(phase, period, score, regular) {
    streams.forEach(checkControl)
    events()
    const transition = phase !== state.phase || period !== state.period ||
      score.some((goals, team) => goals !== state.score[team])
    if (transition || (regular && state.tick % 3 === 0)) replicate(transition)
    if (state.phase === 'fulltime') stop()
    if (transition) changed(state.phase)
  }

  function step() {
    if (stopped || paused) return
    try {
      const { phase, period } = state
      const score = state.score.slice()
      const inputs = streams.map(consume)
      const connected = seats.map(player => Boolean(player?.socket))
      const now = monotonicNow()
      const carry = streams.map((stream, side) => movement(stream, side, inputs[side], now))
      const start = onStepMs && performance.now()
      simulation.step(state, inputs, connected, carry, true)
      if (onStepMs) onStepMs(performance.now() - start)
      publish(phase, period, score, true)
    } catch {
      stop()
      failed()
    }
  }

  const loop = createLoop({ hz: 60, step })
  return {
    state, input, clear, stop,
    start() {
      events()
      replicate(true)
      loop.start()
    },
    message(side, msg) {
      check(!paused && !stopped, 'NOT_PLAYING', 'Wait for play to resume.')
      const { phase, period, restart } = state
      const score = state.score.slice()
      // The simulation reassigns prepared roles in place. A stand-in can
      // return to the outfield when a different player leaves.
      const preparedSub = msg.type === 'tactics' && msg.inId && msg.outId &&
        restart?.preparedTick != null && !restart.released
      const replacingTaker = preparedSub && (phase === 'restart' || phase === 'kickoff') &&
        restart.team === side && restart.takerId === msg.outId
      const previousKeeper = preparedSub && phase === 'restart' && restart.kind === 'penalty' &&
        restart.team === 1 - side ? restart.keeperId : null
      const result = simulation.message(state, side, msg)
      const keeperChanged = previousKeeper != null && previousKeeper !== state.restart?.keeperId
      if (result?.ok === true && (replacingTaker || keeperChanged)) clear(side)
      publish(phase, period, score, false)
      return result
    },
    restore(side) {
      replicate(true, side)
    },
    pause(value) {
      paused = value
      clear(0)
      clear(1)
      if (!paused) replicate(true)
    },
    forfeit(winner) {
      if (state.phase === 'fulltime') return
      stop()
      state.phase = 'fulltime'
      state.winner = winner
      state.endReason = 'forfeit'
      state.restart = null
      // Match the simulation's event counter and rolling history outside step().
      const suffix = Number.isSafeInteger(state.eventSeq) ? ++state.eventSeq : 'forfeit'
      state.events.push({ id: state.matchId + ':' + suffix, tick: state.tick,
        type: 'fulltime', team: winner, winner, reason: 'forfeit' })
      if (state.events.length > 64) state.events.shift()
      events()
      replicate(true)
      changed('fulltime')
    }
  }
}
