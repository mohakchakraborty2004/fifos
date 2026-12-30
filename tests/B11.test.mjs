import { existsSync } from 'node:fs'
import { createPitchside } from '../camera/pitchside.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { createCamera } from '../camera/index.mjs'

const dt = 1 / 60
const player = (id, x, z, team = 0, position = 'FW') =>
  ({ id, team, position, red: false, pos: { x, z }, vel: { x: 0, z: 0 } })

// Only the read-only slice of a v1 snapshot consumed by the camera.
function scene(x, z, players = []) {
  return {
    matchId: 'broadcast', tick: 0, phase: 'live', attack: [1, -1],
    possession: 0, lastTouch: null, players, selected: ['server', 'keeper'],
    ball: { pos: { x, y: 0.11, z }, vel: { x: 0, y: 0, z: 0 }, spin: { x: 0, y: 0, z: 0 } }
  }
}

function view(width = 480, height = 270, options) {
  const camera = new THREE.PerspectiveCamera(60, width / height, 0.1, 500)
  const rig = createCamera(THREE, camera, options)
  function project(x, z, y = 0) {
    const p = new THREE.Vector3(x, y, z).project(camera)
    assert.ok(Math.abs(p.z) < 1)
    return [(1 + p.x) * width / 2, (1 - p.y) * height / 2]
  }
  function stature(x, z) {
    return project(x, z)[1] - project(x, z, 1.8)[1]
  }
  return { ...rig, camera, project, stature }
}

function band(value, low, high) {
  assert.ok(value >= low && value <= high, `${value} outside [${low}, ${high}]`)
}

test('A01 wide setting (0.85 zoom) and upright markers at 336×188', t => {
  const { update, project, stature } = view(336, 188, { zoom: 0.85 })
  // Establish A01's reference aim just off centre for the frozen projection.
  update(scene(0.45, 0), dt)
  const [x, y] = project(0, 0)
  const left = project(-9.15, 0)[0], right = project(9.15, 0)[0]
  const coverage = 336 * 18.3 / (right - left)
  band(x, 163, 167)
  band(y, 100, 104)
  band(left, 98, 102)
  band(right, 227, 231)
  band(coverage, 46, 49)
  band(project(0, -9.15)[1], 85, 89)
  band(project(0, 9.15)[1], 119, 123)
  band(project(0, -34)[1], 52, 56)
  const far = stature(-11.5, -15), near = stature(6.3, 22)
  band(far, 8, 12)
  band(near, 14, 18)
  t.diagnostic(`spot ${x.toFixed(1)},${y.toFixed(1)} circle ${(right - left).toFixed(1)} px, ${coverage.toFixed(1)} m wide, far/near ${far.toFixed(1)}/${near.toFixed(1)} px`)

  const [u, v] = project(11.5, -11, 0.11)
  band(u, 236, 240)
  band(v, 81, 85)
})

test('A01 diagonal release from rest with tracking enabled', t => {
  const { update, project } = view(336, 188)
  const s = scene(11.5, -11, [player('server', 11, -11), player('receiver', 20, 1)])
  update(s, dt)
  s.ball.vel = { x: 8 / 0.9, y: 0, z: 12 / 0.9 }
  const spot = []
  for (; s.tick <= 54; s.tick++) {
    const u = s.tick / 54
    s.ball.pos = { x: 11.5 + 8 * u, z: -11 + 12 * u, y: 0.11 }
    update(s, s.tick ? dt : 0)
    spot.push(project(0, 0)[0])
    for (const p of [s.ball.pos, ...s.players.map(p => p.pos)]) {
      const [u, v] = project(p.x, p.z, p.y)
      band(u, 10, 326)
      band(v, 10, 178)
    }
  }
  const delay = spot.findIndex((value, i) => value - spot[i + 2] >= 1)
  t.diagnostic(`first 1 px pan over three samples at ${delay} ticks`)
  band(delay * dt, 0.08, 0.18)
})

