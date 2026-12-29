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
  // A close undercut follows the ears and curves in at the nape.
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
  if (!distant && curly) {
    for (let i = 0; i < 13; i++) {
      const t = i * Math.PI * 2 / 13
      const lift = .004 * Math.sin(5 * t) + .002 * Math.cos(3 * t)
      oval(head, hair, .035 * Math.sin(t), .985 + .007 * Math.cos(t) + lift,
        .047 * Math.cos(t) - .003, .014, style === 'twists' ? .021 : .016, .016, 6, 'hair')
    }
  }
}
