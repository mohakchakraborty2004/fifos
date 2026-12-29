// Three supplies GLSL ES 3 compatibility and output colour functions.
export const vertex = /* glsl */`
varying vec2 st;
void main() {
  st = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`

const depth = /* glsl */`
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

export const scatter = /* glsl */`
${depth}
uniform mat4 invProjection, eyeToWorld, worldToClip;
uniform vec3 lamps[16], axes[16], power[16];
uniform int count;

// One screen-space shadow probe along the light path. Offscreen samples
// have unknown visibility. Fade out only the occlusion at the viewport edge.
float visibility(vec3 probe) {
  vec4 q = worldToClip * vec4(probe, 1.0);
  if (q.w <= planes.x) return 1.0;
  vec2 uv = q.xy * (0.5 / q.w) + 0.5;
  vec2 border = min(uv, 1.0 - uv);
  float confidence = smoothstep(0.0, 0.035, min(border.x, border.y));
  float blocker = distanceZ(texture2D(zBuffer, uv).r);
  return 1.0 - confidence * smoothstep(0.3, 1.4, q.w - blocker);
}

void main() {
  float z = distanceZ(texture2D(zBuffer, st).r);
  vec3 eye = eyeToWorld[3].xyz;
  vec3 dir = normalize((invProjection * vec4(st * 2.0 - 1.0, 1.0, 1.0)).xyz);
  float stopAt = -z / dir.z;
  vec3 ray = mat3(eyeToWorld) * dir;
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 16; ++i) {
    if (i >= count) break;
    // Restrict integration to the intersection of this ray with the
    // conservative sphere enclosing the finite cone and the opaque scene.
    vec3 origin = lamps[i];
    vec3 axis = axes[i];
    vec3 delta = origin + 26.0 * axis - eye;
    float mid = dot(delta, ray);
    float h2 = 676.0 - dot(delta, delta) + mid * mid;
    if (h2 <= 0.0) continue;
    float h = sqrt(h2);
    float first = max(0.0, mid - h);
    float last = min(stopAt, mid + h);
    if (last <= first) continue;
    // A broad sphere can overlap many pixels outside its narrow cone.
    // Reject a segment whose quadratic cone inequality is never positive.
    vec3 a = eye + first * ray - origin;
    float span = last - first;
    float d = dot(axis, ray);
    float v = dot(axis, a);
    if (max(v, v + span * d) <= 0.0) continue;
    const float cos2 = 0.915 * 0.915;
    float A = d * d - cos2;
    float B = v * d - cos2 * dot(a, ray);
    float C = v * v - cos2 * dot(a, a);
    float peak = A < -0.00001 ? clamp(-B / A, 0.0, span) : span;
    if (max(0.0, peak * (A * peak + 2.0 * B)) + C < -0.01) continue;
    float stride = span / 16.0;
    float energy = 0.0;
    for (int j = 0; j < 16; ++j) {
      float t = first + (float(j) + 0.5) * stride;
      vec3 p = eye + ray * t;
      vec3 path = p - origin;
      float r2 = max(dot(path, path), 0.001);
      vec3 lightDir = path * inversesqrt(r2);
      float cone = smoothstep(0.915, 0.988, dot(lightDir, axis));
      if (cone <= 0.0 || r2 >= 2116.0) continue;
      float falloff = (1.0 - smoothstep(900.0, 2116.0, r2)) / (36.0 + r2);
      // Henyey-Greenstein phase, g = 0.45. Flux includes 1/(4 pi).
      float k = 1.2025 + 0.9 * dot(lightDir, ray);
      float phase = 0.7975 * inversesqrt(k * k * k);
      float transmission = exp(-0.003 * (t + sqrt(r2)));
      energy += cone * falloff * phase * transmission * visibility(mix(origin, p, 0.55));
    }
    sum += power[i] * (energy * stride);
  }
  gl_FragColor = vec4(sum * 0.09, z);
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
