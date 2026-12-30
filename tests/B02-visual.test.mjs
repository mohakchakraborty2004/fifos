import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import { DT } from '../contracts/index.mjs'
import { pitch } from '../pitch/index.mjs'
import { createCamera } from '../camera/index.mjs'
import { createBallVisual } from '../ball/visual.mjs'

const vec = (x = 0, y = 0, z = 0) => ({ x, y, z })
function frame(tick, spin = vec(), pos = vec(0, pitch.ballRadius)) {
  return { tick, matchId: 'visual', period: 1, phase: 'live', players: [], selected: [],
    ball: { pos, vel: vec(), spin, heldBy: null } }
}

function sameOrientation(a, b) {
  assert.ok(1 - Math.abs(a.dot(b)) < 1e-10)
  assert.ok(Math.abs(a.length() - 1) < 1e-10)
}

for (const quality of ['high', 'low']) {
  test(quality + ' shell has 32 separate panels, closed seams and no protrusions', t => {
    const ball = createBallVisual(T, { quality })
    t.after(ball.dispose)
    const { geometry, material } = ball.root
    const { position, normal, uv } = geometry.attributes
    const seams = new Map()
    const vertices = []
    let pent = 0, hex = 0
    for (let i = 0; i < position.count; i++) {
      const v = new T.Vector3().fromBufferAttribute(position, i)
      const n = new T.Vector3().fromBufferAttribute(normal, i)
      assert.ok(Math.abs(n.length() - 1) < 1e-6 && v.dot(n) > 0)
      assert.ok(v.length() <= pitch.ballRadius + 1e-8)
      if (v.length() < pitch.ballRadius - 0.0005) {
        const key = v.toArray().map(x => Math.round(x * 1e6)).join(',')
        seams.set(key, (seams.get(key) ?? 0) + 1)
      }
      if (uv.getX(i) === 0.5 && uv.getY(i) === 0.25) pent++
      if (uv.getX(i) === 0.5 && uv.getY(i) === 0.75) hex++
      vertices.push(v)
    }
    assert.equal(pent, 12)
    assert.equal(hex, 20)
    assert.equal([...seams.values()].filter(n => n === 3).length, 60)
    assert.ok([...seams.values()].every(n => n === 2 || n === 3))
    const faces = geometry.index.array
    for (let i = 0; i < faces.length; i += 3) {
      const a = vertices[faces[i]], b = vertices[faces[i + 1]], c = vertices[faces[i + 2]]
      assert.ok(a.dot(b.clone().cross(c)) > 0, 'outward winding')
    }
    assert.equal(material.isMeshStandardMaterial, true)
    assert.equal(material.metalness, 0)
    assert.equal(material.map.colorSpace, T.SRGBColorSpace)
    for (const map of [material.map, material.normalMap, material.roughnessMap]) {
      assert.ok(map.generateMipmaps)
      assert.equal(map.minFilter, T.LinearMipmapLinearFilter)
      assert.equal(map.magFilter, T.LinearFilter)
      const values = new Set()
      for (let i = 1; i < map.image.data.length; i += 4) values.add(map.image.data[i])
      assert.ok(values.size > 20, 'surface variation')
    }
  })

  test(quality + ' camera projection and centre remain physical at both ends', t => {
    const visual = createBallVisual(T, { quality })
    t.after(visual.dispose)
    const camera = new T.PerspectiveCamera(20, 16 / 9, 0.2, 300)
    const rig = createCamera(T, camera)
    t.after(rig.dispose)
    const root = visual.root
    assert.ok(root.castShadow && root.receiveShadow)
    const radius = root.geometry.boundingSphere.radius
    assert.ok(Math.abs(radius - pitch.ballRadius) < 1e-8)
    for (const x of [-43, 43]) {
      const s = frame(3, vec(), vec(x, 0.11, 1))
      const copy = structuredClone(s)
      visual.update(s, DT)
      rig.update(s, DT, 0)
      assert.deepEqual(s, copy)
      assert.deepEqual(root.position.toArray(), [x, 0.11, 1])
      assert.deepEqual(root.scale.toArray(), [1, 1, 1])
      function diameter() {
        const centre = root.position.clone().applyMatrix4(camera.matrixWorldInverse)
        return 540 * radius * camera.projectionMatrix.elements[5] / -centre.z
      }
      assert.ok(diameter() > 4 && diameter() < 6)
      camera.position.copy(root.position).add(new T.Vector3(0, 0.3, 0.9))
      camera.lookAt(root.position)
      camera.updateMatrixWorld()
      assert.ok(diameter() > 300)
    }
  })

  test(quality + ' disposal releases all owned resources exactly once', () => {
    const visual = createBallVisual(T, { quality })
    const scene = new T.Scene()
    const { root } = visual
    scene.add(root)
    const { geometry, material } = root
    const counts = [geometry, material, material.map, material.normalMap, material.roughnessMap]
      .map(resource => {
        let n = 0
        resource.addEventListener('dispose', () => n++)
        return () => n
      })
    visual.dispose()
    visual.dispose()
    assert.equal(root.parent, null)
    assert.deepEqual(counts.map(f => f()), [1, 1, 1, 1, 1])
  })
}

