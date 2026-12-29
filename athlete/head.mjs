import { cranium, distantCranium } from './anatomy.mjs'

const clamp = t => Math.max(0, Math.min(1, t))

/** Roster proportions deform the common adult template in head-local space. */
export function addHead({ patch, loft, oval, distant }, face = {}) {
  const {
    skin = '#B57350', hair = '#352922', eyes = '#34231D',
    jawScale = 1, browScale = 1, noseScale = 1, style = 'crop', beard = 'none'
  } = face
  const head = 'head'
  const faceWidth = 1 + .26 * (jawScale - 1) + .22 * (browScale - 1)
  const volume = { shaved: 0, buzz: .002, fade: .006, waves: .01, part: .009,
    coils: .013, twists: .013 }[style] ?? .005
  const bind = y => y < .85 ? ['chest', 'neck', .35] : ['neck', head, clamp((y - .85) / .04)]
  patch(distant ? distantCranium : cranium, 1, bind, (x, offset, z) => {
    const y = 1 + offset, side = Math.abs(x)
    const p = { x, y, z, color: skin, u: .5 + x * 8, v: .84 + offset * 4.7 }
    // Extend and taper the cut neck edge inside the shirt.
    if (y < .867) {
      const collar = clamp((.867 - y) / .028)
      p.y -= .019 * collar
      p.x *= 1 - .25 * collar
      p.z *= 1 - .13 * collar
    }
    // Recess the scalp under the hair shell, leaving the ears and temples free.
    if (volume) {
      const covered = clamp((y - .934 - .45 * z) / .018)
      p.z *= 1 - .13 * covered
      p.x *= 1 - .1 * covered
      p.y -= .004 * covered
    }
    const jaw = clamp((.924 - y) / .026) * clamp((y - .855) / .02)
    const nose = clamp((z - .055) / .01) * clamp((.016 - side) / .01)
    p.x *= 1 + (jawScale - 1) * jaw + (noseScale - 1) * nose
    p.x *= 1 + (faceWidth - 1) * clamp((.961 - y) / .021)
    p.z += .012 * (jawScale - 1) * jaw * clamp((z - .02) / .03)
    p.z += .026 * (noseScale - 1) * nose
    p.shade = .79 + .21 * clamp((y - .86) / .023)
    // Taper into the sideburns instead of stopping above the ears.
    if (volume && side < .046 && z < .031 &&
        y > .928 + .56 * z - .014 * clamp(1 - Math.abs(z - .017) / .012)) {
      p.color = hair
      p.shade *= .68
    }
    if (z > .055 && side < .014 && y > .887 && y < .897) {
      p.shade *= .48
    }
    const facialHair = beard !== 'none' && y > .861 && y < .886 + .025 * clamp(side / .036)
      && z > .017 && !(side < .016 && y > .885) && (beard !== 'goatee' || side < .015)
    if (facialHair) {
      p.color = hair
      p.shade *= beard === 'stubble' ? .8 : .53
      if (beard === 'short') p.y -= .002
    }
    return p
  })
  if (!distant) oval(head, '#4D2920', 0, .892, .057 + .012 * (jawScale - 1), .013, .0014, .005)

  for (const sign of distant ? [] : [-1, 1]) {
    const x = sign * .0185 * faceWidth
    oval(head, '#D7C8BA', x, .9326, .046, .009 * faceWidth, .0057, .006, 10)
    oval(head, eyes, x, .9324, .0515, .0036, .0036, .0013)
    oval(head, '#221C19', x, .932, .0525, .0019, .002, .0006)
    const w = .012 * browScale * faceWidth
    loft(x, [[.94, w, .002], [.942, w, .0026], [.944, w * .85, .002]], hair, head, {
      tile: 'hair',
      shape(p, dx) {
        p.z += .055 - .004 * sign * dx
        p.y += .002 * (1 - dx ** 2) + .001 * dx * sign
        p.shade = .45
      }
    })
  }
  if (!volume) return
  if (!distant) return closeHair(loft, hair, style, volume, faceWidth, skin)
  // Retain the low-resolution broadcast cut and its original silhouette.
  // Above the temples, move the crest independently of the hairline.
  const curly = style === 'coils' || style === 'twists'
  const parted = style === 'part'
  loft(0, [
    [.936, .037, .049, -.002], [.942, .044, .058, -.002],
    [.957, .044, .060, -.002], [.971, .041, .057, -.003],
    [.987, .033, .045, -.004], [1, .013, .018, -.005]
  ], hair, head, {
    sides: 24, tile: 'hair',
    shape(p, dx, dz, j) {
      const t = j / 5
      const angle = Math.atan2(dx, dz)
      const temple = Math.exp(-((Math.abs(dz) - .29) ** 2) * 90)
      const ridge = Math.sin(7 * angle + 2 * t) + .4 * Math.cos(11 * angle)
      const front = clamp(dz) ** 2
      const sweep = parted ? .5 - .5 * dx : .5
      const edge = .026 * dz - .013 * clamp(-dz) ** 2 + .003 * temple - .003 * front
        + (style === 'fade' ? .007 : 0) + .002 * ridge
      p.y += edge * [1, 1, .75, .45, .2, 0][j] + volume * t
      if (j < 2 && dz < 0) p.z += .016 * Math.abs(dz) ** 3
      const bulk = volume * (curly ? .87 : .47) * Math.sin(t * Math.PI)
      p.x += bulk * dx - (parted ? .012 * t ** 2 : 0)
      p.z += bulk * dz * (.5 + sweep)
      p.y += (sweep - .5) * .008 * Math.sin(t * Math.PI) + .002 * dz * t
      if (style === 'crop') p.y -= .003 * front * (1 - t)
      if (parted) {
        const part = clamp(1 - Math.abs(dx - .51) / .22)
        p.y -= .004 * part * clamp(dz) + .004 * dx * (1 - t)
        p.z -= .003 * part
      }
      if (style === 'waves' || curly) p.y += .002 * ridge
      p.shade = .47 + .53 * t + (style === 'buzz' ? .03 : .13) * ridge
    }
  })
  if (style === 'bun') oval(head, hair, 0, .985, -.056, .025, .025, .025, 10, 'hair')
}

