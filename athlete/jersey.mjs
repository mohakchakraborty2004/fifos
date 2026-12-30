const clamp = t => Math.max(0, Math.min(1, t))

/** One shared edge for the shirt and each sleeve. The top follows the
 * clavicle while the panel under the arm yields to the swinging humerus. */
function armhole(side, sign, t, front, span) {
  const arc = t === 1 ? 0 : Math.sin(t * Math.PI)
  return {
    x: sign * (span - .017 * (1 - t) + .004 * arc),
    y: .714 + .104 * (1 - Math.cos(t * Math.PI)) / 2,
    z: front * .047 * arc,
    bind: t <= .5 ? ['chest', side + 'Arm', .13 + .09 * arc]
      : ['chest', side + 'Shoulder', .24 + .54 * t]
  }
}

function sleeve(mesh, kit, side, sign, span, captain, steps) {
  const width = .030 + (span - .112) * .28
  const trim = kit.pattern === 'cuffs' ? .016 : .011
  const band = captain && sign === 1
  const rows = band ? [-.004, 0, trim, trim + .001, .021, .023, .044, .046, .069, .083, .093]
    : [-.004, 0, trim, trim + .001, .044, .069, .083, .093]
  if (mesh.distant && !band) rows.splice(4, 1)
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
    const radius = width + .003 * Math.sin(slope * Math.PI) - .0015 * (1 - slope) - (inside ? .013 : 0)
    const fold = .0018 * Math.cos(5 * dx + 1.8 * j) * (1 - slope)
    const x = .117 + dx * radius - .002 * slope + .003 * slope * dx
    const y = .7 + rise - .006 * dx * (1 - slope) + fold - .034 * (1 - dx) * slope ** 2
    const z = dz * (radius + .004 + .006 * slope)
    let color = j < 3 || (j === last && kit.pattern === 'shoulders') ? kit.secondary : kit.primary
    if (band && (j === 5 || j === 6)) color = '#F9B835'
    // Round the deltoid into the armhole, gathering fabric at the armpit.
    const blend = cap ? .47 : j === last - 1 ? .16 : j === last - 2 ? .04 : 0
    const gather = clamp(.5 - dx * .5)
    const clavicle = cap ? .78 : j === last - 1 ? .51 : j === last - 2 ? .23 : 0
    return {
      // Move the turned cuff as one piece. The closely spaced armband
      // and the folds at the armpit stay on their original pose weights.
      cloth: j <= 3 && [1, sign, j, sign * dx, dz, (band ? .42 : 1) * clamp(1 + dx)],
      x: sign * x * (1 - blend) + seam.x * blend,
      y: y * (1 - blend) + seam.y * blend + .002 * dx * slope ** 2,
      z: z * (1 - blend) + seam.z * blend,
      bind: [side + 'Arm', side + 'Shoulder', clavicle * (1 - .25 * gather)],
      shade: inside ? .38 : (.86 + .14 * dx) * (j === 3 ? .85 : 1),
      // The angled folds pull away from the torso when the arm rises.
      flex: clavicle && [side + 'Arm', .004 * dz * Math.cos(4 * dx + j)],
      color, tile: 'sleeve', v: j === 0 ? 0 : j === 1 ? .02 : j === 2 ? .13 : .14 + .76 * slope
    }
  }, { reverse: sign < 0 })
}

/** A tapered rib cage, fitted waist and shallow folds over the waistband.
 * Separate front and rear cloth panels meet at the shoulders and side seams.
 * The B09 atlas always starts at the player's right side. */
export function addJersey(mesh, kit, body, captain) {
  const { shoulderScale = 1, torsoScale = 1 } = body
  const span = .111 + (shoulderScale - 1) * .046
  const waist = .081 * torsoScale
  const steps = mesh.distant ? 4 : 6
  const columns = mesh.distant ? 7 : 13
  for (const [side, s] of [['left', 1], ['right', -1]]) {
    sleeve(mesh, kit, side, s, span, captain, steps)
  }
  const lower = [
    [.53, .089, .066], [.535, .097, .072], [.553, .093, .068],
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
        const free = [1, 1, .85, .79, .64, .48, .15][j]
        // Keep the print area stable while the side panels gather.
        const area = j < 3 ? 1 : clamp((Math.abs(dx) - .48) / .4)
        return { ...point, cloth: area && [0, 0, j, dx, front * dz, free * area], x: (width + crease) * dx, y,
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
      const y = hole.y + ramp * (.032 * (1 - side) - (front > 0 ? .017 : .004) * neck)
      const depth = (.067 + .003 * front) * (1 - ramp ** 2) + .032 * neck * ramp ** 2
      const clavicle = .003 * Math.sin(t * Math.PI) * Math.sin(side * Math.PI)
      const z = Math.hypot(depth * dz, hole.z * dx) + clavicle
      return { ...point, x: hole.x * dx, y, z: front * z,
        v: t === 1 ? 1 - (front > 0 ? .07 : .05) * neck : (.72 + .091 * (1 - Math.cos(t * Math.PI)) / 2 - .534) / .302,
        bind: side > .999 ? hole.bind : ['chest', dx < 0 ? 'rightShoulder' : 'leftShoulder', .57 * side ** 3] }
    }, { shirt: true, reverse: front < 0 })
  }
}
