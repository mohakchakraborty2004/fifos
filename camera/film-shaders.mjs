// Three supplies GLSL ES 3 compatibility and output colour functions.
export const vertex = /* glsl */`
varying vec2 st;
void main() {
  st = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`

export const depth = /* glsl */`
varying vec2 st;
uniform sampler2D zBuffer;
uniform vec2 planes;
float distanceZ(float z) {
  return planes.x * planes.y / mix(planes.y, planes.x, z);
}
`

// Extract before filtering so a thin lens survives reduction. Sky and
// reflective whites do not feed the bloom pyramid.
export const bright = /* glsl */`
varying vec2 st;
uniform sampler2D source;
uniform sampler2D zBuffer;
void main() {
  ivec2 last = textureSize(source, 0) - 1;
  ivec2 base = ivec2(gl_FragCoord.xy) * 2;
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    ivec2 xy = min(base + ivec2(i % 2, i / 2), last);
    vec3 rgb = texelFetch(source, xy, 0).rgb;
    float luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
    float mask = smoothstep(1.65, 2.45, luma);
    if (texelFetch(zBuffer, xy, 0).r < 1.0)
      sum += rgb * mask * min(1.0, 10.0 / max(luma, 0.001));
  }
  gl_FragColor = vec4(sum * 0.25, 1.0);
}`

const tent = /* glsl */`
vec3 tent(sampler2D image, float radius) {
  vec2 d = radius / vec2(textureSize(image, 0));
  return 0.25 * (texture2D(image, st + d).rgb + texture2D(image, st - d).rgb
              + texture2D(image, st + vec2(d.x, -d.y)).rgb
              + texture2D(image, st + vec2(-d.x, d.y)).rgb);
}`

export const reduce = /* glsl */`
varying vec2 st;
uniform sampler2D source;
${tent}
void main() {
  gl_FragColor = vec4(0.5 * texture2D(source, st).rgb + 0.5 * tent(source, 1.5), 1.0);
}`

export const composite = /* glsl */`
${depth}
${tent}
uniform sampler2D source, core, halo, mist;
uniform bool bloom, volume, grade;

// Joint upsample. Reject background radiance at a foreground silhouette,
// including thin geometry that was absent at quarter resolution.
vec3 air(float z) {
  ivec2 size = textureSize(mist, 0);
  vec2 p = st * vec2(size) - 0.5;
  vec2 f = fract(p);
  vec4 acc = vec4(0.0);
  for (int i = 0; i < 4; ++i) {
    ivec2 offset = ivec2(i % 2, i / 2);
    ivec2 uv = clamp(ivec2(floor(p)) + offset, ivec2(0), size - 1);
    vec4 sampleAir = texelFetch(mist, uv, 0);
    vec2 w = mix(1.0 - f, f, vec2(offset));
    float diff = abs(sampleAir.a - z);
    float weight = w.x * w.y / (1.0 + diff * diff * 0.35);
    acc += vec4(sampleAir.rgb, 1.0) * weight;
  }
  return acc.rgb / max(acc.a, 0.12);
}

const vec3 Y = vec3(0.2126, 0.7152, 0.0722);
vec3 balance(vec3 rgb) {
  // Compensate for the warm key. Anchor the contrast pivot at 18% grey.
  rgb *= vec3(0.988, 1.0, 1.027);
  float luma = dot(rgb, Y);
  float pivot = (luma - 0.18) / (luma + 0.18);
  // Lift deep texture into Neutral's quadratic toe. Reduce local contrast
  // gain above diffuse white to leave headroom for its rational shoulder.
  float toe = 0.012 * luma / (luma + 0.012) * (1.0 - smoothstep(0.0, 0.16, luma));
  return rgb * (1.0 + 0.085 * pivot / (1.0 + luma)) + toe;
}

vec3 finish(vec3 rgb) {
  float luma = dot(rgb, Y);
  vec3 key = rgb / max(0.035, max(rgb.r, max(rgb.g, rgb.b)));
  float turf = smoothstep(0.09, 0.52, key.g - max(key.r, key.b));
  float skin = smoothstep(0.08, 0.42, key.r - key.g)
             * smoothstep(0.04, 0.20, key.g - key.b);
  // Protect warm midtones and pull yellow-green grass toward a cooler green.
  float saturation = 0.965 - 0.12 * turf + 0.035 * skin;
  vec3 c = mix(vec3(luma), rgb, saturation);
  c += turf * luma * vec3(-0.046, -0.024, 0.029);
  return clamp(c, 0.0, 1.0);
}

void main() {
  vec4 hdr = texture2D(source, st);
  vec3 rgb = max(hdr.rgb, vec3(0.0));
  if (bloom) rgb += 0.039 * tent(core, 0.75) + 0.028 * tent(halo, 0.75);
  if (volume) rgb += air(distanceZ(texture2D(zBuffer, st).r));
  gl_FragColor = vec4(grade ? balance(rgb) : rgb, hdr.a);
  #include <tonemapping_fragment>
  if (grade) gl_FragColor.rgb = finish(gl_FragColor.rgb);
  #include <colorspace_fragment>
}`

// Low's colour buffer already has the host display transform. A gamma-2
// approximation adds air in proportion to radiance and leaves unlit
// pixels unchanged, including blended paint and small contact shadows.
export const lowOutput = /* glsl */`
${depth}
uniform sampler2D source, mist;
uniform bool volume;
void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  vec4 scene = texelFetch(source, pixel, 0);
  if (volume) {
    float z = distanceZ(texture2D(zBuffer, st).r);
    vec4 air = texture2D(mist, st);
    float sampleZ = air.a * 255.0;
    // Reject background at close silhouettes, allowing half a metre for
    // quantization. A steeper depth slope on distant turf needs more room.
    float weight = 1.0 - smoothstep(0.5, clamp(0.1 * z, 1.25, 5.0), sampleZ - z);
    // When the bilinear footprint includes a much closer player, the depth
    // ratio estimates how much background survived. Bound compensation
    // to the near stands to avoid amplifying sky at the roofline.
    float coverage = clamp(sampleZ / min(z, 64.0), 0.4, 1.0);
    air.rgb /= coverage;
    scene.rgb = sqrt(scene.rgb * scene.rgb + air.rgb * air.rgb * weight);
  }
  gl_FragColor = scene;
}`