test('A01 wide setting (0.85 zoom), left box active 480×270 crop', t => {
  const { update, project, stature } = view(480, 270, { zoom: 0.85 })
  // Approximate ground positions inferred from the posts and penalty area.
  update(scene(-45.5, -5.5, [player('server', -41.5, -5.3), player('keeper', -47, -5, 1, 'GK')]), dt)
  const [x, y] = project(-45.5, -5.5, 0.11)
  const far = stature(-34, -29), near = stature(-35, 13)
  band(x / 480, 0.36, 0.40)
  band(y / 270, 0.41, 0.45)
  band(far, 14, 17)
  band(near, 21, 25)
  for (const [px, pz, u, v] of [[-52.5, 3.66, 72, 136], [-52.5, -3.66, 105, 116],
    [-36, -20.16, 319, 90], [-36, 20.16, 192, 210], [-52.5, -34, 206, 55]]) {
    const [a, b] = project(px, pz)
    band(a, u - 5, u + 5)
    band(b, v - 5, v + 5)
  }
  t.diagnostic(`ball ${(x / 4.8).toFixed(1)}%,${(y / 2.7).toFixed(1)}%, far/near ${far.toFixed(1)}/${near.toFixed(1)} px`)
})

// Synthetic deliveries, including launch from rest, reception and settling.
// Measure jitter on stationary turf to exclude motion of the ball itself.
function delivery(cross, side, wing, options, corner = false) {
  const { update, camera, project, stature } = view(480, 270, options)
  const x = side * (corner ? 52 : cross ? 42 : -8)
  const z = wing * (corner ? 34 : 30)
  const dx = side * (cross ? 46 : 8) - x
  const dz = wing * (cross ? -5 : -30) - z
  const ticks = cross ? 108 : 150
  const server = player('server', x, z)
  const receiver = player('receiver', x + dx - 5 * side, z + dz)
  receiver.vel.x = 5 * side / (ticks * dt)
  const players = [server, receiver]
  if (cross) players.push(player('runner', side * 39, 7), player('keeper', side * 50, 0, 1, 'GK'))
  const s = scene(x, z, players)
  update(s, dt)
  const initial = camera.fov
  let widest = initial, margin = 1, minHeight = Infinity
  let last, previous, acceleration = 0, maxStep = 0, maxZoomStep = 0
  for (; s.tick <= ticks + 90; s.tick++) {
    const u = Math.min(1, s.tick / ticks)
    const duration = ticks * dt
    s.ball.pos = { x: x + u * dx, y: 0.11 + 4.905 * duration ** 2 * u * (1 - u), z: z + dz * u }
    s.ball.vel = u === 1 ? { x: 0, y: 0, z: 0 }
      : { x: dx / duration, y: 4.905 * duration * (1 - 2 * u), z: dz / duration }
    receiver.pos.x = x + dx - 5 * side * (1 - u)
    if (u === 1) {
      receiver.vel.x = 0
      s.selected[0] = receiver.id
    }
    const before = camera.fov
    update(s, dt)
    widest = Math.max(widest, camera.fov)
    maxZoomStep = Math.max(maxZoomStep, Math.abs(camera.fov - before))
    const landmark = project(x + dx / 2, 0)
    if (last) {
      const step = landmark.map((p, i) => p - last[i])
      maxStep = Math.max(maxStep, Math.hypot(...step))
      if (previous) acceleration = Math.max(acceleration, Math.hypot(...step.map((d, i) => d - previous[i])))
      previous = step
    }
    last = landmark
    const visible = (p, h = 0) => {
      const [a, b] = project(p.x, p.z, h)
      margin = Math.min(margin, a / 480, 1 - a / 480, b / 270, 1 - b / 270)
    }
    visible(s.ball.pos, s.ball.pos.y)
    for (const p of players) {
      if (p === server && u > 0.35) continue
      visible(p.pos)
      visible(p.pos, 1.8)
      minHeight = Math.min(minHeight, stature(p.pos.x, p.pos.z))
    }
    assert.ok(camera.position.z > 34)
    assert.ok(project(1, 0)[0] > project(0, 0)[0])
  }
  return { initial, widest, margin, minHeight, maxStep, acceleration, maxZoomStep }
}