/** Rings from inside the hairline to the crown. Each level carries its
 * own sweep, so UV strands and the directional relief follow the cut. */
function closeHair(loft, hair, style, volume, faceWidth, skin) {
  const part = style === 'part', tied = style === 'bun'
  const twists = style === 'twists', curly = style === 'coils' || twists
  const waves = style === 'waves', buzz = style === 'buzz', fade = style === 'fade'
  const phase = 70 * (faceWidth - 1)
  const falloff = [1, 1, .94, .79, .58, .36, .18, .07, 0, 0]
  const rows = [
    [.937, .036, .049], [.94, .042, .058], [.946, .044, .059],
    [.955, .043, .059], [.965, .042, .058], [.975, .039, .054],
    [.985, .034, .047], [.993, .025, .035], [.998, .014, .020],
    [1, .004, .005]
  ]
  loft(0, rows, hair, 'head', {
    sides: curly ? 48 : 36, bottom: false, tile: 'hair',
    shape(p, dx, dz, j) {
      const t = j / (rows.length - 1)
      const mid = Math.sin(Math.PI * t)
      const angle = Math.atan2(dx, dz)
      const flow = tied ? dx * .78 : part ? -1.38 : waves ? .88 : .43
      const a = angle + flow * t ** 1.32 + .045 * mid * Math.cos(5 * angle + phase)
      const x = Math.sin(a), z = Math.cos(a)
      const front = clamp(z), back = clamp(-z)
      const lock = Math.cos(12 * angle + phase + 1.8 * t)
      const grain = .48 * lock + .52 * Math.sin(17 * angle + phase - 6 * t)
      // Curve behind the ear, then drop in front of it and lift at the
      // temple. The lower edge disappears into the scalp at the nape.
      const temple = Math.exp(-((z - .27) ** 2) * 70)
      const aroundEar = Math.exp(-((z + .34) ** 2) * 5)
      const edge = .026 * front - .041 * back ** 1.22 - .018 * temple - .009 * aroundEar +
        .006 * Math.exp(-((z - .58) ** 2) * 50) +
        (fade ? .005 * front : 0) - (style === 'crop' ? .005 * front : 0) +
        (.002 * Math.sin(6 * angle + phase) + (buzz ? .001 : .003) * grain) * (1 - .75 * back)
      const hairline = falloff[j]
      const groove = part ? Math.exp(-((x - .5 + .32 * t) ** 2) * 82) * front : 0
      const fullness = clamp((t - .23) / .72)
      const curl = curly ? Math.sin((twists ? 15 : 11) * angle + phase + (twists ? 4 : 1) * t) : 0
      const lift = volume * fullness
      const strand = mid * (curly ? .004 * curl * (twists ? 1 : Math.sin(15 * t + 3 * angle)) :
        (buzz ? .0003 : .001) * grain)
      const bulk = lift * mid * (curly ? .93 : .32) + strand - .003 * groove
      p.x = x * (rows[j][1] * faceWidth + bulk) - (part ? .009 * t ** 2 : 0)
      p.x *= 1 - .044 * back * hairline ** 3 + .057 * aroundEar * hairline
      p.z = z * (rows[j][2] + bulk - .011 * back ** 2 * hairline ** 5) - .004 * t
      p.y += edge * hairline + lift + strand + .001 * z * t
      if (curly) p.y += .003 * mid * Math.cos(9 * angle + 12 * t) + (twists ? .004 * curl * mid : 0)
      if (style === 'crop') p.y -= .004 * front * mid
      if (buzz || fade) {
        p.x *= 1 - .036 * mid
        p.z *= 1 - .04 * mid * (1 - back)
      }
      if (part) {
        p.y -= .005 * mid * x + .008 * groove * mid
        p.z += .004 * front * mid * (1 - x)
      }
      if (waves) p.y += .002 * mid * Math.sin(5 * angle + 10 * t)
      const streaks = Math.cos(9 * angle - phase + 1.7 * t)
      const value = 1 + (buzz ? .09 : .4) * grain + .22 * curl + .16 * streaks - .42 * groove
      p.shade = (.39 + .54 * clamp(t * 1.5)) * Math.max(.18, value)
      const fadeHeight = (fade ? .55 : buzz ? .41 : .3) + .1 * back
      if (t < fadeHeight) {
        p.tint = skin
        p.blend = (fade || buzz ? .78 : .51) * (1 - t / fadeHeight) * (1 - .62 * front - .76 * aroundEar)
      }
    }
  })
  if (tied) {
    loft(0, [
      [.964, .006, .006, -.056], [.968, .016, .017, -.057],
      [.979, .022, .023, -.059], [.991, .023, .022, -.058],
      [1.001, .017, .015, -.056], [1.006, .005, .006, -.055]
    ], hair, 'head', {
      sides: 16, tile: 'hair',
      shape(p, x, z, j) {
        const loop = Math.cos(6 * Math.atan2(x, z) + j)
        p.y += .002 * loop
        p.x += .002 * x * loop
        p.shade = .68 + .23 * loop
      }
    })
  }
}
