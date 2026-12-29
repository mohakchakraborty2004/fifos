import { patch } from './noise.mjs'

// Two panoramas share a sky. Only the lighting probe sees the stands, banks
// and pitch below the roof. The background stays clear behind B08 geometry.
export function createEnvironment(T, key, floodlights, bounce) {
  const width = 512, height = width / 2
  const atmosphere = new Uint16Array(width * height * 4)
  const radiance = new Uint16Array(atmosphere.length)
  const half = T.DataUtils.toHalfFloat
  const sun = key.position.clone().normalize()
  const banks = floodlights.map(({ position, direction }) => {
    const ray = new T.Vector3().copy(position).normalize()
    const facing = -ray.dot(direction)
    return { ray, power: 18 * Math.max(0, facing) ** 4 }
  })
  for (let j = 0, k = 0; j < height; j++) {
    const latitude = Math.PI * ((j + 0.5) / height - 0.5)
    const y = Math.sin(latitude), radius = Math.cos(latitude)
    const haze = Math.exp(-4 * Math.abs(y))
    for (let i = 0; i < width; i++, k += 4) {
      const longitude = 2 * Math.PI * ((i + 0.5) / width - 0.5)
      const x = radius * Math.cos(longitude), z = radius * Math.sin(longitude)
      const cos = sun.x * x + sun.y * y + sun.z * z
      const u = x / (Math.abs(y) + 0.16), v = z / (Math.abs(y) + 0.16)
      const cloud = Math.max(0, 0.24 + 0.55 * patch(3 * u, 5 * v)
        + 0.22 * patch(10 * u, 16 * v) + 0.09 * patch(32 * u, 50 * v))
      const glow = Math.exp((cos - 1) * 12) + 48 * Math.exp((cos - 1) * 1900)
      let r = 0.12 + 0.87 * haze + 0.6 * cloud + glow
      let g = 0.27 + 0.55 * haze + 0.52 * cloud + 0.86 * glow
      let b = 0.54 + 0.21 * haze + 0.38 * cloud + 0.68 * glow
      atmosphere[k] = half(r)
      atmosphere[k + 1] = half(g)
      atmosphere[k + 2] = half(b)
      atmosphere[k + 3] = half(1)

      const reflected = bounce.incident(x, y, z)
      if (reflected) {
        r = reflected.r
        g = reflected.g
        b = reflected.b
      }
      for (const { ray, power } of banks) {
        const alignment = ray.x * x + ray.y * y + ray.z * z
        if (alignment < 0.995) continue
        const flux = power * Math.exp((alignment - 1) * 1900)
        r += flux * 0.9
        g += flux * 0.96
        b += flux
      }
      radiance[k] = half(r)
      radiance[k + 1] = half(g)
      radiance[k + 2] = half(b)
      radiance[k + 3] = half(1)
    }
  }

  function panorama(pixels) {
    const map = new T.DataTexture(pixels, width, height, T.RGBAFormat, T.HalfFloatType)
    map.mapping = T.EquirectangularReflectionMapping
    map.colorSpace = T.LinearSRGBColorSpace
    map.minFilter = map.magFilter = T.LinearFilter
    map.wrapS = T.RepeatWrapping
    map.needsUpdate = true
    return map
  }
  // Three r180's WebGLCubeUVMaps runs PMREMGenerator once per equirectangular
  // environment on first PBR use and releases the CubeUV target on dispose.
  return { background: panorama(atmosphere), environment: panorama(radiance) }
}

// Project the actual B08 optical axes onto turf. The main beam has
// ~17° full width at half power. A wider skirt softens the transition
// between banks. Bake once in metres, independent of the camera.
export function bankField(floodlights) {
  if (!floodlights.length) return null
  const grid = new Float32Array(129 * 97)
  for (let j = 0; j <= 96; j++) {
    for (let i = 0; i <= 128; i++) {
      let sum = 0
      for (const { position: p, direction: d } of floodlights) {
        const dx = i - 64 - p.x, dz = j - 48 - p.z
        const r2 = dx * dx + p.y * p.y + dz * dz
        const inv = 1 / Math.sqrt(r2)
        const cosine = Math.max(0, (dx * d.x - p.y * d.y + dz * d.z) * inv)
        const wide = cosine ** 8
        sum += (1220 * wide ** 8 + 92 * wide) * p.y * inv / r2
      }
      grid[j * 129 + i] = Math.min(1, sum)
    }
  }
  return (x, z) => {
    const u = x + 64, v = z + 48
    const a = Math.floor(u), b = Math.floor(v)
    const k = b * 129 + a, f = u - a, g = v - b
    return (grid[k] * (1 - f) + grid[k + 1] * f) * (1 - g)
      + (grid[k + 129] * (1 - f) + grid[k + 130] * f) * g
  }
}

/** Linear irradiance on the pitch. PlaneGeometry UVs run from +Z to -Z. */
export function pitchIrradiance(T, banks, bounce) {
  const width = 128, height = 80
  const pixels = new Uint8Array(width * height * 4)
  for (let j = 0, k = 0; j < height; j++) {
    const z = (0.5 - (j + 0.5) / height) * 68
    for (let i = 0; i < width; i++, k += 4) {
      const x = ((i + 0.5) / width - 0.5) * 105
      const reflected = bounce.pitch(x, z)
      const lamps = banks ? 1.94 * banks(x, z) : 0
      // Encode up to 2.2 units of linear irradiance, including stand bounce.
      pixels[k] = 255 * Math.min(1, (reflected.r + lamps * 0.90) / 2.2)
      pixels[k + 1] = 255 * Math.min(1, (reflected.g + lamps * 0.97) / 2.2)
      pixels[k + 2] = 255 * Math.min(1, (reflected.b + lamps) / 2.2)
      pixels[k + 3] = 255
    }
  }
  const map = new T.DataTexture(pixels, width, height)
  map.minFilter = map.magFilter = T.LinearFilter
  map.needsUpdate = true
  return map
}