for (const cross of [false, true]) {
  test(cross ? 'cross keeps runners and keeper readable' : 'long switch widens through reception', t => {
    for (const side of [-1, 1]) for (const wing of [-1, 1]) {
      const m = delivery(cross, side, wing)
      if (side === 1) t.diagnostic(`${wing > 0 ? 'near' : 'far'} wing, min margin ${(100 * m.margin).toFixed(1)}%, ` +
        `peak step ${m.maxStep.toFixed(2)} px, peak second difference ${m.acceleration.toFixed(3)} px/frame², ` +
        `peak FOV step ${m.maxZoomStep.toFixed(3)}°`)
      if (!cross) assert.ok(m.widest > m.initial * 1.04)
      assert.ok(m.margin > 0.05)
      assert.ok(m.minHeight > 10)
      assert.ok(m.maxStep < 4)
      assert.ok(m.acceleration < 0.4)
      assert.ok(m.maxZoomStep < 0.15)
    }
  })
}

test('corner deliveries keep the passer, runners and keeper inside the frame', () => {
  for (const wing of [-1, 1]) {
    const m = delivery(true, 1, wing, {}, true)
    assert.ok(m.margin > 0.05)
    assert.ok(m.acceleration < 0.4)
  }
})

test('touch noise stays in the dead zone and a new match cuts immediately', () => {
  const { update, project, camera } = view()
  const s = scene(0, 0)
  update(s, dt)
  const spot = project(0, 0)
  for (let i = 0; i < 120; i++) {
    s.tick++
    const sign = i % 2 ? 1 : -1
    s.ball.pos = { x: 0.4 * sign, z: -0.5 * sign, y: 0.3 + sign * 0.1 }
    s.ball.vel = { x: 6 * sign, z: -8 * sign, y: sign }
    update(s, dt)
    assert.deepEqual(project(0, 0), spot)
    band(camera.fov, 13.62, 13.63)
  }
  const restart = scene(12, 0)
  restart.matchId = 'rematch'
  restart.tick = s.tick + 1
  update(restart, dt)
  const fresh = view()
  fresh.update(restart, dt)
  assert.deepEqual(project(12, 0), fresh.project(12, 0))
})

test('a loose-ball interception eases the broadcast lead without steering controls', () => {
  // Isolate the through ball and immediate return pass from the tactical
  // buildup. Possession stays null while the last touch changes sides.
  for (const sign of [-1, 1]) for (const hz of [20, 30, 60, 120]) {
    const live = view(1280, 720), defending = view(1280, 720)
    const s = scene(0, 0)
    s.possession = null
    s.attack = [sign, -sign]
    let previous, velocity, peak = 0
    for (let i = -hz; i <= 2 * hz; i++) {
      const time = i / hz
      const vx = sign * (i < 0 ? 6.9 : -3.3), vz = i < 0 ? -4.65 : -3.6
      s.tick = Math.round((time + 1) * 60)
      s.ball.pos.x = sign * 25.4 + vx * time
      s.ball.pos.z = 14.13 + vz * time
      s.ball.vel.x = vx
      s.ball.vel.z = vz
      s.lastTouch = { team: i < 0 ? 0 : 1 }
      live.update(s, 1 / hz)
      defending.update({ ...s, lastTouch: { team: 1 } }, 1 / hz)
      if (i === -1) assert.ok(live.camera.position.distanceTo(defending.camera.position) > 4)
      band(live.camera.quaternion.angleTo(defending.camera.quaternion), 0, 1e-6)
      const spot = new THREE.Vector2(...live.project(0, 0))
      if (previous) {
        const step = spot.clone().sub(previous)
        if (velocity && i >= 0) peak = Math.max(peak, step.distanceTo(velocity))
        velocity = step
      }
      previous = spot
    }
    // Compare the second difference at the same 60 Hz reference interval.
    band(peak * (hz / 60) ** 2, 0, 1.5)
    band(live.camera.position.distanceTo(defending.camera.position), 0, 0.001)
  }
})

