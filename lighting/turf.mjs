// Fixed spatial noise. Turf stays identical across replays and graphics settings.
function grain(x, z) {
  let n = Math.imul(x, 0x1f123bb5) ^ Math.imul(z, 0x5f356495)
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d)
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b)
  return ((n ^ (n >>> 16)) >>> 0) / 2147483648 - 1
}

function smooth(t) {
  return t * t * (3 - 2 * t)
}

function patch(x, z) {
  const i = Math.floor(x), j = Math.floor(z)
  const u = smooth(x - i), v = smooth(z - j)
  return (1 - v) * ((1 - u) * grain(i, j) + u * grain(i + 1, j))
    + v * ((1 - u) * grain(i, j + 1) + u * grain(i + 1, j + 1))
}

function texture(THREE, pixels, width, height, anisotropy) {
  const map = new THREE.DataTexture(pixels, width, height)
  map.generateMipmaps = true
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.magFilter = THREE.LinearFilter
  map.anisotropy = anisotropy
  map.needsUpdate = true
  return map
}

// Eight texels per metre including runoff. Bake scuffs into the albedo so they
// filter down with the grass and never compete for depth with B01 paint.
function field(THREE, anisotropy) {
  const width = 1024, height = 768
  const pixels = new Uint8Array(width * height * 4)
  for (let j = 0, k = 0; j < height; j++) {
    const z = (j + 0.5) / 8 - 48
    for (let i = 0; i < width; i++, k += 4) {
      const x = (i + 0.5) / 8 - 64
      const fleck = grain(i, j)
      const tufts = patch(x * 2.4, z * 3.7)
      const clumps = patch(x * 0.58, z * 0.64)
      const lane = Math.floor((x + 0.035 * tufts) / 5.25)
      const cut = (lane & 1 ? 1 : -1) * (6 + 1.6 * patch(lane, z * 0.14))
      const light = cut + fleck * 7 + tufts * 6 + clumps * 4
        + patch(x * 0.14, z * 0.11) * 4

      // Concentrate torn sod in the keeper's landing area, with a much
      // smaller worn patch at each penalty mark. Keep the edges irregular.
      const end = Math.abs(x)
      const mouth = 1 - ((end - 51) / 3.3) ** 2 - (z / 5) ** 2
      const spot = 0.65 - ((end - 41.5) / 1.3) ** 2 - z * z
      const wear = Math.max(0, Math.max(mouth, spot) + 0.27 * clumps)
        * (0.46 + tufts * 0.28 + fleck * 0.24)
      pixels[k] = 88 + light + 53 * wear
      pixels[k + 1] = 151 + light - 18 * wear
      pixels[k + 2] = 73 + light * 0.72 - 5 * wear
      pixels[k + 3] = 255
    }
  }
  const map = texture(THREE, pixels, width, height, anisotropy)
  map.colorSpace = THREE.SRGBColorSpace
  return map
}

// A four-metre tile of short, leaning blade normals. Trilinear minification
// averages the signed slopes towards flat at broadcast distances.
function blades(THREE, anisotropy) {
  const size = 512
  const pixels = new Uint8Array(size * size * 4)
  for (let j = 0, k = 0; j < size; j++) {
    for (let i = 0; i < size; i++, k += 4) {
      const lean = grain(i >> 3, j >> 3)
      const row = j + (i & 3)
      const stem = grain(i + Math.round(lean * (row & 3) * 0.5), row >> 2)
      const x = stem * 0.72
      const y = grain(i, j) * 0.52
      pixels[k] = Math.round(127.5 * (1 + x))
      pixels[k + 1] = Math.round(127.5 * (1 + y))
      pixels[k + 2] = Math.round(127.5 * (1 + Math.sqrt(1 - x * x - y * y)))
      pixels[k + 3] = Math.round(127.5 + 96 * stem + 30 * grain(i, j))
    }
  }
  const map = texture(THREE, pixels, size, size, anisotropy)
  map.wrapS = map.wrapT = THREE.RepeatWrapping
  return map
}

/** @returns {import('three').MeshStandardMaterial | import('three').MeshBasicMaterial} */
export function createTurf(THREE, low, anisotropy) {
  const map = field(THREE, anisotropy)
  // Low has a flat surface under a fixed rig. Match its broadcast colour
  // with a single linear RGB multiplier measured against the lit grass.
  const material = low ? new THREE.MeshBasicMaterial({
    map, color: new THREE.Color(0.81, 0.995, 0.73), toneMapped: false
  }) : new THREE.MeshStandardMaterial({
    map, normalMap: blades(THREE, anisotropy),
    normalScale: new THREE.Vector2(0.52, 0.52),
    roughness: 0.94
  })
  // Anchor both maps to metres, independent of apron size, plane rotation
  // and supplied UVs.
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader.replace('#include <uv_vertex>', `
      #include <uv_vertex>
      vec2 turf = (modelMatrix * vec4(position, 1.0)).xz;
      vMapUv = turf / vec2(128.0, 96.0) + 0.5;
      #ifdef USE_NORMALMAP
        vNormalMapUv = turf / 4.0;
      #endif
    `)
    if (low) return
    // The alpha channel carries blade colour variation. Its mean converges
    // to 0.5 in the coarse mips so distance never changes the overall tint.
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
      #include <map_fragment>
      #ifdef USE_NORMALMAP
        float blade = texture2D(normalMap, vNormalMapUv).a - 0.5;
        diffuseColor.rgb *= 1.0 + vec3(1.05, 0.77, 0.6) * blade;
      #endif
    `)
  }
  return material
}
