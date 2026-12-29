import { grain, patch } from './noise.mjs'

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
      const cut = (lane & 1 ? 1 : -1) * (4.5 + 1.6 * patch(lane, z * 0.14))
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
      pixels[k + 3] = lane & 1 ? 255 : 0
    }
  }
  const map = texture(THREE, pixels, width, height, anisotropy)
  map.colorSpace = THREE.SRGBColorSpace
  return map
}

// A seamless 2.56 m detail tile. Lay narrow strokes from dark roots to
// lighter tips along locally coherent comb directions. RGB holds tangent
// normals, alpha modulates pigmentation. Mip filtering averages both.
function blades(THREE, anisotropy) {
  const size = 512
  const pixels = new Uint8ClampedArray(size * size * 4)
  for (let k = 0; k < pixels.length; k += 4) {
    pixels[k] = pixels[k + 1] = 128
    pixels[k + 2] = 255
    pixels[k + 3] = 85
  }
  for (let j = 0; j < size; j += 3) {
    for (let i = 0; i < size; i += 2) {
      const lean = 0.6 * patch(i / 16, j / 16) + 0.5 * grain(i, j)
      const length = 6 + Math.round(3 * grain(j, i + 1))
      const tint = grain(i + 37, j) + 0.42 * patch(i / 11, j / 9)
      const start = j + Math.round(grain(i, j + 12) * 2)
      const x = 0.66 * grain(i, j + 7)
      for (let step = 0; step < length; step++) {
        const t = step / (length - 1)
        const y = 0.52 * t - 0.26 + 0.24 * lean
        const column = i + Math.round(step * lean)
        const k = 4 * (((start + step) & 511) * size + (column & 511))
        pixels[k] = 127.5 * (1 + x)
        pixels[k + 1] = 127.5 * (1 + y)
        pixels[k + 2] = 127.5 * (1 + Math.sqrt(1 - x * x - y * y))
        pixels[k + 3] = 115 + 77 * tint + 82 * t
      }
    }
  }
  const map = texture(THREE, new Uint8Array(pixels.buffer), size, size, anisotropy)
  map.wrapS = map.wrapT = THREE.RepeatWrapping
  return map
}

// R = height, G = roughness. Full height at the perimeter seals the seam
// against the apron. Elsewhere only depress the surface, never cover paint.
function surface(THREE, anisotropy) {
  const width = 512, height = 336
  const pixels = new Uint8Array(width * height * 4)
  for (let j = 0, k = 0; j < height; j++) {
    const z = 34 - 68 * j / (height - 1)
    for (let i = 0; i < width; i++, k += 4) {
      const x = 105 * i / (width - 1) - 52.5
      const clumps = patch(x * 0.81, z * 1.17)
      const cut = Math.tanh(5 * Math.sin(x * Math.PI / 5.25))
      const wear = Math.max(0, 1 - ((Math.abs(x) - 51) / 3.3) ** 2 - (z / 5) ** 2)
      const edge = Math.min(1, 52.5 - Math.abs(x), 34 - Math.abs(z))
      pixels[k] = 255 - edge * (85 + 49 * clumps + 16 * cut + 90 * wear)
      pixels[k + 1] = 218 + 15 * clumps + 11 * cut - 35 * wear + 10 * grain(i, j)
      pixels[k + 3] = 255
    }
  }
  return texture(THREE, pixels, width, height, anisotropy)
}

/** @returns {import('three').MeshStandardMaterial | import('three').MeshBasicMaterial} */
export function createTurf(THREE, low, anisotropy) {
  const map = field(THREE, anisotropy)
  const relief = low ? null : surface(THREE, anisotropy)
  // Low has a flat surface under a fixed rig. Match its broadcast colour
  // with a single linear RGB multiplier measured against the lit grass.
  const material = low ? new THREE.MeshBasicMaterial({
    map, color: new THREE.Color(0.81, 0.995, 0.73), toneMapped: false
  }) : new THREE.MeshStandardMaterial({
    color: new THREE.Color(0.905, 0.905, 0.905),
    map, normalMap: blades(THREE, anisotropy),
    normalScale: new THREE.Vector2(0.52, 0.52),
    roughnessMap: relief,
    displacementMap: relief, displacementScale: 0.007, displacementBias: -0.007
  })
  // Anchor both maps to metres, independent of apron size, plane rotation
  // and supplied UVs.
  material.onBeforeCompile = shader => {
    shader.vertexShader = 'varying vec3 turfView;\n' + shader.vertexShader.replace('#include <uv_vertex>', `
      #include <uv_vertex>
      vec2 turf = (modelMatrix * vec4(position, 1.0)).xz;
      turfView = cameraPosition - vec3(turf.x, 0.0, turf.y);
      vMapUv = turf / vec2(128.0, 96.0) + 0.5;
      #ifdef USE_NORMALMAP
        vNormalMapUv = turf / 2.56;
      #endif
    `)
    // The filtered field alpha stores the signed mowing direction. Fibres
    // scatter more toward grazing views along the cut, less across the cut.
    // Reversing the camera swaps the sheen between adjacent lanes.
    // The alpha channel carries blade colour variation. Its mean converges
    // to 0.5 in the coarse mips so distance never changes the overall tint.
    shader.fragmentShader = 'varying vec3 turfView;\n' + shader.fragmentShader.replace('#include <map_fragment>', `
      #include <map_fragment>
      diffuseColor.a = opacity;
      float comb = 2.0 * sampledDiffuseColor.a - 1.0;
      vec3 eye = normalize(turfView);
      float grazing = 1.0 - abs(eye.y);
      diffuseColor.rgb *= 1.0 + grazing * eye.z * (0.075 * comb + 0.035 * eye.z);
      #ifdef USE_NORMALMAP
        float blade = texture2D(normalMap, vNormalMapUv).a - 0.5;
        diffuseColor.rgb *= 1.0 + vec3(1.05, 0.77, 0.6) * blade;
      #endif
    `)
  }
  return material
}
