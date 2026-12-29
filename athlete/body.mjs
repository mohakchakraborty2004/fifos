import { arm as armPatch, knee as kneePatch, distantArm, distantKnee } from './anatomy.mjs'
import { surface } from './geometry.mjs'
import { addHead } from './head.mjs'

const clamp = t => Math.max(0, Math.min(1, t))

function addArm({ loft, oval, patch, distant }, side, s, kit, skin, build, keeper, captain) {
  const arm = side + 'Arm', forearm = side + 'ForeArm', hand = side + 'Hand'
  const x = s * .12, wrist = s * .132
  const w = .032 * build
  const bend = y => y < .53 ? [hand, forearm, clamp((y - .476) / .04)]
    : [forearm, arm, clamp((y - .61) / .06)]
  if (keeper) {
    loft(x, [
      [.48, .016, .018, 0, s * .012], [.514, .018, .021, 0, s * .011],
      [.593, w * .82, .03, -.002, s * .006], [.636, .023, .026, -.006],
      [.693, w, .037], [.746, w * .91, .033]
    ], kit.primary, bend)
  } else {
    patch(distant ? distantArm : armPatch, s, bend, (dx, dy, dz) => {
      const fingers = clamp((-dy - .15) / .075)
      const sleeveInset = .18 * clamp((dy - .067) / .025)
      const muscle = (1.13 + (build - 1) * .68) * (1 - .22 * fingers - sleeveInset)
      return {
        x: .12 + dx * muscle + .018 * fingers, y: .64 + dy + .014 * fingers,
        z: dz * muscle, color: skin, shade: .93 + .07 * clamp((.085 - dy) / .02),
        u: .5 + dx * 11 + dz * 3, v: .69 + dy * 2.5
      }
    })
  }
  const cuff = kit.pattern === 'cuffs' ? .729 : .72
  const sleeve = y => [arm, side + 'Shoulder', .65 * clamp((y - .76) / .075)]
  loft(x, [
    [.71, w + .004, .041], [cuff, w + .004, .041],
    [cuff + .002, w + .004, .041], [.756, w + .006, .043], [.792, w + .009, .049, 0, -s * .004],
    [.815, w + .004, .039, 0, -s * .01], [.828, .019, .025, 0, -s * .017]
  ], kit.primary, sleeve, {
    shape(p, dx, dz, j) {
      p.y -= .005 * dx * s
      if (j === 3) p.y += .007 * dz
      if (j < 2 || (kit.pattern === 'shoulders' && j >= 4)) p.color = kit.secondary
    }
  })
  if (captain && s === 1) {
    loft(x, [[.731, w + .008, .046], [.758, w + .009, .047]], '#F9B835', arm)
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
  const knee = y => [shin, thigh, clamp((y - .245) / .07)]
  const shorts = y => [thigh, 'hips', clamp((y - .46) / .095)]
  const w = .05 * build
  patch(distant ? distantKnee : kneePatch, s, knee, (dx, dy, dz) => {
    const taper = clamp(-dy * 42)
    // Tuck the upper edge under the shorts, including the inward folds.
    const width = (1 - .14 * taper - .19 * clamp((dy - .08) / .028)) * build
    return {
      x: .055 + (dx + .009 * clamp(dy * 22)) * width, y: .28 + dy,
      z: (dz - .008 * clamp(dy * 11) + .01 * taper) * width,
      color: skin, shade: 1 - .21 * clamp((dy - .06) / .034),
      u: .55 + dx * 7 + dz * 2, v: .28 + dy * 5
    }
  })
  loft(x, [
    [.368, w + .003, .064], [.375, w + .003, .064],
    [.404, w + .001, .063], [.428, w + .003, .065, -.001],
    [.475, w + .006, .074, -.006, -s * .004], [.521, w, .068, -.003, -s * .01],
    [.553, .039, .057, 0, -s * .013]
  ], kit.shorts, shorts, {
    sides: 12,
    shape(p, dx, dz, j) {
      if (j === 0 || (s * dx > .98 && j < 5)) p.color = kit.secondary
      if (j === 2 || j === 3) {
        p.y += .011 * dx * s
        p.z += .003 * dz * Math.cos(9 * dx + j)
      }
      if (j === 2) p.shade = .88
    }
  })

  // Calf peaks behind the shin. Rolled cuff and ankle creases.
  loft(x, [
    [.036, .023, .028], [.066, .024, .027], [.078, .024, .028],
    [.084, .021, .025], [.091, .024, .027], [.102, .022, .026],
    [.153, .031 * build, .038, -.006], [.197, .038 * build, .045, -.009],
    [.23, .036 * build, .04, -.005], [.241, .037, .041, -.003],
    [.246, .037, .041, -.003], [.255, .036, .04, -.002], [.26, .035, .039]
  ], kit.socks, y => y < .1 ? [foot, shin, clamp((y - .035) / .04)] : knee(y), {
    shape(p, dx, dz, j) {
      if (j === 9 || j === 10) p.color = kit.secondary
    }
  })

  // The toe box rolls about the metatarsal pivot, independently of the heel.
  const roll = (y, x, z) => [foot, side + 'Toe', clamp((z - .061) / .055)]
  loft(x, [
    [0, .029, .074, .04], [.009, .033, .079, .04], [.012, .033, .079, .04],
    [.026, .034, .077, .04], [.033, .032, .066, .031],
    [.051, .028, .043, .008], [.06, .026, .032, -.003]
  ], boot, roll, {
    tile: 'boot', sides: 16,
    shape(p, dx, dz, j) {
      if (j < 2) p.color = '#202632'
      if (j === 3 && dz < -.3) p.color = kit.secondary
      if (j < 4) {
        // Narrow the arch between the heel counter and the toe box.
        p.x += s * .004 * dz - dx * .005 * Math.max(0, 1 - Math.abs(dz + .34) * 2)
        if (j > 0) p.y += .004 * clamp(dz) ** 3
      }
      if (j === 4 && dz < -.3) p.shade = .61
    }
  })
  if (distant) return
  for (const z of [.05, .061, .072]) {
    const y = .051 - .49 * (z - .05)
    loft(x, [[y - .004, .016, .003, z], [y + .002, .013, .003, z]], '#EEECE2', roll, { sides: 6 })
  }
}

/** Build one indexed skinned surface with a second material group for B09. */
export function athleteGeometry(THREE, joints, player, kit, captain, distant = false) {
  const mesh = surface(THREE, joints, player.height, distant)
  const { loft } = mesh
  const { shoulderScale = 1, torsoScale = 1, legScale = 1 } = player.body ?? {}
  const skin = player.face?.skin ?? '#B57350'
  const keeper = player.position === 'GK'
  const boots = ['#E84D31', '#242333', '#F6F1DF', '#F7BF32', '#42C7C9', '#673CCD']
  let key = 0
  for (const ch of player.id) key = (key * 31 + ch.charCodeAt(0)) >>> 0
  for (const [side, s] of [['left', 1], ['right', -1]]) {
    addLeg(mesh, side, s, kit, skin, legScale, boots[key % boots.length])
    addArm(mesh, side, s, kit, skin, shoulderScale, keeper, captain)
  }
  addHead(mesh, player.face)
  loft(0, [
    [.457, .062, .03, -.008], [.484, .094, .053, -.009],
    [.526, .094, .063, -.003], [.565, .084, .058]
  ], kit.shorts, 'hips', { sides: 16 })
  loft(0, [[.828, .044, .042], [.838, .04, .037], [.84, .033, .031]], kit.secondary, 'chest', { sides: 16 })

  const waist = .089 * torsoScale
  const shoulder = .108 * shoulderScale
  const torso = y => y < .62 ? ['hips', 'spine', clamp((y - .54) / .095)]
    : ['spine', 'chest', clamp((y - .62) / .115)]
  // Last loft is the textured shirt. White vertex tint leaves the kit intact.
  loft(0, [
    [.543, waist + .009, .069], [.556, waist + .01, .071],
    [.57, waist + .003, .064], [.582, waist + .007, .069], [.602, waist, .063],
    [.627, waist + .002, .065], [.651, waist, .062],
    [.71, shoulder * .93, .069], [.756, shoulder, .074, .002],
    [.797, shoulder + .008, .066], [.819, shoulder + .004, .054, -.002],
    [.833, .07, .044], [.836, .034, .033]
  ], '#FFFFFF', torso, {
    sides: 24, shirt: true,
    shape(p, dx, dz, j) {
      if (j > 0 && j < 5) {
        p.y += .006 * Math.sin(j * .85 + dx * 3 + dz)
        p.z += .003 * dz * Math.sin(j + 8 * dx)
      }
      if (j === 10) p.y += .005 * dx ** 2
    }
  })
  return mesh.finish()
}
