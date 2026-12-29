import { filterMarkings, markingVertices } from './markings.mjs'

/** @typedef {{x: number, z: number}} V2 */
/** @typedef {{x: number, y: number, z: number}} V3 */
/** @typedef {{a: V3, b: V3, radius: number}} Segment */

const signs = [-1, 1]
const length = 105
const width = 68
const halfLength = length / 2
const halfWidth = width / 2
const goalWidth = 7.32
const goalHeight = 2.44
const postRadius = 0.06
const lineWidth = 2 * postRadius
const postX = halfLength - postRadius
const postZ = goalWidth / 2 + postRadius
const barY = goalHeight + postRadius
const netDepth = 2
// Depth starts at the frame axis. Multiply backX by the end sign for world X.
const net = { depth: netDepth, backX: postX + netDepth, halfWidth: postZ, height: barY }
const penaltyDistance = 11
const cornerRadius = 1

// IFAB Law 1 measures to the outside of the paint, from the inside of a post.
function area(depth) {
  return { depth, halfWidth: goalWidth / 2 + depth, frontX: halfLength - depth }
}
const goalArea = area(5.5)
const penaltyArea = area(16.5)
const corners = signs.flatMap(end => signs.map(side =>
  ({ x: end * halfLength, z: side * halfWidth })))

/** @returns {Segment} Vertical axis from the ground to the top joint. */
function upright(x, z, height, radius) {
  return { a: { x, y: 0, z }, b: { x, y: height, z }, radius }
}

const colliders = {
  ground: { normal: { x: 0, y: 1, z: 0 }, constant: 0 },
  posts: signs.flatMap(end => signs.map(side =>
    upright(end * postX, side * postZ, barY, postRadius))),
  crossbars: signs.map(end => ({
    a: { x: end * postX, y: barY, z: -postZ },
    b: { x: end * postX, y: barY, z: postZ },
    radius: postRadius
  })),
  flagposts: corners.map(({ x, z }) => upright(x, z, 1.6, 0.02))
}

// All four-point arrays are ordered by X then Z, negative first.
// Keep the ball clear of the flag and comfortably inside the quarter circle.
const restartAnchors = {
  kickoff: { x: 0, z: 0 },
  penalty: signs.map(end => ({ x: end * (halfLength - penaltyDistance), z: 0 })),
  corner: corners.map(({ x, z }) => ({
    x: x - Math.sign(x) * cornerRadius / 2,
    z: z - Math.sign(z) * cornerRadius / 2
  })),
  goalKick: signs.flatMap(end => signs.map(side => ({
    x: end * (goalArea.frontX + lineWidth / 2), z: side * goalWidth / 2
  }))),
  throw: signs.map(side => ({
    a: { x: -halfLength, z: side * halfWidth },
    b: { x: halfLength, z: side * halfWidth }
  }))
}

function freezeGeometry(value) {
  for (const child of Object.values(value)) {
    if (typeof child === 'object') freezeGeometry(child)
  }
  return Object.freeze(value)
}

/**
 * Shared JSON geometry in metres. X and Z distances are unsigned unless part
 * of a point. Use halfLength for the back edge and postX for the frame axis.
 * Ground is a plane. Other colliders are segments with unexpanded radii.
 */
export const pitch = freezeGeometry({
  length, width, halfLength, halfWidth, lineWidth, goalWidth, goalHeight,
  postRadius, postX, postZ, barY, net, goalArea, penaltyArea, penaltyDistance,
  circleRadius: 9.15, cornerRadius, markRadius: 0.11, corners,
  ballRadius: 0.11, ballMass: 0.43, gravity: 9.81, colliders, restartAnchors
})

/**
 * Return a mutable restart position. Supply a point by the desired end/side
 * (e.g. the exit point, or the target goal for a penalty). The referee selects
 * the kind and supplies any special free-kick or drop placement.
 * @param {'kickoff'|'penalty'|'goalKick'|'corner'|'throw'|'direct'|'indirect'|'drop'} kind
 * @param {V2} point
 * @returns {V2}
 */
