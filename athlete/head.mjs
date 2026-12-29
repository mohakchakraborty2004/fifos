import { cranium, distantCranium } from './anatomy.mjs'

const clamp = t => Math.max(0, Math.min(1, t))

// Relax only the ear rim, once per template. Keep the attachment, concha
// and lobe in place so the opening remains readable in profile.
function softenEars({ points, triangles }) {
  const smooth = Array.from(points)
  for (let i = 0; i < points.length; i += 3) {
    if (Math.abs(points[i]) < 4500 || points[i + 2] > 600) continue
    const neighbours = new Set()
    for (let k = 0; k < triangles.length; k += 3) {
      const a = triangles[k] * 3, b = triangles[k+1] * 3, c = triangles[k+2] * 3
      if (i === a || i === b || i === c) neighbours.add(a).add(b).add(c)
    }
    for (const n of neighbours) for (let axis = 0; axis < 3; axis++) {
      smooth[i + axis] += .36 * (points[n + axis] - points[i + axis]) / neighbours.size
    }
  }
  return { points: smooth, triangles }
}
const closeHead = softenEars(cranium)

/** Roster proportions deform the common adult template in head-local space. */
export function addHead({ patch, loft, oval, panel, distant }, face = {}) {
  const {
    skin = '#B57350', hair = '#352922', eyes = '#34231D',
    jawScale = 1, browScale = 1, noseScale = 1, style = 'crop', beard = 'none'
  } = face
  const head = 'head'
  const jawBias = (jawScale - 1) / .15
  const browBias = (browScale - 1) / .12
  const faceWidth = 1 + .036 * jawBias + .027 * browBias
  const volume = { shaved: 0, buzz: .0006, fade: .006, waves: .009, part: .01,
    coils: .016, twists: .014, crop: .002 }[style] ?? .005
  const bind = y => y < .85 ? ['chest', 'neck', .35] : ['neck', head, clamp((y - .85) / .04)]
  patch(distant ? distantCranium : closeHead, 1, bind, (x, offset, z) => {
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
      // Leave space under the short side of a part and the chords of
      // the eight-sided distant cut. Only compress the covered crown.
      const inset = covered * clamp((y - .946) / .025)
      p.z *= 1 - .13 * covered - .095 * inset
      p.x *= 1 - .17 * covered - .095 * inset
      p.y -= .005 * covered + .004 * inset
    }
    // Vary the mandible separately from the cheek arch and temples.
    // Avoid spreading the lips or moving the neck seam with the chin.
    const jaw = clamp((.92 - y) / .033) * clamp((y - .852) / .016)
    const cheek = clamp(1 - Math.abs(y - .914) / .021) * clamp((side - .012) / .016) * clamp(z / .03)
    const chin = clamp((.884 - y) / .019) * clamp((z - .019) / .023)
    const nose = clamp((z - .055) / .01) * clamp((.016 - side) / .01)
    p.x *= 1 + jawBias * jaw * (.066 + .065 * clamp((side - .013) / .011)) + (noseScale - 1) * nose
    p.x *= 1 + cheek * (.017 + .022 * browBias)
    p.z += cheek * (.001 + .0013 * browBias)
    p.y += chin * (.0028 * jawBias + .0013 * browBias)
    p.z += chin * (.001 + .002 * jawBias)
    p.x *= 1 + (faceWidth - 1) * clamp((.961 - y) / .021)
    p.z += .012 * (jawScale - 1) * jaw * clamp((z - .02) / .03)
    p.z += .026 * (noseScale - 1) * nose
    p.shade = .79 + .21 * clamp((y - .86) / .023)
    // Place the ears against the mastoid, retain the raised outer rim,
    // and let the ear angle track the width of the skull.
    if (side > .039 && z < .009 && y > .899 && y < .949) {
      const rim = clamp((side - .039) / .011)
      p.x -= Math.sign(x) * rim * (.0024 - .0015 * jawBias)
      p.z += .002 * rim * clamp((y - .911) / .021)
      p.y += (.923 - y) * rim * .06
      p.shade *= .67 + .31 * rim
    }
    const socket = clamp(1 - Math.abs(y - .933) / .011) * clamp((z - .027) / .019)
      * clamp(1 - Math.abs(side - .018) / .016)
    p.shade *= 1 - .41 * socket
    p.shade *= 1 - .17 * jaw * clamp((.011 - z) / .022)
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
      // Stubble picks up the skin tone even with a light hair colour.
      p.tint = skin
      p.blend = beard === 'stubble' ? .66 : .23
      if (beard === 'short') p.y -= .002
    }
    return p
  })
  if (!distant) oval(head, '#4D2920', 0, .892, .057 + .012 * (jawScale - 1), .013, .0014, .005)

  if (!distant) for (const sign of [-1, 1]) {
    eye(panel, sign, faceWidth, browScale, skin, hair, eyes)
  }
  if (volume) addHair(loft, hair, style, volume, faceWidth, skin, distant)
}

