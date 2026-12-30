/** @param {number} value */
const clamp01 = value => Math.max(0, Math.min(1, value))
/** @param {number} value */
const rating = value => (value - 1) / 98

/** @typedef {{tick:number,dx:number,dz:number,strength:number,kind:'pressure'|'stumble'|'fall'|'slide',durationTicks:number}} Impact */

/** @param {number} t */
const smooth = t => t * t * (3 - 2 * t)

/**
 * Duels owns the initial push and sets the action lock after movement. Age is
 * measured from that tick, even when play skips ticks during a stoppage.
 * @param {import('../contracts/index.mjs').Player & {impact?:Impact}} p
 * @param {number | undefined} tick
 */
function groundResponse(p, tick) {
  const hit = p.impact
  if (!hit || tick == null || tick <= hit.tick) return
  const age = tick - hit.tick
  if (age >= hit.durationTicks) {
    delete p.impact
    return
  }

  const phase = age / hit.durationTicks
  if (hit.kind === 'pressure') {
    return { support: 1, friction: 0, pressure: hit.strength * (1 - smooth(phase)) }
  }

  // A stumble retains partial footing. A body on the ground skids before
  // planting a knee and regaining traction. Friction is mu*g in m/s².
  const stumble = hit.kind === 'stumble'
  const plant = stumble ? 0.12 : 0.4 + 0.15 * hit.strength
  const rise = smooth(clamp01((phase - plant) / (1 - plant)))
  const support = stumble ? 1 - (0.45 + 0.4 * hit.strength) * (1 - rise) : rise
  const mu = hit.kind === 'slide' ? 0.55 : stumble ? 0.45 : 0.72
  return { support, friction: mu * 9.81, pressure: 0 }
}

/** Rotate through the shorter arc, limiting the angle in radians per tick.
 * @param {import('../contracts/index.mjs').V2} facing
 * @param {import('../contracts/index.mjs').V2} target
 * @param {number} limit
 */
function turn(facing, target, limit) {
  const length = Math.hypot(target.x, target.z)
  if (!length) return facing

  const cross = facing.x * target.z - facing.z * target.x
  const dot = facing.x * target.x + facing.z * target.z
  const angle = Math.atan2(cross || 0, dot)
  if (Math.abs(angle) <= limit) return { x: target.x / length, z: target.z / length }

  const heading = Math.atan2(facing.z, facing.x) + Math.sign(angle) * limit
  return { x: Math.cos(heading), z: Math.sin(heading) }
}

/**
 * Lead a running turn with the hips, opening up the pivot as momentum falls.
 * The current facing resolves which shoulder leads a near-180 degree cut.
 * @param {import('../contracts/index.mjs').V2} facing
 * @param {import('../contracts/index.mjs').V2} velocity
 * @param {import('../contracts/index.mjs').V2} move
 * @param {number} speed
 */
function runningHeading(facing, velocity, move, speed) {
  const lead = 0.8 + 0.75 * smooth(clamp01((7.5 - speed) / 4.5)) +
    1.6 * smooth(clamp01(1 - speed / 4.2))
  const cross = velocity.x * move.z - velocity.z * move.x
  const dot = velocity.x * move.x + velocity.z * move.z
  const error = Math.atan2(cross || 0, dot)
  if (Math.abs(error) <= lead) return move

  const side = velocity.x * facing.z - velocity.z * facing.x
  const sign = Math.abs(error) > 2.8 && Math.abs(side) > 0.02 * speed
    ? Math.sign(side) : Math.sign(error)
  const heading = Math.atan2(velocity.z, velocity.x) + sign * lead
  return { x: Math.cos(heading), z: Math.sin(heading) }
}

/**
 * Advance only this player's ground motion by one simulation tick.
 * Missing input means coast under braking. Distances are metres, times seconds.
 * @param {import('../contracts/index.mjs').Player & {impact?:Impact}} p
 * @param {import('../contracts/index.mjs').Command | null | undefined} c
 * @param {Pick<import('../contracts/index.mjs').Context, 'dt'> & {
 *   tick?:number, keeperTargets?:Map<string, import('../contracts/index.mjs').V2>
 * }} ctx Absolute simulation tick, falling back to the command tick.
 * @returns {void}
 */
