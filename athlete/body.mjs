import { arm as armPatch, knee as kneePatch, distantArm, distantKnee } from './anatomy.mjs'
import { surface } from './geometry.mjs'
import { addJersey } from './jersey.mjs'
import { addHead } from './head.mjs'

const clamp = t => Math.max(0, Math.min(1, t))

// Add samples on long edges across the hinge before fitting the surface.
// Shared midpoints prevent cracks. Templates are made once per module.
function refineJoint({ points, triangles }) {
  const xyz = Array.from(points), faces = []
  const splits = new Map()
  function midpoint(a, b) {
    const key = Math.min(a, b) * points.length + Math.max(a, b)
    if (splits.has(key)) return splits.get(key)
    const i = xyz.length / 3
    for (let k = 0; k < 3; k++) xyz.push((points[3*a+k] + points[3*b+k]) / 2)
    splits.set(key, i)
    return i
  }
  function split(a, b, c) {
    for (let i = 0; i < 3; i++) {
      if (3*a < points.length && 3*b < points.length) {
        const y = points[3*a+1], h = points[3*b+1]
        // The embedded MakeHuman surface is in 1e-5 stature units.
        if (Math.abs(y + h) < 7200 && Math.abs(y - h) > 3100) {
          const m = midpoint(a, b)
          split(a, m, c)
          split(m, b, c)
          return
        }
      }
      const first = a
      a = b
      b = c
      c = first
    }
    faces.push(a, b, c)
  }
  for (let i = 0; i < triangles.length; i += 3) split(triangles[i], triangles[i+1], triangles[i+2])
  return { points: xyz, triangles: faces }
}
const arms = [refineJoint(armPatch), refineJoint(distantArm)]
const knees = [refineJoint(kneePatch), refineJoint(distantKnee)]

function addArm({ loft, oval, patch, distant }, side, s, kit, skin, build, keeper) {
  const arm = side + 'Arm', forearm = side + 'ForeArm', hand = side + 'Hand'
  const x = s * .12, wrist = s * .132
  const w = .032 * build
  // The inside of the elbow folds over a longer interval than the
  // olecranon. Keep the point of the elbow on the forearm in flexion.
  const bend = (y, x, z) => y < .53 ? [hand, forearm, clamp((y - .476) / .04)]
    : [forearm, arm, clamp(.5 + (y - .64 + .16 * z) / (.063 + .75 * z))]
  if (keeper) {
    loft(x, [
      [.48, .016, .018, 0, s * .012], [.514, .018, .021, 0, s * .011],
      [.593, w * .82, .03, -.002, s * .006], [.636, .023, .026, -.006],
      [.693, w, .037], [.746, w * .91, .033]
    ], kit.primary, bend)
  } else {
    patch(arms[Number(distant)], s, bend, (dx, dy, dz) => {
      const wristBlend = clamp((-dy - .10) / .055)
      const palm = clamp((-dy - .15) / .05)
      const curl = clamp((-dy - .193) / .074)
      // Curve the distal fingers toward the palm. The little finger flexes
      // earlier, the thumb stays opposed, and the wrist pivot is untouched.
      const thumb = palm * clamp((dz - .024) / .019) * (1 - curl)
      const cup = curl * (.97 - .18 * clamp(dz / .03))
      const inset = .25 * clamp((dy - .038) / .033)
      const elbow = clamp(1 - Math.abs(dy) / .047)
      const muscle = (1.14 + (build - 1) * .54) * (1 - .25 * wristBlend - inset)
      const width = muscle * (1 + .06 * elbow)
      const point = elbow * clamp(-dz / .013)
      return {
        x: .12 + dx * width + .004 * wristBlend + .004 * palm - .015 * cup,
        y: .64 + dy + .014 * palm + .027 * cup ** 2 + .004 * thumb,
        z: dz * muscle * (1 - .25 * palm - .17 * curl) - .005 * thumb - .003 * elbow - .002 * point,
        flex: point && [forearm, -.018 * point],
        color: skin, shade: .91 + .09 * clamp((.077 - dy) / .022),
        u: .5 + dx * 11 + dz * 3, v: .69 + dy * 2.5
      }
    })
  }
  if (!keeper) return
  const glove = '#F3F4E7'
  const scale = 1.24
  loft(wrist, [
    [.401, .008, .012, .008], [.412, .011, .02, .006], [.43, .013 * scale, .024 * scale, .001],
    [.457, .016 * scale, .026 * scale], [.49, .015 * scale, .018 * scale]
  ], glove, hand)
  oval(hand, glove, wrist - s * .009, .452, .023, .008 * scale, .023, .01 * scale)
  loft(wrist, [[.477, .023, .026], [.503, .022, .025]], kit.secondary, hand)
}

