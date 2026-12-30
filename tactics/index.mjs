import { effectiveKeeper } from '../contracts/keeper.mjs'

/**
 * @typedef {import('../contracts/index.mjs').State & {lineup?:Array<{width:string}>}} State
 * @typedef {import('../contracts/index.mjs').Player & {impact?:{kind:string}}} Player
 * @typedef {import('../contracts/index.mjs').Context} Context
 * @typedef {import('../contracts/index.mjs').Command} Command
 * @typedef {import('../contracts/index.mjs').V2} V2
 * @typedef {{press?:string, width?:string}} Style
 * @typedef {{team:number, bots:Player[], mates:Player[], rivals:Player[], style:Style}} Side
 */

const goal = 52.5
const penaltyWaitTicks = 48 // 0.8 seconds at 60 Hz
const strikes = new Set(['pass', 'driven', 'through', 'loft', 'cross', 'cutback', 'oneTwo',
  'shot', 'placed', 'power', 'chip', 'volley', 'header'])
/** @type {(n:number, low:number, high:number) => number} */
const clamp = (n, low, high) => Math.max(low, Math.min(high, n))
/** @type {(a:V2, b:V2) => number} */
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
/** @type {(p:V2, v:V2, t:number) => V2} */
const ahead = (p, v, t) => ({ x: p.x + t * v.x, z: p.z + t * v.z })
/** @type {(x:number, z:number) => V2} */
const field = (x, z) => ({ x: clamp(x, -52, 52), z: clamp(z, -33.5, 33.5) })

/** @param {Player} p */
const grounded = p => p.recovery > 0 && (p.impact?.kind === 'fall' || p.impact?.kind === 'slide')

/** @param {V2} from @param {V2} to @param {number} fallback */
function direction(from, to, fallback) {
  const d = distance(from, to)
  return d < 0.001 ? { x: fallback, z: 0 } : { x: (to.x - from.x) / d, z: (to.z - from.z) / d }
}

/** @param {Player[]} players @param {(p:Player)=>number} cost */
function best(players, cost) {
  let choice, score = Infinity
  for (const p of players) {
    const n = cost(p)
    if (n < score || (choice && n === score && p.id < choice.id)) {
      choice = p
      score = n
    }
  }
  return choice
}

/** @param {State} s @param {Player} p @returns {Command} */
function idle(s, p) {
  return {
    tick: s.tick, seq: s.tick, matchId: s.matchId, move: { x: 0, z: 0 },
    aim: direction(p.pos, s.ball.pos, s.attack[p.team]),
    action: 'none', edge: 'hold', held: 0, sprint: false, shield: false, assist: 0.65
  }
}

// B03 handles acceleration and braking. Ease the stick near a station, but
// run through an interception point to get within touching distance.
/** @param {Command} c @param {Player} p @param {V2} target */
function steer(c, p, target, urgent = false) {
  const d = distance(p.pos, target)
  const scale = d < 0.1 ? 0 : 1 / Math.max(d, urgent ? 0.5 : 2)
  c.move = { x: (target.x - p.pos.x) * scale, z: (target.z - p.pos.z) * scale }
  c.sprint = urgent && d > 3 && p.stamina > 0.22
}

/**
 * Bias the tactical stick, never the physical velocity. Neighbours are read
 * from the same world snapshot regardless of who controls them.
 * @param {State} s
 * @param {Player} p
 * @param {Command} c
 * @param {Player[]} mates
 * @param {boolean} individual Marking, checking or making a designated run.
 * @param {number} [line] Forward limit in attacking coordinates.
 */
function spaceSupport(s, p, c, mates, individual, line = goal) {
  if (p.recovery > 0 || 'pendingStrike' in p || s.restart) return
  // Protect a reception or challenge in the next half second.
  const bx = s.ball.pos.x - p.pos.x, bz = s.ball.pos.z - p.pos.z
  const vx = s.ball.vel.x - p.vel.x, vz = s.ball.vel.z - p.vel.z
  const t = clamp(-(bx * vx + bz * vz) / (vx * vx + vz * vz || 1), 0, 0.5)
  if ((bx + vx * t) ** 2 + (bz + vz * t) ** 2 < 2.5 ** 2) return

  let dx = 0, dz = 0, groupX = 0, groupZ = 0, weight = 0
  for (const q of mates) {
    if (q === p) continue
    const x = p.pos.x - q.pos.x, z = p.pos.z - q.pos.z
    const d2 = x * x + z * z
    if (d2 >= 14 * 14) continue
    const d = Math.sqrt(d2)
    const ux = d ? x / d : 0, uz = d ? z / d : p.id < q.id ? 1 : -1
    const rx = q.vel.x - p.vel.x, rz = q.vel.z - p.vel.z
    const closing = ux * rx + uz * rz
    // Look farther ahead on converging paths. Sidestep a head-on crossing
    // instead of braking both runners directly into the same lane.
    const range = 2.8 + clamp(0.45 * closing, 0, 4)
    if (d < range) {
      const push = (1 - d / range) * clamp(0.65 + closing * 0.09, 0.2, 1)
      const lateral = ux * rz - uz * rx
      const dodge = clamp(closing / 5, 0, 1) * (lateral < 0 ? 1 : -1)
      dx += push * (ux - dodge * uz)
      dz += push * (uz + dodge * ux)
    }
    // Align and gather only within a positional line. Fade out at the
    // edge of the neighbourhood and leave space around close teammates.
    if (!individual && p.position === q.position && d > 4 && !grounded(q)) {
      const w = Math.min(1, (d - 4) / 3, (14 - d) / 3)
      const cohesion = clamp(-closing / 5, 0, 1) * 0.045
      groupX += w * (rx * 0.012 - ux * cohesion)
      groupZ += w * (rz * 0.012 - uz * cohesion)
      weight += w
    }
  }
  if (weight) {
    const blend = Math.min(1 / Math.max(1, weight), 0.09 / Math.hypot(groupX, groupZ))
    dx += groupX * blend
    dz += groupZ * blend
  }
  const sign = s.attack[p.team]
  // Don't add forward movement at the offside line or push out of play.
  if (sign * p.pos.x >= line - 2 && sign * dx > 0) dx = 0
  if (Math.abs(p.pos.x) >= 51 && dx * p.pos.x > 0) dx = 0
  if (Math.abs(p.pos.z) >= 32 && dz * p.pos.z > 0) dz = 0
  if (!dx && !dz) return
  const scale = Math.min(1, (individual ? 0.26 : 0.42) / Math.hypot(dx, dz))
  const x = c.move.x + scale * dx, z = c.move.z + scale * dz
  const length = Math.max(1, Math.hypot(x, z))
  c.move = { x: x / length, z: z / length }
}