// Shape the eyelids around one almond-shaped surface. A narrow, shaded
// sclera and recessed iris replace overlapping spheres in the eye socket.
function eye(panel, sign, width, browScale, skin, hair, eyes) {
  const x = .0185 * width
  const lidHeights = [-.0034, -.0015, 0, .0017, .0036]
  panel(12, 4, (i, j) => {
    const t = (i - 6) / 6, arc = 1 - t * t
    const depth = .0533 - .0027 * t - .0031 * t ** 2
    const edge = Math.abs(i - 6)
    const lid = j === 0 || j === 4
    const light = i === 6 - sign && j === 3
    return {
      x: sign * (x + .0096 * t * width),
      y: .9328 + .0007 * t + lidHeights[j] * (.15 + .85 * arc),
      z: depth + .0011 * arc - (lid ? .0022 : 0),
      color: lid ? skin : light ? '#A79582' : edge < 2 ? '#211914' : edge === 2 ? eyes : '#C7BAB1',
      shade: lid ? (j ? .29 : .65) : (j === 3 ? .41 : .79),
      bind: 'head', tile: 'skin'
    }
  }, { reverse: sign < 0 })
  panel(8, 2, (i, j) => {
    const t = i / 4 - 1
    const arc = 1 - t ** 2
    return {
      x: sign * (x + .012 * t * width * browScale),
      y: .9415 + .0027 * arc + .0007 * t + (j - 1) * (.00065 + .0015 * arc) * (1 - .37 * t),
      z: .058 - .0037 * t - .0028 * t ** 2 - .0013 * Math.abs(j - 1),
      color: hair, shade: .29 + .23 * t, tile: 'hair', bind: 'head'
    }
  }, { reverse: sign < 0 })
}

/** Rings from inside the hairline to the crown. Each level carries its
 * own sweep, so UV strands and the directional relief follow the cut. */