function addLeg({ loft, patch, distant }, side, s, kit, skin, build, boot) {
  const x = s * .055
  const thigh = side + 'UpLeg', shin = side + 'Leg', foot = side + 'Foot'
  const knee = (y, x, z) => [shin, thigh, clamp(.5 + (y - .28 - .12 * z) / (.078 - .76 * z))]
  patch(knees[Number(distant)], s, knee, (dx, dy, dz) => {
    const taper = clamp(-dy * 42)
    const quad = clamp((dy - .018) / .061)
    const underHem = clamp((dy - .088) / .03)
    const width = (1 - .13 * taper + .075 * quad - .35 * underHem) * build
    const patella = clamp(1 - Math.abs(dy - .004) / .031) * clamp(dz / .023)
    return {
      x: .055 + (dx + .008 * clamp(dy * 22)) * width,
      y: .28 + dy,
      z: (dz - .005 * quad + .008 * taper) * width + .003 * patella,
      flex: patella && [shin, .023 * patella],
      color: skin, shade: 1 - .21 * clamp((dy - .06) / .034),
      u: .55 + dx * 7 + dz * 2, v: .28 + dy * 5
    }
  })
  // Calf peaks behind the shin. Rolled cuff and ankle creases.
  loft(x, [
    [.036, .021, .025], [.062, .020, .024], [.079, .018, .023, .001],
    [.105, .018, .024, .001], [.143, .024 * build, .032, -.004],
    [.182, .032 * build, .040, -.009], [.205, .034 * build, .041, -.01],
    [.227, .031 * build, .036, -.005], [.235, .032, .036, -.004],
    [.236, .032, .036, -.004], [.252, .032, .036, -.003], [.257, .019, .017, -.002]
  ], kit.socks, (y, x, z) => y < .1 ? [foot, shin, clamp((y - .035) / .04)] : knee(y, x, z), {
    capped: false, skipFar: [1, 3, 7],
    shape(p, dx, dz, j) {
      if (j === 9 || j === 10) p.color = kit.secondary
      if (j > 7) p.y += .003 * dz
      // Medial calf sits lower, with a flatter tibial edge in front.
      if (j > 3 && j < 8) {
        p.y += .005 * s * dx
        p.x += .002 * s * dz
        p.z += .003 * clamp(dz) ** 4
      }
      if (j === 1 || j === 3) p.shade = .86
    }
  })

  // Both tiers share the toe, heel and instep support contours for the contact
  // solver. A broad forefoot narrows into the waist and heel counter.
  const roll = (y, x, z) => [foot, side + 'Toe', clamp((z - .061) / .055)]
  loft(x, [
    [0, .027, .072, .039], [.005, .03, .078, .04], [.009, .031, .079, .04],
    [.023, .032, .076, .04], [.042, .027, .057, .018], [.056, .022, .032, -.003]
  ], boot, roll, {
    tile: 'boot', sides: 16, fixedSides: true, skipFar: [1],
    shape(p, dx, dz, j) {
      const medial = clamp(-dx * s)
      const arch = clamp(1 - Math.abs(dz + .34) * 2.45)
      const front = clamp(dz)
      const heel = clamp(-dz)
      if (j < 4) {
        p.x += dx * (.003 * front + .007 * heel ** 4 - arch * (.004 + .004 * medial))
          - s * .003 * front ** 2
        p.y += .009 * front ** 7 + .005 * arch * medial
      }
      if (j < 2) p.color = '#171d26'
      if (j === 2) p.shade = .58
      if (j === 3) {
        p.z += .0015 * front ** 4
        p.y += .008 * heel ** 2 - .004 * front
        if (dz < -.65) p.color = kit.secondary
      }
      if (j === 4) {
        p.y += .005 * heel - .009 * front ** 2
        if (dz < -.35) p.shade = .64
      }
      if (j === 5) {
        p.y += .005 * heel ** 2 + .011 * front ** 3 - .005 * dx ** 2
        p.shade = .4
      }
    }
  })
  if (distant) return
  for (const z of [.042, .052, .062, .072]) {
    const y = .057 - .69 * (z - .042)
    loft(x, [[y - .004, .015, .0025, z], [y, .012, .002, z]], '#EEECE2', roll, { sides: 6 })
  }
}