/**
 * @param {Command} c
 * @param {V2} ball
 * @param {V2} target
 * @param {Command['action']} action
 * @param {number} held
 */
function kick(c, ball, target, action, held) {
  c.aim = direction(ball, target, c.aim.x >= 0 ? 1 : -1)
  c.action = action
  c.edge = 'release'
  c.held = held
  c.sprint = false
}

// A short horizon limits overcommitment to a bouncing or slowing ball.
/** @param {Player} p @param {State['ball']} ball */
function intercept(p, ball) {
  const t = clamp(distance(p.pos, ball.pos) / 8, 0, 0.8)
  const point = ahead(ball.pos, ball.vel, t)
  return field(point.x, point.z)
}

/** @param {Player} p @param {State['ball']} ball */
function chaseCost(p, ball) {
  const reach = 0.7 + p.attributes.pace / 300 + 0.2 * p.stamina
  return distance(p.pos, intercept(p, ball)) / reach + p.recovery * 6
}

/**
 * After hitting the player first, work around the shield. Only the
 * current presser reads this, so a change of control never queues a move.
 * @param {State} s @param {Player} p @param {Command} c
 * @param {Player[]} rivals @param {number} gap
 */
function jockeyAfterContact(s, p, c, rivals, gap) {
  const ball = s.ball.pos
  // Use visible contact history from this duel, including a settling touch
  // by the carrier. A restart or a ball played away frees the next challenge.
  const failed = s.events.some(e => e.type === 'tackle' && e.playerId === p.id && e.outcome === 'playerFirst' &&
    e.tick > (s.lastRestart?.tick ?? -1) && e.tick < s.tick && s.tick - e.tick < 180 &&
    e.pos && distance(e.pos, ball) < 2)
  if (!failed) return false

  const { x, z } = c.aim
  const blocker = best(rivals, q => {
    const dx = q.pos.x - p.pos.x, dz = q.pos.z - p.pos.z
    const along = dx * x + dz * z
    return along > 0 && along < gap && Math.abs(dx * z - dz * x) < 0.4 ? along : Infinity
  })
  if (blocker) {
    // Stay on the nearer shoulder and face the ball while shuffling across.
    const axis = direction(blocker.pos, ball, s.attack[p.team])
    const side = Math.sign((p.pos.z - blocker.pos.z) * axis.x - (p.pos.x - blocker.pos.x) * axis.z) || 1
    const beyond = ahead(ball, axis, 0.3)
    steer(c, p, field(beyond.x - side * axis.z * 1.6, beyond.z + side * axis.x * 1.6))
    return true
  }
  // Step in once the ball is in front of the planted foot and within reach.
  return gap > 0.9 || p.facing.x * x + p.facing.z * z < 0.95
}

/**
 * Keep a live press on a quick throw until it is time to brake. Once
 * the keeper settles, abandon the chase even if no one has closed yet.
 * @param {State} s @param {Player[]} bots
 */
function settlingCatch(s, bots) {
  const last = s.lastTouch
  if (last?.kind !== 'catch' || last.playerId !== s.ball.heldBy || s.tick - last.tick > 90) return false
  return bots.every(p => {
    const gap = distance(p.pos, s.ball.pos)
    if (gap < 2) return false
    const dx = s.ball.pos.x - p.pos.x, dz = s.ball.pos.z - p.pos.z
    const closing = Math.max(0, (dx * p.vel.x + dz * p.vel.z) / gap)
    return gap > 1.5 + closing * closing / 18
  })
}

/**
 * A catch ends the chase. Screen two short outlets from the midfield
 * side and let the rest of the block recover behind the first line.
 * @param {State} s @param {Context['commands']} commands @param {Side} side
 */
