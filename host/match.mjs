import { check, limiter, validateInput } from './protocol.mjs'

const QUEUE_LIMIT = 8
const BURST = 10

function controls() {
  return {
    seq: -1, tick: 0, ack: -1, revision: 0, pending: [], previous: null,
    limit: limiter(60, BURST),
    // Coalescing cannot turn a stream of replacements into unlimited traffic.
    // Bound raw samples too, allowing up to one queue of superseded samples.
    samples: limiter(60, BURST + QUEUE_LIMIT)
  }
}

// Replace only adjacent continuous controls. A different action, a new press,
// a release or a cancel always separates runs, even within the same wire tick.
function continuous(c) {
  return c && c.edge === 'hold' && c.action !== 'cancel'
}

function enqueue(stream, command, state) {
  stream.samples()
  validateInput(command, state, stream.seq, stream.tick)
  const queue = stream.pending
  const last = queue.at(-1)
  if (continuous(last) && continuous(command) && last.action === command.action) {
    // Use the latest sample verbatim. held is elapsed time, not an increment.
    queue[queue.length - 1] = command
  } else {
    stream.limit()
    check(queue.length < QUEUE_LIMIT, 'RATE_LIMITED', 'Too many queued actions.')
    queue.push(command)
  }
  stream.seq = command.seq
  stream.tick = command.tick
}

/**
 * Each loaded match owns its clock, queues, event IDs and delta baselines.
 * Seat order is locked by the lobby until this instance is discarded.
 * @param {object} config
 */
export function createMatch({ simulation, createLoop, codec, config, seats, send, changed, failed, onStepMs }) {
  const state = simulation.create(structuredClone(config))
  const streams = [controls(), controls()]
  const delivered = new Set()
  let eventCount = 0
  let lastEvent
  let stopped = false
  let paused = false

  function input(side, command) {
    check(!stopped && !paused, 'NOT_PLAYING', 'Wait for play to resume.')
    enqueue(streams[side], command, state)
  }

  function consume(stream) {
    const command = stream.pending.shift()
    if (!command) return null
    stream.ack = command.seq
    return command
  }

  function clear(side) {
    streams[side].pending.length = 0
    streams[side].previous = null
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
      const start = onStepMs && performance.now()
      simulation.step(state, inputs, connected)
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
      const { phase, period } = state
      const score = state.score.slice()
      const result = simulation.message(state, side, msg)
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
