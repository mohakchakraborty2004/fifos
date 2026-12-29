// Garment motion is sampled in player space. Each spring is a dimensionless
// load, converted to metres by the pattern below. No wall clock or render count.
const limit = x => Math.max(-1, Math.min(1, x))
const positive = x => Math.max(0, x)
const { sin, cos, abs } = Math

// World-space breeze, continuous across the pitch. Interpolate seeded gusts
// instead of cycling the hem. Rain damps fabric movement.
function gust(t, seed) {
  const i = Math.floor(t), f = t - i
  const hash = n => (Math.imul((n ^ seed) * 15731, 789221) >> 8) / 8388608
  return hash(i) + (hash(i + 1) - hash(i)) * f * f * (3 - 2 * f)
}

function springs(root, joints) {
  const limbs = [joints.leftArm, joints.rightArm, joints.leftUpLeg, joints.rightUpLeg]
  const last = new Float64Array(4)
  // Lateral / longitudinal draw, vertical bunching, waist torsion, then
  // independent arm and leg openings. Loose hems respond after the side panels.
  const load = new Float64Array(10), rate = new Float64Array(10), target = new Float64Array(10)
  const stiffness = [19, 19, 24, 21, 31, 31, 26, 26, 14, 14]
  let tick, match, player, phase, x, z, vx, vz, yaw, hip, lift

  function reset() {
    tick = undefined
    load.fill(0)
    rate.fill(0)
    lift = 0
  }

  function sample(p, s) {
    const gap = s.tick - tick
    const placement = phase !== s.phase && ['setup','countdown','kickoff','restart','halftime'].includes(s.phase)
    const fresh = tick === undefined || match !== s.matchId || player !== p.id || placement ||
      gap < 0 || gap > 12 || Math.hypot(p.pos.x - x, p.pos.z - z) > 1.8
    if (!fresh && !gap) return false
    if (fresh) reset()
    const heading = root.rotation.y, c = cos(heading), d = sin(heading)
    const y = joints.hips.position.y
    const hz = fresh ? 0 : 60 / gap
    const wx = 1.1 + 1.5 * gust(s.tick / 73 + p.pos.z * .036, s.seed)
    const wz = .85 * gust(s.tick / 41 - p.pos.x * .053, s.seed ^ 341)
    const ax = fresh ? 0 : (vx - p.vel.x) * hz
    const az = fresh ? 0 : (vz - p.vel.z) * hz
    // Drag follows the relative wind. Acceleration pulls cloth in the
    // opposite direction and can briefly reverse the load under braking.
    const fx = (wx - p.vel.x) / 10 + ax / 14
    const fz = (wz - p.vel.z) / 10 + az / 14
    target[0] = limit(fx * c - fz * d)
    target[1] = limit(fx * d + fz * c)
    const vertical = fresh ? 0 : limit((y - hip) * hz / 2)
    target[2] = limit(-vertical + .65 * (lift - vertical))
    const turn = heading - yaw
    target[3] = fresh ? 0 : limit(-Math.atan2(sin(turn), cos(turn)) * hz / 8)
    for (let i = 0; i < 4; i++) {
      const q = limbs[i].quaternion
      const angle = q.w * q.x - q.y * q.z
      target[i + 4] = limit(.27 * target[1] + (angle - last[i]) * hz / 5)
      last[i] = angle
    }
    const hit = p.impact
    const wet = s.settings?.weather === 'rain'
    const steps = fresh ? 0 : Math.ceil(gap)
    const h = steps ? gap / (60 * steps) : 0
    // Semi-implicit integration, steps at most 1/60 s. Project onto the
    // travel limits so a hit can't wind up the springs or stretch the kit.
    for (let step = 0; step < steps; step++) {
      // A missed display frame can span the initial impulse. Apply it
      // exactly once at the substep that contains the contact tick.
      const end = tick + gap * (step + 1) / steps
      if (hit && hit.tick > tick + gap * step / steps && hit.tick <= end) {
        const strength = limit(hit.strength ?? 1)
        rate[0] -= 18 * strength * (hit.dx * c - hit.dz * d)
        rate[1] -= 18 * strength * (hit.dx * d + hit.dz * c)
        rate[2] += 14 * strength
      }
      target[8] = load[0] + .23 * (load[6] - load[7])
      target[9] = load[1] + .18 * (load[6] + load[7])
      for (let i = 0; i < load.length; i++) {
        const w = stiffness[i]
        rate[i] += h * w * (w * (target[i] * (wet ? .78 : 1) - load[i]) - (wet ? 1.55 : 1.13) * rate[i])
        load[i] = limit(load[i] + h * rate[i])
        if (abs(load[i]) === 1) rate[i] = 0
      }
    }
    tick = s.tick
    phase = s.phase
    match = s.matchId
    player = p.id
    x = p.pos.x
    z = p.pos.z
    vx = p.vel.x
    vz = p.vel.z
    yaw = heading
    hip = y
    lift = vertical
    return true
  }
  function save() {
    return { tick, match, player, phase, x, z, vx, vz, yaw, hip, lift,
      load: load.slice(), rate: rate.slice(), last: last.slice() }
  }
  function restore(frame) {
    if (!frame) return reset()
    // Restore the last valid solver sample before a corrected packet.
    ;({ tick, match, player, phase, x, z, vx, vz, yaw, hip, lift } = frame)
    load.set(frame.load)
    rate.set(frame.rate)
    last.set(frame.last)
  }
  return { load, sample, reset, save, restore }
}

