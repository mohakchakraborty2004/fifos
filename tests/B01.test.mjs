import test from 'node:test'
import assert from 'node:assert/strict'
import { pitch, restartPosition } from '../pitch/index.mjs'
import { markingVertices } from '../pitch/markings.mjs'

const signs = [-1, 1]
const vertices = new Float32Array(markingVertices(pitch))

// Test the triangles sent to Three, including Float32 rounding, without a DOM.
function painted(x, z) {
  function insideEdge(i, j) {
    return (vertices[j + 2] - vertices[i + 2]) * (x - vertices[i]) >=
      (vertices[j] - vertices[i]) * (z - vertices[i + 2])
  }
  for (let i = 0; i < vertices.length; i += 9) {
    if (insideEdge(i, i + 3) && insideEdge(i + 3, i + 6) && insideEdge(i + 6, i)) return true
  }
  return false
}

test('pitch and ball use regulation SI dimensions, independent of Three', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(pitch)), pitch)
  assert.deepEqual([pitch.length, pitch.width, pitch.lineWidth], [105, 68, 0.12])
  assert.deepEqual([pitch.ballRadius, pitch.ballMass, pitch.gravity], [0.11, 0.43, 9.81])
  const circumference = 2 * Math.PI * pitch.ballRadius
  assert.ok(circumference >= 0.68 && circumference <= 0.70)
  assert.deepEqual(pitch.colliders.ground, { normal: { x: 0, y: 1, z: 0 }, constant: 0 })
})

test('all paint faces up, stays in bounds and mirrors in X and Z', () => {
  const points = new Set()
  for (let i = 0; i < vertices.length; i += 3) {
    const x = vertices[i], y = vertices[i + 1], z = vertices[i + 2]
    assert.equal(y, 0)
    assert.ok(Math.abs(x) <= pitch.halfLength && Math.abs(z) <= pitch.halfWidth)
    points.add(`${x},${z}`)
  }
  for (let i = 0; i < vertices.length; i += 9) {
    const [x, , z, u, , v, s, , t] = vertices.subarray(i, i + 9)
    assert.ok((v - z) * (s - x) > (u - x) * (t - z))
    for (const [px, pz] of [[x, z], [u, v], [s, t]]) {
      assert.ok(points.has(`${-px},${pz}`))
      assert.ok(points.has(`${px},${-pz}`))
    }
  }
})

test('12 cm stripes sit inside every area and field edge', () => {
  assert.deepEqual(pitch.goalArea, { depth: 5.5, halfWidth: 9.16, frontX: 47 })
  assert.deepEqual(pitch.penaltyArea, { depth: 16.5, halfWidth: 20.16, frontX: 36 })
  for (const end of signs) for (const side of signs) {
    for (const inset of [-0.002, 0.002, 0.118, 0.122]) {
      const expected = inset > 0 && inset < 0.12
      assert.equal(painted(end * (52.5 - inset), side * 5), expected)
      assert.equal(painted(end * 10, side * (34 - inset)), expected)
      assert.equal(painted(end * (0.06 - inset), side * 12), expected)
      for (const box of [pitch.penaltyArea, pitch.goalArea]) {
        assert.equal(painted(end * (box.frontX + inset), side * 3), expected)
        assert.equal(painted(end * 50, side * (box.halfWidth - inset)), expected)
      }
    }
  }
})

test('centre, penalty and corner arcs meet their radii, with no D inside the box', () => {
  assert.ok(painted(0.09, 0))
  assert.ok(!painted(0.14, 0))
  for (const end of signs) for (const side of signs) {
    const spot = restartPosition('penalty', { x: end, z: side })
    assert.deepEqual(spot, { x: end * 41.5, z: 0 })
    assert.ok(painted(spot.x, spot.z))
    for (const inset of [-0.003, 0.003, 0.117, 0.123]) {
      const expected = inset > 0 && inset < 0.12
      const d = (9.15 - inset) / Math.SQRT2
      assert.equal(painted(end * d, side * d), expected)
      assert.equal(painted(spot.x - end * d, side * d), expected)
      assert.ok(!painted(spot.x + end * d, side * d))
      const c = (1 - inset) / Math.SQRT2
      assert.equal(painted(end * (52.5 - c), side * (34 - c)), expected)
    }
    const join = Math.sqrt((9.15 - 0.06) ** 2 - 5.5 ** 2)
    assert.ok(painted(end * 35.999, side * join))
    assert.ok(!painted(end * 36.13, side * join))
  }
})

