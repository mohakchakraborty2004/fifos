import {canopy} from './roof.mjs'

// One texture for the perimeter, the balcony and supporter banners. Each
// strip has its own bleed to keep neighbouring signs apart in the mip chain.
const signs = [
  ['TIDELUME', '#09283e', '#81e3eb'], ['OREVALE', '#be502b', '#fff2d6'],
  ['WINDWARD  11', '#dddeda', '#163144'], ['KILNFOX', '#542248', '#ffd6bd'],
  ['HARBOUR', '#103744', '#efad75'], ['WICK END', '#bd683e', '#ffe8ca'],
  ['CINDERBAY', '#0b4a57', '#f7d8b3'], ['VALEGLASS', '#73274d', '#fff4db']
]

function signMap(T) {
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1024
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  signs.forEach(([text, base, ink], i) => {
    ctx.save()
    ctx.translate(0, i * 128)
    ctx.fillStyle = base
    ctx.fillRect(0, 0, 1024, 128)
    ctx.fillStyle = ink
    ctx.font = 'italic 900 78px sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(text, 512, 68, 680)
    // Split sails and a breakwater motif.
    for (const x of [100, 924]) {
      ctx.beginPath()
      ctx.moveTo(x - 35, 83)
      ctx.lineTo(x + 5, 23)
      ctx.lineTo(x - 4, 83)
      ctx.moveTo(x + 3, 83)
      ctx.lineTo(x + 11, 42)
      ctx.lineTo(x + 34, 83)
      ctx.fill()
      ctx.fillRect(x - 39, 88, 78, 6)
    }
    ctx.restore()
  })
  const texture = new T.CanvasTexture(canvas)
  texture.colorSpace = T.SRGBColorSpace
  texture.anisotropy = 4
  return texture
}

// Fine grit and shallow normal variation on the concrete and painted steel.
// A separate seed keeps the seating layout independent of texture resolution.
function concrete(T) {
  const size = 128
  const colour = new Uint8Array(size * size * 4), normal = colour.slice()
  let seed = 0x4267
  function noise() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296 - .5
  }
  for (let i = 0; i < colour.length; i += 4) {
    const value = 223 + 42 * noise() + 10 * Math.sin(i / (size * 32))
    colour.set([value, value, value, 255], i)
    normal.set([128 + 58 * noise(), 128 + 58 * noise(), 252, 255], i)
  }
  function tile(data) {
    const map = new T.DataTexture(data, size, size)
    map.wrapS = map.wrapT = T.RepeatWrapping
    map.generateMipmaps = true
    map.minFilter = T.LinearMipmapLinearFilter
    map.magFilter = T.LinearFilter
    map.needsUpdate = true
    return map
  }
  return new T.MeshStandardMaterial({
    map: tile(colour), normalMap: tile(normal), normalScale: new T.Vector2(.47, .47),
    vertexColors: true, side: T.DoubleSide, roughness: .83
  })
}

export function finishes(T, compact) {
  return {
    structure: compact ? new T.MeshBasicMaterial({side: T.DoubleSide, vertexColors: true}) : concrete(T),
    print: new T.MeshBasicMaterial({side: T.DoubleSide, vertexColors: true, map: signMap(T)})
  }
}

/** Batch coloured panels into one draw per finish per independently culled bank. */
export function panels(T, parent, materials) {
  const batches = new Map()
  function quad(a, b, c, d, colour, sign) {
    const mat = sign == null ? materials.structure : materials.print
    if (!batches.has(mat)) batches.set(mat, {xyz: [], rgb: [], uv: [], triangles: []})
    const {xyz, rgb, uv, triangles} = batches.get(mat)
    const start = xyz.length / 3
    xyz.push(...a, ...b, ...c, ...d)
    const paint = new T.Color(colour)
    for (let i = 0; i < 4; i++) rgb.push(paint.r, paint.g, paint.b)
    if (sign != null) {
      const t = 1 - sign / signs.length
      uv.push(0, t - .113, 1, t - .113, 1, t - .012, 0, t - .012)
    } else if (mat.normalMap) {
      const span = (p, q) => Math.hypot(p[0]-q[0], p[1]-q[1], p[2]-q[2]) / 3
      const u = span(a, b), v = span(a, d)
      uv.push(0, 0, u, 0, u, v, 0, v)
    }
    triangles.push(start, start + 1, start + 2, start, start + 2, start + 3)
  }
  function finish() {
    for (const [mat, data] of batches) {
      const geo = new T.BufferGeometry()
      geo.setAttribute('position', new T.Float32BufferAttribute(data.xyz, 3))
      geo.setAttribute('color', new T.Float32BufferAttribute(data.rgb, 3))
      if (data.uv.length) geo.setAttribute('uv', new T.Float32BufferAttribute(data.uv, 2))
      geo.setIndex(data.triangles)
      if (mat.normalMap) geo.computeVertexNormals()
      parent.add(new T.Mesh(geo, mat))
    }
  }
  return {quad, finish}
}

