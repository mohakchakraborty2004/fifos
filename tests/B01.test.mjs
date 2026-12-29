import test from 'node:test'
import assert from 'node:assert/strict'
import { pitch, restartPosition } from '../pitch/index.mjs'
import { markingVertices } from '../pitch/markings.mjs'
import { createGrassInstances } from '../pitch/grass.mjs'
import * as T from 'three'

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

// In the integrated checkout, set B01_CHROMIUM to a Chromium executable.
// Measure paint alpha directly so turf, shadows and players cannot mask gaps.
test('WebGL paint remains continuous at 540p and sharp at 1080p without MSAA', {
  skip: !process.env.B01_CHROMIUM
}, async t => {
  const { chromium } = await import('playwright')
  const { fileURLToPath } = await import('node:url')
  const browser = await chromium.launch({
    executablePath: process.env.B01_CHROMIUM,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const files = new Map([
    ['/three.module.js', import.meta.resolve('three')],
    ['/three.core.js', new URL('three.core.js', import.meta.resolve('three'))],
    ['/index.mjs', new URL('../pitch/index.mjs', import.meta.url)],
    ['/markings.mjs', new URL('../pitch/markings.mjs', import.meta.url)]
  ])
  await page.route('http://paint.test/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<canvas></canvas>' })
    if (!files.has(path)) return route.abort()
    return route.fulfill({ contentType: 'text/javascript', path: fileURLToPath(files.get(path)) })
  })
  await page.goto('http://paint.test/')
  const result = await page.evaluate(async () => {
    const T = await import('/three.module.js')
    const { createPitch, pitch } = await import('/index.mjs')
    const renderer = new T.WebGLRenderer({ alpha: true, antialias: false })
    const gl = renderer.getContext()
    const { lines } = createPitch(T, new T.Scene())
    const scene = new T.Scene()
    scene.add(lines, new T.AmbientLight(0xffffff))
    const camera = new T.PerspectiveCamera(16, 16 / 9, 0.2, 300)
    camera.position.set(0, 25, 92)
    camera.lookAt(0, 0, -4.5)
    function render(width, height) {
      renderer.setSize(width, height)
      renderer.render(scene, camera)
      const pixels = new Uint8Array(width * height * 4)
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
      return (x, y) => pixels[4 * (y * width + x) + 3] / 255
    }
    const low = render(960, 540)
    const project = (x, z) => new T.Vector3(x, 0, z).project(camera)
    function alpha(x, z) {
      const p = project(x, z)
      return low(Math.floor(480 * (1 + p.x)), Math.floor(270 * (1 + p.y)))
    }
    let gaps = 0
    const radius = pitch.circleRadius - pitch.lineWidth / 2
    for (let i = 0; i < 1000; i++) {
      const angle = i * Math.PI / 500
      if (alpha(radius * Math.cos(angle), radius * Math.sin(angle)) < 0.1) gaps++
      if (alpha(i * 0.05 - 25, -pitch.halfWidth + pitch.lineWidth / 2) < 0.1) gaps++
    }
    const high = render(1920, 1080)
    const row = Array.from({ length: 32 }, (_, i) => high(944 + i, 540))
    const expected = 1920 * project(pitch.lineWidth / 2, -4.5).x
    return { gaps, expected, width: row.reduce((a, b) => a + b),
      partial: row.filter(a => a > 0 && a < 1).length, calls: renderer.info.render.calls }
  })
  t.diagnostic(JSON.stringify(result))
  assert.equal(result.gaps, 0)
  assert.equal(result.calls, 1)
  assert.ok(result.partial <= 2)
  assert.ok(Math.abs(result.width - result.expected) < 0.05)
})

function grassFixture(t, low) {
  const turf = new T.MeshBasicMaterial({ map: new T.Texture() })
  const grass = createGrassInstances(T, turf, low)
  const camera = new T.PerspectiveCamera(42, 16 / 9, 0.2, 300)
  t.after(() => {
    grass.dispose()
    turf.dispose()
    turf.map.dispose()
  })
  function look(x, height, z, fov = 42) {
    camera.fov = fov
    camera.updateProjectionMatrix()
    camera.position.set(x, height, z)
    camera.lookAt(x, 0.67, 0)
    grass.update(camera)
  }
  return { ...grass, turf, camera, look }
}