// C16 warms a clip with confirmed snapshots only once. A seek back to an
// already displayed frame must recover its inertia, even without warm-up.
// Keep live state separate and bound replay storage to the 235-tick clip.
export function kitMotion(root, joints) {
  const live = springs(root, joints)
  let playback, shown, period, seed
  const frames = []
  function leave() {
    frames.length = 0
    shown = playback = undefined
  }
  function sample(p, s, options) {
    if (!options?.replay) {
      const returning = !!playback
      if (returning) leave()
      return live.sample(p, s) || returning
    }
    playback ??= springs(root, joints)
    const start = frames[0]
    if (start && (start.match !== s.matchId || start.player !== p.id || s.period !== period ||
        s.seed !== seed || s.tick - start.tick >= 235 || frames.length >= 235 && s.tick > frames.at(-1).tick)) {
      frames.length = 0
      playback.reset()
    }
    period = s.period
    seed = s.seed
    const key = JSON.stringify([s.phase, s.settings?.weather, p.pos.x, p.pos.z, p.vel.x, p.vel.z,
      p.impact, root.rotation.y, joints.hips.position.y, joints.leftArm.quaternion,
      joints.rightArm.quaternion, joints.leftUpLeg.quaternion, joints.rightUpLeg.quaternion])
    const last = frames.at(-1)
    if (last && s.tick <= last.tick) {
      const i = frames.findIndex(frame => frame.tick >= s.tick)
      const found = frames[i]
      if (found.tick === s.tick && found.key === key) {
        if (shown === found) return false
        shown = found
        return true
      }
      // A replacement packet invalidates just its own suffix.
      frames.length = i
      playback.restore(frames.at(-1))
    }
    playback.sample(p, s)
    shown = playback.save()
    shown.key = key
    frames.push(shown)
    return true
  }
  function reset() {
    leave()
    live.reset()
  }
  return { get load() { return shown?.load ?? live.load }, sample, reset }
}

