// Four padded tiles. The body uses one material, including the accessories.
const slots = { skin: 0, hair: 1, boot: 2, fabric: 3 }
const cache = new WeakMap()

export function bodyUV(uv, tile, u, v) {
  // Reserve a narrow strip at the fabric tile edge for the turned cuff.
  // Non-sleeve fabric stays clear of that stitch line and its mip footprint.
  if (tile === 'sleeve' || tile === 'fabric') {
    const y = tile === 'sleeve' ? 132 + 115 * v : 156 + 91 * v
    uv.push(.5375 + .425 * u, y / 256)
    return
  }
  const index = slots[tile]
  uv.push((index % 2 + .075 + .85 * u) / 2, ((index >> 1) + .075 + .85 * v) / 2)
}

function maps(THREE, shirt) {
  const size = shirt ? 128 : 256
  const normals = new Uint8Array(size * size * 4)
  const roughness = new Uint8Array(normals.length)
  const height = new Float32Array(size * size)
  let seed = 1341
  const noise = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296 - .5)
  const phase = Math.PI * 2 / 128
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tile = shirt ? slots.fabric : (x >> 7) + 2 * (y >> 7)
      const i = y * size + x
      const grain = noise()
      let finish
      if (tile === slots.skin) {
        height[i] = grain * .061 + .006 * Math.sin((x + y) * phase * 14)
        finish = 166 + grain * 14
      } else if (tile === slots.hair) {
        height[i] = .11 * Math.sin(x * phase * 35 + 2 * Math.sin(y * phase * 2)) + grain * .13
        finish = 166 + height[i] * 66
      } else if (tile === slots.boot) {
        height[i] = .07 * Math.cos((x + y) * phase * 18) + grain * .08
        finish = 102 + grain * 22
      } else {
        height[i] = .095 * Math.cos((x + y) * phase * 32) * Math.sin((x - y) * phase * 16)
        finish = 236 + grain * 20
        if (!shirt && y >= 142 && y <= 145) {
          // Paired runs of thread only affect relief and roughness.
          const thread = .5 + .5 * Math.cos(x * phase * 25)
          height[i] += (y === 143 || y === 144 ? .25 : -.1) * thread
          finish -= 22 * thread
        }
      }
      roughness.set([255, finish, 255, 255], i * 4)
    }
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x
      const dx = height[y * size + (x + size - 1) % size] - height[y * size + (x + 1) % size]
      const dy = height[((y + size - 1) % size) * size + x] - height[((y + 1) % size) * size + x]
      const scale = 127 / Math.hypot(dx, dy, 1)
      normals.set([128 + dx * scale, 128 + dy * scale, 128 + scale, 255], i * 4)
    }
  }
  function texture(bytes) {
    const map = new THREE.DataTexture(bytes, size, size)
    map.magFilter = THREE.LinearFilter
    map.minFilter = THREE.LinearMipmapLinearFilter
    map.generateMipmaps = true
    map.needsUpdate = true
    return map
  }
  return { normalMap: texture(normals), roughnessMap: texture(roughness) }
}

/** Share procedural maps across the lineup. B09 maps remain caller-owned. */
export function acquireSurface(THREE, surface) {
  let entry = cache.get(THREE)
  if (!entry) {
    entry = { body: maps(THREE, false), refs: 0 }
    cache.set(THREE, entry)
  }
  entry.refs++
  if (!surface) entry.shirt ??= maps(THREE, true)
  return {
    body: entry.body,
    shirt: surface ?? entry.shirt,
    release() {
      if (--entry.refs) return
      cache.delete(THREE)
      for (const map of [entry.body, entry.shirt]) {
        map?.normalMap.dispose()
        map?.roughnessMap.dispose()
      }
    }
  }
}