test('independent seats, read-only snapshots, live settings and disposal', () => {
  const a = view(), b = view()
  const s = scene(0, 0, [player('server', -9, 0), player('keeper', 9, 0, 1, 'GK')])
  const snapshot = structuredClone(s)
  a.update(s, dt)
  b.update(s, dt, 1)
  assert.ok(a.project(0, 0)[0] > 240)
  assert.ok(b.project(0, 0)[0] < 240)
  const second = b.project(0, 0)
  a.configure({ height: 31, zoom: 1.2, speed: 1.5 })
  for (let i = 0; i < 180; i++) a.update(s, dt)
  band(a.camera.position.y, 30.99, 31.01)
  band(a.camera.fov, 11.36, 11.38)
  assert.deepEqual(b.project(0, 0), second)
  assert.deepEqual(s, snapshot)
  const final = a.project(0, 0)
  a.dispose()
  a.update(scene(40, 0), dt)
  assert.deepEqual(a.project(0, 0), final)
})

test('speed, frame-rate independence and reduced motion', () => {
  function pan(hz, speed) {
    const { update, project } = view(480, 270, { speed })
    update(scene(0, 0), 0)
    const s = scene(10, 0)
    for (let i = 0; i < hz / 5; i++) update(s, 1 / hz)
    return 240 - project(0, 0)[0]
  }
  assert.ok(pan(60, 1.5) > pan(60, 0.75))
  band(Math.abs(pan(30, 1) - pan(120, 1)), 0, 0.01)
  for (const cross of [false, true]) {
    const regular = delivery(cross, 1, 1)
    const steady = delivery(cross, 1, 1, { reducedMotion: true })
    assert.ok(steady.margin > 0.05)
    assert.ok(steady.acceleration < regular.acceleration)
    assert.ok(steady.maxZoomStep < regular.maxZoomStep)
  }
})

test('A01 proposed 30 m switch measures horizontal coverage at halfway', t => {
  const { update, project } = view(336, 188)
  const s = scene(0, -15)
  const coverage = () => 336 * 18.3 / (project(9.15, 0)[0] - project(-9.15, 0)[0])
  update(s, dt)
  const initial = coverage()
  let widest = initial
  s.ball.vel.z = 24
  for (; s.tick <= 75; s.tick++) {
    const u = s.tick / 75
    s.ball.pos.z = -15 + 30 * u
    s.ball.pos.y = 0.11 + 4.905 * 1.25 ** 2 * u * (1 - u)
    update(s, dt)
    widest = Math.max(widest, coverage())
  }
  const gain = (widest / initial - 1) * 100
  t.diagnostic(`centre coverage ${initial.toFixed(1)} → ${widest.toFixed(1)} m (+${gain.toFixed(1)}%)`)
  band(gain, 1, 10)
})

test('far-side buildup settles on the short options and releases for a switch', () => {
  for (const hz of [20, 30, 60, 120]) {
    const { camera, update, stature } = view(1280, 720)
    const options = [player('server', 0, -15), player('left', -14, -15), player('right', 14, -15)]
    const receiver = player('receiver', 0, 15)
    const s = scene(0, -15, [...options, receiver])
    update(s, 1 / hz)
    const initial = camera.fov
    for (let i = 0; i < 3 * hz; i++) {
      s.tick++
      const before = camera.fov
      update(s, 1 / hz)
      band(Math.abs(camera.fov - before) * hz, 0, 0.08 * 60)
      for (const p of options) {
        visible(camera, p.pos, 0)
        visible(camera, p.pos, 1.8)
      }
    }
    band(stature(0, -15), 56, 72)
    s.ball.vel.z = 24
    for (let i = 1; i <= Math.ceil(1.25 * hz); i++) {
      s.tick++
      s.ball.pos.z = Math.min(15, -15 + 24 * i / hz)
      update(s, 1 / hz)
      visible(camera, s.ball.pos, s.ball.pos.y)
      visible(camera, receiver.pos, 0)
      visible(camera, receiver.pos, 1.8)
    }
    assert.ok(camera.fov > initial)
  }
})

