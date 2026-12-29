const clamp = (x, min, max) => Math.min(max, Math.max(min, x))
const height = 1.44

// Stay on the near side of play, inside the advertising boards and in
// front of both goal lines. Slide along an arc to see past nearby players.
function chooseEye(s, previous, side) {
  const b = s.ball.pos
  const wing = clamp((b.z - 29) / 5, 0, 1)
  const box = clamp((Math.abs(b.x) - 40) / 10, 0, 1)
  const ideal = -side * (2 + 3 * wing + box)
  let best, lowest = Infinity
  for (let offset = -5; offset <= 5; offset++) {
    const x = clamp(b.x + offset, -45, 45)
    const z = Math.min(35, b.z + Math.sqrt(30 - offset * offset) - box)
    const dx = x - b.x, dz = z - b.z
    const range = Math.hypot(dx, dz)
    if (range < 4.5) continue
    let cost = 0.1 * (offset - ideal) ** 2
    if (previous != null) cost += 0.35 * (offset - previous) ** 2
    for (const p of s.players) {
      if (p.red) continue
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
    const desired = chooseEye(s, offset, side)
    offset = desired.offset
    target.set(desired.x, height, desired.z)
    if (cut) eye.copy(target)
    else {
      target.sub(eye).multiplyScalar(1 - Math.exp(-7 * step))
      eye.add(target.clampLength(0, 16 * step))
    }

    // Steer around bodies even while the damped rail catches up.
    for (const p of s.players) {
      if (p.red) continue
      const dx = eye.x - p.pos.x, dz = eye.z - p.pos.z
      const gap = Math.hypot(dx, dz)
      if (gap < 1.25) {
        const push = 1.25 - gap
        eye.x += gap ? dx / gap * push : -side * push
        eye.z += gap ? dz / gap * push : 0
      }
    }
    eye.x = clamp(eye.x, -48, 48)
    eye.z = clamp(eye.z, -35, 35)
    target.set(b.x, 0.58 + 0.7 * Math.max(0, b.y - 0.5), b.z)
    if (cut) aim.copy(target)
    else aim.lerp(target, 1 - Math.exp(-14 * step))

    camera.position.copy(eye)
    camera.lookAt(aim)
    camera.zoom = 1
    camera.fov = Math.max(55, 2 * Math.atan(0.73 / camera.aspect) * 180 / Math.PI)
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
    tick = s.tick
    match = s.matchId
  }
  return { update, reset }
}