// Only garment panels participate. The rigid crest, number, collar,
// waistband, armholes and crotch never acquire secondary offsets.
export function garment(THREE, geometry, panels, borders, height) {
  const { position, normal } = geometry.attributes
  const pos = position.array, normals = normal.array
  const points = [], faces = [], ranges = []
  for (const { start, end, first, last, moving } of panels) {
    ranges.push(start * 3, end * 3)
    for (let i = first; i < last; i++) faces.push(3 * geometry.index.array[i])
    for (const [i, type, side, row, dx, dz, weight] of moving) {
      const k = 3 * i
      points.push(k, type, side, row, dx, dz, weight, pos[k], pos[k+1], pos[k+2])
    }
  }
  const weld = [...borders.values()].filter(edge => edge.length > 1)
  // Packed pattern records store position offset, panel (shirt 0, sleeve 1,
  // shorts 2), side, row, outward X/Z, mobility and original XYZ.
  const pattern = new Float32Array(points)
  const triangles = new Uint16Array(faces)
  normal.setUsage(THREE.DynamicDrawUsage)

  function apply(load) {
    // Restore from the pattern, then apply the original skinned tension
    // corrections before adding inertia. No accumulation on repeated poses.
    for (let i = 0; i < pattern.length; i += 10) {
      const k = pattern[i]
      pos[k] = pattern[i+7]
      pos[k+1] = pattern[i+8]
      pos[k+2] = pattern[i+9]
    }
    geometry.correctPose(true)
    const sway = load[0], drag = load[1], bounce = load[2], turn = load[3]
    for (let i = 0; i < pattern.length; i += 10) {
      const k = pattern[i], type = pattern[i+1], side = pattern[i+2]
      const row = pattern[i+3], dx = pattern[i+4], dz = pattern[i+5], w = pattern[i+6]
      let out, up
      if (type === 0) {
        // Front/back use the same local direction along the side seam.
        // Pull the trailing edge out from the waistband, never into it.
        const hem = row <= 1
        const reach = dx * (hem ? load[8] : sway) + dz * (hem ? load[9] : drag)
        const leg = dx > 0 ? load[6] : load[7]
        const shear = limit(dx * turn + .78 * leg * abs(dx))
        // Angled ridges shift from the hip to the ribs as the leg
        // changes direction. Keep their valleys outside the waistband.
        const crease = row === 3 || row === 5 ? -.58 : 1
        const fold = limit(shear + bounce + .55 * dx * (load[8] - sway) - .36 * dz * leg)
        const wake = positive(limit(reach))
        out = w * (.011 * wake + .004 * abs(shear) + .005 * crease * fold)
        up = w * (.008 * wake + .007 * shear + .007 * bounce)
        if (row <= 2) {
          out = Math.max(.003 * wake, out)
          up = Math.max(-.001, up)
        }
      } else {
        const arm = type === 1
        const pull = load[(arm ? 4 : 6) + (side < 0 ? 1 : 0)]
        const reach = dz * pull + .5 * dx * (sway - side * turn)
        out = w * (arm ? .005 : .0075) * positive(limit(reach))
        up = w * ((arm ? .006 : .008) * limit(reach) + .004 * bounce + .002 * abs(pull))
      }
      pos[k] += height * dx * out
      pos[k+1] += height * up
      pos[k+2] += height * dz * out
    }
    updateNormals(pos, normals, triangles, ranges, weld)
    normal.needsUpdate = true
    position.needsUpdate = true
  }
  return apply
}

// Refit only the garment triangles. Keep both copies of a UV seam lit
// together. Standard skinning and the shadow pass use these same buffers.
function updateNormals(p, n, faces, ranges, weld) {
  for (let i = 0; i < ranges.length; i += 2) n.fill(0, ranges[i], ranges[i+1])
  for (let i = 0; i < faces.length; i += 3) {
    const a = faces[i], b = faces[i+1], c = faces[i+2]
    const x = p[b]-p[a], y = p[b+1]-p[a+1], z = p[b+2]-p[a+2]
    const u = p[c]-p[a], v = p[c+1]-p[a+1], w = p[c+2]-p[a+2]
    const nx = y*w-z*v, ny = z*u-x*w, nz = x*v-y*u
    for (let j = i; j < i + 3; j++) {
      const k = faces[j]
      n[k] += nx
      n[k+1] += ny
      n[k+2] += nz
    }
  }
  for (const edge of weld) {
    let x = 0, y = 0, z = 0
    for (const i of edge) {
      x += n[3*i]
      y += n[3*i+1]
      z += n[3*i+2]
    }
    for (const i of edge) {
      n[3*i] = x
      n[3*i+1] = y
      n[3*i+2] = z
    }
  }
  for (let j = 0; j < ranges.length; j += 2) {
    for (let k = ranges[j]; k < ranges[j+1]; k += 3) {
      const x = n[k], y = n[k+1], z = n[k+2]
      const f = 1 / (Math.sqrt(x*x+y*y+z*z) || 1)
      n[k] = x*f
      n[k+1] = y*f
      n[k+2] = z*f
    }
  }
}
