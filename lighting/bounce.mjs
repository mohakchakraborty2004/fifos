// Bake the dry rig at player height, once, before the match. The probe
// looks through the bowl from midfield. A rectangular enclosure bounds
// the cost of projecting terrace radiance back onto the grass.
const eye = 1.5
const halfX = 60, halfZ = 42
const roof = 14

export function bakeBounce(T, scene, turf, sky, key, fill) {
  const sources = [key, fill].map(light => ({
    direction: light.position.clone().normalize(),
    color: light.color.clone().multiplyScalar(light.intensity)
  }))
  const energy = new T.Color(), direct = new T.Color()
  // Lambertian outgoing radiance per unit albedo. Only incident lights
  // enter the bake, never the light map or the probe itself.
  function diffuse(normal) {
    energy.copy(sky.groundColor).lerp(sky.color, 0.5 + 0.5 * normal.y).multiplyScalar(sky.intensity)
    for (const { direction, color } of sources) {
      energy.add(direct.copy(color).multiplyScalar(Math.max(0, normal.dot(direction))))
    }
    return energy.multiplyScalar(1 / Math.PI)
  }

  // Average B08's tiled concrete finish once per texture. Its data map
  // modulates the panel vertex colours in linear space.
  const averages = new Map()
  function finish(material) {
    const map = material.map
    if (!map) return material.color
    if (!averages.has(map)) {
      const mean = new T.Color(0), texel = new T.Color()
      const { data } = map.image
      for (let i = 0; i < data.length; i += 4) {
        mean.add(texel.setRGB(data[i] / 255, data[i + 1] / 255, data[i + 2] / 255, map.colorSpace))
      }
      averages.set(map, mean.multiplyScalar(4 / data.length))
    }
    return direct.copy(material.color).multiply(averages.get(map))
  }

  // B08 batches the static terrace panels with linear vertex
  // colours. Weight by projected solid angle at midfield, excluding crowd,
  // animated bodies and printed signs. No visibility or interreflection solve.
  const walls = Array.from({ length: 4 }, () => new T.Color(0))
  const weights = [0, 0, 0, 0]
  const triangle = new T.Triangle()
  const centre = new T.Vector3(), normal = new T.Vector3()
  const albedo = new T.Color(), vertex = new T.Color()
  scene.traverse(mesh => {
    if (!mesh.isMesh || mesh.isInstancedMesh || mesh.isSkinnedMesh) return
    const { material, geometry } = mesh
    if (!material.color || material.transparent) return
    if (material.map && !(material.vertexColors && material.map.isDataTexture)) return
    const base = finish(material).clone()
    const { position, color } = geometry.attributes
    const { index } = geometry
    mesh.updateWorldMatrix(true, false)
    const count = index ? index.count : position.count
    for (let i = 0; i < count; i += 3) {
      const a = index ? index.getX(i) : i
      const b = index ? index.getX(i + 1) : i + 1
      const c = index ? index.getX(i + 2) : i + 2
      triangle.a.fromBufferAttribute(position, a).applyMatrix4(mesh.matrixWorld)
      triangle.b.fromBufferAttribute(position, b).applyMatrix4(mesh.matrixWorld)
      triangle.c.fromBufferAttribute(position, c).applyMatrix4(mesh.matrixWorld)
      triangle.getMidpoint(centre)
      const { x, y, z } = centre
      if (y < 0 || y > roof || (Math.abs(x) < 56 && Math.abs(z) < 38)) continue
      const side = Math.abs(x) / halfX > Math.abs(z) / halfZ ? (x < 0 ? 0 : 1) : (z < 0 ? 2 : 3)
      centre.y -= eye
      const distance2 = centre.lengthSq()
      centre.normalize()
      triangle.getNormal(normal)
      if (normal.dot(centre) > 0) normal.negate()
      const weight = -normal.dot(centre) * triangle.getArea() / distance2
      albedo.copy(base)
      if (color && material.vertexColors) {
        vertex.fromBufferAttribute(color, a)
        vertex.add(direct.fromBufferAttribute(color, b)).add(direct.fromBufferAttribute(color, c))
        albedo.multiply(vertex).multiplyScalar(1 / 3)
      }
      walls[side].add(albedo.multiply(diffuse(normal)).multiplyScalar(weight))
      weights[side] += weight
    }
  })
  walls.forEach((color, i) => { if (weights[i]) color.multiplyScalar(1 / weights[i]) })

  // Sample the actual sRGB grass texture using the turf shader's metre UVs.
  const { data, width, height } = turf.map.image
  const ground = diffuse(normal.set(0, 1, 0)).clone().multiply(turf.color)
  const linear = Array.from({ length: 256 }, (_, i) =>
    vertex.setRGB(i / 255, 0, 0, turf.map.colorSpace).r)
  function incident(x, y, z) {
    const tx = halfX / Math.abs(x), tz = halfZ / Math.abs(z)
    const distance = Math.min(tx, tz)
    const h = eye + distance * y
    if (h > roof) return null
    if (h >= 0) return tx < tz ? walls[x < 0 ? 0 : 1] : walls[z < 0 ? 2 : 3]
    const u = Math.floor(width * (0.5 - eye * x / (128 * y)))
    const v = Math.floor(height * (0.5 - eye * z / (96 * y)))
    const k = 4 * (v * width + u)
    return albedo.setRGB(linear[data[k]], linear[data[k + 1]], linear[data[k + 2]]).multiply(ground)
  }

  // Add only the local excess over the central wall contribution already
  // visible in the probe. Approximate each bank by a wide vertical wall.
  function projected(d) {
    return Math.PI / 2 * (1 - d / Math.hypot(d, roof))
  }
  const end = projected(halfX), side = projected(halfZ)
  function pitch(x, z) {
    return energy.copy(walls[x < 0 ? 0 : 1]).multiplyScalar(projected(halfX - Math.abs(x)) - end)
      .add(direct.copy(walls[z < 0 ? 2 : 3]).multiplyScalar(projected(halfZ - Math.abs(z)) - side))
  }
  return { incident, pitch }
}
