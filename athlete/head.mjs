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
  const volume = { shaved: 0, buzz: .002, fade: .006, waves: .01, part: .012,
    coils: .014, twists: .009 }[style] ?? .008
  const bind = y => y < .85 ? ['chest', 'neck', .35] : ['neck', head, clamp((y - .85) / .04)]
  patch(distant ? distantCranium : cranium, 1, bind, (x, offset, z) => {
    const y = 1 + offset, side = Math.abs(x)
    const p = { x, y, z, color: skin, u: .5 + x * 8, v: .84 + offset * 4.7 }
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
  // Follow the temples down to the nape independently of scalp tessellation.
  loft(0, [
    [.936, .043, .058, -.002], [.941, .0465, .063, -.002],
    [.966, .045, .06, -.003], [.98, .04, .052, -.003],
    [.992, .031, .04, -.004], [1, .014, .02, -.005]
  ], hair, head, {
    sides: 24, tile: 'hair',
    shape(p, dx, dz, j) {
      const t = j / 5
      const edge = .032 * dz - .003 * Math.cos(6 * dx) + (style === 'fade' ? .005 : 0)
      p.y += edge * [1, .99, .37, .1, 0, 0][j] + volume * t
      if (j < 2 && dz < 0) p.z += (j ? .009 : .014) * Math.abs(dz) ** 3
      p.x += volume * t * (dx - (style === 'part' ? .92 : 0))
      p.z += volume * t * dz
      if (j === 5) p.y += .002 * dz
      if (style === 'waves') p.y += .002 * Math.sin(dx * 14)
      p.shade = .6 + .4 * t + .08 * Math.cos(dx * 18)
    }
  })
  if (style === 'bun') oval(head, hair, 0, .985, -.056, .025, .025, .025, 10, 'hair')
  if (!distant && (style === 'coils' || style === 'twists')) {
    for (let i = 0; i < 13; i++) {
      const t = i * Math.PI * 2 / 13
      oval(head, hair, .036 * Math.sin(t), .982 + .007 * Math.cos(t) + .002 * Math.sin(5 * t),
        .046 * Math.cos(t) - .003, .014, style === 'twists' ? .027 : .017, .015, 6, 'hair')
    }
  }
}
