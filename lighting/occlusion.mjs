// Approximate the part of the diffuse hemisphere blocked by the wearer.
// Bind offsets and radii are fractions of standing height in the FIFOS rig.
// The same proxies move with the skeleton at both geometry levels.
const volumes = [
  ['head', 0.051, 0.008, 0.070],
  ['chest', 0.034, 0, 0.105],
  ['spine', 0, 0, 0.090],
  ['leftArm', -0.07, 0, 0.053],
  ['rightArm', -0.07, 0, 0.053],
  ['leftForeArm', -0.046, 0, 0.042],
  ['rightForeArm', -0.046, 0, 0.042],
  ['leftUpLeg', -0.074, 0, 0.069],
  ['rightUpLeg', -0.074, 0, 0.069]
]

// Projected solid angle of a sphere, weighted by the skinned normal.
// Reject spheres below the tangent plane (including the vertex's own
// limb). Saturate overlapping volumes and leave direct lights untouched.
function occlude(shader, spheres) {
  shader.uniforms.bodyVolumes = { value: spheres }
  shader.vertexShader = `
    uniform vec4 bodyVolumes[${volumes.length}];
    varying float bodyVisibility;
  ` + shader.vertexShader.replace('#include <skinning_vertex>', `
    #include <skinning_vertex>
    vec3 surface = (modelMatrix * vec4(transformed, 1.0)).xyz;
    vec3 outward = normalize(mat3(modelMatrix) * objectNormal);
    float blocked = 0.0;
    for (int i = 0; i < ${volumes.length}; ++i) {
      vec3 delta = bodyVolumes[i].xyz - surface;
      float invD = inversesqrt(max(dot(delta, delta), 0.0001));
      float ratio = min(1.0, bodyVolumes[i].w * invD);
      // A nearby sphere still blocks part of the sky when its centre
      // reaches the horizon. Smoothly clip the cap as the arm swings.
      float cosine = dot(delta, outward) * invD;
      float edge = max(0.0, ratio - abs(cosine));
      float cap = max(cosine, 0.0) + 0.25 * edge * edge;
      blocked += cap * max(0.0, ratio * ratio - 0.04);
    }
    bodyVisibility = 1.0 - min(0.72, 1.15 * blocked);
  `)
  shader.fragmentShader = 'varying float bodyVisibility;\n' + shader.fragmentShader
    .replace('#include <aomap_fragment>', `
      #include <aomap_fragment>
      reflectedLight.indirectDiffuse *= bodyVisibility;
      reflectedLight.indirectSpecular *= bodyVisibility;
    `)
}

export function createOcclusion(T) {
  const installed = new Map()
  const point = new T.Vector3()

  function attach(material, spheres) {
    if (!material?.isMeshStandardMaterial || installed.has(material)) return
    const compile = material.onBeforeCompile
    const key = material.customProgramCacheKey
    const variant = key.call(material) + '/bodyVisibility'
    function apply(shader, renderer) {
      compile.call(material, shader, renderer)
      occlude(shader, spheres)
    }
    function restore() {
      material.removeEventListener('dispose', restore)
      material.onBeforeCompile = compile
      material.customProgramCacheKey = key
      material.needsUpdate = true
      installed.delete(material)
    }
    material.onBeforeCompile = apply
    material.customProgramCacheKey = () => variant
    material.needsUpdate = true
    installed.set(material, restore)
    material.addEventListener('dispose', restore)
  }

  function bind(root) {
    const height = root.userData.height
    if (!(height > 0)) return
    const spheres = new Float32Array(4 * volumes.length)
    const centres = volumes.map(([name, y, z, radius], i) => {
      spheres[4 * i + 3] = height * radius
      return { bone: root.getObjectByName(name), y: height * y, z: height * z }
    })
    if (centres.some(centre => !centre.bone)) return
    root.traverse(mesh => {
      if (!mesh.isSkinnedMesh) return
      if (Array.isArray(mesh.material)) {
        for (const material of mesh.material) attach(material, spheres)
      } else attach(mesh.material, spheres)
    })
    return function update() {
      for (let i = 0; i < centres.length; i++) {
        const { bone, y, z } = centres[i]
        point.set(0, y, z).applyMatrix4(bone.matrixWorld).toArray(spheres, 4 * i)
      }
    }
  }

  function dispose() {
    for (const restore of installed.values()) restore()
  }
  return { bind, dispose }
}
