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

// Two mower passes per band. Slightly wandering edges, overlap and
// interrupted reflections keep long lanes readable without ruler lines.
function mowing(x, z, tufts) {
  const pos = (x + 0.19 * patch(0.17 * x, z * 0.09) + 0.07 * tufts) / 5.25
  const lane = Math.floor(pos)
  const across = pos - lane
  const direction = lane & 1 ? 1 : -1
  const joint = Math.abs(across - 0.5)
  const blade = 0.78 + 0.20 * patch(lane * 3, z * 0.14)
    + 0.11 * patch(Math.floor(pos * 2), z * 0.38)
  const overlap = Math.max(0, 1 - joint * 22)
  return direction * Math.min(1, blade - 0.25 * overlap)
}

// Eight texels per metre including runoff. Bake scuffs into the albedo so they
// filter down with the grass and never compete for depth with B01 paint.
function field(THREE, anisotropy, banks) {
  const width = 1024, height = 768
  const pixels = new Uint8Array(width * height * 4)
  for (let j = 0, k = 0; j < height; j++) {
    const z = (j + 0.5) / 8 - 48
    for (let i = 0; i < width; i++, k += 4) {
      const x = (i + 0.5) / 8 - 64
      const fleck = grain(i, j)
      const tufts = patch(x * 2.4, z * 3.7)
      const clumps = patch(x * 0.58, z * 0.64)
      const cut = mowing(x, z, tufts)
      // Older transverse passes show through unevenly. Longer fibres
      // along the latest cut pick up narrow streaks of reflected light.
      const cross = Math.tanh(3.2 * Math.sin((z + 0.17 * clumps) * Math.PI / 5.1))
      const fibres = patch(x * 3.2, z * 0.43)
      const damp = patch(x * 0.145, z * 0.11)
      const light = 6.9 * cut + cross * (4.1 + 1.8 * damp)
        + 11 * fleck + 8.5 * tufts + 5 * clumps + 6.5 * fibres + 6.5 * damp

      // More exposed soil through the keeper's landing area, the spots
      // and the central corridor. Scattered divots follow the traffic.
      const end = Math.abs(x)
      const mouth = 1 - ((end - 51) / 4.1) ** 2 - (z / 6) ** 2
      const spot = 0.9 - ((end - 41.5) / 1.55) ** 2 - (z / 1.3) ** 2
      const middle = 0.45 - (x / 8) ** 2 - (z / 6) ** 2
      const traffic = Math.max(0, 1 - (z / 25) ** 2)
      const torn = Math.max(0, tufts + 0.4 * clumps + 0.22 * fleck - 0.57)
      const wear = Math.max(0, Math.max(mouth, spot, middle) + 0.25 * clumps)
        * (0.53 + tufts * 0.32 + fleck * 0.26) + traffic * torn * 0.54
      // The unlit low material folds the bank field into the same
      // filtered RGB lookup. High uses its linear irradiance map instead.
      const gain = banks ? Math.sqrt(0.71 + 0.54 * banks(x, z)) : 1
      pixels[k] = (75 + light + 8 * damp + 58 * wear) * gain
      pixels[k + 1] = (143 + light - 18 * wear) * gain
      pixels[k + 2] = (75 + light * 0.69 - 6 * damp - 10 * wear) * gain
      pixels[k + 3] = 127.5 * (1 + cut)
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
      const cut = mowing(x, z, clumps)
      const wear = Math.max(0, 1 - ((Math.abs(x) - 51) / 3.3) ** 2 - (z / 5) ** 2)
      const edge = Math.min(1, 52.5 - Math.abs(x), 34 - Math.abs(z))
      pixels[k] = 255 - edge * (85 + 49 * clumps + 16 * cut + 90 * wear)
      pixels[k + 1] = Math.min(255, 207 + 21 * clumps + 19 * cut - 35 * wear + 14 * grain(i, j))
      pixels[k + 3] = 255
    }
  }
  return texture(THREE, pixels, width, height, anisotropy)
}