function screenDistribution(s, commands, { team, bots, mates, rivals, style }) {
  const sign = s.attack[team]
  const ball = s.ball.pos
  const depth = sign * ball.x
  const shift = style.press === 'high' ? 6 : style.press === 'low' ? -4 : 0
  /** @type {Map<Player, V2>} */
  const screens = new Map()
  const outlets = rivals.filter(p => p.id !== s.ball.heldBy && !grounded(p) &&
    sign * (ball.x - p.pos.x) > 3 && distance(p.pos, ball) < 26)
  outlets.sort((a, b) => distance(a.pos, ball) - distance(b.pos, ball))
  for (const q of outlets) {
    const next = ahead(q.pos, q.vel, 0.35)
    const target = field(sign * Math.min(depth - 7, sign * next.x - 2), next.z * 0.85)
    if ([...screens.values()].some(t => distance(t, target) < 6)) continue
    const marker = best(bots, p => screens.has(p) ? Infinity :
      distance(p.pos, target) + (p.position === 'DF' ? 8 : 0))
    if (!marker) break
    screens.set(marker, target)
    if (screens.size === 2) break
  }
  for (const p of bots) {
    const x = 0.68 * sign * p.home.x + 0.57 * depth + shift
    let target = screens.get(p) ?? field(sign * Math.min(depth - 11, x), p.home.z * 0.8 + ball.z * 0.32)
    // An attacker caught behind the keeper peels off to the nearer side.
    if (sign * (ball.x - p.pos.x) < 1 && Math.abs(p.pos.z - ball.z) < 3) {
      const side = Math.sign(p.pos.z - ball.z) || Math.sign(p.home.z) || sign
      target = field(ball.x - sign, ball.z + side * 4)
    }
    const c = commands[p.id]
    steer(c, p, target)
    spaceSupport(s, p, c, mates, screens.has(p))
  }
}

/** @param {State} s @param {Context['commands']} commands @param {Side} side */
function defend(s, commands, { team, bots, mates, rivals, style }) {
  const sign = s.attack[team]
  const ball = s.ball.pos
  const depth = sign * ball.x
  const high = style.press === 'high'
  const low = style.press === 'low'
  const press = best(bots, p => chaseCost(p, s.ball))
  if (!press) return
  const gap = distance(press.pos, ball)
  const supported = bots.some(p => p !== press && distance(p.pos, ball) < 14 &&
    sign * (p.pos.x - ball.x) < -1)
  // Re-evaluate the turnover from the visible shape each tick. An isolated
  // or tired player screens the route inside until the block catches up.
  const counterpress = supported && press.stamina > 0.4 && gap < (high ? 15 : low ? 8 : 11)
  const close = s.possession == null || gap < 3 || depth < -22 || counterpress
  const c = commands[press.id]
  const screen = field(ball.x - sign * 2.2, ball.z * 0.96)
  steer(c, press, close ? intercept(press, s.ball) : screen, close)
  const jockey = s.possession != null && !s.ball.heldBy && gap < 1.65 &&
    jockeyAfterContact(s, press, c, rivals, gap)
  if (gap <= 5 && s.possession != null) {
    c.action = 'contain'
    c.sprint = false
  }
  if (!jockey && s.possession != null && !s.ball.heldBy && gap < 1.45 && ball.y < 0.8 &&
      press.balance > 0.45 && press.recovery <= 0 && s.tick % 12 === 0) {
    c.action = 'tackle'
    c.edge = 'press'
  }

  const rest = bots.filter(p => p !== press)
  const coverPoint = field(ball.x - sign * (close ? 6 : 9), ball.z * 0.68)
  const cover = best(rest, p => distance(p.pos, coverPoint) + (p.position === 'DF' ? 0 : 5))
  if (cover) steer(commands[cover.id], cover, coverPoint, true)

  // Reserve the far-side lane. Hand the deepest runners to separate markers.
  const block = rest.filter(p => p !== cover)
  const markers = block.filter(p => p.position !== 'FW' && p.home.z * ball.z > -180)
  const threats = rivals.filter(p => p.position !== 'GK' && !grounded(p) && distance(p.pos, ball) > 2 &&
    sign * p.pos.x < Math.min(12, depth + 5))
  threats.sort((a, b) => sign * (a.pos.x - b.pos.x))
  const marks = new Map()
  for (const runner of threats) {
    const projected = ahead(runner.pos, runner.vel, 0.45)
    const target = field(projected.x - sign * 1.8, projected.z * 0.94)
    const marker = best(markers, p => {
      const gap = distance(p.pos, target)
      if (marks.has(p) || gap >= 19) return Infinity
      return gap + Math.abs(target.z - p.home.z) * 0.45
    })
    if (marker) marks.set(marker, target)
  }
  for (const p of block) {
    const x = 0.68 * p.home.x + 0.57 * ball.x + sign * (high ? 6 : low ? -4 : 0)
    const z = p.home.z * (low && !s.lineup?.[team] ? 0.68 : 0.8) + ball.z * 0.32
    let station = marks.get(p) ?? field(x, z)
    // Route recovering players around the duel, even when their anchor lies
    // directly beyond the ball. Otherwise a forward can steal the press.
    const path = direction(p.pos, station, sign)
    const dx = ball.x - p.pos.x, dz = ball.z - p.pos.z
    const along = dx * path.x + dz * path.z
    if (along >= 0 && along < 7 && Math.abs(dx * path.z - dz * path.x) < 3 &&
        distance(p.pos, station) > along - 3) {
      const side = Math.sign(p.pos.z - ball.z) || Math.sign(p.home.z) || sign
      station = field(ball.x, ball.z + 5 * side)
    }
    steer(commands[p.id], p, station, sign * (p.pos.x - station.x) > 5)
    spaceSupport(s, p, commands[p.id], mates, marks.has(p))
  }
}

// Penalise opponents in the passing corridor as well as a marked receiver.
/** @param {V2} a @param {V2} b @param {Player[]} rivals */
function clearance(a, b, rivals) {
  const dx = b.x - a.x, dz = b.z - a.z
  const length2 = dx * dx + dz * dz
  let space = 6
  for (const p of rivals) {
    const t = ((p.pos.x - a.x) * dx + (p.pos.z - a.z) * dz) / length2
    if (t <= 0) continue
    space = Math.min(space, distance(p.pos, ahead(a, { x: dx, z: dz }, Math.min(t, 1))))
  }
  return space
}

