const clamp = (x, min, max) => Math.min(max, Math.max(min, x))
const height = 1.44
const clearance = 1.25

// Stay on the near side of play, inside the advertising boards and in
// front of both goal lines. Slide along an arc to see past nearby players.
function chooseEye(s, previous, side, eye) {
  const b = s.ball.pos
  const wing = clamp((b.z - 29) / 5, 0, 1)
  const box = clamp((Math.abs(b.x) - 47) / 6, 0, 1)
  const ideal = -side * (2 + 3 * wing + box)
  let best, lowest = Infinity
  for (let offset = -5; offset <= 5; offset++) {
    const x = clamp(b.x + offset, -47.5, 47.5)
    const z = Math.min(35, b.z + Math.max(1.75, Math.sqrt(30 - offset * offset) - 2.5 * box))
    const dx = x - b.x, dz = z - b.z
    const range = Math.hypot(dx, dz)
    if (range < 4.2) continue
    let cost = 0.2 * (offset - ideal) ** 2
    if (previous != null) cost += 0.18 * (offset - previous) ** 2
    const tx = eye ? x - eye.x : 0, tz = eye ? z - eye.z : 0
    const travelSq = tx * tx + tz * tz
    for (const p of s.players) {
      if (p.red) continue
      // A clear endpoint can still take the damped camera through a player.
      // Score the closest approach along the move, including on held frames.
      if (travelSq > 0) {
        const ex = eye.x - p.pos.x, ez = eye.z - p.pos.z
        const t = clamp(-(ex * tx + ez * tz) / travelSq, 0, 1)
        const gapSq = (ex + t * tx) ** 2 + (ez + t * tz) ** 2
        cost += 10 * Math.max(0, clearance ** 2 - gapSq) ** 2
      }
      const px = p.pos.x - b.x, pz = p.pos.z - b.z
      const along = (px * dx + pz * dz) / range
      if (along < 0 || along > range + 2) continue
      const gap = Math.abs(px * dz - pz * dx) / range
      if (along < range) cost += 10 * Math.max(0, 0.65 - gap) ** 2
      cost += 24 * Math.max(0, 1.8 - Math.hypot(gap, range - along)) ** 2
    }
    if (cost < lowest) {
      best = { x, z, offset }
      lowest = cost
    }
  }
  return best
}

// A keeper at the rail can fill the frame just as the ball passes the
// post. Go around the outside of that body before turning into the goal.
// Otherwise advance a little after the rebound to see past stationary legs.
function clearGoal(s, target) {
  const b = s.ball.pos
  const end = Math.sign(b.x)
  const x = Math.abs(b.x)
  if (x <= 48 || Math.abs(b.z) >= 8) return
  const blocked = s.players.some(p => !p.red && Math.abs(end * p.pos.x - 47.5) < 1.4 &&
    p.pos.z > 2 && p.pos.z < 7)
  const reach = blocked ? 49.65 : 48.35
  const blend = blocked ? clamp((x - 48) / 4, 0, 1)
    : clamp(2.4 - b.z, 0, 1) * clamp(x - 52.5, 0, 1)
  target.x += (end * reach - target.x) * blend
  target.z += (b.z + (blocked ? 3.7 : 4.65) - target.z) * blend
  // Similar triangles bound the sightline at the plane of the posts.
  if (x > 52.5 && Math.abs(b.z) < 3.66) {
    const depth = x - 52.5
    const limit = Math.max(0, 3.33 - b.z) * (x - end * target.x) / depth
    target.z = Math.min(target.z, b.z + limit)
  }
}

/**
 * Opt-in replay lens. Call update only on selected replay frames. Reset
 * between clips, then let the normal broadcast rig write the live pose.
 * @param {typeof import('three')} THREE
 * @param {import('three').PerspectiveCamera} camera
 */
export function createPitchside(THREE, camera) {
  const eye = new THREE.Vector3()
  const aim = new THREE.Vector3()
  const target = new THREE.Vector3()
  const lastEye = new THREE.Vector3()
  const rotation = new THREE.Quaternion()
  let tick, match, side, offset
  function reset() {
    tick = undefined
    offset = undefined
  }

  /**
   * @param {import('../contracts/index.mjs').State} s
   * @param {number} dt Presentation seconds
   */
  function update(s, dt) {
    const b = s.ball.pos
    const cut = tick === undefined || match !== s.matchId || s.tick < tick ||
      s.tick - tick > 24 || Math.hypot(b.x - aim.x, b.z - aim.z) > 12
    if (cut) {
      side = b.x < 0 ? -1 : 1
      offset = undefined
    }
    const step = clamp(dt, 0, 0.1)
    lastEye.copy(eye)
    const desired = chooseEye(s, offset, side, cut ? null : eye)
    offset = desired.offset
    const velocity = s.ball.vel
    // Lead compensates for the 20 Hz sample hold. The replay clock can
    // run at twice match speed before the finish. Bound travel and turn
    // by presentation time even when a snapshot arrives late.
    const lead = cut ? 0 : 0.055
    const dx = clamp(velocity.x * lead, -1.3, 1.3)
    const dz = clamp(velocity.z * lead, -1.3, 1.3)
    target.set(clamp(desired.x + dx, -47.5, 47.5), height, Math.min(35, desired.z + dz))
    clearGoal(s, target)
    if (cut) eye.copy(target)
    else {
      target.sub(eye).multiplyScalar(1 - Math.exp(-16 * step))
      eye.add(target.clampLength(0, 47 * step))
    }

    // Steer around bodies even while the damped rail catches up.
    for (const p of s.players) {
      if (p.red) continue
      const dx = eye.x - p.pos.x, dz = eye.z - p.pos.z
      const gap = Math.hypot(dx, dz)
      if (gap < clearance) {
        const push = clearance - gap
        eye.x += gap ? dx / gap * push : -side * push
        eye.z += gap ? dz / gap * push : 0
      }
    }
    eye.x = clamp(eye.x, -50, 50)
    eye.z = clamp(eye.z, -35, 35)
    if (!cut) eye.sub(lastEye).clampLength(0, 47 * step).add(lastEye)
    target.set(b.x, 0.67 + 0.7 * Math.max(0, b.y - 0.7), b.z)
    if (cut) aim.copy(target)
    else aim.lerp(target, 1 - Math.exp(-20 * step))

    camera.position.copy(eye)
    camera.lookAt(aim)
    if (cut) rotation.copy(camera.quaternion)
    else rotation.rotateTowards(camera.quaternion, 3.5 * step)
    camera.quaternion.copy(rotation)
    camera.zoom = 1
    camera.fov = Math.max(42, 2 * Math.atan(0.56 / camera.aspect) * 180 / Math.PI)
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
    tick = s.tick
    match = s.matchId
  }
  return { update, reset }
}