// Fail closed for patched builds too. These FNV-1a fingerprints pin the
// stock three@0.180.0 CubeUV packing and the physical shader that calls it.
// Recheck the layout and pixel comparisons before opting another build in.
function chunkId(source) {
  if (typeof source !== 'string') return
  let id = 0x811c9dc5
  for (let i = 0; i < source.length; i++) id = Math.imul(id ^ source.charCodeAt(i), 0x01000193)
  return id >>> 0
}

function verifiedPMREM(T) {
  return T.REVISION === '180' &&
    chunkId(T.ShaderChunk?.cube_uv_reflection_fragment) === 0xff9d0589 &&
    chunkId(T.ShaderChunk?.envmap_physical_pars_fragment) === 0x4a273a69
}

/** @returns {import('three').MeshStandardMaterial | import('three').MeshBasicMaterial} */
export function createTurf(THREE, low, anisotropy, banks) {
  const map = field(THREE, anisotropy, low && banks)
  const relief = low ? null : surface(THREE, anisotropy)
  // Low has a flat surface under a fixed rig. Match its broadcast colour
  // with a single linear RGB multiplier measured against the lit grass.
  const material = low ? new THREE.MeshBasicMaterial({
    map, color: new THREE.Color(0.92, 0.98, 1.02), toneMapped: false
  }) : new THREE.MeshStandardMaterial({
    color: banks ? new THREE.Color(0.76, 0.75, 0.64) : new THREE.Color().setScalar(0.905),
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
      diffuseColor.rgb *= 1.0 + grazing * eye.z * (0.096 * comb + 0.035 * eye.z);
      #ifdef USE_NORMALMAP
        float blade = texture2D(normalMap, vNormalMapUv).a - 0.5;
        diffuseColor.rgb *= 1.0 + vec3(1.05, 0.77, 0.6) * blade;
      #endif
    `)
  }
  // Separate callbacks also separate the renderer's program cache keys.
  if (low || !verifiedPMREM(THREE)) return material
  const compile = material.onBeforeCompile
  material.onBeforeCompile = (shader, renderer) => {
    compile(shader)
    // Only the 384 x 512 CubeUV atlas generated from our 512 x 256 sky.
    const atlas = renderer?.properties?.get?.(material)?.envMap
    if (shader.envMapMode !== THREE.CubeUVReflectionMapping || shader.envMapCubeUVHeight !== 512 ||
        atlas?.mapping !== THREE.CubeUVReflectionMapping || atlas.image?.width !== 384 || atlas.image.height !== 512 ||
        !shader.fragmentShader.includes('#include <cube_uv_reflection_fragment>')) return
    // Three r180 packs all rough PMREM levels as neighbouring equal-size
    // tiles. Address the face just once for both samples of the specular
    // blend. Diffuse uses the last tile without a second texture read.
    shader.fragmentShader = shader.fragmentShader.replace('#include <envmap_physical_pars_fragment>', `
      #if defined(USE_ENVMAP) && defined(ENVMAP_TYPE_CUBE_UV)
        vec4 turfCubeUV(sampler2D atlas, vec3 ray, float roughness) {
          // Glossier samples cross into the variable-size region.
          if (roughness < 0.21) return textureCubeUV(atlas, ray, roughness);
          float face = getFace(ray);
          vec2 tile = vec2(mod(face, 3.0), step(3.0, face));
          float mip = roughnessToMip(roughness);
          float stride = 3.0 * cubeUV_minTileSize;
          vec2 uv = getUV(ray, face) * (cubeUV_minTileSize - 2.0) + 1.0;
          uv += tile * cubeUV_minTileSize;
          uv.x += stride * (cubeUV_minMipLevel - floor(mip));
          uv.y += 4.0 * (exp2(CUBEUV_MAX_MIP) - cubeUV_minTileSize);
          vec2 texel = vec2(CUBEUV_TEXEL_WIDTH, CUBEUV_TEXEL_HEIGHT);
          vec4 a = textureLod(atlas, uv * texel, 0.0);
          if (roughness == 1.0) return a;
          vec4 b = textureLod(atlas, (uv - vec2(stride, 0.0)) * texel, 0.0);
          return mix(a, b, fract(mip));
        }
      #endif
      #define textureCubeUV turfCubeUV
      #include <envmap_physical_pars_fragment>
      #undef textureCubeUV
    `)
  }
  return material
}
