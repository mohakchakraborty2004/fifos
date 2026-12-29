import { createEffects } from './effects.mjs'

/** @typedef {import('../contracts/index.mjs').State} State */
/** @typedef {import('../contracts/index.mjs').Event} MatchEvent */
/** @typedef {import('../contracts/index.mjs').Team} Team */
/** @typedef {import('../contracts/index.mjs').V2} Position */

const attempts = new Set(['shot', 'placed', 'power', 'chip', 'volley', 'header'])
/** @param {number} n @param {number} limit */
const clamp = (n, limit) => Math.max(-limit, Math.min(n, limit))

/** Stable variations without consuming simulation RNG. @param {string} id */
function variation(id) {
  let hash = 2166136261
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619)
  hash ^= hash >>> 16
  return (hash & 65535) / 65536
}

// B02 reports incident normal speed (m/s), proportional to the net impulse.
// Ignore settling below 0.1 m/s and compress the range up to a firm shot.
const netFloor = 0.1
/** @param {number} speed */
function netGain(speed) {
  return Math.min(1, Math.log1p(speed - netFloor) / Math.log1p(8))
}

/** @typedef {{event:MatchEvent, speed:number}} NetHit */
/** @param {NetHit} a @param {NetHit} b */
function sameRustle(a, b) {
  // Within a 20 Hz batch, fold light chatter into the strongest contact
  // on one ball-sized patch. Two forceful strikes always keep their voices.
  if (Math.min(a.speed, b.speed) >= 1 || a.event.part !== b.event.part ||
      Math.abs(a.event.tick - b.event.tick) >= 3) return false
  const p = a.event.pos, q = b.event.pos
  if (!p || !q) return false
  const dy = ('y' in p ? p.y : 0) - ('y' in q ? q.y : 0)
  return Math.hypot(p.x - q.x, dy, p.z - q.z) <= 0.22
}

/** @param {State} state @param {MatchEvent} event @param {Position} pos */
function crowdCue(state, event, pos) {
  switch (event.type) {
    case 'goal': return 'roar'
    case 'post':
    case 'save': return 'gasp'
    case 'whistle':
      // The shootout records its outcome on the whistle, including goals.
      if (event.shootout && event.decision === 'goal') return 'roar'
      if (event.shootout && event.decision === 'miss') return 'gasp'
      break
    case 'restart': {
      // A single award also produces separate ready and taken event IDs.
      if (event.reason === 'miss' || event.reason === 'goalKick') return 'gasp'
      if (event.reason != null) break
      const restart = /** @type {State['restart']} */ (event.restart)
      const kind = restart?.kind ?? event.kind ?? state.restart?.kind
      if (kind === 'goalKick') return 'gasp'
      break
    }
    case 'kick': {
      const direction = event.team === undefined ? 0 : state.attack[event.team]
      const kind = event.kind ?? event.action
      if ((typeof kind === 'string' && attempts.has(kind)) ||
          (direction * pos.x > 32 && Math.abs(pos.z) < 22)) return 'rise'
      break
    }
  }
}

