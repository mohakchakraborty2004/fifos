// The B10 torso is roughly a metre around and half a metre tall. Four
// surface samples span one colour texel along each axis (about 0.5 mm each).
const width = 2048
const height = 1024
const panel = width / 2

// One repeat of interlocking yarn, or a more open mesh under the arms.
// Pairs of neighbouring wales lean in opposite directions. Stagger the
// eyelets every other course so the vent panel has a diamond grain.
function swatch(vent = false) {
  const tile = new Float32Array(8 * 16)
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 8; x++) {
      const wale = Math.abs(x - 3.5)
      const yarn = Math.cos((y - wale * .72) * Math.PI / 2)
      const rib = Math.cos((wale - 2) * Math.PI / 2)
      const dx = (x + 4 * (Math.floor(y / 8) % 2)) % 8 - 3.5
      const dy = y % 8 - 3.5
      const hole = Math.max(0, 1 - (dx * dx + dy * dy) / 7)
      tile[y * 8 + x] = .15 * yarn + .09 * rib - (vent ? .75 * hole : 0)
    }
  }
  return tile
}

// A recessed join between two rows of raised, offset lock stitches.
// Distance and progress are in surface texels across and along the seam.
/** @param {number} distance @param {number} progress */
function flatlock(distance, progress) {
  const d = Math.abs(distance)
  if (d >= 18) return 0
  const phase = (progress + (distance < 0 ? 4 : 0)) % 8
  const loop = Math.max(0, 1 - (phase - 4) ** 2 / 12)
  const thread = Math.max(0, 1 - Math.abs(d - 4) / 2)
  return 1.55 * (1 - d / 18) ** 2 - 2 * Math.max(0, 1 - d / 2.5) + thread * (.48 + .92 * loop)
}

// Follow the quadratic neck binding in kitTexture. The two half-atlases
// meet at the side seams. The back neckline is shallower than the front.
function neckline() {
  const line = new Float32Array(width)
  for (let x = 0; x < width; x++) {
    const front = x < panel
    const u = (x % panel + .5 - panel / 2) / (front ? 224 : 216)
    line[x] = (front ? 150 : 88) * (1 - u * u)
  }
  return line
}

// Small puckers where a stretchy panel is gathered by a less elastic seam.
// The tension varies over longer distances than the individual stitches.
/** @param {number} distance @param {number} progress */
function tension(distance, progress) {
  const d = Math.abs(distance)
  if (d >= 64) return 0
  const wave = Math.sin(progress * .17 + distance * .075) + .4 * Math.sin(progress * .31 - distance * .13)
  return (1 - d / 64) ** 2 * (1 - Math.cos(distance * .25)) * (.66 + .53 * wave)
}

// Shallow folds where cloth pulls away from an armhole or bunches over
// the shorts. Each crease has a raised roll and a softer return. Taper
// the ends in both width and depth to avoid lines across the number.
// All distances in the table are surface texels, starting at the side.
/** @param {Float32Array} relief */
function gathers(relief) {
  // start, end, start Y, end Y, bow, half-width, depth
  const folds = [
    [30, 390, 348, 488, 18, 30, 7],
    [75, 348, 350, 425, 3, 15, 3],
    [100, 375, 394, 580, -12, 31, 5],
    [54, 324, 722, 649, -14, 23, 4],
    [90, 466, 762, 858, 15, 36, 8],
    [162, 568, 822, 907, 23, 29, 6],
    [48, 372, 886, 832, 6, 24, 5],
    [70, 453, 945, 922, -20, 32, 7],
  ]
  for (const [start, end, y0, y1, bow, radius, depth] of folds) {
    for (let x = start; x < end; x++) {
      const t = (x - start) / (end - start)
      const fade = 4 * t * (1 - t)
      const span = radius * (.42 + .58 * fade)
      for (let side = 0; side < 4; side++) {
        const back = side >= 2
        const fromStart = side % 2 === 0
        const col = (back ? panel : 0) + (fromStart ? x : panel - 1 - x)
        const skew = fromStart ? 0 : (y0 < 500 ? 27 : -43) * t
        const middle = y0 + t * (y1 - y0) + fade * bow + skew
        const lift = fade * fade * depth * (back ? .68 : 1)
        for (let y = Math.ceil(middle - span); y < middle + span; y++) {
          const d = (y - middle) / span
          const roll = 1 - d * d
          relief[y * width + col] += lift * roll * roll * roll * (1 - 4 * d * d)
        }
      }
    }
  }
}