test('pitchside is opt-in, leaves snapshots alone and starts fresh on seeks and reset', () => {
  const { camera, update } = view()
  const s = scene(42, 4)
  update(s, dt)
  const pose = () => [...camera.matrixWorld.elements, ...camera.projectionMatrix.elements]
  const live = pose()
  const close = createPitchside(THREE, camera)
  assert.deepEqual(pose(), live)
  const before = structuredClone(s)
  close.update(s, dt)
  const start = pose()
  assert.deepEqual(s, before)
  assert.equal(camera.aspect, 16 / 9)
  assert.equal(camera.fov, 42)
  band(camera.position.y, 1.4, 2.2)
  close.update({ ...scene(52, 1), tick: 20 }, dt)
  close.update(s, dt)
  assert.deepEqual(pose(), start)
  close.reset()
  assert.deepEqual(pose(), start)
  update(s, dt)
  assert.deepEqual(pose(), live)
  for (const sign of [-1, 1]) {
    for (const [x, z] of [[52.5, 34], [52.5, -34], [54.4, 2.8]]) {
      close.reset()
      close.update(scene(x * sign, z), 0)
      const point = new THREE.Vector3(x * sign, 0.11, z).project(camera)
      band(Math.max(Math.abs(point.x), Math.abs(point.y)), 0, 0.75)
      band(Math.abs(camera.position.x), 0, 50)
      band(Math.abs(camera.position.z), 0, 35)
    }
  }
})

const integrated = existsSync(new URL('../integration/practice.mjs', import.meta.url))

// Record the actual 20 Hz feed plus the phase transition. The tackle is an
// explicitly selected excerpt from live history, before the goal lookback.
async function captureOpening(route, seed) {
  const { createPractice } = await import('../integration/practice.mjs')
  const { playOpening } = await import('../sim-qa/opening.mjs')
  const { encodeSnapshot } = await import('../sync/index.mjs')
  const drill = createPractice({ seed })
  const frames = []
  function capture(s) {
    if (s.tick % 3 && s.phase === frames.at(-1)?.phase) return
    const packet = encodeSnapshot(s, null, -1, s.tick * 1000 / 60)
    frames.push(JSON.parse(JSON.stringify(packet)).state)
  }
  await playOpening(drill, route, (_, s) => capture(s))
  assert.equal(drill.getState().phase, 'goal')
  for (let i = 0; i < 84; i++) capture(drill.step(null))
  return frames
}

function visible(camera, { x, z }, y) {
  const point = new THREE.Vector3(x, y, z).project(camera)
  band(point.z, -1, 1)
  band(Math.max(Math.abs(point.x), Math.abs(point.y)), 0, 0.85)
}

function netSightline(camera, s) {
  const b = s.ball.pos, eye = camera.position
  const dx = eye.x - b.x, dz = eye.z - b.z
  const t = (52.5 * Math.sign(b.x) - b.x) / dx
  band(t, 0, 1)
  band(Math.abs(b.z + dz * t), 0, 3.66 - 0.06 - 0.11)
  for (const p of s.players) {
    const x = p.pos.x - b.x, z = p.pos.z - b.z
    const along = (x * dx + z * dz) / (dx * dx + dz * dz)
    if (along <= 0 || along >= 1 || p.red) continue
    const gap = Math.abs(x * dz - z * dx) / Math.hypot(dx, dz)
    assert.ok(gap > 0.22, `${p.id} blocks the ball at tick ${s.tick}`)
  }
}

