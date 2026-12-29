import { patch } from './noise.mjs'

// Two panoramas share a sky. Only the lighting probe sees the stands, banks
// and pitch below the roof. The background stays clear behind B08 geometry.
export function createEnvironment(T, key, floodlights) {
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

      // Approximate radiance incident at midfield. Green reflected light
      // reaches downward-facing surfaces, cool terraces fill the horizon.
      if (y < 0) {
        r = 0.105
        g = 0.26
        b = 0.085
      } else if (y < 14 * Math.max(Math.abs(x) / 58, Math.abs(z) / 40)) {
        const seat = 0.04 * patch(48 * x, 48 * z)
        r = 0.11 + seat
        g = 0.15 + seat
        b = 0.20 + seat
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

// Approximate projected solid angle for a horizontal receiver facing an
// infinitely wide vertical wall of height 14 m. This is a one-bounce bake.
function stand(distance) {
  return Math.PI / 2 * (1 - distance / Math.hypot(distance, 14))
}

/** Linear irradiance on the pitch. PlaneGeometry UVs run from +Z to -Z. */
export function pitchIrradiance(T, floodlights) {
  const width = 128, height = 80
  const pixels = new Uint8Array(width * height * 4)
  for (let j = 0, k = 0; j < height; j++) {
    const z = (0.5 - (j + 0.5) / height) * 68
    for (let i = 0; i < width; i++, k += 4) {
      const x = ((i + 0.5) / width - 0.5) * 105
      const ends = stand(60 - x) + stand(60 + x)
      const sides = stand(42 - z) + stand(42 + z)
      let lamps = 0
      for (const { position: p, direction: d } of floodlights) {
        const dx = x - p.x, dz = z - p.z
        const distance = Math.hypot(dx, p.y, dz)
        const cosine = (dx * d.x - p.y * d.y + dz * d.z) / distance
        lamps += 110 * Math.max(0, cosine) ** 6 * p.y / distance ** 3
      }
      // Copper end panels, cooler side terraces and broad white beam spill.
      pixels[k] = 255 * Math.min(1, 0.24 * ends + 0.09 * sides + lamps * 0.9)
      pixels[k + 1] = 255 * Math.min(1, 0.15 * ends + 0.16 * sides + lamps * 0.96)
      pixels[k + 2] = 255 * Math.min(1, 0.10 * ends + 0.24 * sides + lamps)
      pixels[k + 3] = 255
    }
  }
  const map = new T.DataTexture(pixels, width, height)
  map.minFilter = map.magFilter = T.LinearFilter
  map.needsUpdate = true
  return map
}
