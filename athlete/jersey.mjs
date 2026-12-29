const clamp = t => Math.max(0, Math.min(1, t))

/** One shared edge for the shirt and each sleeve. The top follows the
 * clavicle while the panel under the arm yields to the swinging humerus. */
function armhole(side, sign, t, front, span) {
  const arc = t === 1 ? 0 : Math.sin(t * Math.PI)
  return {
    x: sign * (span - .015 * (1 - t) + .002 * arc),
    y: .72 + .091 * (1 - Math.cos(t * Math.PI)) / 2,
    z: front * .045 * arc,
    bind: t < .5 ? ['chest', side + 'Arm', .085 + .07 * arc]
      : ['chest', side + 'Shoulder', .28 + .51 * t]
  }
}

function sleeve(mesh, kit, side, sign, span, captain, steps) {
  const width = .0305 + (span - .112) * .28
  const trim = kit.pattern === 'cuffs' ? .016 : .011
  const band = captain && sign === 1
  const rows = band ? [-.004, 0, trim, trim + .001, .021, .023, .044, .046, .069, .083, .093]
    : [-.004, 0, trim, trim + .001, .044, .069, .083, .093]
  const last = rows.length - 1
  mesh.panel(2 * steps, last + 1, (i, j) => {
    const t = i / steps
    const seam = armhole(side, sign, t <= 1 ? t : 2 - t, t <= 1 ? 1 : -1, span)
    if (j > last) return { ...seam, color: kit.primary, v: 1 }
    const dx = -Math.cos(Math.PI * t), dz = Math.sin(Math.PI * t)
    const rise = rows[j]
    const cap = j === last
    const slope = (rise + .004) / .097
    const inside = j === 0
    const radius = width + .004 * slope - (inside ? .010 : 0)
    const fold = .0018 * Math.cos(5 * dx + j) * (1 - slope)
    const x = .117 + dx * radius + .001 * slope + .002 * slope * dx
    const y = .702 + rise - .008 * dx * (1 - slope) + fold - .030 * (1 - dx) * slope ** 2
    const z = dz * (radius + .005 + .005 * slope)
    let color = j < 3 || (j === last && kit.pattern === 'shoulders') ? kit.secondary : kit.primary
    if (band && (j === 5 || j === 6)) color = '#F9B835'
    // Round the deltoid into the armhole, gathering fabric at the armpit.
    const blend = cap ? .5 : j === last - 1 ? .22 : j === last - 2 ? .06 : 0
    return {
      x: sign * x * (1 - blend) + seam.x * blend,
      y: y * (1 - blend) + seam.y * blend + (cap ? .001 * dx : 0),
      z: z * (1 - blend) + seam.z * blend,
      bind: [side + 'Arm', side + 'Shoulder', cap ? .83 : j === last - 1 ? .57 : j === last - 2 ? .25 : 0],
      shade: inside ? .38 : (.86 + .14 * dx) * (j === 3 ? .85 : 1),
      color, v: .76 * slope
    }
  }, { reverse: sign < 0 })
}

/** A tapered rib cage, fitted waist and shallow folds over the waistband.
 * Separate front and rear cloth panels meet at the shoulders and side seams.
 * The B09 atlas always starts at the player's right side. */
export function addJersey(mesh, kit, body, captain) {
  const { shoulderScale = 1, torsoScale = 1 } = body
  const span = .112 + (shoulderScale - 1) * .046
  const waist = .081 * torsoScale
  const steps = mesh.distant ? 4 : 6
  const columns = mesh.distant ? 7 : 13
  for (const [side, s] of [['left', 1], ['right', -1]]) {
    sleeve(mesh, kit, side, s, span, captain, steps)
  }
  const lower = [
    [.529, .086, .062], [.535, .096, .07], [.553, .091, .065],
    [.575, waist + .005, .064], [.603, waist, .059], [.65, waist + .002, .058],
    [.685, span - .022, .064]
  ]
  const torso = y => y < .62 ? ['hips', 'spine', clamp((y - .54) / .095)]
    : ['spine', 'chest', clamp((y - .62) / .109)]
  for (const front of [1, -1]) {
    mesh.panel(columns, lower.length + steps, (i, j) => {
      const along = i / columns
      const dx = -Math.cos(Math.PI * along)
      const dz = i === columns ? 0 : Math.sin(Math.PI * along)
      const point = { color: '#ffffff', u: front > 0 ? along / 2 : 1 - along / 2 }
      if (j < lower.length) {
        const [h, width, depth] = lower[j]
        const crease = Math.sin(8 * dx + j * 1.8) * (j < 5 ? .0018 : .0006)
        const y = h + crease + (.005 * dx ** 2 + .004 * front * dz) * clamp(1 - j / 3)
        return { ...point, x: (width + crease) * dx, y,
          z: front * dz * (depth + crease - .006 * front * clamp(1 - j / 4)),
          bind: torso(y), v: clamp((h - .534) / .302) }
      }
      const t = (j - lower.length) / steps
      const hole = armhole(dx < 0 ? 'right' : 'left', 1, t, front, span)
      const side = Math.abs(dx)
      const ramp = clamp((t - .5) / .5)
      // Join both panels at z = 0 across the shoulders, leaving just
      // the neck opening embedded in the tapered MakeHuman neck.
      const neck = clamp(1 - (side / .34) ** 2)
      const y = hole.y + ramp * (.036 * (1 - side ** 1.5) - (front > 0 ? .018 : .004) * neck)
      const depth = (.068 + .003 * front) * (1 - ramp * ramp) + .029 * neck * ramp ** 2
      const z = Math.hypot(depth * dz, hole.z * dx)
      return { ...point, x: hole.x * dx, y, z: front * z,
        v: t === 1 ? 1 - (front > 0 ? .07 : .05) * neck : (hole.y - .534) / .302,
        bind: side > .999 ? hole.bind : ['chest', dx < 0 ? 'rightShoulder' : 'leftShoulder', .57 * side ** 3] }
    }, { shirt: true, reverse: front < 0 })
  }
}