test('world spin uses match ticks, including a change of axis at a fractional contact', t => {
  const visual = createBallVisual(T, { quality: 'low' })
  t.after(visual.dispose)
  const q = visual.root.quaternion
  const roll = vec(0, 0, -12)
  visual.update(frame(8, roll), DT)
  visual.update(frame(11, roll), 0.1)
  const expected = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), -12 * DT * 3)
  sameOrientation(q, expected)
  visual.update(frame(11, roll), 0.1)
  sameOrientation(q, expected)
  const kick = frame(12, vec(4))
  kick.lastTouch = { tick: 12, t: 0.25 }
  visual.update(kick, 0.001)
  expected.premultiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), -3 * DT))
  expected.premultiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), 3 * DT))
  sameOrientation(q, expected)
  const held = frame(13, roll)
  held.ball.heldBy = 'keeper'
  visual.update(held, DT)
  visual.update({ ...frame(14, roll), phase: 'stoppage' }, DT)
  sameOrientation(q, expected)
})

test('replay restores sampled poses, fills skipped ticks and clears orientation on reset', t => {
  const visual = createBallVisual(T, { quality: 'low' })
  t.after(visual.dispose)
  const q = visual.root.quaternion
  const spin = vec(0, 37, 0)
  const poses = new Map()
  for (let tick = 3; tick <= 450; tick += 3) {
    visual.update(frame(tick, spin), 0.05)
    poses.set(tick, q.clone())
  }
  for (const tick of [300, 303, 303, 342, 309, 450]) {
    visual.update(frame(tick, spin), 0.003)
    sameOrientation(q, poses.get(tick))
  }
  visual.update(frame(301, spin), DT)
  const delta = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), 37 * DT)
  sameOrientation(q, delta.multiply(poses.get(300)))
  visual.update(frame(0), DT)
  sameOrientation(q, new T.Quaternion())
  visual.update(frame(3, spin), DT)
  assert.ok(q.angleTo(new T.Quaternion()) > 1)
  visual.update({ ...frame(3, spin), matchId: 'new' }, DT)
  sameOrientation(q, new T.Quaternion())
})