test('pitchside tracks the real tackle, shot, goal and rebound across replay rates', {
  skip: !integrated && 'Requires the integrated practice simulation'
}, async t => {
  const { createReplay } = await import('../replay/index.mjs')
  const { createBlades } = await import('../lighting/blades.mjs')
  const blades = createBlades(THREE, new THREE.MeshBasicMaterial(), false)
  t.after(blades.dispose)
  const camera = new THREE.PerspectiveCamera(20, 16 / 9, 0.2, 300)
  const close = createPitchside(THREE, camera)
  for (const [route, seed] of [['cutback', 20260054], ['shot', 20260056]]) {
    const frames = await captureOpening(route, seed)
    const landmarks = route === 'cutback' ? [267, 381, 415, 423] : [54, 120, 189, 192, 195]
    if (route === 'cutback') {
      const excerpt = frames.filter(s => s.tick >= 105 && s.tick <= 132)
      const contact = excerpt.at(-1)
      assert.ok(contact.events.some(e => e.type === 'tackle' && e.tick === contact.tick))
      for (const s of excerpt) {
        close.update(s, dt)
        visible(camera, s.ball.pos, s.ball.pos.y)
        if (s !== contact) {
          close.update(s, dt)
          close.update(s, dt)
        }
      }
      for (const id of ['CBA-orl', 'VGR-ven']) {
        const { pos } = contact.players.find(p => p.id === id)
        visible(camera, pos, 0)
        visible(camera, pos, 1.9)
        assert.ok(camera.position.distanceTo(new THREE.Vector3(pos.x, 0, pos.z)) < 28)
      }
      blades.update(camera)
      assert.ok(blades.mesh.visible && blades.mesh.count > 0)
    }
    for (const fps of [20, 30, 60, 120]) {
      const replay = createReplay({ seat: 0, send: assert.fail })
      for (const s of frames) replay.record(s)
      close.reset()
      let nearest = Infinity, farthest = 0, hit = false
      const ranges = new Map()
      for (let i = 0; ; i++) {
        const s = replay.sample(i * 1000 / fps)
        if (!s) break
        const eye = camera.position.clone(), rotation = camera.quaternion.clone()
        close.update(s, 1 / fps)
        if (i) {
          band(camera.position.distanceTo(eye) * fps, 0, 47.001)
          band(camera.quaternion.angleTo(rotation) * fps, 0, 3.501)
        }
        const b = s.ball.pos
        visible(camera, b, b.y)
        assert.ok(camera.getWorldDirection(new THREE.Vector3()).z < 0, `reversed at ${s.tick}`)
        const distance = camera.position.distanceTo(b)
        nearest = Math.min(nearest, distance)
        farthest = Math.max(farthest, distance)
        band(distance, 4, 8)
        for (const p of s.players) {
          const gap = Math.hypot(p.pos.x - camera.position.x, p.pos.z - camera.position.z)
          assert.ok(gap > 0.8, `camera too close to ${p.id} at ${s.tick}`)
        }
        if (s.phase === 'goal') netSightline(camera, s)
        if (s.events.some(e => e.type === 'net')) hit = true
        if (fps === 60 && landmarks.includes(s.tick) && !ranges.has(s.tick)) {
          ranges.set(s.tick, distance.toFixed(2))
          blades.update(camera)
          assert.ok(blades.mesh.visible && blades.mesh.count > 0)
        }
      }
      assert.ok(hit)
      replay.dispose()
      if (fps === 60) {
        assert.deepEqual([...ranges.keys()], landmarks)
        const samples = [...ranges].map(([tick, d]) => `tick ${tick} ${d} m`)
        t.diagnostic(`${route} ${nearest.toFixed(2)}–${farthest.toFixed(2)} m, ${samples.join(', ')}`)
      }
    }
  }
})