// Each leg opening closes at the inseam. Above that line the two halves
// share a front and rear rise, so no separate pelvis shell cuts through.
function shortsHalf({ panel, distant }, kit, side, s, build) {
  const count = distant ? 8 : 12
  const w = .049 * build
  const thigh = side + 'UpLeg'
  const bind = (y, x) => ['hips', thigh, clamp((.521 - y) / .111) * clamp(Math.abs(x) / .044)]
  const color = kit.shorts
  function outseam(i, n) {
    const d = i - n / 2
    return !distant && Math.abs(d) === 1 ? .5 + d * .035 : i / n
  }
  function rise(i, j) {
    // Cluster the two edges beside the outseam to keep piping narrow.
    const t = outseam(i, count - 2)
    const outer = Math.sin(Math.PI * t), depth = Math.cos(Math.PI * t)
    const width = [.105, .104, .094, .073][j] + .035 * (build - 1)
    const x = i === count - 2 ? 0 : s * outer * width
    const y = [.453, .485, .519, .55][j] + (j ? 0 : .009 * outer ** 2)
    const z = depth * ([.055, .071, .066, .049][j] + (j ? 0 : .019 * outer)) - .008
    return { x, y, z, color: outer > .999 ? kit.secondary : color, bind, shade: [1, 1, .84, .57][j], u: t, v: .52 + j * .16 }
  }
  panel(count, 5, (i, j) => {
    if (j === 5) {
      if (i === 0 || i === count) return { x: 0, y: .44, z: 0, color, bind, v: .52 }
      return rise(i - 1, 0)
    }
    const a = outseam(i, count) * 2 * Math.PI
    const dx = -Math.cos(a), dz = Math.sin(a)
    const radius = w + [-.016, .001, .001, 0, .003][j]
    const x = s * (.054 + dx * radius)
    const crease = j >= 3 ? .003 * Math.cos(6 * dx + j * 2) : 0
    // A diagonal compression fold appears over the lifted quadriceps.
    const tension = j === 4 ? -.007 : j === 3 ? .005 : 0
    const z = (.059 + (j === 4 ? .004 : 0) + crease - (j ? 0 : .024)) * dz
    const y = [.39, .382, .388, .402, .429][j] + .008 * dx + .003 * dz + crease
    return {
      // Pin the inseam and taper the leg opening motion into the rise.
      cloth: [2, s, j, s * dx, dz, clamp(1 + dx) * [1, 1, .96, .64, .29][j]],
      flex: tension && [thigh, tension * clamp(dz) * (1 + dx)],
      x, y, z, color: j === 1 || dx > .999 ? kit.secondary : color,
      shade: [.36, .86, 1, .85, 1][j], bind: j === 4 ? ['hips', thigh, .78] : thigh, v: j * .1
    }
  }, { reverse: s < 0 })
  panel(count - 2, 3, rise, { reverse: s < 0, rise: true })
}

/** Build one indexed skinned surface with a second material group for B09. */
export function athleteGeometry(THREE, joints, player, kit, captain, distant = false) {
  const mesh = surface(THREE, joints, player.height, distant)
  const { shoulderScale = 1, legScale = 1 } = player.body ?? {}
  const skin = player.face?.skin ?? '#B57350'
  const keeper = player.position === 'GK'
  const boots = ['#E84D31', '#242333', '#F6F1DF', '#F7BF32', '#42C7C9', '#673CCD']
  let key = 0
  for (const ch of player.id) key = (key * 31 + ch.charCodeAt(0)) >>> 0
  for (const [side, s] of [['left', 1], ['right', -1]]) {
    addLeg(mesh, side, s, kit, skin, legScale, boots[key % boots.length])
    addArm(mesh, side, s, kit, skin, shoulderScale, keeper)
    shortsHalf(mesh, kit, side, s, legScale)
  }
  addHead(mesh, player.face)
  addJersey(mesh, kit, player.body ?? {}, captain)
  return mesh.finish()
}