for (const low of [true, false]) {
  const tier = low ? 'Low' : 'High'
  test(tier + ' uses one tapered instanced mesh, sparse broadcast and dense pitchside', t => {
    const { mesh, look } = grassFixture(t, low)
    const { position, bladeOffset, bladeFade, farStem } = mesh.geometry.attributes
    assert.ok(mesh.isInstancedMesh)
    assert.equal(mesh.geometry.index.count, low ? 24 : 9)
    assert.equal(position.getY(0), 0)
    const tip = low ? 2 : position.count - 1
    assert.equal(position.getY(tip), 1)
    assert.equal(position.getX(tip), 0)
    if (low) {
      // Each triangle has one constant root offset across its three vertices.
      const offsets = new Set()
      assert.equal(bladeOffset.count, position.count)
      for (let i = 0; i < position.count; i += 3) {
        const x = bladeOffset.getX(i), z = bladeOffset.getY(i)
        offsets.add(x + '/' + z)
        assert.ok(Math.hypot(x, z) <= 0.13)
        for (const j of [i + 1, i + 2]) {
          assert.equal(bladeOffset.getX(j), x)
          assert.equal(bladeOffset.getY(j), z)
        }
        assert.equal(position.getX(i) + position.getX(i + 1), 0)
      }
      assert.equal(offsets.size, 8)
    }
    const roots = new Set()
    function inspect() {
      roots.clear()
      let near = 0
      const a = mesh.instanceMatrix.array
      for (let i = 0; i < mesh.count; i++) {
        const x = a[16 * i + 12], z = a[16 * i + 14]
        const radius = low ? 0.13 : 0
        assert.ok(Math.abs(x) + radius <= pitch.halfLength && Math.abs(z) + radius <= pitch.halfWidth)
        assert.ok(a[16 * i + 5] > 0.025 && a[16 * i + 5] < 0.05)
        assert.ok(bladeFade.getX(i) > 0 && bladeFade.getX(i) <= 1)
        assert.ok(farStem.getX(i) >= 0 && farStem.getX(i) <= 1)
        roots.add(x + '/' + z)
        if (x * x + z * z <= 1) near++
      }
      assert.equal(roots.size, mesh.count)
      return near
    }
    look(0, 25, 92, 13.6)
    assert.ok(mesh.visible && mesh.count > (low ? 250 : 4000) && mesh.count < (low ? 800 : 15000))
    const broadcast = inspect()
    assert.ok(farStem.array.subarray(0, mesh.count).every(v => v > 0.8))
    look(0, 1.44, 5.5)
    assert.ok(inspect() > (low ? 10 : 350) && broadcast < 15)
    assert.ok(mesh.count < (low ? 1000 : 17000))
    assert.ok(bladeFade.array.subarray(0, mesh.count).some(v => v > 0.1 && v < 0.9))
    assert.ok(farStem.array.subarray(0, mesh.count).some(v => v === 0))
    look(52.4, 1.44, 5.5)
    inspect()
  })

  test(tier + ' keeps roots fixed and fades in new visible detail during a pan and zoom', t => {
    const { mesh, look, camera } = grassFixture(t, low)
    const { bladeFade } = mesh.geometry.attributes
    let previous = new Map(), common = 0
    const point = new T.Vector3()
    for (let frame = 0; frame < 5; frame++) {
      look(1 + frame * 0.02, 1.44, 6, 40 + frame * 0.3)
      const current = new Map()
      for (let i = 0; i < mesh.count; i++) {
        const matrix = mesh.instanceMatrix.array.subarray(i * 16, i * 16 + 16)
        const key = matrix[12] + '/' + matrix[14]
        const alpha = bladeFade.getX(i)
        const old = previous.get(key)
        if (old) {
          common++
          assert.ok(Math.abs(old.alpha - alpha) < 0.1)
          assert.deepEqual(matrix, old.matrix)
        } else if (frame) {
          point.set(matrix[12], 0, matrix[14]).project(camera)
          if (Math.max(Math.abs(point.x), Math.abs(point.y)) < 0.99) assert.ok(alpha < 0.01)
        }
        current.set(key, { alpha, matrix: matrix.slice() })
      }
      previous = current
    }
    assert.ok(common > 3 * mesh.count)
  })

  test(tier + ' culls off-pitch patches and restores exact attributes on replay seek', t => {
    const { mesh, camera, turf, update, look } = grassFixture(t, low)
    const { bladeFade, farStem } = mesh.geometry.attributes
    const attributes = [mesh.instanceMatrix, mesh.instanceColor, bladeFade, farStem]
    const snapshot = () => attributes.map(a => a.array.slice(0, mesh.count * a.itemSize))
    look(4.5, 1.44, 5.5)
    const initial = snapshot(), versions = attributes.map(a => a.version)
    turf.color.multiplyScalar(0.86)
    update(camera)
    assert.deepEqual(attributes.map(a => a.version), versions)
    assert.ok(mesh.material.color.equals(turf.color))
    look(-33, 25, 92, 16)
    camera.lookAt(-33, 25, 100)
    update(camera)
    assert.ok(!mesh.visible && mesh.count === 0)
    update(null)
    look(4.5, 1.44, 5.5)
    assert.deepEqual(snapshot(), initial)
  })
}