export function movePlayer(p, c, ctx) {
  const { dt } = ctx
  const { vel: incoming, attributes } = p
  const speed = Math.hypot(incoming.x, incoming.z)
  const recovering = p.recovery > 0
  // Remove round-off left by repeated subtraction at an exact tick boundary.
  p.recovery = p.recovery <= dt + 1e-12 ? 0 : p.recovery - dt

  const response = groundResponse(p, ctx.tick ?? c?.tick)
  // Only the recovery timer can lock input. Even an early release lets the
  // player take a short step while the remainder of the get-up blends out.
  const support = Math.max(recovering ? 0 : 0.2, response?.support ?? 1)
  const move = recovering ? null : c?.move
  const magnitude = move ? Math.hypot(move.x, move.z) : 0
  const x = move && magnitude ? move.x / magnitude : 0
  const z = move && magnitude ? move.z / magnitude : 0
  const shuffle = c?.shield || (c?.action === 'contain' && c.edge !== 'release')
  const sprint = c?.sprint && !shuffle && magnitude > 0
  const pace = rating(attributes.pace)
  const strength = rating(attributes.strength)
  const fitness = 0.75 + 0.25 * clamp01(p.stamina / 0.75)
  // A braced player gives up less traction under pressure. Driving against
  // the push costs more than moving with it. Never add the push to velocity.
  let grip = 1
  if (response?.pressure && p.impact) {
    const opposed = clamp01(-(x * p.impact.dx + z * p.impact.dz))
    const brace = 0.35 * strength + (shuffle ? 0.4 : 0)
    grip -= response.pressure * (1 - brace) * (0.3 + 0.4 * opposed)
  }
  const footing = (0.55 + 0.45 * p.balance) * fitness * grip

  // A planted stance decouples torso and travel. No aim holds the current facing.
  const look = shuffle ? c?.aim : move && magnitude && speed
    ? runningHeading(p.facing, incoming, move, speed) : move
  if (!recovering && look) {
    const turnRate = 10 / (1 + 0.18 * speed)
    p.facing = turn(p.facing, look, turnRate * footing * support * dt)
  }

  const forward = p.facing.x * x + p.facing.z * z
  const runSpeed = sprint ? 7 + 2.5 * pace : 4.5 + 1.5 * pace
  const shuffleSpeed = (2.4 + 0.8 * strength) * (1 + 0.2 * forward)
  const targetSpeed = (shuffle ? shuffleSpeed : runSpeed) * fitness * Math.min(1, magnitude) * support * grip

  // Split the tick's acceleration budget between passive sliding friction
  // (strictly opposite travel) and active footwork. Never steer with drag.
  const drag = response ? response.friction * (1 - support) * dt : 0
  const retained = speed && drag ? Math.max(0, 1 - drag / speed) : 1
  const vx = incoming.x * retained
  const vz = incoming.z * retained

  // Blend steering into a braking plant around 120° (cosine -0.5). Widen
  // the transition with stopping distance, up to a full sprint stop (~4 m).
  // The width is in cosine units. A direct reversal still targets zero.
  const along = incoming.x * x + incoming.z * z
  const brake = 9 + 2 * strength
  let drive = 1
  if (along < 0) {
    const stopDistance = speed * speed / (2 * brake * footing)
    const width = Math.max(0.01, Math.min(0.5, stopDistance / 8))
    drive = smooth(clamp01(0.5 + (along / speed + 0.5) / width))
  }

  // At running pace, plant harder as the cut opens from ~30° to ~70°.
  // A change of gait already budgets traction for the change of speed.
  // A sprint stop and an about-face share the same initial brake.
  const running = !shuffle && !recovering && !response ? smooth(clamp01(speed - 5)) : 0
  let plant = 0
  if (running) {
    const matched = smooth(clamp01(2 - Math.abs(speed - targetSpeed)))
    const fast = smooth(clamp01(speed - 6))
    const effort = Math.max(running * matched, fast * smooth(clamp01(targetSpeed - 6)))
    const cut = smooth(clamp01((0.86 - along / speed) / 0.5))
    plant = Math.max(effort * cut, fast * smooth(clamp01(1 - targetSpeed)))
    drive *= 1 - 0.15 * plant
  }
  const targetX = x * targetSpeed * drive
  const targetZ = z * targetSpeed * drive
  // During keeper possession, distinguish commanded motion from carried momentum.
  ctx.keeperTargets?.set(p.id, { x: targetX, z: targetZ })
  const dx = targetX - vx
  const dz = targetZ - vz
  const change = Math.hypot(dx, dz)
  const braking = along * targetSpeed < speed * speed * retained

  // Once hips lead travel by 20–33°, use the outside foot to redirect
  // momentum. Only the lateral fraction can use this support on exit.
  if (running && change && targetSpeed > speed - 1) {
    const alignment = (p.facing.x * incoming.x + p.facing.z * incoming.z) / speed
    const lean = smooth(clamp01((0.94 - alignment) / 0.1))
    const lateral = (incoming.x * dz - incoming.z * dx) / (speed * change)
    const exit = smooth(clamp01(1 + targetSpeed - speed))
    plant = Math.max(plant, running * exit * lean * lateral * lateral)
  }
  // One acceleration budget, bounded even when braking and steering together.
  const agility = rating(attributes.acceleration)
  const traction = (braking ? brake : 5 + 3 * agility) * footing
  const planted = traction + (11 * fitness - traction) * plant * p.balance * agility
  const step = planted * support * dt
  if (along < 0 && speed * retained <= step) {
    // Even a small residual velocity must not flip sign in one tick.
    p.vel = { x: 0, z: 0 }
  } else if (change <= step) {
    p.vel = { x: targetX, z: targetZ }
  } else {
    const fraction = step / change
    p.vel = { x: vx + dx * fraction, z: vz + dz * fraction }
  }

  // Integrate with mean velocity. A stride covers both footfalls and freezes at rest.
  const travelX = (incoming.x + p.vel.x) * dt * 0.5
  const travelZ = (incoming.z + p.vel.z) * dt * 0.5
  p.pos = { x: p.pos.x + travelX, z: p.pos.z + travelZ }
  const distance = Math.hypot(travelX, travelZ)
  const strideLength = 1.2 + 0.34 * distance / dt
  const down = response && recovering && (p.impact?.kind === 'slide' || p.impact?.kind === 'fall')
  if (!down) p.stride = (p.stride + distance / strideLength * support) % 1

  // Weight transfer under braking reduces the next push until balance returns.
  const load = braking ? Math.min(change, step) * clamp01(speed / 5) : 0
  const regain = recovering ? 0.15 : shuffle ? 0.95 : 0.65
  p.balance = clamp01(p.balance + regain * support * grip * dt - load * (0.14 - 0.035 * strength))

  const endurance = rating(attributes.stamina)
  const effort = clamp01(speed / 5)
  const restore = sprint ? 0 : 0.014 * (1 - effort)
  const cost = (sprint ? 0.025 : 0.003) * effort * (1 - 0.4 * endurance)
  p.stamina = clamp01(p.stamina + dt * (restore - cost))
}