const radius = 7.5
const halfX = 53, halfZ = 34.5

/** Straight stands joined by quadrant terraces that expand with each row. */
export function bowl(T, root, materials, crowd, compact, random) {
  const banks = []
  const roofline = canopy(T, compact)
  for (let i = 0; i < 8; i++) {
    const bank = new T.Group()
    bank.name = ['North', 'NE', 'East', 'SE', 'South', 'SW', 'West', 'NW'][i] + ' stand'
    root.add(bank)
    const {quad, finish} = panels(T, bank, materials)
    let seats = []
    const angle = -Math.PI * i / 4
    const corner = i % 2 !== 0
    const cx = -Math.round(Math.sin(angle)) * halfX
    const cz = -Math.round(Math.cos(angle)) * halfZ
    const half = i % 4 === 0 ? halfX : halfZ
    const bays = corner ? 3 : i % 4 === 0 ? 10 : 6
    if (!corner) roofline.install(bank, i, half, bays)
    // Coordinates along the bank, above ground and radially outwards.
    const bearing = u => corner ? angle + Math.PI * (.25 - .5 * u) : angle
    function point(u, y, d) {
      const a = bearing(u), t = corner ? 0 : (2 * u - 1) * half
      return [cx + t * Math.cos(a) - d * Math.sin(a), y, cz - t * Math.sin(a) - d * Math.cos(a)]
    }
    function strip(u, v, y, d, height, back, colour, sign) {
      quad(point(u, y, d), point(v, y, d), point(v, height, back), point(u, height, back), colour, sign)
    }
    function label(u, v, y, d, h, k) {
      strip(u, v, y, d, y + h, d, materials.print.map ? 0xffffff : signs[k][1], k)
    }
    const copper = i === 2 ? 0xb15579 : 0xe59a61
    const length = r => corner ? r * Math.PI / 2 : 2 * half
    const rows = compact ? 15 : 23
    const roof = 14
    for (let b = 0; b < bays; b++) {
      const u = b / bays, v = (b + 1) / bays
      const inner = radius
      const opening = !corner && b % 3 === 1
      const banner = b % 3 === 1 ? 4 : i === 2 ? 7 : i === 6 ? 5 : 6
      // Promenade, sea-green concrete parapet, steel rails and hanging flags.
      strip(u, v, -.04, inner, 1.8, inner, 0x193742)
      strip(u, v, 1.8, inner, 1.92, inner, copper)
      strip(u, v, 1.92, inner, 1.92, inner + .22, 0x9aadb1)
      strip(u, v, 2.26, inner, 2.315, inner, 0xa2b4b6)
      const w = .045 / length(inner)
      for (let k = 0; k < 5; k++) {
        const a = u + (v - u) * k / 5
        strip(a, a + w, 1.9, inner, 2.26, inner, 0x85969a)
      }
      if (!corner && b % 3 !== 0 && (i !== 0 || b < 3 || b >= 7)) label(u + 13*w, v - 13*w, 1, inner - .055, 1.2, banner)
      // Seat backs sit in the shadow of the row behind. Keep the aisle
      // nosings readable without outlining every row in the upper tier.
      const seat = new T.Color(i === 2 ? 0x47263c : 0x143948)
      const step = new T.Color(0xab945f)
      const rise = 9.2 / rows
      for (let row = 0; row < rows; row++) {
        const d = inner + .28 + row * .81
        const y = 1.47 + row * rise
        const width = length(d)
        const gap = Math.min(.61 / width, .13 / bays)
        const aisle = opening && row >= 5 && row < 11 ? 2 / width : gap
        const a = u + aisle, end = v - gap
        strip(u, v, y, d, y, d + .81, 0x54636a)
        strip(u, v, y - rise, d, y, d, 0x303e48)
        const shade = (1 - .63 * row / rows) * (.77 + .23 * random())
        strip(u, u + gap * 1.8, y + .009, d, y + .009, d + .14, step.clone().multiplyScalar(shade))
        strip(a, end, y + .1, d + .45, y + .82, d + .72, seat.clone().multiplyScalar(shade))

        // Lay out parties in metres along the usable arc. Vary their size,
        // starting offset and gaps independently on each row.
        const span = (end - a) * width
        let offset = .25 + random() * .36
        while (offset < span - .23) {
          const group = crowd.party()
          for (let n = 0; n < group.size && offset < span - .23; n++) {
            const at = a + offset / width
            const depth = d + group.depth + .13 * random()
            seats.push([...point(at, y, depth), bearing(at), group])
            offset += (compact ? .54 : .49) + .145 * random()
          }
          offset += random() * (compact ? .84 : .31)
        }
      }
      if (opening) {
        const d = inner + .28 + 5 * .81
        const y = 1.47 + 5 * rise
        const end = u + 2 / length(d)
        strip(u, end, y, d, y + 2.25, d, 0x091b25)
        strip(u, end, y + 2.25, d, y + 2.51, d, copper)
        strip(u, end, y + 2.51, d, y + 2.51, d + 4.9, 0x465b63)
        for (const at of [u, end]) quad(point(at,y,d), point(at,y,d+4.9),
          point(at,y+2.51,d+4.9), point(at,y+2.51,d), 0x283740)
      }
      // Cantilevered canopy. Folded soffits, open trusses and light banks.
      const back = inner + rows * .81 + .4
      strip(u, v, 0, back, roof + 2, back, 0x132331)
      strip(u, v, 12.35, back - .1, 12.5, back - .1, copper)
      for (let k = 0; k < 5; k++) {
        const a = u + (v-u) * k / 5
        const c = a + (v-u) / 5
        strip(a+w, c-w, 12.65, back-.15, 13.77, back-.15, k % 2 ? 0x49626b : 0x2d4755)
        strip(a, a+w, 11, back-.15, roof+2, back-.15, 0x536672)
      }
      strip(u, v, roof, 6, roof + 2, back, b % 2 ? 0x344653 : 0x394d5a)
      strip(u, v, roof - .9, 6, roof, 6, 0x102e3d)
      strip(u, v, roof, 6, roof + .16, 6, copper)
      strip(u, u + w*3, roof - .9, 6, roof + 1, back, 0x728692)
      if (corner) {
        strip(u, v, roof - 1.57, 6, roof - 1.49, 6, 0x9aaab0)
        strip(u, u + w*2, roof - 1.57, 6, roof - .9, 6, 0x728692)
      }
      // Bound crowd draws to a few blocks so a box camera can cull most seats.
      if ((b + 1) % 3 === 0 || b === bays - 1) {
        crowd.fill(bank, seats)
        seats = []
      }
      // LED ribbon with openings at the two technical areas.
      if (i !== 0 || b < 3 || b >= 7) {
        const d = i % 4 === 0 ? 3.35 : 4.4
        strip(u, v, -.04, d, 1.06, d, 0x152732)
        strip(u, v, 1.06, d, 1.06, d + .17, 0x576872)
        if (!corner) label(u+w, v-w, .06, d - .015, .96, (i + b) % 4)
        else strip(u, v, .3, d - .02, .38, d - .02, copper)
      }
    }
    finish()
    banks.push({bank, cx, cz})
  }
  // The broadcast lens can sit well behind the canopy. Keep only banks
  // on the field side of the eye, including their rails and boards.
  const eye = new T.Vector3(), projection = new T.Matrix4(), frustum = new T.Frustum()
  function frame(camera) {
    if (!camera) return
    camera.getWorldPosition(eye)
    for (const {bank, cx, cz} of banks) {
      bank.visible = eye.x * Math.sign(cx) < halfX + 3 && eye.z * Math.sign(cz) < halfZ + 3
    }
    frustum.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    crowd.cull(frustum, eye)
    roofline.cull(frustum)
  }
  return {frame, north: banks[0].bank}
}
