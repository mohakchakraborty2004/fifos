const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
const lead = (p, v, t) => ({ x: p.x + v.x * t, z: p.z + v.z * t })
const direction = (a, b) => unit(b.x - a.x, b.z - a.z)

function unit(x, z) {
  const size = Math.max(0.001, Math.hypot(x, z))
  return { x: x / size, z: z / size }
}

// Prefer forward lanes with a clear first 20 m and a reachable receiver.
function passingLane(players, player, ball, sign) {
  const rivals = players.filter(p => p.team !== player.team && !p.red)
  const mates = players.filter(p => p.team === player.team && p !== player && p.position !== 'GK' && !p.red)
  let score = -Infinity, aim = unit(sign, 0)
  for (let dz = -1.2; dz < 1.3; dz += 0.2) {
    const lane = unit(sign, dz)
    const point = lead(ball, lane, 14)
    if (Math.abs(point.z) > 31) continue
    const space = Math.min(6, ...rivals.map(q => {
      const along = (q.pos.x - ball.x) * lane.x + (q.pos.z - ball.z) * lane.z
      if (along < 0 || along > 20) return Infinity
      return distance(q.pos, lead(ball, lane, along))
    }))
    const support = Math.min(12, ...mates.map(q => distance(q.pos, point)))
    const value = space - 0.27 * support + sign * lane.x * 3 - Math.abs(point.z) * 0.07
    if (value > score) {
      score = value
      aim = lane
    }
  }
  return { score, aim }
}

/** The same manual controls drive both sides. Read only this seat's current
 * snapshot. Time and the estimated total observation-to-action delay are seconds.
 * Each seat owns its key state in bot. The optional duel synchronizes presses.
 * @param {import('../contracts/index.mjs').State} s
 * @param {0|1} side
 * @param {object} bot
 * @param {number} now
 * @param {number} delay
 * @param {boolean} [duel]
 * @returns {Omit<import('../contracts/index.mjs').Command, 'matchId'|'tick'|'seq'>}
 */
export function control(s, side, bot, now, delay, duel = false) {
  const player = s.players.find(q => q.id === s.selected[side])
  const opponent = s.players.find(q => q.id === s.selected[1 - side])
  const keeper = s.players.find(q => q.position === 'GK' && q.team !== side)
  const { pos: ball, vel } = s.ball
  const sign = s.attack[side], x = sign * ball.x
  const target = { x: sign * 52.5, z: 0 }
  const d = distance(player.pos, ball)
  const future = lead(ball, vel, Math.min(0.65, delay + 0.04 + d / 11))
  const own = s.possession === side || (s.lastTouch?.team === side && s.possession == null)
  const carry = own && d < 1.6 && ball.y < 0.7
  const move = direction(player.pos, carry ? { x: target.x, z: ball.z * 0.6 } : future)
  // Re-aim during the wind-up toward the less covered post. Compensate for
  // some of the lateral velocity carried through contact.
  const drift = (player.vel.z * 0.12 + vel.z * 0.06) * (52.5 - x) / 20
  const z = (keeper?.pos.z > 0 ? -2.8 : 2.8) - Math.max(-0.8, Math.min(0.8, drift))
  const aim = direction(lead(ball, vel, delay + 0.04), { x: target.x, z })
  const c = { move, aim, sprint: true, shield: false, assist: 0, action: 'none', edge: 'hold', held: 0 }
  function press(action, duration, direction = aim) {
    bot.pending = { action, aim: direction, start: now, duration }
    bot.rush = null
    return { ...c, action, aim: direction, edge: 'press' }
  }
  if (bot.pending) {
    const { start, action, duration, aim: fixed } = bot.pending
    const held = now - start
    const release = bot.pending.heldOnce && held >= duration - 1e-5
    bot.pending.heldOnce = true
    if (release) {
      bot.pending = null
      bot.next = s.tick + 10
      if (['through', 'cutback'].includes(action)) bot.switchAt = s.tick + 21
    }
    return { ...c, action, aim: action === 'power' ? aim : fixed, held, edge: release ? 'release' : 'hold' }
  }
  if (s.restart) {
    if (side !== s.restart.team || s.restart.released || s.tick < bot.next) return c
    return s.restart.kind === 'kickoff'
      ? press('loft', 0.69, unit(sign, 0.06 * sign))
      : press('pass', 0.24, unit(sign, 0.18 * sign))
  }
  if (s.ball.heldBy) {
    if (s.ball.heldBy === player.id) {
      c.move = unit(sign, 0)
      if (player.keeper?.held > 1.5) {
        const outlet = s.players.filter(q => q.team === side && q !== player && !q.red &&
          (q.pos.x - player.pos.x) * sign > 4)
          .sort((a, b) => Math.abs(distance(a.pos, ball) - 17) - Math.abs(distance(b.pos, ball) - 17))[0]
        return press('pass', 0.15, outlet ? direction(ball, outlet.pos) : unit(sign, 0.32 * sign))
      }
    }
    return c
  }
  const pressure = opponent ? distance(opponent.pos, ball) : Infinity
  if (duel || (!player.recovery && s.tick >= bot.next && Math.abs(x) < 32 &&
    s.tick > (bot.duel ?? 0) + 240 && d < 2.1 && pressure < 2.1 && ball.y < 0.55)) {
    bot.duel = s.tick
    return press('tackle', 0.08, direction(player.pos, ball))
  }
  if (bot.switchAt && s.tick >= bot.switchAt && s.tick <= bot.switchAt + 12) {
    bot.switchAt = 0
    if (d > 2 && own && s.lastTouch?.playerId === player.id) {
      return press('switch', 0.05, direction(player.pos, future))
    }
  }
  if (x < -25 && (!own || pressure < 4)) {
    c.action = 'rush'
    c.edge = bot.rush == null ? 'press' : 'hold'
    bot.rush ??= now
    c.held = now - bot.rush
  } else bot.rush = null
  if (player.recovery || s.tick < bot.next) return c
  const separation = t => distance(lead(player.pos, player.vel, delay + t), lead(ball, vel, delay + t))
  const delta = separation(0.13), approaching = separation(0.4) < 2.1
  if (x > 29 && Math.abs(ball.z) < 12 && (approaching || delta < 1.6 || d < 1.1) && ball.y < 0.8) {
    if (x < 39 && keeper?.pos.x * sign < 42 && d > 2.5 && approaching) {
      return press('chip', 0.4, direction(ball, target))
    }
    return press('power', d > 2 ? 0.24 : 0.10)
  }
  if (ball.y >= 0.65 || !(delta < 1.45 || d < 1.1 || (approaching && x > 0))) return c
  if (x < -27 && d > 1.7) return c
  if (Math.abs(ball.z) > 9 && x > 31) return press('cutback', 0.1, direction(ball, { x: sign * 40, z: 0 }))
  if (x >= -7 && x < 10 && Math.abs(ball.z) < 23) {
    return press('loft', 0.13, direction(ball, { x: 42 * sign, z: ball.z * 0.2 }))
  }
  if (x >= 10 && x < 31) return press('through', 0.1, direction(ball, { x: 44 * sign, z: ball.z * 0.45 }))
  const lane = passingLane(s.players, player, ball, sign)
  if (x < -26) return press('pass', 0.16, lane.aim)
  if (pressure < 4 || lane.score > 4) return press('through', 0.1, lane.aim)
  return c
}