/** @param {V2} ball @param {V2} centre @param {Player[]} rivals @param {number} sign */
function carryLane(ball, centre, rivals, sign) {
  let drive = centre
  // Look a stride or two ahead and take the clearer shoulder if the direct route closes.
  const forward = direction(ball, centre, sign)
  const next = ahead(ball, forward, 5)
  let room = clearance(ball, next, rivals)
  if (room < 2.4) {
    for (const side of [-1, 1]) {
      const lane = field(next.x - forward.z * side * 4, next.z + forward.x * side * 4)
      const space = clearance(ball, lane, rivals) - 0.15 * (Math.abs(lane.z) - Math.abs(ball.z))
      if (space > room) {
        room = space
        drive = lane
      }
    }
  }
  return drive
}

/** @param {Player} q @param {number} d */
const passArrival = (q, d) => ahead(q.pos, q.vel, Math.min(0.65, d / 24))

/**
 * @param {State} s
 * @param {Command} c
 * @param {Player} p
 * @param {Player[]} mates
 * @param {Player[]} rivals
 * @param {number} line
 */
function onBall(s, c, p, mates, rivals, line) {
  const sign = s.attack[p.team]
  const ball = s.ball.pos
  const toGoal = goal - sign * ball.x
  const nearest = best(rivals, r => distance(r.pos, ball))
  const pressure = nearest && distance(nearest.pos, ball) < 3
  const centre = field(sign * goal, 0)
  const drive = !pressure && s.possession === p.team ? carryLane(ball, centre, rivals, sign) : centre
  steer(c, p, distance(p.pos, ball) > 0.7 ? ball : drive)
  c.aim = direction(ball, drive, sign)

  // Under pressure the ball can still be within boot reach during the
  // follow-through. Only a confirmed strike starts this 0.2 s recovery.
  const last = s.lastTouch
  if (last?.playerId === p.id && strikes.has(last.kind) && s.tick - last.tick < 12) return

  // Different scan intervals and small aim errors without any private state
  // or random draws. Pressure shortcuts the wait for the next scan.
  const interval = 10 + Math.round((100 - p.attributes.composure) / 4)
  if (!pressure && (s.tick + p.number) % interval !== 0) return
  const error = ((s.tick + p.number) % 7 - 3) * (1 - p.attributes.composure / 100)
  if (Math.hypot(toGoal, ball.z) < 12 + p.attributes.shooting / 10 &&
      Math.abs(ball.z) < Math.min(15, 5 + toGoal * 0.7)) {
    // A block can replace lastTouch before the striker has replanted.
    if (s.events.some(e => e.type === 'kick' && e.playerId === p.id &&
        (e.kind === 'shot' || e.kind === 'chip') && s.tick - e.tick < 18)) return
    const keeper = rivals.find(r => r.position === 'GK')
    const side = keeper && keeper.pos.z > 0 ? -1 : 1
    const chip = keeper && sign * keeper.pos.x < goal - 7 && toGoal > 10
    kick(c, ball, { x: sign * goal, z: side * 2.4 + error }, chip ? 'chip' : 'shot', 0.42)
    return
  }

  // A high defensive line leaves room beyond its last outfielder. Lead
  // an onside runner into the channel if they can arrive before cover.
  if (line < 40 && toGoal < 72) {
    const runner = best(mates, q => {
      const gain = sign * (q.pos.x - ball.x)
      if (q === p || gain < 5 || gain > 22 || grounded(q) || q.position === 'DF' ||
          q.vel.x * sign < 1 || sign * q.pos.x > line || line - sign * q.pos.x > 9) return Infinity
      const target = field(q.pos.x + 8 * sign, q.pos.z + 0.35 * q.vel.z)
      if (distance(ball, target) > 31 || rivals.some(r => distance(r.pos, target) < 5)) return Infinity
      return distance(target, centre) + 0.3 * distance(target, ball)
    })
    if (runner) {
      const target = field(runner.pos.x + 8 * sign, runner.pos.z + 0.35 * runner.vel.z)
      const space = clearance(ball, target, rivals)
      kick(c, ball, target, space > 1.8 ? 'through' : 'loft', clamp(distance(ball, target) / 42, 0.3, 0.8))
      return
    }
  }
  // Grade the lane into the receiver's path. Under pressure keep the
  // shorter escape route, otherwise value progress toward the centre.
  const option = best(mates, q => {
    const d = distance(q.pos, ball)
    if (q === p || grounded(q) || d < 3 || d > 15 + p.attributes.passing * 0.32 || sign * q.pos.x > line) return Infinity
    const arrival = passArrival(q, d)
    const space = clearance(ball, arrival, rivals)
    const progress = sign * (arrival.x - ball.x)
    const switchPlay = p.attributes.passing >= 90 && ball.z * q.pos.z < -50
    if (pressure) return 0.4 * d - progress - space * 2 + (space < 1.6 ? 16 : 0) - (switchPlay ? 9 : 0)
    const inside = Math.abs(ball.z) - Math.abs(q.pos.z)
    return 0.45 * d - progress * 1.55 - space * 1.4 - inside * 0.28 +
      (space < 1.6 ? 16 : 0) - (switchPlay ? 6 : 0)
  })
  // A quiet scan can end with another stride. Keep stationary loose
  // balls playable even when the carrier has no safe forward outlet.
  if (s.possession === p.team || Math.hypot(s.ball.vel.x, s.ball.vel.z) > 2) {
    const gain = option ? sign * (option.pos.x - ball.x) : 0
    const open = option && clearance(ball, passArrival(option, distance(ball, option.pos)), rivals) > 1.8
    const cutback = toGoal < 15 && option && Math.abs(option.pos.z) + 5 < Math.abs(ball.z)
    if (!pressure && (!open || (gain < 8 && !cutback))) return
    if (pressure && nearest && distance(nearest.pos, ball) > 1.5 && gain < 4 &&
        clearance(ball, ahead(ball, direction(ball, centre, sign), 5), rivals) > 2.5) return
  }
  // A loft can clear the first presser if the landing area is free.
  if (pressure && (!option || sign * (option.pos.x - ball.x) < 4)) {
    const outlet = best(mates, q => {
      const gain = sign * (q.pos.x - ball.x)
      const d = distance(q.pos, ball)
      if (gain < 9 || d < 14 || d > 30 || grounded(q) || sign * q.pos.x > line) return Infinity
      const target = ahead(q.pos, q.vel, 0.65)
      if (rivals.some(r => distance(r.pos, target) < 3)) return Infinity
      return d * 0.45 - gain + Math.abs(target.z) * 0.25
    })
    if (outlet) {
      const target = ahead(outlet.pos, outlet.vel, 0.65)
      kick(c, ball, target, 'loft', clamp(distance(ball, target) / 47, 0.25, 0.75))
      return
    }
  }
  if (option) {
    const d = distance(ball, option.pos)
    const cross = toGoal < 18 && Math.abs(ball.z) > 14 && Math.abs(option.pos.z) < 12
    const run = option.vel.x * sign > 2 && d > 9 && sign * (option.pos.x - ball.x) > 3
    const action = cross ? 'cross' : run ? 'through' : d > 24 ? 'driven' : 'pass'
    const target = ahead(option.pos, option.vel, run ? 0.85 : 0.25)
    target.z += error
    const advancing = sign * (target.x - ball.x) > 5 && clearance(ball, target, rivals) > 1.8
    kick(c, ball, target, action, clamp(d / (advancing ? 38 : 55), 0.1, 0.8))
  } else {
    kick(c, ball, { x: sign * goal, z: 0 }, pressure ? 'loft' : 'through', pressure ? 0.6 : 0.15)
  }
}