export function restartPosition(kind, point = restartAnchors.kickoff) {
  const end = point.x < 0 ? 0 : 1
  const side = point.z < 0 ? 0 : 1
  switch (kind) {
    case 'kickoff': return { ...restartAnchors.kickoff }
    case 'penalty': return { ...restartAnchors.penalty[end] }
    case 'corner':
    case 'goalKick': return { ...restartAnchors[kind][end * 2 + side] }
    case 'throw': {
      const { a, b } = restartAnchors.throw[side]
      return { x: Math.max(a.x, Math.min(point.x, b.x)), z: a.z }
    }
    case 'direct':
    case 'indirect':
    case 'drop': return { x: point.x, z: point.z }
    default: throw new RangeError(`Unknown restart kind: ${kind}`)
  }
}

/**
 * Add one pitch at world origin. No renderer or DOM is needed to import it.
 * Only resources created here are disposed, even after a grass material swap.
 * @param {typeof import('three')} THREE
 * @param {import('three').Object3D} scene
 * @param {{grassMaterial?: import('three').Material}} [options]
 */
export function createPitch(THREE, scene, options = {}) {
  const grassMaterial = options.grassMaterial ?? new THREE.MeshStandardMaterial({ color: 0x377b40 })
  const grass = new THREE.Mesh(new THREE.PlaneGeometry(length, width), grassMaterial)
  grass.rotation.x = -Math.PI / 2
  grass.receiveShadow = true
  grass.name = 'grass'

  // Offset depth only, keeping every painted vertex on the ground plane.
  const paint = new THREE.BufferGeometry()
  const edges = []
  paint.setAttribute('position', new THREE.Float32BufferAttribute(markingVertices(pitch, edges), 3))
  paint.setAttribute('paintEdge', new THREE.Float32BufferAttribute(edges, 3))
  paint.computeVertexNormals()
  const lines = new THREE.Mesh(paint, new THREE.MeshStandardMaterial({
    color: 0xffffff, transparent: true, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1
  }))
  lines.material.onBeforeCompile = filterMarkings
  // Blend paint before the transparent ball and player contact shadows.
  lines.renderOrder = -1
  lines.name = 'lines'
  lines.receiveShadow = true

  const goals = new THREE.Group()
  goals.name = 'goals'
  const flags = new THREE.Group()
  flags.name = 'corner flags'
  const white = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.45 })
  const post = new THREE.CylinderGeometry(postRadius, postRadius, barY, 24)
  // The rounded ends of the bar cover the two exposed post joints.
  const bar = new THREE.CapsuleGeometry(postRadius, 2 * postZ, 6, 24)
  const pole = colliders.flagposts[0]
  const staff = new THREE.CylinderGeometry(pole.radius, pole.radius, pole.b.y, 12)
  const cloth = new THREE.PlaneGeometry(0.42, 0.3)
  const yellow = new THREE.MeshStandardMaterial({ color: 0xffc326, side: THREE.DoubleSide })

  function addSegment(parent, geometry, { a, b }) {
    const mesh = new THREE.Mesh(geometry, white)
    mesh.position.set(a.x, (a.y + b.y) / 2, (a.z + b.z) / 2)
    if (a.z !== b.z) mesh.rotation.x = Math.PI / 2
    mesh.castShadow = true
    parent.add(mesh)
  }
  for (const segment of colliders.posts) addSegment(goals, post, segment)
  for (const segment of colliders.crossbars) addSegment(goals, bar, segment)
  for (const segment of colliders.flagposts) {
    addSegment(flags, staff, segment)
    const { x, y, z } = segment.b
    const flag = new THREE.Mesh(cloth, yellow)
    flag.position.set(x + Math.sign(x) * 0.21, y - 0.16, z)
    flags.add(flag)
  }

  scene.add(grass, lines, goals, flags)
  const owned = [grass.geometry, paint, lines.material, post, bar, white, staff, cloth, yellow]
  if (!options.grassMaterial) owned.push(grassMaterial)
  function dispose() {
    scene.remove(grass, lines, goals, flags)
    for (const resource of owned) resource.dispose()
    owned.length = 0
  }
  return { grass, lines, goals, dispose }
}