test('C16 goal replay and backward seeks leave resumed live panels identical', async t => {
  const { playOpeningGoal } = await import('../sim-qa/opening.mjs')
  const { createPractice } = await import('../integration/practice.mjs')
  const { step } = await import('../integration/simulation.mjs')
  const { encodeSnapshot } = await import('../sync/index.mjs')
  const { createReplay } = await import('../replay/index.mjs')
  const commands = new Map()
  await playOpeningGoal(42, command => commands.set(command.tick, command))
  const s = createPractice({ seed: 42 }).getState()
  const viewer = createReplay({ seat: 0, send: assert.fail })
  t.after(viewer.dispose)
  const [uninterrupted, playback, seek] = Array.from({ length: 3 }, () => {
    const visual = createBallVisual(T, { quality: 'low' })
    t.after(visual.dispose)
    return visual
  })

  let previous = null
  const poses = new Map()
  for (let tick = 1; tick <= 362; tick++) {
    const home = commands.get(tick)
    const away = tick === 135 || tick === 136 ? {
      ...home, move: { x: 0, z: -1 }, aim: { x: 0, z: -1 }, sprint: true,
      action: 'slide', edge: tick === 135 ? 'press' : 'release', held: (tick - 135) * DT
    } : null
    step(s, [home, away], [true, !!away])
    if (tick % 3 === 0 || s.phase !== previous?.phase) {
      const packet = encodeSnapshot(s, previous, 0, tick * DT * 1000)
      previous = packet.state ?? { ...previous, ...packet.patch }
      viewer.record(previous)
    }
    const opening = tick >= 33 && tick <= 181 && previous.tick === tick
    if (opening || tick >= 357) {
      uninterrupted.update(s, DT)
      playback.update(s, DT, { replay: false })
      seek.update(s, DT)
      if (tick <= 181) poses.set(tick, uninterrupted.root.quaternion.clone())
      else {
        const error = playback.root.quaternion.angleTo(seek.root.quaternion)
        assert.deepEqual(seek.root.quaternion.toArray(), playback.root.quaternion.toArray(),
          'seek changed live panels at ' + tick + ' by ' + error + ' rad')
        assert.deepEqual(playback.root.quaternion.toArray(), uninterrupted.root.quaternion.toArray())
        assert.deepEqual(seek.root.position.toArray(), [s.ball.pos.x, s.ball.pos.y, s.ball.pos.z])
      }
    }
    if (tick !== 264) continue
    assert.equal(s.events.find(e => e.type === 'goal')?.tick, 181)
    assert.equal(s.events.find(e => e.type === 'net')?.tick, 187)
    assert.equal(viewer.sample(0).tick, 33)
    const replayAt = tick => {
      // C16 runs at 2x until the last half-second of the approach.
      const elapsed = tick - 33
      const snapshot = viewer.sample((elapsed - Math.min(elapsed, 118) / 2) * 1000 * DT + 1)
      assert.equal(snapshot.tick, tick)
      return snapshot
    }
    for (let tick = 33; tick <= 264; tick++) {
      if (tick % 3 && tick !== 181) continue
      const snapshot = replayAt(tick)
      for (const visual of [playback, seek]) visual.update(snapshot, DT, { replay: true })
      if (poses.has(tick)) sameOrientation(seek.root.quaternion, poses.get(tick))
    }
    for (const tick of [180, 165]) {
      seek.update(replayAt(tick), DT, { replay: true })
      sameOrientation(seek.root.quaternion, poses.get(tick))
    }
  }
})

test('replay-only poses cannot supply the live spin at a fractional strike or reset live tick zero', t => {
  const visual = createBallVisual(T, { quality: 'high' })
  t.after(visual.dispose)
  const q = visual.root.quaternion
  const replay = { replay: true }
  const roll = vec(0, 0, -12)
  visual.update(frame(0, roll), DT)
  visual.update(frame(3, roll), DT)
  const live = q.clone()
  visual.update(frame(4, vec(0, 40)), DT, replay)
  const extra = q.clone()
  visual.update(frame(0, roll), DT, replay)
  sameOrientation(q, new T.Quaternion())
  visual.update(frame(4, vec(0, 40)), 0, replay)
  sameOrientation(q, extra)
  visual.update({ ...frame(1), matchId: 'other' }, DT, replay)
  sameOrientation(q, new T.Quaternion())
  visual.update(frame(4, vec(0, 40)), DT, replay)
  const strike = frame(4, vec(20))
  strike.lastTouch = { tick: 4, t: 0.25 }
  visual.update(strike, DT)
  live.premultiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), -3 * DT))
  live.premultiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), 15 * DT))
  sameOrientation(q, live)
  visual.update(frame(0), DT)
  visual.update(frame(4), DT, replay)
  sameOrientation(q, new T.Quaternion())
})