/** @param {State} s @param {number} sign @param {Player[]} rivals */
function offsideLine(s, sign, rivals) {
  const defenders = rivals.map(p => sign * p.pos.x).sort((a, b) => b - a)
  return Math.max(0, sign * s.ball.pos.x, defenders[1] ?? goal)
}

/**
 * Reserve v²/(2a) for braking at a conservative 7 m/s² under B03 movement.
 * @param {State} s @param {Player} p @param {Command} c
 * @param {Player[]} mates @param {number} line @param {number} z
 */
function runOnside(s, p, c, mates, line, z) {
  const sign = s.attack[p.team]
  const speed = Math.max(0, sign * p.vel.x)
  const limit = Math.min(50, line - 1.3) - speed * speed / 14
  steer(c, p, field(sign * limit, z), true)
  spaceSupport(s, p, c, mates, true, line)
}

/** @type {WeakMap<State, {matchId:string, period:number, team:Player['team'],
 *   playerId:string, tick:number, receiver?:string, z?:number}>} */
const oneTwos = new WeakMap()

/**
 * Start from a confirmed live kick. Selection can keep the passer under
 * manual control for several ticks while the ball is travelling.
 * @param {State} s @param {Context['commands']} commands @param {Player[]} active
 */
function planReturnRun(s, commands, active) {
  const last = s.lastTouch
  let run = oneTwos.get(s)
  if (last?.kind === 'oneTwo' && last.deliberate && last.tick === s.tick - 1 &&
      last.tick !== s.lastRestart?.tick) {
    run = { matchId: s.matchId, period: s.period, team: last.team, playerId: last.playerId, tick: last.tick }
    oneTwos.set(s, run)
  }
  if (!run) return
  const { team, playerId, tick } = run
  const p = active.find(q => q.team === team && q.id === playerId)
  // Null possession is normal on the outbound pass. After reception only
  // the same teammate's dribble continues the move. A new kick ends it.
  const outbound = last?.tick === tick && last.kind === 'oneTwo' && last.playerId === playerId
  const receiving = s.possession === team && last?.kind === 'dribble' && last.playerId !== playerId &&
    (!run.receiver || last.playerId === run.receiver)
  if (s.phase !== 'live' || s.restart || s.ball.heldBy || s.matchId !== run.matchId ||
      s.period !== run.period || s.tick <= tick || s.tick - tick >= 120 ||
      last?.team !== team || (s.possession != null && s.possession !== team) ||
      (!outbound && !receiving) || commands[s.selected[team]]?.action === 'cancel' ||
      !p || p.position === 'GK' || p.recovery > 0 || 'pendingStrike' in p ||
      effectiveKeeper(s, team)?.id === playerId) {
    oneTwos.delete(s)
    return
  }
  if (receiving) run.receiver = last.playerId
  if (Object.hasOwn(commands, playerId)) {
    if (run.z != null) oneTwos.delete(s) // control returned to the runner
    return
  }

  const sign = s.attack[team]
  const rivals = active.filter(q => q.team !== team)
  const line = offsideLine(s, sign, rivals)
  if (run.z == null) {
    // Commit once to the less obstructed diagonal, away from the pass.
    const x = sign * Math.min(line - 1.3, sign * p.pos.x + 10)
    const a = field(x, p.pos.z - sign * 7)
    const b = field(x, p.pos.z + sign * 7)
    /** @param {V2} target */
    const space = target => clearance(p.pos, target, rivals) + clearance(s.ball.pos, target, rivals)
      + Math.min(7, Math.abs(target.z - s.ball.pos.z)) * 0.4 - Math.max(0, Math.abs(target.z) - 30)
    run.z = (space(a) >= space(b) ? a : b).z
  }
  // Reserve only the passer. The receiver still chooses whether to return it.
  const mates = active.filter(q => q.team === team && q.position !== 'GK')
  const c = idle(s, p)
  runOnside(s, p, c, mates, line, run.z)
  commands[p.id] = c
}