test('frame axes sit on the paint and leave 7.32 × 2.44 m clear at both ends', () => {
  const { posts, crossbars, flagposts } = pitch.colliders
  assert.deepEqual([posts.length, crossbars.length, flagposts.length], [4, 2, 4])
  for (const end of signs) {
    const x = end * 52.44
    const bar = crossbars.find(segment => segment.a.x === x)
    assert.equal(bar.radius, 0.06)
    assert.equal(bar.a.y - bar.radius, pitch.goalHeight)
    assert.equal(pitch.goalHeight, 2.44)
    assert.equal(pitch.goalWidth, 7.32)
    for (const side of signs) {
      const z = side * 3.72
      const post = posts.find(segment => segment.a.x === x && segment.a.z === z)
      assert.ok(painted(x, z))
      assert.equal(post.radius, 0.06)
      assert.equal(post.a.y, 0)
      assert.equal(Math.abs(z) - post.radius, pitch.goalWidth / 2)
      assert.deepEqual(post.b, { x, y: 2.5, z })
      assert.deepEqual(post.b, side < 0 ? bar.a : bar.b)
      assert.ok(flagposts.some(p => p.a.x === end * 52.5 && p.a.z === side * 34 && p.b.y >= 1.5))
    }
  }
})

test('net sides and roof meet both frames with 2 m of depth behind each', () => {
  const { net, colliders } = pitch
  assert.deepEqual(net, { depth: 2, backX: 54.44, halfWidth: 3.72, height: 2.5 })
  for (const end of signs) {
    const bar = colliders.crossbars.find(segment => Math.sign(segment.a.x) === end)
    const x = end * (net.backX - net.depth)
    assert.deepEqual(bar.a, { x, y: net.height, z: -net.halfWidth })
    assert.deepEqual(bar.b, { x, y: net.height, z: net.halfWidth })
  }
})

test('at either end a ball centred at |x| = 52.61 still touches the goal line', () => {
  for (const end of signs) {
    const edge = end * pitch.halfLength
    const nearestX = x => x - end * pitch.ballRadius
    assert.equal(nearestX(end * 52.61), edge)
    assert.ok(end * (nearestX(end * 52.610001) - edge) > 0)
    assert.ok(end * (nearestX(end * 52.609999) - edge) < 0)
  }
})

test('restart locations are legal, mirrored and safe to copy into mutable state', () => {
  assert.deepEqual(restartPosition('kickoff'), { x: 0, z: 0 })
  for (const end of signs) for (const side of signs) {
    const exit = { x: end * 52.7, z: side * 34.2 }
    const corner = restartPosition('corner', exit)
    const distance = Math.hypot(end * 52.5 - corner.x, side * 34 - corner.z)
    assert.ok(distance > pitch.ballRadius && distance + pitch.ballRadius < pitch.cornerRadius)
    assert.ok(Math.abs(corner.x) < 52.5 && Math.abs(corner.z) < 34)
    const kick = restartPosition('goalKick', exit)
    assert.ok(end * kick.x >= 47 && end * kick.x <= 52.5)
    assert.ok(side * kick.z > 0 && side * kick.z < 9.16)
    assert.deepEqual(restartPosition('throw', exit), { x: end * 52.5, z: side * 34 })
    const point = { x: 18 * end, z: 13 * side }
    assert.deepEqual(restartPosition('throw', point), { x: point.x, z: side * 34 })
    for (const kind of ['direct', 'indirect', 'drop']) {
      assert.deepEqual(restartPosition(kind, point), point)
    }
    corner.x = 0
    assert.notEqual(restartPosition('corner', exit).x, 0)
  }
})
