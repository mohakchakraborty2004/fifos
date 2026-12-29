import { depth } from './film-shaders.mjs'

// A 3.12 m lamp bank, approximated by a circular aperture with a soft edge.
// The radius grows linearly along the optical axis. Keep the CPU frustum
// test and fragment bounds in metres, including on a pitchside camera cut.
const aperture = 1.56, spread = 0.38, reach = 42

export function createVolume(T, pass, banks, zBuffer, planes, low) {
  const worldToClip = new T.Matrix4()
  const frustum = new T.Frustum()
  const vectors = () => Array.from({ length: 16 }, () => new T.Vector3())
  const lamps = vectors(), axes = vectors(), power = vectors()
  const mesh = pass('FilmAir', scatter(low), {
    zBuffer, planes, worldToClip, invProjection: null, eyeToWorld: null,
    lamps, axes, power, count: 0, density: 0
  })
  const uniforms = mesh.material.uniforms

  // Support of both end disks against each plane. A lamp outside the
  // broadcast frame often illuminates a large part of the visible stand.
  function visible(origin, axis) {
    for (const plane of frustum.planes) {
      const along = plane.normal.dot(axis)
      const radial = Math.sqrt(Math.max(0, 1 - along * along))
      if (plane.distanceToPoint(origin) + aperture * radial +
          reach * Math.max(0, along + spread * radial) < 0) return false
    }
    return true
  }

  function update(camera, rain) {
    worldToClip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    frustum.setFromProjectionMatrix(worldToClip)
    let count = 0
    for (const { position, direction, color, intensity = 1 } of banks) {
      if (count === lamps.length) break
      if (!(intensity > 0) || !position || !direction) continue
      const axis = axes[count].copy(direction).normalize()
      if (!axis.lengthSq() || !visible(lamps[count].copy(position), axis)) continue
      power[count].set(color?.r ?? 1, color?.g ?? 1, color?.b ?? 1).multiplyScalar(intensity)
      count++
    }
    uniforms.count.value = count
    uniforms.invProjection.value = camera.projectionMatrixInverse
    uniforms.eyeToWorld.value = camera.matrixWorld
    uniforms.density.value = rain ? 1.05 : 0.5
    return count > 0
  }
  return { mesh, update }
}

function scatter(low) {
  return /* glsl */`
${depth}
uniform mat4 invProjection, eyeToWorld, worldToClip;
uniform vec3 lamps[16], axes[16], power[16];
uniform int count;
uniform float density;
const float aperture = ${aperture};
const float spread = ${spread};
const float reach = ${reach.toFixed(1)};
const int steps = ${low ? 4 : 12};

// Clip the view ray against the end planes and then solve
// |perpendicular(t)|² <= (aperture + spread * axial(t))².
// For rays steeper than the sides only one root is on the forward cone.
bool segment(vec3 offset, vec3 ray, vec3 axis, inout float first, inout float last) {
  float h = dot(offset, axis);
  float d = dot(ray, axis);
  if (abs(d) < 0.00001) {
    if (h < 0.0 || h > reach) return false;
  } else {
    vec2 ends = (vec2(0.0, reach) - h) / d;
    first = max(first, min(ends.x, ends.y));
    last = min(last, max(ends.x, ends.y));
  }
  if (last <= first) return false;
  vec3 radial = offset - axis * h;
  vec3 slope = ray - axis * d;
  float r = aperture + spread * h;
  float dr = spread * d;
  float a = dot(slope, slope) - dr * dr;
  float b = dot(radial, slope) - r * dr;
  float c = dot(radial, radial) - r * r;
  float disc = b * b - a * c;
  if (disc <= 0.0) return a < 0.0;
  // Use the product of the roots for the one prone to cancellation.
  float q = -b - (b < 0.0 ? -sqrt(disc) : sqrt(disc));
  if (abs(a) < 1e-6) {
    if (b < 0.0) first = max(first, c / q);
    else last = min(last, c / q);
  } else {
    float lo = min(q / a, c / q), hi = max(q / a, c / q);
    if (a > 0.0) {
      first = max(first, lo);
      last = min(last, hi);
    } else if (d > 0.0) first = max(first, hi);
    else last = min(last, lo);
  }
  return last > first;
}

// Only trust the light-path depth probe inside the view. Camera-ray
// occlusion is independent and always terminates at the first surface.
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
  vec3 ray = mat3(eyeToWorld) * dir;
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 16; ++i) {
    if (i >= count) break;
    vec3 origin = lamps[i], axis = axes[i];
    vec3 offset = eye - origin;
    float first = -planes.x / dir.z, last = -z / dir.z;
    if (!segment(offset, ray, axis, first, last)) continue;
    float stride = (last - first) / float(steps);
    float energy = 0.0;
    for (int j = 0; j < steps; ++j) {
      float t = first + (float(j) + 0.5) * stride;
      vec3 path = offset + t * ray;
      float h = dot(path, axis);
      vec3 radial = (path - h * axis) / (aperture + spread * h);
      float profile = max(0.0, 1.0 - dot(radial, radial));
      float r2 = dot(path, path);
      float falloff = (1.0 - smoothstep(27.0, reach, h)) / (64.0 + r2);
      // Henyey-Greenstein phase (g = 0.6), using the direction from the
      // virtual apex so the phase is smooth across the entire aperture.
      vec3 lightDir = normalize(path + (aperture / spread) * axis);
      float k = 1.36 + 1.2 * dot(lightDir, ray);
      float phase = 0.64 * inversesqrt(k * k * k);
      float transmission = exp(-0.003 * (t + sqrt(r2)));
      energy += profile * profile * falloff * phase * transmission * visibility(origin + 0.55 * path);
    }
    sum += power[i] * (energy * stride);
  }
  // Square-root encoding preserves faint radiance in Low's RGBA8 target.
  // Alpha stores view depth in metres up to the end of the stadium.
  ${low ? 'gl_FragColor = vec4(sqrt(sum * density), z / 255.0);'
        : 'gl_FragColor = vec4(sum * density, z);'}
}`
}