// One short call per live match. Like selection locks, this belongs to the
// authoritative simulation instance and cannot leak into a replay or rematch.
/** @type {WeakMap<State, {matchId:string, period:number, team:number, caller:string,
 *   seq:number, start:number, id:string, z:number}>} */
const runs = new WeakMap()

/**
 * A routed press commits one teammate to a channel for up to two seconds.
 * Holds, releases and neutral gap commands leave the original deadline alone.
 * @param {State} s
 * @param {Command} input
 * @param {Player} caller
 * @param {Player[]} free
 * @param {Player[]} rivals
 * @param {Player|undefined} check
 * @param {Player|undefined} runner
 * @param {number} line
 */
function callRun(s, input, caller, free, rivals, check, runner, line) {
  const { team } = caller
  const sign = s.attack[team]
  const ball = s.ball.pos
  let call = runs.get(s)
  if (input.action === 'run' && input.edge === 'press' && input.matchId === s.matchId &&
      (!call || input.seq > call.seq)) {
    const choice = best(free, p => {
      const d = distance(p.pos, ball)
      const depth = sign * p.pos.x
      const progress = depth - sign * ball.x
      if (p.recovery > 0 || p.stamina <= 0.22 || 'pendingStrike' in p ||
          d < 3 || d > 32 || progress < -10 || depth + 4 > Math.min(50, line)) return Infinity
      // Prefer a new passing option over redirecting the automatic sprinter
      // or pulling the short option and central defenders out of position.
      const cost = p.position === 'DF' ? 18 : p.position === 'MF' ? 3 : 0
      return cost + (p === runner ? 12 : p === check ? 6 : 0) +
        Math.abs(d - 12) - 0.45 * progress - clearance(ball, p.pos, rivals)
    })
    if (!choice) return
    // Open a diagonal lane off the carrier's shoulder. Wide players cut
    // inside, central players peel away from the straight passing lane.
    const side = Math.sign(choice.pos.z - ball.z) || Math.sign(choice.home.z) || sign
    const z = clamp(choice.pos.z * 0.6 + (ball.z + side * 9) * 0.4, -30, 30)
    call = { matchId: s.matchId, period: s.period, team, caller: caller.id,
      seq: input.seq, start: s.tick, id: choice.id, z }
    runs.set(s, call)
  }
  if (!call) return
  const p = free.find(q => q.id === call.id)
  if (!p || p.recovery > 0 || 'pendingStrike' in p || distance(p.pos, ball) < 2) return
  return call
}

const deliveries = new Set(['pass', 'driven', 'through', 'loft', 'cross', 'cutback', 'oneTwo'])

/**
 * Keep support moving while a teammate has the first route to a live pass.
 * This is a tactical estimate only. A deflection ends it immediately.
 * @param {State} s @param {Player[]} players
 */
function passReceiver(s, players) {
  const last = s.lastTouch
  if (s.possession != null || s.restart || s.ball.heldBy || !last?.deliberate ||
      !deliveries.has(last.kind) || last.tick <= 0 || last.tick === s.lastRestart?.tick ||
      s.tick - last.tick > 120 || s.tick <= last.tick) return
  const { pos, vel } = s.ball
  const speed = Math.hypot(vel.x, vel.z)
  if (speed < 2) return
  const winner = best(players, p => {
    if (p.id === last.playerId || grounded(p)) return Infinity
    const along = ((p.pos.x - pos.x) * vel.x + (p.pos.z - pos.z) * vel.z) / speed
    if (along < -1) return Infinity
    const t = clamp(along / speed, 0, 1.4)
    const gap = distance(p.pos, ahead(pos, vel, t))
    if (gap > 1.5 + 6 * t) return Infinity
    return t + gap / 7 + p.recovery
  })
  if (winner?.team === last.team && winner.position !== 'GK' &&
      effectiveKeeper(s, winner.team)?.id !== winner.id) return winner
}