test('automatic Pitchside keeps foreground bodies off the ball on held cutback frames', {
  skip: !integrated && 'Requires the integrated practice simulation'
}, async () => {
  const { createReplay } = await import('../replay/index.mjs')
  // Local practice confirms every third tick, including the first goal frame.
  const frames = (await captureOpening('cutback', 42)).filter(s => s.tick % 3 === 0)
  for (const hz of [20, 30, 60, 120]) for (const jitter of [0, 1]) {
    const replay = createReplay({ seat: 0, send: assert.fail })
    for (const s of frames) replay.record(s)
    const { camera } = view(1280, 720)
    const close = createPitchside(THREE, camera)
    let last = 0, tick, held = 0
    for (let i = 0; ; i++) {
      const now = i * 1000 / hz - (i > 0 && i % 2 === 0 ? jitter : 0)
      const s = replay.sample(now)
      assert.ok(s, 'replay ended before the goal')
      if (s.phase === 'goal') break
      close.update(s, i ? (now - last) / 1000 : 1 / hz)
      last = now
      if (s.tick === tick) held++
      tick = s.tick
      const b = s.ball.pos, eye = camera.position
      visible(camera, b, b.y)
      const dx = b.x - eye.x, dz = b.z - eye.z
      const length = Math.hypot(dx, dz)
      for (const p of s.players) {
        if (p.red) continue
        const x = p.pos.x - eye.x, z = p.pos.z - eye.z
        assert.ok(Math.hypot(x, z) > 0.8, `too close to ${p.id} at ${s.tick}, ${hz} Hz`)
        // A body within two metres of the lens can fill most of the picture.
        const along = (x * dx + z * dz) / length
        if (along <= 0 || along >= 2) continue
        const gap = Math.abs(x * dz - z * dx) / length
        assert.ok(gap > 0.35, `${p.id} blocks the ball at ${s.tick}, ${hz} Hz`)
      }
    }
    assert.ok(tick !== undefined && (hz < 60 || held > 0))
    replay.dispose()
  }
})

test('default field width and player height against both A01 compositions', t => {
  const mid = view(336, 188)
  mid.update(scene(0.45, 0), dt)
  const span = mid.project(9.15, 0)[0] - mid.project(-9.15, 0)[0]
  band(span / 336, 0.44, 0.46)
  band(336 * 18.3 / span, 40, 41)
  band(mid.stature(-11.5, -15), 12, 13)
  band(mid.stature(6.3, 22), 18, 19)
  const box = view()
  box.update(scene(-45.5, -5.5, [player('server', -41.5, -5.3), player('keeper', -47, -5, 1, 'GK')]), dt)
  const [u, v] = box.project(-45.5, -5.5, 0.11)
  band(u / 480, 0.35, 0.38)
  band(v / 270, 0.4, 0.43)
  band(box.stature(-34, -29), 19, 20)
  band(box.stature(-35, 13), 27, 28)
  t.diagnostic(`circle ${span.toFixed(1)} px, box ball ${(u / 4.8).toFixed(1)}%,${(v / 2.7).toFixed(1)}%`)
})

const simulation = { skip: !integrated && 'Requires the integrated practice simulation' }

test('720p kickoff projects the posed broadcast mesh at about 57 px', simulation, async t => {
  const { createPractice } = await import('../integration/practice.mjs')
  const { createViews } = await import('../sim-qa/skins.mjs')
  const game = createPractice({ seed: 42, mode: 'offline' })
  const live = view(1280, 720)
  const views = createViews()
  const bando = game.getState().players.find(p => p.id === 'CBA-ban')
  const model = views.model(bando)
  t.after(() => { model.dispose(); views.dispose() })
  const bounds = new THREE.Box3()
  const point = new THREE.Vector3()
  for (let i = 1; i <= 185; i++) {
    const s = game.step(null)
    live.update(s, dt)
    views.update(s, dt)
    model.draw(s, dt, (mesh, level) => {
      if (i !== 185 || level !== 1) return
      for (let j = 0; j < mesh.geometry.attributes.position.count; j++) {
        mesh.getVertexPosition(j, point).applyMatrix4(mesh.matrixWorld).project(live.camera)
        bounds.expandByPoint(point)
      }
    })
  }
  const size = bounds.getSize(point)
  band(size.y * 360, 56, 59)
  band(size.x * 640, 12, 16)
  t.diagnostic(`Bando ${(size.x * 640).toFixed(1)} × ${(size.y * 360).toFixed(1)} px`)
})