test('High stems follow each mowing stripe while nearby tips curl in both directions', t => {
  const { mesh, look } = grassFixture(t, false)
  const { position, farStem } = mesh.geometry.attributes
  const tip = position.getZ(position.count - 1)
  const a = mesh.instanceMatrix.array
  for (const x of [-2.5, 2.5]) {
    look(x, 1.44, 5.5)
    let total = 0, reversed = 0, short = 0, tall = 0, sideways = 0
    for (let i = 0; i < mesh.count; i++) {
      const k = i * 16
      if (farStem.getX(i) > 0 || Math.abs(a[k + 12] - x) > 1) continue
      const lane = x < 0 ? 1 : -1
      assert.ok(lane * a[k + 6] > 0)
      // Rest pose before pressure or wind. Column 2 bends the upper blade.
      if (lane * (a[k + 6] + tip * a[k + 10]) < 0) reversed++
      if (Math.abs(tip * a[k + 8]) > 0.003) sideways++
      if (a[k + 5] < 0.03) short++
      if (a[k + 5] > 0.045) tall++
      total++
    }
    assert.ok(total > 500)
    assert.ok(reversed > 0.1 * total && reversed < 0.4 * total)
    assert.ok(sideways > 0.3 * total)
    assert.ok(short > 0.2 * total && tall > 0.2 * total)
  }
})

test('Low keeps overlapping detail at boot distance across the pitch', t => {
  const { mesh, look } = grassFixture(t, true)
  const { bladeFade } = mesh.geometry.attributes
  const matrices = mesh.instanceMatrix.array
  for (const distance of [4, 5, 5.5, 6, 6.5, 7, 7.5, 8]) {
    for (const x of [-36, -20, 0, 20, 36]) {
      look(x, 1.44, distance)
      // Count fully faded clumps as zero even if they are still submitted.
      let coverage = 0
      for (let i = 0; i < mesh.count; i++) {
        const dx = matrices[i * 16 + 12] - x
        const z = matrices[i * 16 + 14]
        if (dx * dx + z * z < 1) coverage += bladeFade.getX(i)
      }
      assert.ok(coverage >= 3, `Thin patch at x=${x}, distance=${distance}`)
    }
  }
})

test('grass disposal releases instance buffers, geometry and material once, leaving turf intact', () => {
  const turf = new T.MeshBasicMaterial({ map: new T.Texture() })
  const { mesh, dispose } = createGrassInstances(T, turf, true)
  new T.Scene().add(mesh)
  assert.equal(mesh.material.map, turf.map)
  const releases = [mesh, mesh.material, mesh.geometry, turf, turf.map].map(item => {
    const counter = { n: 0 }
    item.addEventListener('dispose', () => counter.n++)
    return counter
  })
  dispose()
  dispose()
  assert.equal(mesh.parent, null)
  assert.deepEqual(releases.map(item => item.n), [1, 1, 1, 0, 0])
  turf.dispose()
  turf.map.dispose()
})
