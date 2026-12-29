// Original five-column block lettering. Each row is a five-bit mask.
// The small fallback atlas works in a headless match preview, without fonts
// or a DOM. B09 supplies the complete shirt, including the club crest, in play.
const glyphs = {
  A: [14,17,17,31,17,17,17], B: [30,17,17,30,17,17,30], C: [15,16,16,16,16,16,15],
  D: [30,17,17,17,17,17,30], E: [31,16,16,30,16,16,31], F: [31,16,16,30,16,16,16],
  G: [14,17,16,23,17,17,14], H: [17,17,17,31,17,17,17], I: [14,4,4,4,4,4,14],
  J: [7,2,2,2,2,18,12], K: [17,18,20,24,20,18,17], L: [16,16,16,16,16,16,31],
  M: [17,27,21,21,17,17,17], N: [17,25,25,21,19,19,17], O: [14,17,17,17,17,17,14],
  P: [30,17,17,30,16,16,16], Q: [14,17,17,17,21,18,13], R: [30,17,17,30,20,18,17],
  S: [15,16,16,14,1,1,30], T: [31,4,4,4,4,4,4], U: [17,17,17,17,17,17,14],
  V: [17,17,17,17,17,10,4], W: [17,17,17,21,21,21,10], X: [17,17,10,4,10,17,17],
  Y: [17,17,10,4,4,4,4], Z: [31,1,2,4,8,16,31]
}

// Shirt digits use continuous strokes with chamfered corners, on a 4 x 8 grid.
const digits = [
  [[1,0],[3,0],[4,1],[4,7],[3,8],[1,8],[0,7],[0,1],[1,0]],
  [[.5,1.5],[2,0],[2,8]],
  [[0,1],[1,0],[3,0],[4,1],[4,3],[0,7],[0,8],[4,8]],
  [[0,0],[4,0],[4,2],[2,4],[3,4],[4,5],[4,7],[3,8],[0,8]],
  [[3,8],[3,0],[0,5],[0,5.5],[4,5.5]],
  [[4,0],[0,0],[0,3.5],[3,3.5],[4,4.5],[4,7],[3,8],[0,8]],
  [[4,0],[1,0],[0,1],[0,7],[1,8],[3,8],[4,7],[4,5],[3,4],[0,4]],
  [[0,0],[4,0],[4,1],[1,8]],
  [[1,4],[0,3],[0,1],[1,0],[3,0],[4,1],[4,3],[3,4],[1,4],[0,5],[0,7],[1,8],[3,8],[4,7],[4,5],[3,4]],
  [[0,8],[3,8],[4,7],[4,1],[3,0],[1,0],[0,1],[0,3],[1,4],[4,4]]
]

export function fallbackShirt(THREE, player, kit) {
  const size = 256
  const pixels = new Uint8Array(size * size * 2 * 4)
  const primary = new THREE.Color(kit.primary)
  const light = primary.r * .2126 + primary.g * .7152 + primary.b * .0722 > .179
  const ink = light ? 0x000000 : 0xffffff
  const base = primary.getHex(), trim = new THREE.Color(kit.secondary).getHex()
  function paint(x, y, rgb) {
    const i = (y * size * 2 + x) * 4
    pixels[i] = rgb >> 16
    pixels[i + 1] = rgb >> 8
    pixels[i + 2] = rgb
    pixels[i + 3] = 255
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.abs(x - 128)
      const edge = kit.pattern === 'trim' && d > 118
      const panel = (kit.pattern === 'diagonal-sash' && Math.abs(y - x * 1.35 + 46) < 30)
        || (kit.pattern === 'hoop' && y > 115 && y < 159)
        || (kit.pattern === 'pinstripes' && x % 32 < 3)
        || (kit.pattern === 'chevron' && Math.abs(y - 124 - d * .72) < 17)
        || (kit.pattern === 'shoulders' && y > 200)
      paint(x, y, panel || edge ? trim : base)
      paint(x + size, y, edge ? trim : base)
    }
  }

  function print(text, top, sx, sy) {
    const start = 384 - Math.floor((text.length * 6 - 1) * sx / 2)
    for (let i = 0; i < text.length; i++) {
      glyphs[text[i]]?.forEach((bits, row) => {
        for (let col = 0; col < 5; col++) {
          if (!(bits & (16 >> col))) continue
          const x = start + (i * 6 + col) * sx
          for (let dx = 0; dx < sx; dx++) {
            for (let dy = 0; dy < sy; dy++) paint(x + dx, top - row * sy - dy, ink)
          }
        }
      })
    }
  }
  const name = player.shirtName.toUpperCase()
  print(name, 213, Math.min(5, Math.floor(166 / (6 * name.length))), 4)
  const number = String(player.number)
  for (let i = 0; i < number.length; i++) {
    const path = digits[number[i]]
    const cx = 384 + (i - (number.length - 1) / 2) * 70
    for (let j = 1; j < path.length; j++) {
      const [x0, y0] = path[j - 1], [x1, y1] = path[j]
      const steps = Math.ceil(14 * Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)))
      for (let k = 0; k <= steps; k++) {
        const x = cx + Math.round(11 * (x0 - 2 + (x1 - x0) * k / steps))
        const y = 160 - Math.round(14 * (y0 + (y1 - y0) * k / steps))
        for (let dx = -7; dx <= 7; dx++) {
          for (let dy = -9; dy <= 9; dy++) paint(x + dx, y + dy, ink)
        }
      }
    }
  }
  const map = new THREE.DataTexture(pixels, 2 * size, size)
  map.name = player.id
  map.colorSpace = THREE.SRGBColorSpace
  map.magFilter = THREE.LinearFilter
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.generateMipmaps = true
  map.needsUpdate = true
  return map
}
