/** World-space centres and optical axes for the post-processing pass. */
function bank(x, z, aimX, aimZ) {
  const y = 13.55
  const length = Math.hypot(aimX - x, y, aimZ - z)
  return Object.freeze({
    position: Object.freeze({x, y, z}),
    direction: Object.freeze({x: (aimX - x) / length, y: -y / length, z: (aimZ - z) / length})
  })
}

export const floodlights = Object.freeze([-1, 1].flatMap(sign => [
  ...[-42.4, -21.2, 0, 21.2, 42.4].map(x => bank(x, sign * 39.6, .75 * x, sign * 39.6 * .36)),
  ...[-23, 0, 23].map(z => bank(sign * 58.1, z, sign * 34, .45 * z))
]))

// A recessed reflector, bright LED cells and a dark gasket. Linear
// mipmaps keep the average intensity stable as the bank recedes.
function diffuser(T) {
  const size = 64
  const pixels = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const radius = Math.hypot(x - 31.5, y - 31.5)
    const cell = Math.hypot(x % 8 - 3.5, y % 8 - 3.5)
    const flux = radius > 29 ? 0 : radius > 24 ? 100 : cell < 3.5 ? 255 : 70
    pixels.set([flux, flux, flux, 255], 4 * (y * size + x))
  }
  const map = new T.DataTexture(pixels, size, size)
  map.generateMipmaps = true
  map.minFilter = T.LinearMipmapLinearFilter
  map.magFilter = T.LinearFilter
  map.needsUpdate = true
  return map
}

/** One shared casting and one lens geometry, batched per straight stand.
 * B07 lights the field. These apertures provide HDR highlights for B11.
 */
export function canopy(T, compact) {
  const steel = compact ? new T.MeshBasicMaterial() :
    new T.MeshStandardMaterial({roughness: .48, metalness: .38})
  const lamp = new T.MeshStandardMaterial({
    color: 0x182634, roughness: .24, metalness: .08,
    emissive: 0xfff7ee, emissiveIntensity: 9, emissiveMap: compact ? null : diffuser(T)
  })
  lamp.addEventListener('dispose', () => lamp.emissiveMap?.dispose())
  const beam = new T.BoxGeometry()
  const lens = new T.CircleGeometry(.155, compact ? 6 : 12)
  const groups = []

  function install(parent, side, half, bays) {
    const turn = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), -side * Math.PI / 4)
    const depth = side % 4 === 0 ? 40.5 : 59
    const frames = [], lenses = []
    function bar(x, y, z, width, height, length, tilt, colour) {
      const q = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), tilt)
      const position = new T.Vector3(x, y, z - depth).applyQuaternion(turn)
      frames.push({position, rotation: q.premultiply(turn), scale: new T.Vector3(width, height, length), colour})
    }

    // Warren truss, with the top chord tucked under the leading fascia.
    const spacing = 2 * half / (bays * 8)
    for (const y of [12.46, 13.09]) bar(0, y, 0, 2 * half, .09, .12, 0, 0x97a8af)
    for (let k = 0; k < bays * 8; k++) {
      const angle = Math.atan2(k % 2 ? -.63 : .63, spacing)
      bar(-half + (k + .5) * spacing, 12.775, 0, Math.hypot(spacing, .63), .069, .084, angle, 0x788d99)
    }
    const inward = new T.Vector3(0, 0, 1).applyQuaternion(turn)
    for (const {position, direction} of floodlights) {
      const centre = new T.Vector3().copy(position)
      if (Math.abs(centre.dot(inward) + depth - .9) > .001) continue
      const axis = new T.Vector3().copy(direction)
      const rotation = new T.Quaternion().setFromRotationMatrix(
        new T.Matrix4().lookAt(axis, new T.Vector3(), new T.Vector3(0, 1, 0)))
      const at = (x, y, z) => new T.Vector3(x, y, z).applyQuaternion(rotation).add(centre)
      frames.push({position: at(0, 0, -.16), rotation, scale: new T.Vector3(3.12, .91, .3), colour: 0x253642})
      for (const x of [-.85, .85]) {
        const joint = at(x, 0, -.2)
        const reach = depth + joint.dot(inward)
        frames.push({position: joint.addScaledVector(inward, -reach / 2), rotation: turn,
          scale: new T.Vector3(.13, .15, reach), colour: 0x83939b})
      }
      for (let col = 0; col < 8; col++) for (const y of [-.205, .205]) {
        lenses.push({position: at((col - 3.5) * .38, y, 0), rotation})
      }
    }
    const truss = new T.InstancedMesh(beam, steel, frames.length)
    truss.name = 'Roof truss and floodlight housings'
    const lamps = new T.InstancedMesh(lens, lamp, lenses.length)
    lamps.name = 'Floodlight lenses'
    const matrix = new T.Matrix4(), unit = new T.Vector3(1, 1, 1)
    frames.forEach(({position, rotation, scale, colour}, i) => {
      truss.setMatrixAt(i, matrix.compose(position, rotation, scale))
      truss.setColorAt(i, new T.Color(colour))
    })
    lenses.forEach(({position, rotation}, i) => {
      lamps.setMatrixAt(i, matrix.compose(position, rotation, unit))
    })
    parent.add(truss, lamps)
    // A long thin roof has a very loose bounding sphere at broadcast zoom.
    for (const mesh of [truss, lamps]) {
      mesh.computeBoundingBox()
      groups.push(mesh)
    }
  }
  function cull(frustum) {
    for (const mesh of groups) mesh.visible = frustum.intersectsBox(mesh.boundingBox)
  }
  return {install, cull}
}