test('replay history evicts old poses independently and resets across periods and matches', t => {
  const visual = createBallVisual(T, { quality: 'low' })
  t.after(visual.dispose)
  const q = visual.root.quaternion
  const replay = { replay: true }
  const spin = vec(0, 5)
  visual.update(frame(500, spin), DT)
  visual.update(frame(501, spin), DT)
  const live = q.clone()
  for (let tick = 1; tick <= 362; tick++) visual.update(frame(tick, spin), DT, replay)
  const tail = q.clone()
  assert.ok(tail.angleTo(new T.Quaternion()) > 0.1)
  visual.update(frame(2, spin), DT, replay)
  sameOrientation(q, new T.Quaternion())
  visual.update(frame(362, spin), DT, replay)
  sameOrientation(q, tail)
  visual.update(frame(501, spin), DT)
  sameOrientation(q, live)
  for (const change of [{ period: 2 }, { matchId: 'next' }]) {
    visual.update({ ...frame(501, spin), ...change }, DT)
    sameOrientation(q, new T.Quaternion())
    visual.update({ ...frame(362, spin), ...change }, DT, replay)
    sameOrientation(q, new T.Quaternion())
    visual.update({ ...frame(363, spin), ...change }, DT, replay)
    sameOrientation(q, live)
  }
})

test('C01 fractional time advances once and waits for the displayed strike', t => {
  const visual = createBallVisual(T, { quality: 'low' })
  t.after(visual.dispose)
  const q = visual.root.quaternion
  visual.update(frame(10, vec(0, 0, -12)), DT)
  const newer = frame(15, vec(20))
  newer.lastTouch = { tick: 12, t: 0.5 }
  const expected = new T.Quaternion()
  const z = new T.Vector3(0, 0, 1)
  const x = new T.Vector3(1, 0, 0)
  for (const ballTick of [10.25, 10.25, 11.25, 11.5, 11.75, 12, 12]) {
    visual.update(newer, 0.1, { ballTick })
    expected.setFromAxisAngle(z, -12 * DT * (Math.min(11.5, ballTick) - 10))
    expected.premultiply(new T.Quaternion().setFromAxisAngle(x, 20 * DT * Math.max(0, ballTick - 11.5)))
    sameOrientation(q, expected)
  }
  // Even the integer 12 above is a delayed sample, not a confirmed C16 frame.
  visual.update(frame(12, vec(0, 3)), DT, { replay: true, ballTick: 12 })
  sameOrientation(q, new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), 6 * DT))
  visual.update(newer, 0.2, { ballTick: 12 })
  sameOrientation(q, expected)
  visual.update(newer, 0, { ballTick: 15 })
  expected.premultiply(new T.Quaternion().setFromAxisAngle(x, 60 * DT))
  sameOrientation(q, expected)
})