/** @param {State} s @param {Context['commands']} commands @param {Side} side @param {Player} [receiver] */
function attack(s, commands, { team, bots, mates, rivals, style }, receiver) {
  const sign = s.attack[team]
  const ball = s.ball.pos
  const depth = sign * ball.x
  const line = offsideLine(s, sign, rivals)
  const carrier = receiver ?? best(mates, p => grounded(p) ? Infinity : chaseCost(p, s.ball))
  if (carrier && !s.ball.heldBy && bots.includes(carrier)) {
    const c = commands[carrier.id]
    if (receiver || distance(carrier.pos, ball) > 1.25 || ball.y > 0.95 || carrier.recovery > 0) {
      steer(c, carrier, intercept(carrier, s.ball), true)
    } else {
      onBall(s, c, carrier, mates, rivals, line)
    }
  }

  const free = bots.filter(p => p !== carrier || s.ball.heldBy)
  // Form the triangle around the expected reception point while the
  // pass travels, with one checking option and a runner on each side.
  const pivot = receiver ? intercept(receiver, s.ball) : ball
  const side = Math.abs(pivot.z) < 2 ? -sign : Math.sign(pivot.z)
  const checkAt = field(pivot.x - 6 * sign, pivot.z - side * 9)
  const check = best(free, p => distance(p.pos, checkAt) + (p.position === 'MF' ? 0 : 8))
  const runAt = field(pivot.x + 13 * sign, Math.abs(pivot.z) > 20 ? side * 12 : pivot.z + side * 8)
  const runner = best(free, p => p === check ? Infinity :
    distance(p.pos, runAt) + (p.position === 'DF' ? 18 : p.role === 'SS' ? -10 : 0))
  const diagonal = field(pivot.x + 9 * sign, pivot.z - side * 8)
  const link = receiver && best(free, p => p === check || p === runner || p.position === 'DF' ? Infinity :
    distance(p.pos, diagonal))
  const called = carrier && carrier.id === s.selected[team] && !bots.includes(carrier) &&
    s.phase === 'live' && !s.restart && !s.ball.heldBy && s.possession === team &&
    carrier.recovery <= 0 && distance(carrier.pos, ball) < 2
    ? callRun(s, commands[carrier.id], carrier, free, rivals, check, runner, line) : undefined
  if (!called) runs.delete(s)
  // C17 already places the XI at the selected width in world space.
  const width = s.lineup?.[team] ? 1 : style.width === 'wide' ? 1.15 : style.width === 'narrow' ? 0.72 : 0.94
  for (const p of free) {
    if (p.id === called?.id) {
      runOnside(s, p, commands[p.id], mates, line, called.z)
      continue
    }
    const wing = Math.sign(p.home.z)
    let x = sign * p.home.x * 0.7 + depth * 0.6 + 12
    let z = p.home.z * width + ball.z * 0.25
    if (p === check) {
      x = sign * checkAt.x
      z = checkAt.z
    } else if (p === link) {
      x = sign * diagonal.x
      z = diagonal.z
    } else if (p === runner) {
      x = sign * runAt.x + (p.role === 'SS' ? 5 : 0)
      z = runAt.z
    } else if (p.position === 'FW') {
      // Pin the centre or draw the far defender away from the checking run.
      x = depth + (p.role === 'ST' ? 12 : 16)
      z = depth > 26 ? wing * 7 : p.home.z * width
      if (p.role === 'ST') z = 0.45 * p.home.z + ball.z * 0.2
    } else if ((p.role === 'RB' || p.role === 'LB') && wing === side &&
               depth > -12 && style.press !== 'low' && p.stamina > 0.4) {
      // Go around a narrow winger or underlap one hugging the touchline.
      x = depth + 8
      z = side * (Math.abs(ball.z) > 22 ? 16 : 28)
    } else if (p.position === 'MF' && p.role !== 'DM' && depth > 29 && wing !== side) {
      x = 40
      z = -side * 6
    }
    if (receiver && p.role === 'SS' && p !== check) {
      x = Math.max(x, Math.min(20 + sign * pivot.x, line - 2))
      z = -side * 13
    }
    const target = field(sign * Math.min(x, line - 1.3), z)
    steer(commands[p.id], p, target, p === runner || p === link || sign * p.pos.x > line)
    spaceSupport(s, p, commands[p.id], mates, p === runner || p === check, line)
  }
}

/**
 * C12 fixes the forward axis and maps stick Z to a slope of 0.38.
 * Pick a target on the goal line, then allow for execution error. Only
 * the match's seeded stream and the taker's own profile inform the kick.
 * @param {State} s
 * @param {Context} ctx
 * @param {Player} p
 * @param {Command} c
 */
function penalty(s, ctx, p, c) {
  const end = s.phase === 'shootout' ? 1 : s.attack[p.team]
  const club = ctx.clubs.find(q => q.id === s.clubs[p.team])
  const foot = club?.players.find(q => q.id === p.id)?.foot === 'L' ? -1 : 1
  const { shooting, composure } = p.attributes
  const skill = (shooting + composure) / 200
  // Two independent draws give a triangular spread around the intended
  // target. Less composed finishers can pull a corner attempt past the post.
  const error = (ctx.rng() - ctx.rng()) * (1.9 - 1.5 * skill)
  const side = ctx.rng() < 0.5 ? -1 : 1
  const central = ctx.rng() < 0.08
  const target = central ? 0.8 * ctx.rng() : 2.8 + 0.4 * ctx.rng()
  const targetZ = side * (target + error)
  const z = clamp(targetZ / (11 * 0.38), -1, 1)
  // Inside-foot spin comes from the lateral movement stick. Both sticks
  // are world-relative, including when a regulation penalty faces -X.
  const curl = central ? 0 : end * foot * 0.3
  c.move = { x: end * Math.sqrt(1 - curl * curl), z: curl }
  c.aim = { x: end * Math.sqrt(1 - z * z), z }
  c.action = 'shot'
  c.edge = 'release'
  c.held = (central ? 0.47 : 0.43) + 0.12 * skill + 0.25 * ctx.rng()
}

/**
 * @param {State} s
 * @param {Context} ctx
 * @param {number} team
 * @param {Player[]} bots
 * @param {Player[]} mates
 * @param {NonNullable<State['restart']> & {preparedTick?:number}} r
 */
