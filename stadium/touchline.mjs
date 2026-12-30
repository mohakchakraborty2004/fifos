import {pitch} from '../pitch/index.mjs'
import {panels} from './grounds.mjs'

// The walkway continues under the near stand even when its roof and
// seating are cut away. No part of this layer can occlude play.
function concourse(T, root, materials) {
  const {quad, finish} = panels(T, root, materials)
  for (const sign of [-1, 1]) {
    const strip = (z, back, colour) => quad(
      [-96,-.035,sign*z], [96,-.035,sign*z], [96,-.035,sign*back], [-96,-.035,sign*back], colour)
    strip(38, 38.22, 0x152732)
    strip(38.22, 40.94, 0x405156)
    strip(40.94, 41.03, 0x998365)
    strip(41.03, 41.54, 0x394751)
    strip(41.54, 42, 0x253642)
    strip(42, 100, 0x182b37)
    quad([58*sign,-.035,38], [96*sign,-.035,38], [96*sign,-.035,-38], [58*sign,-.035,-38], 0x405156)
  }
  finish()
}

function vergeMaterial(T, random) {
  const size = 128
  const pixels = new Uint8Array(size * size * 4)
  for (let i = 0; i < pixels.length; i += 4) {
    const value = 138 + 117 * random()
    pixels.set([value, value, value, 255], i)
  }
  const map = new T.DataTexture(pixels, size, size)
  map.wrapS = map.wrapT = T.RepeatWrapping
  map.repeat.set(.22, .22)
  map.generateMipmaps = true
  map.minFilter = T.LinearMipmapLinearFilter
  map.magFilter = T.LinearFilter
  map.needsUpdate = true
  return new T.MeshStandardMaterial({color: 0x488b43, roughness: 1, map})
}

// Round off silhouettes at the dugout without adding a mesh per staff member.
function roundedPart(T) {
  const shape = new T.SphereGeometry(.5, 5, 3)
  const p = shape.attributes.position
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i)
    p.setXYZ(i, 1.15 * p.getX(i), Math.abs(y) < .4 ? 1.54 * y : y, 1.15 * p.getZ(i))
  }
  shape.computeVertexNormals()
  return shape
}

/** Paved concourse, grass run-off, dugouts, substitutes and match officials.
 * B01 supplies the four flagpoles and cloth together with the field. */