test('C16 panels ignore the live render cadence when a missing packet lets C01 catch up', async () => {
  const { samples } = await import('../contracts/samples.mjs')
  const { stepBall } = await import('../ball/index.mjs')
  const { createSync, encodeSnapshot } = await import('../sync/index.mjs')
  const { createReplay } = await import('../replay/index.mjs')

  function play(frames, fps) {
    let now = 0
    const options = { seat: 0, send: assert.fail, now: () => now }
    const sync = createSync(options)
    const replay = createReplay(options)
    const visual = createBallVisual(T, { quality: 'low' })
    try {
      let render = 0, shown
      const timing = {}
      for (const s of frames) {
        const arrival = (s.tick - 600) * 1000 / 60
        while (fps && render * 1000 / fps < arrival && render * 60 / fps <= 9) {
          now = render++ * 1000 / fps
          shown = sync.sample(now, timing)
          visual.update(shown, 1 / fps, timing)
        }
        now = arrival
        replay.record(s)
        if (s.phase === 'live') assert.ok(sync.receive(encodeSnapshot(s, null, 0, now)))
      }
      const live = visual.root.quaternion.clone()
      const poses = [0, 50, 150, 50].map(ms => {
        const s = replay.sample(ms)
        visual.update(s, DT, { replay: true, ballTick: s.tick })
        return visual.root.quaternion.clone()
      })
      assert.deepEqual(poses[1], poses[3])
      if (shown) {
        visual.update(shown, 0, timing)
        assert.ok(visual.root.quaternion.equals(live))
      }
      return poses
    } finally {
      visual.dispose()
      replay.dispose()
      sync.dispose()
    }
  }

  for (const [pos, vel] of [[vec(0, 0.21), vec(17, -4)], [vec(0, 1.3), vec(24, -1)],
    [vec(51.53, 1, 3.72), vec(20, 1)], [vec(53.6, 1), vec(20, 1)]]) {
    const { live: s } = samples()
    s.ball = { pos, vel, spin: vec(0, 0, 40), heldBy: null }
    const frames = [structuredClone(s)]
    while (s.tick < 612) {
      s.tick++
      stepBall(s, { dt: DT, contacts: [], touches: [], emit(type, data) {
        s.events.push({ id: s.matchId + ':' + s.tick, tick: s.tick, type, ...data })
      } })
      // No 606 packet. Live samples reach 603 before 609 arrives.
      if (s.tick === 603 || s.tick === 609) frames.push(structuredClone(s))
    }
    frames.push({ ...s, phase: 'goal', score: [1, 0] })
    const expected = play(frames, 0) // Confirmed C16 snapshots only.
    for (const fps of [30, 60, 120]) {
      play(frames, fps).forEach((q, i) => sameOrientation(q, expected[i]))
    }
  }
})

test('a first C16 draw at 604.5 keeps 603, 606, seeks and live resumption exact', async t => {
  const { predictFlight } = await import('../ball/index.mjs')
  const visual = createBallVisual(T, { quality: 'low' })
  const control = createBallVisual(T, { quality: 'low' })
  t.after(visual.dispose)
  t.after(control.dispose)
  const start = frame(600, vec(0, 0, 40), vec(0, 0.21))
  start.ball.vel = vec(17, -4)
  const at = tick => ({ ...start, tick, ball: predictFlight(start.ball, (tick - 600) * DT) })
  const replay = { replay: true }
  const confirmed = new Map()
  for (const v of [visual, control]) v.update(start, DT)
  for (const tick of [600, 603, 606]) {
    control.update(at(tick), DT, replay)
    confirmed.set(tick, control.root.quaternion.clone())
  }
  visual.update(start, DT, replay)
  const a = at(603)
  const options = { ...replay, ballTick: 604.5, ballView: predictFlight(a.ball, 1.5 * DT) }
  const before = structuredClone([a, options])
  const { position, quaternion } = visual.root
  for (const dt of [0.1, 0, DT]) {
    visual.update(a, dt, options)
    assert.ok(position.equals(options.ballView.pos))
    const turn = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), options.ballView.spin.z * 1.5 * DT)
    sameOrientation(quaternion, turn.multiply(confirmed.get(603)))
  }
  assert.deepEqual([a, options], before)
  for (const tick of [603, 606, 600, 606, 603]) {
    const s = at(tick)
    visual.update(s, DT, { ...replay, ballTick: tick })
    assert.ok(position.equals(s.ball.pos))
    assert.ok(quaternion.equals(confirmed.get(tick)))
  }
  for (const ballTick of [undefined, NaN, Infinity, 602, 603]) {
    visual.update(a, DT, { ...options, ballTick })
    assert.ok(position.equals(a.ball.pos))
    assert.ok(quaternion.equals(confirmed.get(603)))
  }
  visual.update(a, DT, options)
  visual.update(a, DT, { ...replay, ballTick: 604.5 })
  assert.ok(position.equals(a.ball.pos))
  assert.ok(quaternion.equals(confirmed.get(603)))
  visual.update(a, DT, options)
  visual.update(at(609), DT, { ...options, replay: false, ballTick: 609 })
  control.update(at(609), DT)
  assert.ok(quaternion.equals(control.root.quaternion))
  assert.ok(position.equals(control.root.position))
})

