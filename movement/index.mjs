/** @param {number} value */
const clamp01 = value => Math.max(0, Math.min(1, value))
/** @param {number} value */
const rating = value => (value - 1) / 98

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
 * Advance only this player's ground motion by one simulation tick.
 * Missing input means coast under braking. Distances are metres, times seconds.
 * @param {import('../contracts/index.mjs').Player} p
 * @param {import('../contracts/index.mjs').Command | null | undefined} c
 * @param {import('../contracts/index.mjs').Context} ctx
 * @returns {void}
 */
export function movePlayer(p, c, ctx) {
  const { dt } = ctx
  const { vel, attributes } = p
  const speed = Math.hypot(vel.x, vel.z)
  const recovering = p.recovery > 0
  // Remove round-off left by repeated subtraction at an exact tick boundary.
  p.recovery = p.recovery <= dt + 1e-12 ? 0 : p.recovery - dt

  const move = recovering ? null : c?.move
  const magnitude = move ? Math.hypot(move.x, move.z) : 0
  const x = move && magnitude ? move.x / magnitude : 0
  const z = move && magnitude ? move.z / magnitude : 0
  const shuffle = c?.shield || (c?.action === 'contain' && c.edge !== 'release')
  const sprint = c?.sprint && !shuffle && magnitude > 0
  const pace = rating(attributes.pace)
  const strength = rating(attributes.strength)
  const fitness = 0.75 + 0.25 * clamp01(p.stamina / 0.75)
  const footing = (0.55 + 0.45 * p.balance) * fitness

  // A planted stance decouples torso and travel. No aim holds the current facing.
  const look = shuffle ? c?.aim : move
  if (!recovering && look) {
    const turnRate = 10 / (1 + 0.18 * speed)
    p.facing = turn(p.facing, look, turnRate * footing * dt)
  }

  const forward = p.facing.x * x + p.facing.z * z
  const runSpeed = sprint ? 7 + 2.5 * pace : 4.5 + 1.5 * pace
  const shuffleSpeed = (2.4 + 0.8 * strength) * (1 + 0.2 * forward)
  const targetSpeed = (shuffle ? shuffleSpeed : runSpeed) * fitness * Math.min(1, magnitude)

  // A hard cut back (>120 degrees) spends the entire step braking to a plant.
  // For gentler cuts one acceleration budget covers both braking and steering,
  // so higher speeds naturally require a wider turning circle.
  const along = vel.x * x + vel.z * z
  const plant = along < -0.5 * speed
  const targetX = plant ? 0 : x * targetSpeed
  const targetZ = plant ? 0 : z * targetSpeed
  const dx = targetX - vel.x
  const dz = targetZ - vel.z
  const change = Math.hypot(dx, dz)
  const braking = along * targetSpeed < speed * speed
  const acceleration = braking ? 9 + 2 * strength : 5 + 3 * rating(attributes.acceleration)
  const step = acceleration * footing * dt
  if (along < 0 && speed <= step) {
    // Even a small residual velocity must not flip sign in one tick.
    p.vel = { x: 0, z: 0 }
  } else if (change <= step) {
    p.vel = { x: targetX, z: targetZ }
  } else {
    const fraction = step / change
    p.vel = { x: vel.x + dx * fraction, z: vel.z + dz * fraction }
  }

  // Integrate with mean velocity. A stride covers both footfalls and freezes at rest.
  const travelX = (vel.x + p.vel.x) * dt * 0.5
  const travelZ = (vel.z + p.vel.z) * dt * 0.5
  p.pos = { x: p.pos.x + travelX, z: p.pos.z + travelZ }
  const distance = Math.hypot(travelX, travelZ)
  const strideLength = 1.2 + 0.34 * distance / dt
  p.stride = (p.stride + distance / strideLength) % 1

  // Weight transfer under braking reduces the next push until balance returns.
  const load = braking ? Math.min(change, step) * clamp01(speed / 5) : 0
  const regain = recovering ? 0.15 : shuffle ? 0.95 : 0.65
  p.balance = clamp01(p.balance + regain * dt - load * (0.14 - 0.035 * strength))

  const endurance = rating(attributes.stamina)
  const effort = clamp01(speed / 5)
  const restore = sprint ? 0 : 0.014 * (1 - effort)
  const cost = (sprint ? 0.025 : 0.003) * effort * (1 - 0.4 * endurance)
  p.stamina = clamp01(p.stamina + dt * (restore - cost))
}