function addHair(loft, hair, style, volume, faceWidth, skin, distant) {
  const part = style === 'part', tied = style === 'bun'
  const twists = style === 'twists', curly = style === 'coils' || twists
  const waves = style === 'waves', buzz = style === 'buzz', fade = style === 'fade'
  const crop = style === 'crop'
  const phase = 70 * (faceWidth - 1)
  const falloff = [1, 1, .94, .79, .58, .36, .18, .07, 0, 0]
  const rows = [
    [.937, .036, .049], [.94, .042, .058], [.946, .044, .059],
    [.955, .043, .059], [.965, .042, .058], [.975, .039, .054],
    [.985, .034, .047], [.993, .025, .035], [.998, .014, .020],
    [1, .004, .005]
  ]
  // Three extra sections on the near curly cuts let adjacent tufts
  // overlap in profile without additional shells or draw groups.
  const dense = curly && !distant
  const samples = dense ? [0, 1, 2, 3, 3.5, 4, 4.5, 5, 5.5, 6, 7, 8, 9] : rows.map((_, i) => i)
  const sections = dense ? samples.map(j => Number.isInteger(j) ? rows[j]
    : rows[j - .5].map((v, i) => (v + rows[j + .5][i]) * .5)) : rows
  loft(0, sections, hair, 'head', {
    // Sample the same cut at both distances. Keep eight sides and six
    // rings for broadcast, with detail concentrated at the hairline up close.
    sides: curly ? 48 : 36, bottom: false, tile: 'hair', skipFar: [2, 4, 6, 8],
    shape(p, dx, dz, j) {
      const row = samples[j]
      const t = row / (rows.length - 1)
      const mid = Math.sin(Math.PI * t)
      const angle = Math.atan2(dx, dz)
      const flow = tied ? dx * .78 : part ? -.92 : waves ? .88 : crop ? -.65 : .43
      const a = angle + (distant ? .35 : 1) * flow * t ** 1.18 + .045 * mid * Math.cos(5 * angle + phase)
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
        (.002 * Math.sin(6 * angle + phase) + (buzz ? .001 : .0017) * grain) * (1 - .75 * back)
      const hairline = (falloff[Math.floor(row)] + falloff[Math.ceil(row)]) * .5
      const fringe = front ** 2 * hairline
      const side = x ** 2 * mid
      const crown = clamp((t - .31) / .52)
      const clump = Math.sin(7 * angle + phase + 1.5 * t) * Math.cos(9 * t + 2 * angle)
      const tuft = dense ? Math.cos(10 * angle + phase + 1.8 * Math.sin(14 * t)) *
        Math.cos(23 * t + 2 * angle) : 0
      const groove = part ? Math.exp(-((x - .5 + .32 * t) ** 2) * 82) * front : 0
      const fullness = clamp((t - .23) / .72)
      const curl = curly ? Math.sin((twists ? 15 : 11) * angle + phase + (twists ? 4 : 1) * t) : 0
      const lift = volume * fullness
      const strand = mid * (curly ? .004 * curl * (twists ? 1 : Math.sin(15 * t + 3 * angle)) :
        (buzz ? .0003 : .001) * grain)
      const bulk = lift * mid * (curly ? .94 : .32) + strand - .003 * groove
        + (curly ? (.002 * clump + .0045 * tuft) * mid : 0)
      p.x = x * (sections[j][1] * faceWidth + bulk) - (part ? .009 * t ** 2 : 0)
      p.x *= 1 - .044 * back * hairline ** 3 + .057 * aroundEar * hairline
      p.z = z * (sections[j][2] + bulk - .011 * back ** 2 * hairline ** 5) - .004 * t
      p.y += edge * hairline + lift + strand + .001 * z * t
      // The first row returns into the scalp. Soften the transition
      // from temple to fringe without raising the roots off the forehead.
      if (j === 1) p.z -= .0017 * front
      if (curly) p.y += .003 * mid * Math.cos(9 * angle + 12 * t) + (twists ? .004 * curl * mid : 0)
      // Keep each silhouette distinct in profile as well as head-on.
      if (crop) {
        p.y += .002 * mid - .0035 * front * mid + fringe * (.004 * x + .001 * lock)
        p.z -= .003 * front * mid
        p.x *= 1 - .031 * side
      }
      if (curly) {
        p.y += mid * (.002 * clump + .003 * tuft + .001 * grain) + .003 * fringe
        p.x += .004 * x * crown
      }
      if (buzz || fade) {
        p.x *= 1 - .039 * mid
        p.y -= (buzz ? .003 : .001) * mid
        p.z *= 1 - .04 * mid * (1 - back)
      }
      if (part) {
        p.y -= .007 * mid * x + .009 * groove * mid
        p.x -= .004 * crown * mid
        p.y += .003 * front * mid + .004 * fringe * x
        p.z += .004 * front * mid * (1 - x)
      }
      if (waves) p.y += .002 * mid * Math.sin(5 * angle + 10 * t)
      const streaks = Math.cos(9 * angle - phase + 1.7 * t)
      const value = 1 + (buzz ? .09 : .4) * grain + .22 * curl + .16 * streaks - .42 * groove
      p.shade = (.39 + .54 * clamp(t * 1.5)) * Math.max(.18, value)
      // Break up highlights crossing the crown and shadow the roots.
      p.shade *= (.81 + .19 * crown) * (1 + .23 * clump + .44 * tuft - .21 * hairline)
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
      sides: 16, skipFar: [1, 3, 4], tile: 'hair',
      shape(p, x, z, j) {
        const loop = Math.cos(6 * Math.atan2(x, z) + j)
        p.y += .002 * loop
        p.x += .002 * x * loop
        p.shade = .68 + .23 * loop
      }
    })
  }
}
