import { arm as armPatch, knee as kneePatch, distantArm, distantKnee } from './anatomy.mjs'
import { surface } from './geometry.mjs'
import { addJersey } from './jersey.mjs'
import { addHead } from './head.mjs'

const clamp = t => Math.max(0, Math.min(1, t))

function addArm({ loft, oval, patch, distant }, side, s, kit, skin, build, keeper) {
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
      const sleeveInset = .24 * clamp((dy - .044) / .03)
      const muscle = (1.18 + (build - 1) * .55) * (1 - .26 * fingers - sleeveInset)
      return {
        x: .12 + dx * muscle + .016 * fingers - .008 * fingers ** 2, y: .64 + dy + .014 * fingers,
        z: dz * muscle * (1 - .16 * fingers), color: skin, shade: .93 + .07 * clamp((.085 - dy) / .02),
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
  const knee = y => [shin, thigh, clamp((y - .245) / .07)]
  patch(distant ? distantKnee : kneePatch, s, knee, (dx, dy, dz) => {
    const taper = clamp(-dy * 42)
    // Tuck the upper edge under the shorts, including the inward folds.
    const width = (1 - .14 * taper - .24 * clamp((dy - .089) / .029)) * build
    return {
      x: .055 + (dx + .009 * clamp(dy * 22)) * width, y: .28 + dy,
      z: (dz - .008 * clamp(dy * 11) + .01 * taper) * width,
      color: skin, shade: 1 - .21 * clamp((dy - .06) / .034),
      u: .55 + dx * 7 + dz * 2, v: .28 + dy * 5
    }
  })
  // Calf peaks behind the shin. Rolled cuff and ankle creases.
  loft(x, [
    [.036, .023, .028], [.066, .02, .024], [.084, .021, .026], [.103, .021, .025],
    [.153, .029 * build, .035, -.006], [.197, .035 * build, .041, -.009],
    [.227, .034 * build, .038, -.005], [.238, .034, .039, -.003],
    [.24, .034, .039, -.003], [.25, .033, .037, -.002], [.254, .032, .036]
  ], kit.socks, y => y < .1 ? [foot, shin, clamp((y - .035) / .04)] : knee(y), {
    capped: false,
    shape(p, dx, dz, j) {
      if (j === 8 || j === 9) p.color = kit.secondary
      if (j > 6) p.y += .003 * dz
    }
  })

  // The toe box rolls about the metatarsal pivot, independently of the heel.
  const roll = (y, x, z) => [foot, side + 'Toe', clamp((z - .061) / .055)]
  loft(x, [
    [0, .026, .071, .039], [.005, .031, .078, .04], [.009, .032, .079, .04],
    [.021, .033, .077, .04], [.031, .031, .063, .029],
    [.048, .027, .043, .006], [.055, .024, .031, -.002]
  ], boot, roll, {
    tile: 'boot', sides: 16,
    shape(p, dx, dz, j) {
      // Raised instep, flared forefoot and rockered toe. The weight-bearing
      // part of the sole stays at zero through both levels of detail.
      const arch = clamp(1 - Math.abs(dz + .34) * 2)
      if (j < 2) p.color = '#202632'
      if (j < 5) {
        p.x += s * (.002 * dz - .004 * clamp(dz) ** 2) - dx * (.006 * arch - .004 * dz)
        p.y += .008 * clamp((dz - .64) / .36) ** 2 + .003 * arch
        if (j === 3 && dz < -.3) p.color = kit.secondary
      }
      if (j === 4) {
        p.y += .004 * dz
        if (dz < -.3) p.shade = .54
      }
      if (j === 6) {
        p.y += .011 * Math.abs(dz) ** 3
        p.shade = .44
      }
    }
  })
  if (distant) return
  for (const z of [.05, .061, .072]) {
    const y = .051 - .37 * (z - .05)
    loft(x, [[y - .004, .016, .003, z], [y + .002, .013, .003, z]], '#EEECE2', roll, { sides: 6 })
  }
}

// Each leg opening closes at the inseam. Above that line the two halves
// share a front and rear rise, so no separate pelvis shell cuts through.
function shortsHalf({ panel, distant }, kit, side, s, build) {
  const count = distant ? 8 : 12
  const w = .047 * build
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
    const width = [.103, .104, .095, .084][j] + .04 * (build - 1)
    const x = i === count - 2 ? 0 : s * outer * width
    const y = [.453, .485, .519, .55][j] + (j ? 0 : .009 * outer ** 2)
    const z = depth * ([.055, .071, .068, .059][j] + (j ? 0 : .019 * outer)) - .008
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
    const z = (.055 + (j === 4 ? .006 : 0) + crease - (j ? 0 : .015)) * dz
    const y = [.39, .382, .388, .402, .429][j] + .008 * dx + .003 * dz + crease
    return {
      x, y, z, color: j === 1 || dx > .999 ? kit.secondary : color,
      shade: [.36, .86, 1, .85, 1][j], bind: j === 4 ? ['hips', thigh, .78] : thigh, v: j * .1
    }
  }, { reverse: s < 0 })
  panel(count - 2, 3, rise, { reverse: s < 0 })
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