export function touchline(T, root, materials, random, compact) {
  concourse(T, root, materials)
  const technical = new T.Group()
  technical.name = 'Technical areas'
  const {quad, finish} = panels(T, technical, materials)
  const green = vergeMaterial(T, random)
  const apron = new T.Shape()
  apron.moveTo(-58, -38)
  apron.lineTo(-58, 38)
  apron.lineTo(58, 38)
  apron.lineTo(58, -38)
  const hole = new T.Path()
  const {halfLength: x, halfWidth: z} = pitch
  hole.moveTo(-x, -z)
  hole.lineTo(x, -z)
  hole.lineTo(x, z)
  hole.lineTo(-x, z)
  apron.holes.push(hole)
  const verge = new T.Mesh(new T.ShapeGeometry(apron), green)
  verge.name = 'Run-off'
  verge.rotation.x = -Math.PI / 2
  verge.receiveShadow = true
  root.add(verge)

  const pieces = []
  function part(x, y, z, width, height, depth, colour, tilt = 0) {
    pieces.push({x, y, z, width, height, depth, colour, tilt})
  }
  const staff = [], coaches = []
  function person(x, z, seated, shirt, skin) {
    const start = pieces.length
    const h = seated ? 1.28 : 1.77
    part(x, h - .15, z, .19, .25, .21, skin)
    part(x, h - .05, z - .02, .19, .12, .21, 0x241e22)
    part(x, h - .56, z, .4, .65, .25, shirt)
    part(x, h - .85, z, .36, .21, .29, 0x142232)
    for (const d of [-1, 1]) {
      part(x + d*.23, h - .46, z, .105, .33, .13, shirt)
      part(x + d*.23, h - .71, z + .08, .093, .29, .1, skin, -.53)
      part(x + d*.1, seated ? .45 : .66, z + (seated ? .2 : 0), .15, .46, .16,
        0x152333, seated ? Math.PI/2 : 0)
      const footZ = z + (seated ? .36 : 0)
      part(x + d*.11, .26, footZ, .11, .44, .13, 0x213040)
      part(x + d*.11, .055, footZ + .05, .13, .09, .24, 0x0d1521)
    }
    if (!compact) {
      part(x, h - .258, z, .125, .13, .14, skin)
      part(x, h - .15, z + .099, .038, .06, .048, skin)
      part(x, h - .32, z, .20, .06, .24, 0x253444)
      const group = z > -38 ? coaches : staff
      group.push(...pieces.splice(start))
    }
  }
  for (const side of [-1, 1]) {
    const x = 10.8 * side, l = x - 5, r = x + 5
    const trim = side === 1 ? 0x9b4168 : 0xe69355
    const roof = [[0,-40.3], [1.32,-40.3], [1.96,-39.96], [2.28,-39.4], [2.28,-38]]
    for (let i = 1; i < roof.length; i++) {
      const a = roof[i - 1], b = roof[i]
      quad([l,...a], [r,...a], [r,...b], [l,...b], [0,0x112430,0x234459,0x366077,0x567282][i])
    }
    if (!compact) for (const d of [-1, 1]) {
      part(x + d*1.2, 1.12, -38, .065, 2.22, .09, 0x93a7ae)
      part(x + d*3.1, .1, -38, 3.8, .075, .12, 0x7293a0)
      for (let i = 1; i < roof.length; i++) {
        const [y, z] = roof[i - 1], [top, back] = roof[i]
        part(x + d * 5, (y + top) / 2, (z + back) / 2, .085, Math.hypot(top - y, back - z),
          .085, 0x78949d, Math.atan2(back - z, top - y))
      }
      for (const y of [.23, 2.04]) part(x + d*1.32, y, -37.94, .17, .08, .045, 0xb5c6cf)
    }
    part(x, 2.24, -38, 10.1, .16, .15, trim)
    part(x, .38, -39.27, 9.9, .13, .52, 0x183143)
    part(x, .04, -39.16, 10.1, .08, 2.37, 0x253745)
    for (let i = 0; i < 13; i++) {
      const at = x + (i - 6) * .75
      part(at, .89, -39.6, .56, 1.04, .18, 0x346076, -.19)
      if (i !== 2 && i !== 8 && i !== 9) person(at, -39.25, true,
        i < 3 || i > 10 ? 0x202c3b : 0xd99854, [0x815241,0x50322b,0xc28361][i%3])
    }
    for (const at of [l, r]) {
      part(at, 1.12, -38, .08, 2.24, .08, 0x8cabb1)
      part(at, .012, -36.72, .07, .018, 3.42, 0xc3d0cb)
    }
    for (let i = 0; i < 10; i++) part(l + .45 + i, .012, -35, .63, .018, .072, 0xc3d0cb)
    person(x - side * 4.3, -36.41, false, 0x192f3e, 0xbf866b)
    person(2.46 * side, -37.76, false, 0xdcd559, side > 0 ? 0x553829 : 0xb7795b)
    for (const at of [23, 36, 49]) person(side * at, -39, false, 0xf98235, 0x815041)
  }
  part(0, .56, -38.55, 3.8, 1.1, 1.2, 0x142838)
  part(0, 1.13, -38.55, 3.9, .08, 1.2, 0x738a92)
  finish()
  function batch(name, geometry, material, parts) {
    const props = new T.InstancedMesh(geometry, material, parts.length)
    props.name = name
    const model = new T.Object3D()
    parts.forEach(({x, y, z, width, height, depth, colour, tilt}, i) => {
      model.position.set(x, y, z)
      model.scale.set(width, height, depth)
      model.rotation.x = tilt
      model.updateMatrix()
      props.setMatrixAt(i, model.matrix)
      props.setColorAt(i, new T.Color(colour))
    })
    props.castShadow = true
    technical.add(props)
  }
  batch('Dugout fittings', new T.BoxGeometry(), new T.MeshStandardMaterial({roughness: .55}), pieces)
  if (!compact) {
    const shape = roundedPart(T), cloth = new T.MeshStandardMaterial()
    batch('Technical staff', shape, cloth, staff)
    batch('Touchline coaches', shape, cloth, coaches)
  }
  return technical
}