test('detached C16 poses follow high spin and turf reversal up to the confirmed endpoint', async t => {
  const { predictFlight, stepBall } = await import('../ball/index.mjs')
  const visual = createBallVisual(T, { quality: 'low' })
  t.after(visual.dispose)
  const { position, quaternion } = visual.root
  for (const bounce of [false, true]) {
    const s = frame(600, bounce ? vec(0, 0, 20) : vec(30, 120, -60), vec(0, bounce ? 0.21 : 2))
    s.matchId = bounce ? 'bounce' : 'spin'
    s.ball.vel = vec(12, -4)
    const end = structuredClone(s)
    let impact
    for (let i = 0; i < 3; i++) {
      const ctx = { dt: DT, contacts: [] }
      end.tick++
      stepBall(end, ctx)
      const hit = ctx.path.find(p => p.pos.y === pitch.ballRadius)
      if (hit) impact = (i + hit.t) * DT
    }
    if (bounce) assert.ok(impact > DT && impact < 2 * DT && end.ball.spin.z < 0)
    const axis = new T.Vector3().copy(s.ball.spin).normalize()
    for (const offset of [2.5, 0.5, 1, 2, 0.5, 3 - 1e-8]) {
      const seconds = offset * DT
      const ballView = predictFlight(s.ball, seconds)
      visual.update(s, DT, { replay: true, ballView, ballTick: s.tick + offset })
      assert.ok(position.equals(ballView.pos))
      const angle = bounce && seconds > impact
        ? s.ball.spin.z * impact + ballView.spin.z * (seconds - impact)
        : new T.Vector3().copy(ballView.spin).length() * seconds
      const expected = new T.Quaternion().setFromAxisAngle(axis, angle)
      assert.ok(quaternion.angleTo(expected) < 0.005)
    }
    const prior = quaternion.clone()
    visual.update(end, DT, { replay: true, ballTick: end.tick })
    sameOrientation(prior, quaternion)
    assert.ok(position.equals(end.ball.pos))
  }
})

test('panels switch from incoming backspin to forward rotation at the swept turf impact', async t => {
  const { stepBall, predictFlight } = await import('../ball/index.mjs')
  const s = frame(0, vec(0, 0, 20), vec(0, 0.21))
  s.ball.vel = vec(12, -4)
  const initial = structuredClone(s.ball)
  const visual = createBallVisual(T, { quality: 'low' })
  t.after(visual.dispose)
  visual.update(s, DT)
  const axis = new T.Vector3(0, 0, 1)
  let impact
  for (let tick = 1; tick <= 3; tick++) {
    const ctx = { dt: DT, contacts: [] }
    s.tick = tick
    stepBall(s, ctx)
    const hit = ctx.path.find(p => p.pos.y === pitch.ballRadius)
    if (hit) impact = (tick - 1 + hit.t) * DT
  }
  assert.ok(impact > DT && impact < 2 * DT && s.ball.spin.z < 0)
  const angle = 20 * impact + s.ball.spin.z * (3 * DT - impact)
  const expected = new T.Quaternion().setFromAxisAngle(axis, angle)
  visual.update(s, 0.1, { ballTick: 3 })
  assert.ok(visual.root.quaternion.angleTo(expected) < 0.005)
  for (const fps of [30, 60, 120]) {
    visual.update({ ...frame(0), ball: initial }, 0)
    for (let tick = 60 / fps; tick < 3; tick += 60 / fps) {
      const ball = predictFlight(initial, tick * DT)
      visual.update({ ...s, ball }, 1 / fps, { ballTick: tick })
      assert.equal(visual.root.position.y, ball.pos.y)
    }
    visual.update(s, 1 / fps, { ballTick: 3 })
    assert.ok(visual.root.quaternion.angleTo(expected) < 0.005)
  }
})