test('720p live buildup, cross, header and cutback preserve short outlets and the goal', simulation, async t => {
  const { create, step } = await import('../integration/simulation.mjs')
  const { createPractice } = await import('../integration/practice.mjs')
  const { playOpening } = await import('../sim-qa/opening.mjs')
  for (const route of ['buildup', 'cross', 'cutback']) {
    const { camera, update, stature, project } = view(1280, 720)
    let frames = 0, visible = 0, height = 0, goalFrames = 0
    let previous, velocity, maxAcceleration = 0
    function measure(s) {
      const fov = camera.fov
      update(s, dt)
      if (s.phase !== 'live' && s.phase !== 'goal') {
        previous = velocity = undefined
        return
      }
      if (frames++) band(Math.abs(camera.fov - fov), 0, 0.08)
      const b = s.ball.pos
      const team = s.possession ?? s.lastTouch?.team
      const [x, y] = project(b.x, b.z, b.y)
      band(x, 100, 1180)
      band(y, 56, 664)
      const nearby = []
      for (const p of s.players) {
        if (p.red) continue
        const { x, z } = p.pos
        const d = Math.hypot(x - b.x, z - b.z)
        const inside = [0, 1.8].every(h => {
          const [u, v] = project(x, z, h)
          return u >= 0 && u <= 1280 && v >= 0 && v <= 720
        })
        if (inside) visible++
        if (p.team === team && d < 15) assert.ok(inside, `${p.id} lost at ${s.tick}`)
        nearby.push({ d, size: stature(x, z) })
      }
      nearby.sort((a, b) => a.d - b.d)
      height += (nearby[0].size + nearby[1].size + nearby[2].size) / 3

      // Measure motion on fixed turf, independently of player movement.
      const spot = new THREE.Vector2(...project(0, 0))
      if (previous) {
        const step = spot.clone().sub(previous)
        if (velocity) maxAcceleration = Math.max(maxAcceleration, step.distanceTo(velocity))
        velocity = step
      }
      previous = spot
      if (route === 'cross' ? s.tick >= 120 && s.tick <= 173 : route === 'cutback' && s.tick >= 305) {
        goalFrames++
        for (const z of [-3.66, 3.66]) for (const h of [0, 2.44]) {
          const [u, v] = project(52.5, z, h)
          band(u, 60, 1220)
          band(v, 40, 680)
        }
        const keeper = s.players.find(p => p.team === 1 && p.position === 'GK')
        const [u] = project(keeper.pos.x, keeper.pos.z)
        band(u, 80, 1200)
      }
    }
    if (route === 'buildup') {
      const s = create({ matchId: 'ai', seed: 42, clubs: ['CBA', 'VGR'] })
      for (let i = 0; i < 2000; i++) {
        step(s, [null, null], [false, false])
        measure(s)
      }
      assert.ok(frames > 1500)
    } else {
      const game = createPractice({ seed: route === 'cross' ? 20260055 : 20260054 })
      await playOpening(game, route, (_, s) => measure(s))
      assert.ok(goalFrames >= 54)
      if (route === 'cutback') assert.equal(game.getState().phase, 'goal')
    }
    band(height / frames, route === 'cutback' ? 64 : 56, 72)
    band(visible / frames, 14, 22)
    band(maxAcceleration, 0, 1.5)
    t.diagnostic(`${route} mean upright height ${(height / frames).toFixed(1)} px, ${(visible / frames).toFixed(1)} players, peak ${maxAcceleration.toFixed(2)} px/frame²`)
  }
})
