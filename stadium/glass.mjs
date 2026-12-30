// The front windscreens leave the middle 2.4 m of each shelter open.
// Their common plane is the near clip plane of an off-axis reflected camera.
const planeZ = -37.945, half = 15.75, bottom = .12, top = 2.14

export function windscreens(T, scene, root, technical, renderer) {
  const vertices = [], uv = [], indices = [], panes = []
  for (const x of [-10.8, 10.8]) {
    for (const [left, right] of [[x - 4.95, x - 1.2], [x + 1.2, x + 4.95]]) {
      const i = vertices.length / 3
      for (const [u, v] of [[left, bottom], [right, bottom], [right, top], [left, top]]) {
        vertices.push(u, v, planeZ)
        // Looking down +Z reverses the camera's right axis.
        uv.push((half - u) / (2 * half), (v - bottom) / (top - bottom))
      }
      indices.push(i, i + 1, i + 2, i, i + 2, i + 3)
      panes.push(new T.Box3(new T.Vector3(left, bottom, planeZ), new T.Vector3(right, top, planeZ)))
    }
  }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(vertices, 3))
  geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  const glass = new T.MeshStandardMaterial({
    color: 0x25445a, metalness: .12, roughness: .16, transparent: true, depthWrite: false, opacity: .32
  })
  const mesh = new T.Mesh(geo, glass)
  mesh.name = 'Dugout glazing'
  technical.add(mesh)
  if (!renderer) return

  const target = new T.WebGLRenderTarget(512, 36, {
    type: T.HalfFloatType, colorSpace: T.LinearSRGBColorSpace, generateMipmaps: false
  })
  target.texture.name = 'Harbour planar reflection'
  glass.emissiveMap = target.texture
  glass.emissive.setRGB(.91, .97, 1)
  // The 36-row mirror cannot resolve the millimetre-scale turf relief.
  // Keep the live material and full-field UVs on a two-triangle plane.
  let flatTurf
  glass.addEventListener('dispose', () => {
    flatTurf?.dispose()
    target.dispose()
  })

  const mirror = new T.PerspectiveCamera()
  mirror.name = 'Dugout reflection'
  mirror.rotation.y = Math.PI
  const frustum = new T.Frustum(), vp = new T.Matrix4(), eye = new T.Vector3()
  const last = new T.Vector3(Infinity, Infinity, Infinity)
  let busy = false
  // Only reflect the playing surface, the technical area and the facing
  // architecture. No second skinned-player, crowd or post-processing pass.
  const changed = []
  const facades = root.children.filter(node => node.isGroup && node !== technical.parent)
  for (const bank of facades) {
    for (const part of bank.children) {
      if (part.isMesh && !part.isInstancedMesh) part.geometry.computeBoundingBox()
    }
  }
  function show(node, visible) {
    if (node.visible === visible) return
    changed.push(node)
    node.visible = visible
  }
  function select() {
    for (const child of scene.children) {
      if (child !== root && !child.isLight && child.name !== 'grass' && child.name !== 'lines') show(child, false)
    }
    for (const child of root.children) {
      if (child === technical.parent) {
        for (const part of child.children) if (part !== technical) show(part, false)
      } else if (facades.includes(child)) {
        // A cutaway in the main view can still face the mirrored eye.
        show(child, true)
        for (const part of child.children) {
          if (part.isInstancedMesh || !part.isMesh || !frustum.intersectsBox(part.geometry.boundingBox)) {
            show(part, false)
          }
        }
      } else if (child.name !== 'Run-off') show(child, false)
    }
    for (const part of technical.children) if (part.name !== 'Touchline coaches') show(part, false)
  }

  return function reflect(camera) {
    if (busy || !camera?.isPerspectiveCamera || !root.visible || !technical.parent.visible ||
        !technical.visible || !mesh.visible || !camera.layers.test(mesh.layers)) return
    eye.setFromMatrixPosition(camera.matrixWorld)
    const distance = eye.z - planeZ
    if (distance < .02 || last.distanceToSquared(eye) < .0016) return
    frustum.setFromProjectionMatrix(vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    if (!panes.some(box => frustum.intersectsBox(box))) return

    // Reflect the eye across the glass. Project through the four corners
    // of the glazing, not the whole broadcast viewport. This clips objects
    // behind the glass and keeps the texels fixed when the camera rotates.
    mirror.position.set(eye.x, eye.y, planeZ - distance)
    mirror.near = distance
    mirror.far = distance + 175
    mirror.projectionMatrix.makePerspective(eye.x - half, eye.x + half, top - eye.y,
      bottom - eye.y, mirror.near, mirror.far)
    mirror.projectionMatrixInverse.copy(mirror.projectionMatrix).invert()
    mirror.updateMatrixWorld()
    frustum.setFromProjectionMatrix(vp.multiplyMatrices(mirror.projectionMatrix, mirror.matrixWorldInverse))
    const previous = renderer.getRenderTarget()
    const face = renderer.getActiveCubeFace()
    const level = renderer.getActiveMipmapLevel()
    const shadows = renderer.shadowMap.enabled, xr = renderer.xr.enabled, clear = renderer.autoClear
    const grass = scene.children.find(node => node.name === 'grass' && node.isMesh)
    const surface = grass?.geometry
    busy = true
    try {
      select()
      if (surface?.type === 'PlaneGeometry' && surface.index.count > 6) {
        const {width, height} = surface.parameters
        flatTurf ??= new T.PlaneGeometry(width, height)
        grass.geometry = flatTurf
      }
      renderer.xr.enabled = false
      renderer.shadowMap.enabled = false
      renderer.autoClear = true
      renderer.setRenderTarget(target)
      renderer.render(scene, mirror)
      last.copy(eye)
    } finally {
      if (grass) grass.geometry = surface
      for (const node of changed) node.visible = !node.visible
      changed.length = 0
      renderer.shadowMap.enabled = shadows
      renderer.xr.enabled = xr
      renderer.autoClear = clear
      renderer.setRenderTarget(previous, face, level)
      busy = false
    }
  }
}