function restart(s, ctx, team, bots, mates, r) {
  const { commands } = ctx
  const sign = s.attack[team]
  const ours = r.team === team
  const taker = ours && (mates.find(p => p.id === r.takerId) ??
    best(mates.filter(p => p.position !== 'GK'), p => distance(p.pos, r.pos)))
  for (const p of bots) {
    const c = commands[p.id]
    if (p === taker) {
      if (r.kind === 'penalty') {
        // C12 selects the keeper on the preparation tick. Leave the taker
        // idle across the next control updates. A retake gets a fresh tick,
        // while reconnects and restored snapshots keep the original deadline.
        if (r.preparedTick != null && s.tick - r.preparedTick >= penaltyWaitTicks) {
          penalty(s, ctx, p, c)
        }
        continue
      }
      // Keep approaching and offering a release through any dead-ball delay.
      // Only the restart/contact planner can actually put the ball in play.
      steer(c, p, r.pos)
      const receiver = best(mates, q => {
        if (q === p || q.position === 'GK') return Infinity
        const d = distance(q.pos, r.pos)
        return Math.abs(d - 10) + (r.kind === 'kickoff' && sign * q.pos.x > 0 ? 20 : 0)
      })
      const shot = r.kind === 'direct' && goal - sign * r.pos.x < 25
      if (shot) {
        kick(c, r.pos, { x: sign * goal, z: p.number % 2 ? 2.7 : -2.7 }, 'shot', 0.45)
      } else if (r.kind === 'corner') {
        kick(c, r.pos, { x: sign * 43, z: 0 }, 'cross', 0.55)
      } else {
        const target = receiver?.pos ?? { x: r.pos.x + sign * 8, z: 0 }
        kick(c, r.pos, target, r.kind === 'goalKick' ? 'loft' : 'pass',
          clamp(distance(r.pos, target) / 55, 0.12, 0.7))
      }
    } else if (r.kind === 'kickoff') {
      const x = Math.min(-0.5, sign * p.home.x)
      const minDepth = ours ? 0 : Math.sqrt(Math.max(0, 100 - p.home.z ** 2))
      steer(c, p, field(sign * Math.min(x, -minDepth), p.home.z))
    } else if (!ours) {
      const radius = r.kind === 'throw' ? 2.5 : 10
      if (distance(p.pos, r.pos) < radius) {
        const away = direction(r.pos, p.pos, -sign)
        steer(c, p, ahead(r.pos, away, radius))
      }
    }
  }
}

/**
 * Fill unassigned outfield commands and any nominated AI penalty taker.
 * A run press or a confirmed one-two can reserve an off-ball runner.
 * @param {State} s
 * @param {Context} ctx
 * @returns {void}
 */
export function planAI(s, ctx) {
  const { commands } = ctx
  const call = runs.get(s)
  if (call && (s.phase !== 'live' || s.restart || s.matchId !== call.matchId ||
      s.period !== call.period || s.possession !== call.team || s.selected[call.team] !== call.caller ||
      !Object.hasOwn(commands, call.caller) || s.tick - call.start >= 120 || s.tick < call.start)) {
    runs.delete(s)
  }
  // Canonical summation order for steering and equal-depth marking ties.
  const active = s.players.filter(p => !p.red).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  planReturnRun(s, commands, active)
  const setPiece = s.phase === 'kickoff' || s.phase === 'restart' ||
    (s.phase === 'shootout' && s.restart?.kind === 'penalty')
  /** @type {false | NonNullable<State['restart']>} */
  const r = setPiece && (s.restart ?? { kind: 'kickoff', team: s.possession ?? 0, pos: { x: 0, z: 0 } })
  const live = s.phase === 'live' || s.phase === 'extra'
  const receiver = live ? passReceiver(s, active) : undefined
  const manual = receiver && (Object.hasOwn(commands, receiver.id) ||
    (s.lastTouch && Object.hasOwn(commands, s.lastTouch.playerId)))
  let possession = s.possession
  // A stationary loose ball at a player's feet must still invite a kick.
  if (live && possession == null && s.ball.pos.y < 0.7) {
    const first = best(active, p => grounded(p) ? Infinity : distance(p.pos, s.ball.pos))
    if (first && distance(first.pos, s.ball.pos) < 1) possession = first.team
  }

  for (const team of /** @type {const} */ ([0, 1])) {
    // Resolve from the original squad order on every tick. Even an idle
    // outfield command would reserve the stand-in's slot ahead of C08.
    const keeperId = effectiveKeeper(s, team)?.id
    const takerId = r && r.team === team ? r.takerId : undefined
    const players = active.filter(p => p.team === team && (p.id !== keeperId || p.id === takerId))
    const mates = players.filter(p => p.position !== 'GK')
    const bots = []
    for (const p of players) {
      // C08 owns all other keeper inputs, including the defending keeper.
      if (p.position === 'GK' && !(r && r.kind === 'penalty' && takerId === p.id)) continue
      if (Object.hasOwn(commands, p.id)) continue
      commands[p.id] = idle(s, p)
      if (!grounded(p)) bots.push(p)
    }
    if (!bots.length) continue
    if (r) {
      restart(s, ctx, team, bots, players, r)
    } else if (live) {
      const rivals = active.filter(p => p.team !== team)
      const club = ctx.clubs.find(c => c.id === s.clubs[team])
      const style = /** @type {{tactics?:Style}} */ (club)?.tactics ?? {}
      const side = { team, bots, mates, rivals, style }
      const sign = s.attack[team]
      const depth = sign * s.ball.pos.x
      if (s.ball.heldBy && rivals.some(p => p.id === s.ball.heldBy) && !settlingCatch(s, bots)) {
        screenDistribution(s, commands, side)
      } else if (possession === team) {
        attack(s, commands, side)
      } else if (possession != null || receiver?.team !== team) {
        defend(s, commands, side)
      } else if (depth < -32 || manual) {
        // Keep the existing chase and cover around a deep outlet or human
        // handoff. Distant forwards can still show upfield for the next ball.
        defend(s, commands, side)
        if (depth >= 0) continue
        const x = sign * Math.min(depth + 20, offsideLine(s, sign, rivals) - 2)
        for (const p of bots) {
          if (p.position === 'FW' && p !== receiver && distance(p.pos, s.ball.pos) > 25) {
            steer(commands[p.id], p, field(x, p.home.z))
          }
        }
      } else {
        attack(s, commands, side, receiver)
      }
    }
  }
}
