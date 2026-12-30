/** @typedef {import('../contracts/index.mjs').State} State */
/**
 * @typedef {object} CameraOptions
 * @property {number} [height] Eye height in metres (18–36, default 25).
 * @property {number} [zoom] Magnification (0.75–1.35, default 1).
 * @property {number} [speed] Tracking speed multiplier (0.5–2, default 1).
 * @property {boolean} [reducedMotion] Wider, steadier shot with less anticipation.
 */

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x))
const mix = (a, b, t) => a + (b - a) * t
function ramp(lo, hi, x) {
  const t = clamp((x - lo) / (hi - lo), 0, 1)
  return t * t * (3 - 2 * t)
}

// Exact critically damped step for a fixed target, with velocity retained on retarget.
function spring() {
  let value, velocity
  return (target, frequency, dt, cut) => {
    if (cut) {
      value = target
      velocity = 0
    } else {
      const error = value - target
      const slope = velocity + frequency * error
      const decay = Math.exp(-frequency * dt)
      value = target + (error + slope * dt) * decay
      velocity = (velocity - frequency * slope * dt) * decay
    }
    return value
  }
}

/** Weight moving teammates by time and miss distance along the ball's path.
 * @param {State} s
 * @param {number} seat
 */
function composition(s, seat, x, z, vx, vz, steady) {
  const team = s.possession ?? s.lastTouch?.team
  const speed = Math.hypot(vx, vz)
  const pass = ramp(7, 16, speed)
  let dx = 0, dz = 0, weight = 0
  for (const p of s.players) {
    if (p.red) continue
    const px = p.pos.x - x, pz = p.pos.z - z
    const distance = Math.hypot(px, pz)
    if (p.id === s.selected[seat]) {
      const influence = 0.18 * ramp(1, 5, distance) * (1 - ramp(12, 26, distance))
      dx += influence * px
      dz += influence * pz
    }
    if (!pass || p.team !== team) continue
    const ux = vx - p.vel.x, uz = vz - p.vel.z
    const t = (px * ux + pz * uz) / Math.max(1, ux * ux + uz * uz)
    const miss = Math.hypot(px - t * ux, pz - t * uz)
    const chance = ramp(0, 0.35, t) * (1 - ramp(0.9, 2, t)) * (1 - ramp(2, 10, miss))
    weight += chance
    dx += 0.15 * pass * chance * (px + p.vel.x * t)
    dz += 0.15 * pass * chance * (pz + p.vel.z * t)
  }

  const lead = (steady ? 0.13 : 0.23) * ramp(3, 10, speed)
  const aheadX = lead * vx + dx / Math.max(1, weight)
  const aheadZ = lead * vz + dz / Math.max(1, weight)
  const box = ramp(23, 39, Math.abs(x))
  // On the near wing yaw pushes the corner outwards. Follow farther down
  // the rail there, but leave the goal and the top of the box in the shot.
  const limit = 38.5 + 7.5 * ramp(8, 34, z)
  const aimX = clamp(x + clamp(aheadX, -10, 10), -limit, limit)
  const lane = z + clamp(aheadZ, -10, 10)
  const aimZ = mix(-4.5 + 0.65 * Math.max(0, lane), 2 + 0.45 * lane, box)
  return { aimX, aimZ, box, switchPlay: ramp(11, 23, Math.abs(vz)) }
}

/**
 * Local broadcast rig. The owner supplies a root-level PerspectiveCamera,
 * sets its aspect on resize and retains ownership after disposal.
 * @param {typeof import('three')} THREE
 * @param {import('three').PerspectiveCamera} camera
 * @param {CameraOptions} [options]
 */