function knit() {
  const cloth = swatch()
  const mesh = swatch(true)
  const neck = neckline()
  const relief = new Float32Array(width * height)
  const finish = new Uint8Array(width * height * 2)
  for (let y = 0; y < height; y++) {
    const row = (y % 16) * 8
    // A raglan join runs from neck to underarm, then tapers to the waist.
    const shoulder = Math.max(0, 1 - y / 460)
    const inset = 122 + 58 * (1 - y / height) + 163 * shoulder ** 2
    const hem = y + .5 - 984
    // Fade the tailored panels into identical plain knit at the V wrap.
    const blend = Math.min(1, y / 12, (height - 1 - y) / 12)
    for (let x = 0; x < width; x++) {
      const i = y * width + x
      const cell = row + x % 8
      const side = Math.abs((x + panel / 2) % panel + .5 - panel / 2)
      const join = side - inset
      const collar = y + .5 - neck[x]
      const binding = collar < 0 || hem > 0
      // Turn the wales around the neckline. The ribbing follows the
      // curved cut instead of running through it in straight courses.
      let grain = join < 0 ? mesh[cell] : cloth[cell]
      if (binding) {
        const along = x % 16
        const across = Math.floor(hem > 0 ? hem : -collar) % 8
        grain = cloth[along * 8 + across] + .42 * Math.cos(along * Math.PI / 4)
      }
      const seam = flatlock(join, y) + flatlock(collar, x) + flatlock(hem, x)
        + flatlock(side - 28, y)
      const base = cloth[cell]
      const pull = tension(join, y) + tension(collar, side) + tension(hem, side)
      relief[i] = base + blend * (grain - base + seam + pull)
      // Mesh is matte, compressed thread slightly smoother. Three reads
      // roughness from green. RG8 avoids two unused channels per texel.
      const gloss = binding ? 32 : join < 0 ? 2 : 12
      // A seam crossing still represents cloth, so bound the specular peak.
      const value = 243 - 32 * base - blend * (gloss - 12 + 32 * (grain - base + seam))
      finish[i * 2] = finish[i * 2 + 1] = Math.max(164, Math.min(255, value))
    }
  }
  gathers(relief)
  return { relief, finish }
}

// Periodic centred differences in the same top-down coordinates as the
// canvas. V increases towards the neck, hence the positive image Y slope.
/** @param {Float32Array} relief */
function normals(relief) {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    const row = y * width
    const above = ((y + height - 1) % height) * width
    const below = ((y + 1) % height) * width
    for (let x = 0; x < width; x++) {
      const dx = relief[row + (x + width - 1) % width] - relief[row + (x + 1) % width]
      const dy = relief[below + x] - relief[above + x]
      const scale = 127.5 / Math.sqrt(dx * dx + dy * dy + 4)
      const i = (row + x) * 4
      data[i] = Math.round(127.5 + dx * scale)
      data[i + 1] = Math.round(127.5 + dy * scale)
      data[i + 2] = Math.round(127.5 + 2 * scale)
      data[i + 3] = 255
    }
  }
  return data
}

/**
 * Shared B10 shirt maps. Create once outside the player loop. Use UV0,
 * white MeshStandardMaterial, sRGB kitTexture as map, tangent-space
 * normalScale (0.55, 0.55), roughness 0.94 and metalness 0. Both data
 * maps use NoColorSpace. Dispose after the last user of the surface.
 * Individual kitTexture results remain separately owned by their callers.
 * @param {typeof import('three')} THREE
 */
export function kitSurface(THREE) {
  const { relief, finish } = knit()
  const normalMap = new THREE.DataTexture(normals(relief), width, height, THREE.RGBAFormat)
  const roughnessMap = new THREE.DataTexture(finish, width, height, THREE.RGFormat)
  normalMap.name = 'Shirt knit normals'
  roughnessMap.name = 'Shirt knit roughness'
  for (const map of [normalMap, roughnessMap]) {
    map.colorSpace = THREE.NoColorSpace
    map.flipY = true
    map.wrapS = map.wrapT = THREE.RepeatWrapping
    map.generateMipmaps = true
    map.magFilter = THREE.LinearFilter
    map.minFilter = THREE.LinearMipmapLinearFilter
    map.needsUpdate = true
  }
  let disposed = false
  return {
    normalMap, roughnessMap,
    dispose() {
      if (disposed) return
      disposed = true
      normalMap.dispose()
      roughnessMap.dispose()
    },
  }
}
