import { effectiveKeeper } from '../contracts/keeper.mjs'

/** @typedef {{injuries?:Array<{playerId:string, clearedTick?:number|null}>}} Squad */
/** @typedef {import('../contracts/index.mjs').State & {
 *   personnel?:Squad[], shootout?:{eligible?:string[][]}|null, restart?:{released?:boolean}|null
 * }} State */
/** @typedef {import('../contracts/index.mjs').Command} Command */
/** @typedef {import('../contracts/index.mjs').Player} Player */
/** @typedef {import('../contracts/index.mjs').V2} V2 */
/** @typedef {{player:Player, score:number}} Candidate */

const SWITCH_MARGIN = 2 // metres
const AUTO_DWELL = 12 // ticks at 60 Hz
const MANUAL_DWELL = 30

// Per live simulation, never shared by two matches (even with identical IDs).
// A restored snapshot starts with its selected IDs and no pending input locks.
/** @type {WeakMap<State, {matchId:string, tick:number, sides:Array<{id:string, until:number, seq:number}>}>} */
const locks = new WeakMap()

/** @param {State} s */
function switchLocks(s) {
  let memory = locks.get(s)
  if (!memory || memory.matchId !== s.matchId || s.tick < memory.tick) {
    const sides = [0, 1].map(() => ({ id: '', until: 0, seq: -1 }))
    memory = { matchId: s.matchId, tick: s.tick, sides }
    locks.set(s, memory)
  }
  memory.tick = s.tick
  return memory.sides
}

/** @param {V2} a @param {V2} b */
function distance(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z)
}

/** @param {State} s */
function ballTarget(s) {
  const { pos, vel } = s.ball
  // Lead a moving ball briefly, without chasing a long extrapolation of a shot.
  const lead = Math.min(0.18, 4 / Math.hypot(vel.x, vel.z))
  return { x: pos.x + lead * vel.x, z: pos.z + lead * vel.z }
}

/**
 * Players are already ranked by ball opportunity. Prefer a teammate inside
 * a 60-degree cone, using range to distinguish players on a similar bearing.
 * @param {Candidate[]} ranked
 * @param {Player} active
 * @param {Command | null | undefined} input
 * @param {string} preview
 */
function alternative(ranked, active, input, preview) {
  const first = ranked.find(c => c.player !== active)
  if (!first) return
  // Keep the marker steady while two potential targets trade a narrow lead.
  const previous = ranked.find(c => c.player.id === preview && c.player !== active)
  const fallback = previous && previous.score < first.score + 1 ? previous.player : first.player
  if (!input) return fallback
  const { move, aim } = input
  // B04 supplies explicit right-stick/arrow aim, falling back to movement.
  const dir = Math.hypot(aim.x, aim.z) >= 0.2 ? aim : move
  const length = Math.hypot(dir.x, dir.z)
  if (length < 0.2) return fallback

  let choice = fallback
  let best = Infinity
  for (const { player: p } of ranked) {
    if (p === active) continue
    const x = p.pos.x - active.pos.x
    const z = p.pos.z - active.pos.z
    const range = Math.hypot(x, z)
    if (!range) continue
    const alignment = (dir.x * x + dir.z * z) / (length * range)
    if (alignment < 0.5) continue
    const cost = range + 40 * (1 - alignment)
    if (cost < best) {
      choice = p
      best = cost
    }
  }
  return choice
}

/**
 * Resolve both seats before routing input. The caller keys each present human
 * command by the resulting selected ID in ctx.commands, then calls planAI.
 * An absent seat still has a valid selection for display, but reserves nobody.
 * @param {State} s
 * @param {Array<Command | null | undefined>} inputs World-space commands in team order
 * @param {import('../contracts/index.mjs').Context} ctx Read-only tick context
 * @returns {void}
 */
export function selectPlayers(s, inputs, ctx) {
  const sides = switchLocks(s)
  const restart = s.phase === 'live' ? null : s.restart
  const target = restart?.pos ?? ballTarget(s)

  for (const team of /** @type {const} */ ([0, 1])) {
    const lock = sides[team]
    const input = inputs[team]?.matchId === s.matchId ? inputs[team] : null
    const press = input?.action === 'switch' && input.edge === 'press' &&
      input.seq > lock.seq
    if (press) lock.seq = input.seq

    // Rebuild from the on-field roster so a substitution invalidates both IDs immediately.
    const injuries = s.personnel?.[team]?.injuries
    const participants = s.phase === 'shootout' ? s.shootout?.eligible?.[team] : undefined
    const players = s.players.filter(p => p.team === team && !p.red &&
      (!participants || participants.includes(p.id)) &&
      !injuries?.some(i => i.playerId === p.id && i.clearedTick == null))
    // A stand-in retains the roster position of an outfielder. Release them
    // back to the outfield pool as soon as a natural keeper enters.
    const keeper = effectiveKeeper(s, team)
    const eligible = players.filter(p => p.position !== 'GK' && p.id !== keeper?.id)
    const taking = restart?.team === team
    const taker = taking && players.find(p => p.id === restart.takerId)
    const keeperRestart = taking ? restart.kind === 'goalKick' : restart?.kind === 'penalty'
    const holder = !restart && players.find(p => p.id === s.ball.heldBy)

    // Rank once per side. A nearby deliberate touch matters only in possession.
    const ranked = eligible.map(p => {
      const carrying = s.possession === team && s.lastTouch?.playerId === p.id &&
        s.lastTouch.deliberate && distance(p.pos, s.ball.pos) <= 1.4 && !restart
      return { player: p, score: carrying ? -SWITCH_MARGIN : distance(p.pos, target) }
    })
    ranked.sort((a, b) => a.score - b.score ||
      (a.player.id < b.player.id ? -1 : a.player.id > b.player.id ? 1 : 0))

    const best = ranked[0]
    const fixed = taker || (keeperRestart && keeper) || (taking && best?.player) || holder
    if (!best && !fixed) {
      s.selected[team] = s.nextSelected[team] = ''
      continue
    }

    const current = ranked.find(c => c.player.id === s.selected[team])
    let active = fixed || current?.player || best.player
    const preview = s.nextSelected[team]
    if (fixed || !current || lock.id !== current.player.id) lock.until = 0
    if (!fixed && press) {
      active = alternative(ranked, active, input, preview) ?? active
      lock.until = s.tick + MANUAL_DWELL
    } else if (!fixed && current && s.tick >= lock.until && current.score - best.score >= SWITCH_MARGIN) {
      active = best.player
      lock.until = s.tick + AUTO_DWELL
    }

    lock.id = active.id
    s.selected[team] = active.id
    // The marker is public. Even a neutral frame can retain a previous aim
    // through alternative's tie preference, so use only the field ranking.
    const pendingPenalty = taking && restart.kind === 'penalty' && !restart.released
    const next = pendingPenalty
      ? ranked.find(c => c.player !== active)?.player
      : alternative(ranked, active, input, preview)
    s.nextSelected[team] = next?.id ?? ''
  }
}