/** @param {AudioContext} context @param {number} volume */
function createMixer(context, volume) {
  const effects = createEffects(context)
  const master = context.createGain()
  master.gain.value = volume
  master.connect(context.destination)

  /** @type {AudioBufferSourceNode | undefined} */
  let ambience
  function startCrowd() {
    const level = context.createGain()
    level.gain.value = 0
    level.gain.setTargetAtTime(0.085, context.currentTime, 0.3)
    level.connect(master)
    ambience = context.createBufferSource()
    ambience.buffer = effects.bed
    ambience.loop = true
    ambience.connect(level)
    ambience.start()
  }

  /**
   * @param {AudioBuffer} buffer @param {number} pan @param {number} gain
   * @param {number} rate @param {number} when
   */
  function play(buffer, pan, gain, rate, when) {
    const source = context.createBufferSource()
    source.buffer = buffer
    source.playbackRate.value = rate
    const stereo = context.createStereoPanner()
    stereo.pan.value = pan
    const level = context.createGain()
    level.gain.value = gain
    source.connect(stereo)
    stereo.connect(level)
    level.connect(master)
    source.start(when)
  }

  /** @param {State} state @param {MatchEvent} event @param {Team} seat @param {number} [strength] */
  function emit(state, event, seat, strength = 1) {
    const pos = event.pos ?? state.players.find(p => p.id === event.playerId)?.pos ?? state.ball.pos
    // Broadcast view from +Z. Both seats hear +X on the right, even after half-time.
    const pan = clamp(pos.x / 62, 0.88)
    const depth = clamp(pos.z / 34, 1)
    const v = variation(event.id)
    const now = context.currentTime
    const type = event.type
    if (type === 'kick' || type === 'touch' || type === 'tackle' || type === 'save' ||
        type === 'net' || type === 'post' || type === 'whistle') {
      play(effects[type], pan, (0.71 + 0.21 * depth) * strength, 0.94 + v * 0.12, now)
    }

    const cue = crowdCue(state, event, pos)
    if (cue) {
      const gain = cue === 'roar' ? (event.team === seat ? 0.91 : 0.78)
        : cue === 'gasp' ? 0.59 : 0.34
      play(effects[cue], pan * 0.45, gain, 1.04 - v * 0.08, now + 0.09 + v * 0.13)
    }
  }

  return {
    emit,
    ensureCrowd() { if (!ambience) startCrowd() },
    /** @param {number} n */
    setVolume(n) { master.gain.setTargetAtTime(n, context.currentTime, 0.012) },
    stop() {
      ambience?.stop()
      master.disconnect()
    }
  }
}

/**
 * One instance per client. Unlock from a user gesture and pass confirmed
 * snapshots to update. Events observed while locked are consumed silently.
 * @returns {{
 *   unlock: () => Promise<boolean>,
 *   update: (state:State, seat:Team) => void,
 *   setVolume: (volume:number) => void,
 *   dispose: () => void
 * }}
 */
export function createSound() {
  /** @type {AudioContext | undefined} */
  let context
  /** @type {ReturnType<typeof createMixer> | undefined} */
  let mixer
  let volume = 0.8
  let disposed = false
  // Event IDs include matchId. Retain them even across a rewind or reconnect.
  const seen = new Set()

  async function unlock() {
    if (disposed || !globalThis.AudioContext) return false
    try {
      context ??= new AudioContext()
      if (context.state !== 'running') await context.resume()
      if (disposed || context.state !== 'running') return false
      mixer ??= createMixer(context, volume)
      return true
    } catch {
      // Autoplay restrictions can be retried on the next gesture.
      return false
    }
  }

  /** @param {number} n */
  function setVolume(n) {
    if (disposed || !Number.isFinite(n)) return
    volume = Math.max(0, Math.min(1, n))
    mixer?.setVolume(volume)
  }

  /** @param {State} state @param {Team} seat */
  function update(state, seat) {
    if (disposed) return
    const active = context?.state === 'running' ? mixer : undefined
    active?.ensureCrowd()
    /** @type {NetHit[]} */
    const hits = []
    for (const event of state.events) {
      if (!event.id || seen.has(event.id)) continue
      seen.add(event.id)
      if (!active) continue
      if (event.type !== 'net' || typeof event.speed !== 'number') {
        active.emit(state, event, seat)
        continue
      }
      if (!Number.isFinite(event.speed) || event.speed <= netFloor) continue
      const hit = { event, speed: event.speed }
      const index = hits.findIndex(other => sameRustle(hit, other))
      if (index < 0) hits.push(hit)
      else if (hit.speed > hits[index].speed) hits[index] = hit
    }
    for (const { event, speed } of hits) active?.emit(state, event, seat, netGain(speed))
  }

  function dispose() {
    if (disposed) return
    disposed = true
    seen.clear()
    mixer?.stop()
    if (context) void context.close()
    mixer = undefined
    context = undefined
  }

  return { unlock, update, setVolume, dispose }
}