export function createCamera(THREE, camera, options = {}) {
  const point = new THREE.Vector3()
  const pan = spring(), tilt = spring(), lift = spring()
  const rail = spring(), lens = spring(), truck = spring(), farSide = spring()
  let height = 25, zoom = 1, speed = 1, steady = false
  let matchId, tick, anchorX, anchorZ, lastX, lastZ
  let vx = 0, vz = 0, retreatWeight = 0, disposed = false

  /** @param {CameraOptions} settings */
  function configure(settings) {
    if (Number.isFinite(settings.height)) height = clamp(settings.height, 18, 36)
    if (Number.isFinite(settings.zoom)) zoom = clamp(settings.zoom, 0.75, 1.35)
    if (Number.isFinite(settings.speed)) speed = clamp(settings.speed, 0.5, 2)
    if (settings.reducedMotion !== undefined) steady = !!settings.reducedMotion
  }
  configure(options)

  // Minimum tangent of half the vertical FOV to contain a world point.
  function extent(x, y, z) {
    point.set(x, y, z).applyMatrix4(camera.matrixWorldInverse)
    return Math.max(Math.abs(point.x) / camera.aspect, Math.abs(point.y)) / -point.z
  }

  /**
   * @param {State} s Read-only interpolated match state.
   * @param {number} dt Render interval, seconds.
   * @param {0|1} [seat]
   */
  function update(s, dt, seat = 0) {
    if (disposed) return
    const { pos: b, vel } = s.ball
    // A replay seek, new match or teleported restart is a cut, never a whip pan.
    const cut = tick === undefined || matchId !== s.matchId || s.tick < tick ||
      Math.hypot(b.x - lastX, b.z - lastZ) > 18
    matchId = s.matchId
    tick = s.tick
    lastX = b.x
    lastZ = b.z
    dt = clamp(dt, 0, 0.1)

    const slack = steady ? 1.4 : 0.75
    anchorX = cut ? b.x : clamp(anchorX, b.x - slack, b.x + slack)
    anchorZ = cut ? b.z : clamp(anchorZ, b.z - slack, b.z + slack)
    const blend = cut ? 1 : 1 - Math.exp(-dt * 10)
    vx = mix(vx, vel.x, blend)
    vz = mix(vz, vel.z, blend)
    const shot = composition(s, seat, anchorX, anchorZ, vx, vz, steady)
    const rate = (steady ? 6 : 8) * speed
    const x = pan(shot.aimX, rate, dt, cut)
    const z = tilt(shot.aimZ, rate, dt, cut)
    const y = lift(clamp(b.y - 1, 0, 12) * (steady ? 0.12 : 0.2), 6, dt, cut)

    // Show the goal before the cross. Slide eye and target together so
    // framing changes leave the camera-relative input direction intact.
    // The second spring follows more slowly to soften movement at high zoom.
    const distance = Math.abs(mix(anchorX, shot.aimX, 0.4))
    const zone = ramp(7, 29, distance) * (1 - ramp(30, 41, distance))
    // When playing out from the back leave space for the outlet upfield.
    const team = s.possession ?? s.lastTouch?.team
    const retreat = team != null && s.attack[team] * anchorX < 0
    // An interception can reverse the lead by five metres in one tick.
    // Ease only that handoff (50 ms time constant), never the control aim.
    const handoff = cut || !zone ? 1 : 1 - Math.exp(-20 * dt)
    retreatWeight = mix(retreatWeight, retreat ? 1 : 0, handoff)
    const lead = Math.sign(anchorX) * 5.4 * zone * mix(1, ramp(25, 36, distance), retreatWeight)
    // At kickoff the taker stands behind the centre spot. Leave a little
    // room in front of the ball instead of centring on the taker's heels.
    const focus = s.restart?.kind === 'kickoff' && (s.phase === 'kickoff' || s.phase === 'countdown')
      ? b.x + 0.35 * s.attack[s.restart.team] : shot.aimX + lead
    const offset = truck(steady ? shot.aimX : focus, steady ? rate : 6.4 * speed, dt, cut) - x
    camera.position.set(x * 0.27 + offset, rail(height, 5, dt, cut), 92)
    camera.lookAt(x + offset, y, z)
    camera.updateMatrixWorld()

    // Zoom 0.85 matches A01 at midfield. At 1, use 85% of that span
    // (18% taller players). Ease back out on the wings for long switches.
    const degrees = steady ? 17 : mix(16, 13.4, shot.box) * (1 + 0.1 * shot.switchPlay)
    const aspectScale = Math.max(1, (16 / 9) / camera.aspect)
    const wide = ramp(17, 26, Math.abs(anchorZ))
    const base = Math.tan(degrees * Math.PI / 360) * aspectScale *
      (steady ? 1 : mix(0.85, 1, wide)) / zoom
    const ball = extent(b.x, b.y, b.z)
    // Do not pull back for the predicted path of a shot beyond the net.
    const aheadX = b.x + vx * 0.25
    const ahead = extent(steady ? aheadX : clamp(aheadX, -53, 53), b.y, b.z + vz * 0.25)
    const goal = Math.sign(x) * 52.5
    const posts = Math.max(extent(goal, 2.44, -3.66), extent(goal, 0, 3.66), extent(goal, 2.44, 3.66))
    const goalWidth = steady ? shot.box / 0.84 : ramp(24, 33, distance) / 0.86
    const width = 1 + Math.max(0, z - 5) / 135
    // Establish the wide shot on cuts, then compensate for distance during
    // sustained far-side buildup. Give switches and the penalty area priority.
    const depth = farSide(cut ? 0 : ramp(1, 12, -anchorZ) * (1 - wide), 3, dt, cut)
    const buildup = steady ? 0 : ramp(0.85, 1, zoom) * (1 - shot.box)
    const tighten = 0.16 * depth * buildup * (1 - shot.switchPlay)
    let target = Math.max(base * width * Math.max(1 - tighten, zoom / 1.35),
      goalWidth * posts, ahead / 0.72, ball / 0.75)
    for (const p of s.players) {
      if (p.red) continue
      // Frame short options from boots to head. Fade the margin outside
      // passing range so crossing its boundary does not jerk the lens.
      if (buildup && p.team === team) {
        const d = Math.hypot(p.pos.x - b.x, p.pos.z - b.z)
        if (d < 20) {
          const weight = buildup * (1 - ramp(15, 20, d)) / 0.9
          target = Math.max(target, weight * extent(p.pos.x, 0, p.pos.z),
            weight * extent(p.pos.x, 1.8, p.pos.z))
        }
      }
      // Allow room beneath the boots of a possible switch outlet on the near flank.
      if (p.pos.z < 15) continue
      point.set(p.pos.x, 0, p.pos.z).applyMatrix4(camera.matrixWorldInverse)
      const lane = 1 - ramp(16, 24, Math.abs(p.pos.x - (x + offset)))
      target = Math.max(target, (1 - shot.box) * lane * point.y / point.z / 0.86)
    }
    // Keep an emergency margin even during slow tracking or a sudden deflection.
    const tangent = Math.max(ball / 0.9, lens(target, 5, dt, cut))
    camera.fov = Math.atan(tangent) * 360 / Math.PI
    camera.zoom = 1
    camera.updateProjectionMatrix()
  }

  return { update, configure, dispose() { disposed = true } }
}
