import test from 'node:test'
import { existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { DT, JOINTS } from '../contracts/index.mjs'
import { samples } from '../contracts/samples.mjs'
import { clubs } from '../roster/index.mjs'
import { createAthlete } from '../athlete/index.mjs'
import { movePlayer } from '../movement/index.mjs'
import { createMotion } from '../motion/index.mjs'

const vector = () => new THREE.Vector3()
const close = (a, b, tol = 1e-7) => assert.ok(Math.abs(a - b) < tol, `${a} vs ${b}`)

function scene(t, index = 9) {
  const s = samples().live
  const p = s.players[index]
  p.pos = { x: 0, z: 0 }
  s.ball.pos.x = -20
  const club = clubs[p.team]
  const player = club.players.find(q => q.id === p.id)
  const athlete = createAthlete(THREE, { player, club, kit: club.home })
  const { root, joints } = athlete
  const motion = createMotion(THREE, athlete)
  t.after(() => { motion.dispose(); athlete.dispose() })
  const at = name => joints[name].getWorldPosition(vector())
  function frame(c) {
    if (c) movePlayer(p, c, { dt: DT, tick: s.tick + 1 })
    s.tick++
    motion.update(p, s, DT)
    root.updateMatrixWorld()
    close(root.position.x, p.pos.x)
    close(root.position.z, p.pos.z)
    close(root.position.y, 0)
  }
  return { s, p, motion, root, joints, at, frame, height: player.height }
}

test('B03 acceleration, sprint, hard reversal and braking on the B10 skeleton', t => {
  const { frame, at, joints, height, p, root } = scene(t)
  let previous, yaw, plants = 0, reversalPlants = 0, peak = 0
  const angles = {}
  for (let i = 0; i < 335; i++) {
    frame({ move: { x: i < 120 ? 1 : i < 265 ? -1 : 0, z: 0 }, sprint: true })
    peak = Math.max(peak, p.vel.x)
    const feet = ['left', 'right'].map(side => {
      const foot = at(side + 'Foot')
      assert.ok(foot.y >= .045 * height - 1e-5)
      assert.ok(at(side + 'Toe').y > 0)
      close(foot.distanceTo(at(side + 'Leg')), .235 * height)
      close(at(side + 'Leg').distanceTo(at(side + 'UpLeg')), .24 * height)
      const thigh = joints.hips.quaternion.clone().multiply(joints[side + 'UpLeg'].quaternion)
      const plane = new THREE.Euler().setFromQuaternion(thigh, 'YZX')
      assert.ok(plane.x >= -2.181 && plane.x <= .861)
      assert.ok(Math.abs(plane.y) <= .851 && Math.abs(plane.z) <= .951)
      const flex = joints[side + 'Leg'].rotation.x
      assert.ok(flex > 0 && flex < 2.65)
      return foot
    })
    if (previous) {
      assert.ok(Math.abs(root.rotation.y - yaw) <= 10 * DT + 1e-7)
      const travel = feet.map((foot, k) => foot.distanceTo(previous[k]))
      assert.ok(Math.max(...travel) < .31, 'no snap at stride wrap')
      if (Math.min(...travel) < .001 && Math.abs(p.vel.x) > 1) {
        plants++
        if (i >= 120 && i < 175) reversalPlants++
      }
    }
    for (const name of JOINTS) {
      const q = joints[name].quaternion
      close(q.length(), 1)
      if (angles[name]) assert.ok(q.angleTo(angles[name]) < .6, name + ' discontinuity')
      angles[name] = q.clone()
    }
    previous = feet
    yaw = root.rotation.y
  }
  t.diagnostic(`${plants} planted frames under 1 mm drift, ${reversalPlants} in reversal`)
  assert.ok(peak > 8 && plants > 65 && reversalPlants > 7)
  close(p.vel.x, 0)
  close(Math.sin(root.rotation.y), -1)
})

test('in-place pivot uses steps, then shield shuffle moves sideways while facing aim', t => {
  const { frame, at, p, root, joints, s, height } = scene(t)
  frame()
  const c = { move: { x: 0, z: 0 }, aim: { x: -1, z: 0 }, shield: true }
  let steps = 0, planted = 0
  for (let i = 0; i < 32; i++) {
    const yaw = root.rotation.y
    const a = at('leftFoot'), b = at('rightFoot')
    frame(c)
    assert.ok(Math.abs(root.rotation.y - yaw) <= 10 * DT + 1e-7)
    if (Math.max(a.y, b.y) > height * .045 + .024) steps++
    if (Math.min(a.distanceTo(at('leftFoot')), b.distanceTo(at('rightFoot'))) < .003) planted++
  }
  assert.ok(steps > 5 && planted > 6)
  close(Math.sin(root.rotation.y), -1)
  close(p.stride, 0)
  c.move.z = 1
  for (let i = 0; i < 60; i++) {
    frame(c)
    assert.ok(at('leftFoot').distanceTo(at('rightFoot')) > .13)
  }
  assert.ok(p.pos.z > .8 && joints.spine.rotation.z < -.02)
  close(Math.sin(root.rotation.y), -1)
  const spread = joints.leftArm.rotation.z
  for (let i = 0; i < 45; i++) {
    s.ball.pos = { ...p.pos, x: -.42, y: .11 }
    s.players[11].pos = { ...p.pos, x: .6 }
    frame({ ...c, move: { x: 0, z: 0 } })
  }
  assert.ok(joints.leftArm.rotation.z > spread + .3)
})

test('each boot meets a confirmed pass at impact, locks support, follows through and recovers', t => {
  for (const sign of [-1, 1]) {
    const { frame, at, p, s, motion, height } = scene(t)
    const toe = sign > 0 ? 'rightToe' : 'leftToe'
    const boot = sign > 0 ? 'rightFoot' : 'leftFoot'
    const plant = sign > 0 ? 'leftFoot' : 'rightFoot'
    const ball = new THREE.Vector3(.58, .11, sign * .13)
    s.ball.pos = { ...ball }
    const contact = { playerId: p.id, team: p.team, kind: 'pass', tick: s.tick + 16,
      t: .3, pos: { ...ball }, deliberate: true, save: false }
    s.events = [{ ...contact, type: 'kick', id: 'm:1' }]
    for (let i = 0; i < 15; i++) frame()
    const anchor = at(plant)
    const before = at(toe)
    assert.ok(before.distanceTo(ball) > .28)
    // The render snapshot already contains the outgoing ball.
    if (sign > 0) s.lastTouch = contact
    s.ball.pos = { x: 1.3, y: .16, z: 0 }
    frame()
    const impact = at(toe)
    close(impact.distanceTo(ball), .159, .01)
    assert.ok(before.distanceTo(impact) < .26)
    motion.update(p, s, DT)
    close(at(toe).distanceTo(impact), 0)
    s.events = []
    for (let i = 0; i < 8; i++) {
      close(at(plant).distanceTo(anchor), 0)
      s.ball.pos.x += 12 * DT
      frame()
    }
    assert.ok(at(toe).x > impact.x + .05 && at(boot).y > .21)
    for (let i = 0; i < 40; i++) frame()
    close(at(boot).y, height * .045)
    close(at(plant).distanceTo(anchor), 0)
  }
})

test('skinned boot meets ball during travel and support holds through impact', t => {
  const { frame, at, s, p, root, height } = scene(t)
  const c = { move: { x: .36, z: 0 } }
  for (let i = 0; i < 20; i++) frame(c)
  const ball = new THREE.Vector3(p.pos.x + p.vel.x * DT + .61, .11, .13)
  s.lastTouch = { playerId: p.id, team: p.team, tick: s.tick + 1,
    t: .25, pos: { ...ball }, kind: 'pass', deliberate: true, save: false }
  frame(c)
  const anchor = at('leftFoot')
  close(anchor.y, .045 * height)
  for (const mesh of surfaces(root)) {
    const v = vector()
    let gap = Infinity
    for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
      mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld)
      gap = Math.min(gap, v.distanceTo(ball) - .11)
      assert.ok(v.y > -.001, 'boot penetrates turf')
    }
    t.diagnostic(`${mesh.name} moving pass boot clearance ${(gap * 1000).toFixed(2)} mm`)
    close(gap, 0, .005)
  }
  const start = p.pos.x
  for (let i = 0; i < 5; i++) {
    frame(c)
    close(at('leftFoot').distanceTo(anchor), 0)
  }
  assert.ok(p.pos.x - start > .15)
})

test('contact balance and recovery settle, stale touches and other players cannot trigger kicks', t => {
  const { s, p, frame, at, joints, height } = scene(t)
  frame()
  const normal = at('hips').y
  const scan = joints.head.rotation.y
  s.events.push({ id: 'm:2', type: 'kick', tick: s.tick + 1, playerId: 'other' })
  s.lastTouch = { playerId: p.id, tick: s.tick - 60, t: 0, kind: 'shot', pos: { ...p.pos, y: .11 } }
  p.balance = .3
  p.recovery = .6
  for (let i = 0; i < 14; i++) frame({ move: { x: 1, z: 0 } })
  assert.ok(at('hips').y < normal - .05 && joints.rightArm.rotation.z < -.5)
  close(at('rightFoot').y, height * .045)
  close(at('leftFoot').y, height * .045)
  p.balance = 1
  for (let i = 0; i < 75; i++) frame({ move: { x: 0, z: 0 } })
  close(at('hips').y, normal, .001)
  assert.ok(Math.abs(joints.head.rotation.y - scan) > .04)
})

test('upper-body touches do not start a strike and return to the bind height after landing', t => {
  const { p, s, frame, at, height, joints } = scene(t, 0)
  frame()
  const ground = at('leftFoot').y
  const head = at('head').y
  s.lastTouch = { playerId: p.id, tick: s.tick + 1, t: .8, kind: 'header',
    pos: { x: .25, y: height + .25, z: 0 } }
  for (let i = 0; i < 9; i++) {
    const y = at('hips').y
    frame()
    assert.ok(Math.abs(at('hips').y - y) < .065)
  }
  assert.ok(at('head').y > head + .18)
  close(at('leftFoot').x, at('rightFoot').x)
  for (let i = 0; i < 30; i++) frame()
  close(at('leftFoot').y, ground)
  s.events.push({ type: 'save', tick: s.tick + 1, playerId: p.id, pos: { x: .45, y: 1, z: .2 } })
  for (let i = 0; i < 4; i++) {
    const old = anglesOf(joints)
    frame()
    assert.ok(angularStep(old, anglesOf(joints)) < .55)
  }
  assert.ok(at('rightHand').x > .2)
  close(at('rightFoot').y, ground)
  for (let i = 0; i < 30; i++) frame()
  assert.ok(joints.leftArm.rotation.x > 0)
})

test('held ball overrides stale glove offsets and follows keeper heading through release', t => {
  const { p, s, frame, at, joints } = scene(t, 0)
  p.keeper = { mode: 'recover', hand: { x: .45, y: .4, z: .3 } }
  s.ball.heldBy = p.id
  for (let i = 0; i < 50; i++) {
    p.facing = { x: Math.cos(i * .025), z: Math.sin(i * .025) }
    s.ball.pos = { x: p.facing.x * .36, y: 1.1, z: p.facing.z * .36 }
    frame()
    for (const hand of ['leftHand', 'rightHand']) {
      const distance = at(hand).distanceTo(s.ball.pos)
      assert.ok(distance > .11 && distance < .23)
    }
  }
  s.ball.heldBy = null
  s.lastTouch = { playerId: p.id, tick: s.tick + 1, t: 0, pos: { ...s.ball.pos }, kind: 'throw' }
  s.ball.pos.x = 5
  for (let i = 0; i < 3; i++) {
    const old = anglesOf(joints)
    frame()
    assert.ok(angularStep(old, anglesOf(joints)) < .55)
  }
  const hand = at('leftHand')
  assert.ok(hand.x * p.facing.x + hand.z * p.facing.z > .43)
  for (let i = 0; i < 30; i++) frame()
  assert.ok(at('leftHand').distanceTo(hand) > .3)
})

test('read-only input, seek reset and idempotent disposal without destroying B10', t => {
  const { motion, s, p, joints, root, at, height } = scene(t)
  const bind = joints.hips.position.clone()
  p.facing = { x: 0, z: 1 }
  s.lastTouch = { tick: s.tick, playerId: p.id, t: 1, kind: 'shot', pos: { x: .13, y: .11, z: .7 } }
  const copy = structuredClone(s)
  motion.update(p, s, DT)
  assert.deepEqual(s, copy)
  assert.ok(at('leftToe').z > .45)
  s.tick -= 5
  p.pos = { x: -10, z: 8 }
  motion.update(p, s, DT)
  close(at('leftFoot').y, .045 * height)
  close(at('leftFoot').z, 8)
  motion.dispose()
  motion.dispose()
  motion.update(p, s, DT)
  assert.ok(root.children.includes(joints.hips))
  assert.ok(bind.equals(joints.hips.position))
  close(root.position.length(), 0)
  for (const name of JOINTS) close(joints[name].quaternion.w, 1)
})

function surfaces(root) {
  const meshes = root.children.filter(child => child.isSkinnedMesh)
  assert.equal(meshes.length, root.isLOD ? 2 : 1)
  return meshes
}

function surfaceHeight(mesh) {
  const v = vector()
  let low = Infinity
  for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
    mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld)
    low = Math.min(low, v.y)
  }
  return low
}

function anglesOf(joints) {
  return JOINTS.map(name => joints[name].quaternion.clone())
}

function angularStep(a, b) {
  return Math.max(...a.map((q, i) => q.angleTo(b[i])))
}

test('C05 pushes load the planted leg and accelerate the free arms, then expire', t => {
  for (const kind of ['pressure', 'stumble']) {
    const { frame, at, s, p, joints } = scene(t)
    frame()
    const foot = at('leftFoot')
    const arm = joints.leftArm.rotation.z
    const base = at('hips').y
    p.impact = { tick:s.tick + 1, dx:0, dz:1, kind, strength:.9, durationTicks:26 }
    frame()
    close(at('hips').y, base)
    for (let i = 0; i < 10; i++) {
      frame()
      close(foot.distanceTo(at('leftFoot')), 0)
    }
    assert.ok(at('hips').y < base - .02)
    assert.ok(at('head').z > .04)
    assert.ok(Math.abs(joints.leftArm.rotation.z - arm) > .14)
    for (let i = 0; i < 24; i++) frame()
    close(at('hips').y, base)
    close(joints.leftArm.rotation.z, arm)
  }
})

test('fall, slide and get-up stay on the skinned surface without knee or hip pops', t => {
  let peak = 0, rotation = 0, clearance = 0, separation = 0
  for (const [kind, dx, dz] of [['fall',1,0], ['fall',0,1], ['fall',-1,0], ['slide',1,0]]) {
    const { frame, at, s, p, root, joints, height } = scene(t)
    frame()
    const stand = at('hips').y
    const levels = surfaces(root)
    const camera = new THREE.PerspectiveCamera()
    const durationTicks = kind === 'slide' ? 57 : 48
    p.impact = { tick:s.tick + 1, dx, dz, kind, strength:.95, durationTicks }
    p.balance = .46
    p.vel.x = kind === 'slide' ? 4 : 0
    p.recovery = durationTicks * DT
    for (let i = 0; i <= durationTicks; i++) {
      const old = anglesOf(joints)
      const y = at('hips').y
      frame({ move:{x:0,z:0} })
      if (root.isLOD) {
        camera.position.z = i % 2 ? 80 : 6
        camera.updateMatrixWorld()
        root.update(camera)
        assert.ok(levels[i % 2].visible)
      }
      const heights = levels.map(surfaceHeight)
      const low = Math.min(...heights)
      clearance = Math.max(clearance, Math.abs(low))
      separation = Math.max(separation, Math.max(...heights) - low)
      peak = Math.max(peak, Math.abs(y - at('hips').y))
      rotation = Math.max(rotation, angularStep(old, anglesOf(joints)))
      for (const side of ['left','right']) {
        const knee = joints[side + 'Leg'].rotation.x
        assert.ok(knee >= 0 && knee <= 2.6)
        close(at(side + 'Foot').distanceTo(at(side + 'Leg')), .235 * height)
      }
      if (i === Math.floor(durationTicks * .46)) {
        const hip = at('hips')
        assert.ok(hip.y < .28 && at('head').y < .65)
        if (kind === 'slide') {
          assert.ok(Math.max(at('rightFoot').x, at('leftFoot').x) > hip.x + .68)
        } else {
          const direction = at('head').sub(hip)
          assert.ok(direction.x * dx + direction.z * dz > .4)
        }
      }
    }
    p.balance = 1
    for (let i = 0; i < 36; i++) frame()
    close(at('hips').y, stand, .002)
  }
  t.diagnostic(`max turf error ${clearance.toFixed(6)} m, hip step ${peak.toFixed(3)} m, joint step ${rotation.toFixed(3)} rad`)
  assert.ok(clearance < .001)
  t.diagnostic(`max difference between level surfaces ${(separation * 1000).toFixed(2)} mm`)
  assert.ok(separation < .008)
  assert.ok(peak < .125 && rotation < .55)
})

test('bounded contacts and follow-through on both sides, including late reaches', t => {
  let peak = 0, rotation = 0
  for (const [kind,x,y,z] of [['shot',.93,.11,-.1],['tackle',.9,.11,.26],['volley',.55,.62,.14]]) {
    const { s, frame, p, at, joints } = scene(t)
    s.ball.pos = { x,y,z }
    for (let i = 0; i < 20; i++) frame()
    const boot = z > 0 ? 'rightFoot' : 'leftFoot'
    s.lastTouch = {tick:s.tick+1, t:.4, pos:s.ball.pos, playerId:p.id, kind}
    s.ball.pos = {x:4,y:.11,z:0}
    for (let i = 0; i < 30; i++) {
      const before = at(boot)
      const old = anglesOf(joints)
      frame()
      peak = Math.max(peak, at(boot).distanceTo(before))
      rotation = Math.max(rotation, angularStep(old, anglesOf(joints)))
    }
  }
  t.diagnostic(`max ankle step ${peak.toFixed(3)} m, joint step ${rotation.toFixed(3)} rad`)
  assert.ok(peak < .26 && rotation < .56)
})

test('30/60/120 Hz replay, repeated snapshots, mirror and a backwards seek', t => {
  function replay(hz, flip = 1) {
    const { s, p, motion, joints, at } = scene(t)
    p.facing.x = flip
    s.ball.pos.x *= flip
    p.impact = {tick:612, dx:.6*flip, dz:.8*flip, kind:'fall', strength:.86, durationTicks:60}
    const result = []
    for (let i = 0; i <= hz * 2; i++) {
      const age = Math.floor(i * 60 / hz)
      s.tick = 600 + age
      p.vel.x = flip * Math.max(0, 1.2 - .05 * age)
      p.pos.x = flip * Math.min(age,24) * .01
      p.stride = Math.min(age,24) * .006
      const copy = structuredClone(p)
      motion.update(p, s, 1/hz)
      assert.deepEqual(p, copy)
      if (i % (hz / 30) === 0) {
        const h = at('head')
        result.push({ pose:anglesOf(joints), head:[h.x*flip,h.y,h.z*flip] })
      }
    }
    s.tick = 639
    motion.update(p, s, DT)
    const fresh = scene(t)
    fresh.motion.update(p, s, DT)
    close(angularStep(anglesOf(joints), anglesOf(fresh.joints)), 0)
    close(at('hips').distanceTo(fresh.at('hips')), 0)
    // C12 can re-place a player before the original reaction expires.
    s.phase = 'restart'
    delete p.impact
    motion.update(p, s, DT)
    assert.ok(at('hips').y > .8)
    return result
  }
  const baseline = replay(60)
  for (const run of [replay(30), replay(120), replay(60,-1)]) {
    run.forEach(({ pose, head }, i) => {
      close(angularStep(pose, baseline[i].pose), 0, 1e-6)
      head.forEach((v,k) => close(v, baseline[i].head[k], 1e-6))
    })
  }
})

// The initial v1 tree predates the optional C05 impact extension.
test('B03 and C05 drive pressure, stumble, fall, and paired slide recovery', {
  skip: !existsSync(new URL('../duels/impact.mjs', import.meta.url))
}, async t => {
  const { planDuels } = await import('../duels/index.mjs')
  const { stepBall } = await import('../ball/index.mjs')
  for (const [speed, kind] of [[1,'pressure'], [4,'stumble'], [8,'fall'], [8,'slide']]) {
    const home = scene(t), away = scene(t, 19)
    const { p, s } = home, q = away.p
    s.players = [p,q]
    const slide = kind === 'slide'
    if (slide) {
      p.pos.x = -speed * DT
      p.vel.x = speed
      q.pos.x = 1.4
      q.facing.x = 1
    } else {
      q.pos.z = .57
      q.vel.z = -speed
      q.facing = {x:0,z:-1}
    }
    s.possession = slide ? 1 : 0
    s.ball.pos = {x:slide ? 1.14 : .7, y:.11, z:0}
    s.ball.vel = {x:0,y:0,z:0}
    s.ball.spin = {x:0,y:0,z:0}
    const challenger = slide ? p : q
    const command = { action:slide ? 'slide' : 'shoulder', edge:'press',
      move:challenger.facing, aim:challenger.facing, sprint:true }
    for (const model of [home,away]) model.motion.update(model.p, s, DT)
    let duration, low = Infinity, peak = 0, separation = Infinity
    for (let age = 0; age === 0 || age <= duration + 35; age++) {
      s.tick++
      const commands = age ? {} : { [challenger.id]:command }
      const ctx = { dt:DT, tick:s.tick, commands, clubs, contacts:[], touches:[],
        evidence:[], path:[], prevBall:{...s.ball.pos},
        emit(type,data) { s.events.push({id:'m'+s.tick, type, tick:s.tick, ...data}) } }
      for (const player of s.players) movePlayer(player, commands[player.id], ctx)
      planDuels(s, ctx)
      stepBall(s, ctx)
      if (!age) {
        assert.equal(p.impact.kind, kind)
        if (slide) assert.equal(q.impact.kind, 'fall')
        duration = Math.max(p.impact.durationTicks, q.impact?.durationTicks ?? 0)
      }
      const snapshot = structuredClone(s)
      for (const model of [home,away]) {
        const old = anglesOf(model.joints)
        model.motion.update(model.p, s, DT)
        peak = Math.max(peak, angularStep(old, anglesOf(model.joints)))
      }
      assert.deepEqual(s, snapshot)
      low = Math.min(low, home.at('hips').y)
      if (slide && age >= 24 && age <= 30) {
        for (const side of ['left','right']) {
          separation = Math.min(separation, home.at(side+'Foot').distanceTo(away.at('hips')))
        }
      }
    }
    t.diagnostic(`${kind} minimum pelvis height ${low.toFixed(3)} m, peak rotation ${peak.toFixed(3)} rad`)
    assert.ok(peak < .65)
    assert.ok(kind === 'fall' || slide ? low < .28 : low > .55)
    if (slide) assert.ok(separation > .33)
    assert.equal(p.impact, undefined)
    assert.ok(home.at('hips').y > .79)
  }
})

function modelFor(p,club=clubs[p.team]) {
  const player = club.players.find(q => q.id === p.id)
  const athlete = createAthlete(THREE, {player, club})
  const controller = createMotion(THREE, athlete)
  return {
    ...athlete,
    draw(s,hz,options,actor=p) {
      controller.update(actor,s,1/hz,options)
      if (hz === 120) controller.update(actor,s,1/hz,options)
      athlete.root.updateMatrixWorld()
    },
    dispose() { controller.dispose(); athlete.dispose() }
  }
}

// Short offline traces, independent of subsequent changes to tactical choices.
// Each row holds tick, player XZ, velocity, facing, stride, ball XYZ and velocity.
const loftApproach = [
    [5225,6.86519,6.118929,-1.797779,0.402134,-0.975972,0.217894,0.025376,6.220898,0.11,6.354642,-0.944237,0,0.290485],
    [5226,6.834675,6.124757,-1.864076,0.297168,-0.995539,0.094352,0.042317,6.205321,0.11,6.359434,-0.925088,0,0.284594],
    [5227,6.803056,6.128834,-1.930172,0.192075,-0.999553,-0.029902,0.059547,6.171873,0.11,6.333772,-1.976835,0,-1.516678],
    [5228,6.770339,6.131157,-1.995907,0.086756,-0.988251,-0.15284,0.077095,6.139426,0.11,6.308878,-1.916854,0,-1.470659],
    [5229,6.736529,6.131724,-2.061282,-0.018786,-0.962146,-0.272534,0.094988,6.107977,0.11,6.28475,-1.856971,0,-1.424715],
    [5230,6.701632,6.130529,-2.126299,-0.12455,-0.921998,-0.387195,0.113247,6.077465,0.11,6.26134,-1.814006,0,-1.391751],
    [5231,6.665655,6.12757,-2.190959,-0.230532,-0.868779,-0.4952,0.131889,6.04738,0.11,6.238258,-1.796203,0,-1.378093],
    [5232,6.628603,6.122843,-2.255262,-0.336731,-0.803642,-0.595113,0.150927,6.017591,0.11,6.215403,-1.778438,0,-1.364463],
    [5233,6.590483,6.116344,-2.319213,-0.443143,-0.759443,-0.650574,0.17037,5.988098,0.11,6.192775,-1.760711,0,-1.350862],
    [5234,6.551299,6.10807,-2.382812,-0.549765,-0.757933,-0.652332,0.190226,5.9589,0.11,6.170374,-1.74302,0,-1.337289],
    [5235,6.511058,6.098017,-2.446061,-0.656595,-0.75648,-0.654017,0.210497,5.929997,0.11,6.148199,-1.725366,0,-1.323744],
    [5236,6.469767,6.086182,-2.508964,-0.76363,-0.755083,-0.65563,0.231185,5.901388,0.11,6.126249,-1.707749,0,-1.310228],
    [5237,6.427429,6.072561,-2.571522,-0.870866,-0.753741,-0.657172,0.25229,5.873072,0.11,6.104525,-1.690168,0,-1.296739],
    [5238,6.383541,6.058149,-2.695064,-0.858599,-0.822442,-0.568849,0.273852,5.726896,0.203202,6.024813,-12.422415,8.431148,-6.581303],
    [5239,6.337594,6.043941,-2.818602,-0.846292,-0.880127,-0.474739,0.295903,5.520364,0.342211,5.915371,-12.361533,8.250046,-6.55173],
    [5240,6.291702,6.030813,-2.688436,-0.72907,-0.92653,-0.376222,0.317861,5.314841,0.478208,5.80642,-12.301378,8.069724,-6.52251],
    [5241,6.245996,6.01815,-2.796282,-0.790471,-0.924066,-0.382234,0.339742,5.110314,0.611206,5.697952,-12.241937,7.890171,-6.493639],
    [5242,6.198471,6.004502,-2.906647,-0.847327,-0.917167,-0.398503,0.362129,4.906772,0.741218,5.589963,-12.183201,7.711375,-6.46511]
]
const exchangeApproach = [
    [5149,-1.378643,9.753757,0,0,-0.887975,-0.459891,0.915986,-1.890753,0.11,9.514569,0,0,0],
    [5150,-1.378643,9.753757,0,0,-0.887975,-0.459891,0.915986,-1.890753,0.11,9.514569,0,0,0],
    [5151,-1.378643,9.753757,0,0,-0.887975,-0.459891,0.915986,-1.890753,0.11,9.514569,0,0,0],
    [5152,-1.378643,9.753757,0,0,-0.887975,-0.459891,0.915986,-1.890753,0.11,9.514569,0,0,0],
    [5153,-1.378643,9.753757,0,0,-0.887975,-0.459891,0.915986,-1.906805,0.11,9.507072,-0.92964,0,-0.4342],
    [5154,-1.379564,9.753579,-0.110462,-0.021284,-0.944755,-0.327778,0.916755,-1.782928,0.11,9.456899,9.187522,0,-3.546938]
]

/** @param {boolean} exchange */
function landingFrames(exchange) {
  const s = samples().live
  const p = s.players.find(q=>q.id===(exchange ? 'VGR-mor' : 'VGR-kes'))
  if (!p) throw Error('missing passer')
  s.players = [p]
  s.events = []
  s.lastTouch = null
  const touches = exchange ? [
    [5153,0,-1.890753,9.514569,-1.791088,.11,9.561119],
    [5154,.17361909,-1.909471,9.505826,-2.012175,.11,9.545221]
  ] : [
    [5227,0,6.205321,6.359434,6.308446,.11,6.321157],
    [5238,.34140548,5.863474,6.097161,5.951442,.064996,6.145496]
  ]
  return (exchange ? exchangeApproach : loftApproach).map(row=>{
    const [tick,x,z,vx,vz,fx,fz,stride,bx,by,bz,dx,dy,dz] = row
    Object.assign(p,{pos:{x,z},vel:{x:vx,z:vz},facing:{x:fx,z:fz},stride,balance:1})
    s.tick = tick
    s.ball.pos = {x:bx,y:by,z:bz}
    s.ball.vel = {x:dx,y:dy,z:dz}
    s.possession = tick<touches[1][0] ? 1 : null
    for (const [at,t,hx,hz,cx,cy,cz] of touches) if (tick===at) {
      const first = tick===touches[0][0]
      s.lastTouch = {tick,t,playerId:p.id,team:p.team,deliberate:true,save:false,
        kind:first?'dribble':exchange?'pass':'loft',foot:first && exchange?'R':'L',
        pos:{x:hx,y:.11,z:hz},contactPoint:{x:cx,y:cy,z:cz}}
      s.events.push({...s.lastTouch,id:'kick'+tick,type:'kick'})
    }
    return structuredClone(s)
  })
}

test('same-foot loft lands the airborne support within one step and keeps the instep tangent', async () => {
  const {bootGeometry} = await import('../sim-qa/boot-contacts.mjs')
  const {soleProbe} = await import('../sim-qa/stance.mjs')
  const frames = landingFrames(false)
  for (const hz of [60,120,30]) for (const phase of hz===30?[0,1]:[0]) {
    const m = modelFor(frames[0].players[0])
    const support = surfaces(m.root).map(/** @param {THREE.SkinnedMesh} mesh */ mesh=>{
      const boot = bootGeometry(mesh,'right')
      return {boot,probe:soleProbe(mesh,boot)}
    })
    let previous = 0
    for (const s of frames) {
      if (hz===30 && s.tick%2!==phase) continue
      const prior = m.joints.rightFoot.getWorldPosition(vector())
      const h = s.lastTouch?.tick===s.tick ? s.lastTouch : null
      m.draw(s,hz,{tickFraction:h?.t},s.players[0])
      if (h?.kind==='loft') for (const mesh of surfaces(m.root)) {
        close(bootDistance(mesh,'left',h.pos),.11,.01)
        assert.ok(h.contactPoint && bootDistance(mesh,'left',h.contactPoint)<.01)
      }
      if (h) m.draw(s,hz,{tickFraction:1},s.players[0])
      if (s.tick>=5238) {
        const foot = m.joints.rightFoot.getWorldPosition(vector())
        const step = foot.distanceTo(prior)
        assert.ok(step<(previous>=5238 ? 1e-6 : .16*(s.tick-previous)),
          JSON.stringify({hz,phase,tick:s.tick,step}))
        for (const {boot,probe} of support) {
          boot.draw()
          const {heel,fore} = probe()
          assert.ok(Math.max(heel.minMm,fore.minMm)<1)
          assert.ok(boot.distanceTo(s.ball.pos)>.11)
        }
      }
      previous = s.tick
    }
    m.dispose()
  }
})

test('a remote same-foot through ball preserves the visible support across sparse paired packets', async ()=>{
  const {bootGeometry}=await import('../sim-qa/boot-contacts.mjs')
  const {soleProbe}=await import('../sim-qa/stance.mjs')
  // C01 seat 1. Two snapshots arrive together. Player motion trails the
  // confirmed contacts, so the intermediate swing is never on screen.
  const s=samples().live
  const p=s.players.find(q=>q.id==='CBA-osk')
  if (!p) throw Error('missing receiver')
  s.players=[p]
  s.selected=[p.id,'VGR-mor']
  /** @type {Pick<import('../contracts/index.mjs').Touch,'playerId'|'team'|'deliberate'|'save'|'foot'>} */
  const touch={playerId:p.id,team:p.team,deliberate:true,save:false,foot:'L'}
  const dribble={...touch,kind:'dribble',tick:2248,t:.90402314,
    pos:{x:-.331245,y:.11,z:1.691581},contactPoint:{x:-.234930,y:.11,z:1.638446}}
  const pass={...touch,kind:'through',tick:2255,t:.27523258,
    pos:{x:-.302431,y:.11,z:1.671851},contactPoint:{x:-.412415,y:.108080,z:1.671847}}
  // Cursor, position, velocity and stride at three different draw phases.
  const first=[2246.5,.244463,1.405489,-1.854657,-.331854,.708290]
  for (const [from,to] of [
    [[2243.5,.346646,1.423773,-2.232194,-.399406,.653913],
     [2247.5,.214613,1.400148,-1.728030,-.309196,.724909]],
    [first,[2250.5,.137757,1.386396,-1.345562,-.240761,.769884]],
    [first,[2248.5,.187928,1.395373,-1.600788,-.286429,.740359]]
  ]) {
    const m=modelFor(p)
    const feet=surfaces(m.root).map(/** @param {THREE.SkinnedMesh} mesh */ mesh=>{
      const boot=bootGeometry(mesh,'right')
      return {boot,probe:soleProbe(mesh,boot)}
    })
    assert.equal(feet.length,2)
    const hz=60/(to[0]-from[0])
    let previous
    for (const row of [from,to]) {
      const [poseTick,x,z,vx,vz,stride]=row
      const after=row===to
      Object.assign(p,{pos:{x,z},vel:{x:vx,z:vz},facing:{x:-.999935,z:-.011429},
        balance:after ? .459503 : .413985,stride,recovery:0})
      s.tick=after?2256:2250
      s.possession=after?null:0
      s.lastTouch=after?pass:dribble
      s.events=(after?[dribble,pass]:[dribble]).map(h=>({...h,id:'kick'+h.tick,type:'kick'}))
      s.ball.pos=after?{x:-.057617,y:.11,z:1.671097}:{x:-.320381,y:.11,z:1.684184}
      s.ball.vel=after?{x:8.566190,y:0,z:-.021235}:{x:.285534,y:0,z:-.196176}
      m.draw(s,hz,{poseTick},p)
      const foot=m.joints.rightFoot.getWorldPosition(vector())
      if (previous) assert.ok(foot.distanceTo(previous)<.035,JSON.stringify({poseTick,previous,foot}))
      for (const {boot,probe} of feet) {
        boot.draw()
        const {heel,fore}=probe()
        assert.ok(Math.max(heel.minMm,fore.minMm)<1)
      }
      previous=foot
    }
    m.dispose()
  }
})

test('confirmed replay retains the same-foot loft landing through seek and live restore',()=>{
  const frames=landingFrames(false)
  const p=frames[0].players[0]
  const model=modelFor(p), live=modelFor(p), confirmed=modelFor(p)
  try {
    const poses=new Map()
    for (const s of frames) {
      confirmed.draw(s,60,{tickFraction:1},s.players[0])
      poses.set(s.tick,rigPose(confirmed))
      if (s.tick<=5236) for (const m of [model,live]) m.draw(s,60,{poseTick:s.tick-3},s.players[0])
    }
    for (const s of [...frames,...frames.slice(-7)]) {
      model.draw(s,60,{replay:true,tickFraction:1},s.players[0])
      assert.deepEqual(rigPose(model),poses.get(s.tick))
    }
    for (const s of frames.filter(s=>s.tick>5236)) {
      for (const m of [model,live]) m.draw(s,60,{poseTick:s.tick-3},s.players[0])
      assert.deepEqual(rigPose(model),rigPose(live))
    }
  } finally { model.dispose();live.dispose();confirmed.dispose() }
})

/** @param {import('../contracts/index.mjs').State} s @param {string} id */
function landingActor(s,id) {
  const p = s.players.find(q=>q.id===id)
  if (!p) throw Error('missing receiver '+id)
  return p
}

// Keep the full approach. A cold start just before a lift changes the plant
// selected by the gait solver, even when the pass itself is identical.
for (const [seed,home,away,id,at] of /** @type {const} */ ([
  [121,'KSR','VQT','VQT-mek',3515],
  [302,'BWF','OSC','OSC-ren',2657]
])) test(id+' retains the visible pivot when the support lifts between draws',async ()=>{
  const {createPractice}=await import('../integration/practice.mjs')
  const {command,xy}=await import('../sim-qa/support.mjs')
  const {bootGeometry}=await import('../sim-qa/boot-contacts.mjs')
  const {soleProbe}=await import('../sim-qa/stance.mjs')
  const game=createPractice({mode:'offline',seed,clubs:[home,away]})
  const s=game.getState()
  const club=clubs.find(c=>c.id===away)
  if (!club) throw Error('missing club')
  // Render the same input at 15 Hz, then test a three-tick replay and a
  // dropped draw. Limits allow the measured turn of the sole around the heel.
  const routes=seed===121
    ? [[4,4,0,70,10],[3,3,120,100,75],[1,3,0,120,45],[2,4,0,90,20]]
    : [[4,4,0,115,35],[3,3,120,70,35]]
  const views=routes.map(([interval,gap,history,soleLimit,heelLimit])=>{
    const model=modelFor(landingActor(s,id),club)
    const boots=surfaces(model.root).map(/** @param {THREE.SkinnedMesh} mesh */ mesh=>{
      const boot=bootGeometry(mesh,'left')
      return {boot,probe:soleProbe(mesh,boot)}
    })
    return {interval,gap,history,soleLimit,heelLimit,model,boots,patches:new Map()}
  })
  const finish=at+1
  const full=modelFor(landingActor(s,id),club)
  const lift=surfaces(full.root).map(/** @param {THREE.SkinnedMesh} mesh */ mesh=>bootGeometry(mesh,'left'))
  let clearance=0
  try {
    for(let i=1;i<=finish;i++) {
      const restart=s.restart?.team===0
      game.step(command(s,0,{assist:.5,aim:restart && seed===121 ? xy(s.attack[0]) : xy(),
        ...restart && {action:'pass',edge:'release',held:.1}}))
      const p=landingActor(s,id)
      const before=full.joints.leftFoot.getWorldPosition(vector())
      const knee=full.joints.leftLeg.quaternion.clone()
      full.draw(s,60,{tickFraction:1},p)
      if (i>=at-2) assert.ok(knee.angleTo(full.joints.leftLeg.quaternion)<.8)
      if (i===at) {
        assert.equal(s.lastTouch?.tick,i)
        assert.equal(s.lastTouch?.playerId,id)
        assert.equal(s.lastTouch?.foot,'R')
        for (const mesh of surfaces(full.root)) close(bootDistance(mesh,'right',s.lastTouch.pos),.11,.01)
      }
      if (i>=at-2 && i<=at) {
        let low=Infinity
        for (const boot of lift) {
          boot.draw()
          low=Math.min(low,boot.clearanceMm())
        }
        if (i<at) clearance=Math.max(clearance,low)
        // The airborne foot can follow through before it takes weight.
        if (i===at && seed===121) {
          assert.ok(low>20)
          assert.ok(before.distanceTo(full.joints.leftFoot.getWorldPosition(vector()))<.15)
        }
      }
      for(const {model,interval,gap,history,boots,patches} of views) {
        if ((finish-i)%interval || (history && i<at-history) || (i>finish-gap && i<finish)) continue
        model.draw(s,60/interval,{tickFraction:1,replay:!!history},p)
        if (i!==finish-gap && i!==finish) continue
        for(const [index,{boot,probe}] of boots.entries()) {
          boot.draw()
          patches.set(i+':'+index,probe())
        }
      }
    }
    assert.ok(clearance>20,'the support must genuinely unload at full cadence')
    for(const {interval,gap,boots,patches,soleLimit,heelLimit} of views) {
      for (let j=0;j<boots.length;j++) {
        const before=patches.get((finish-gap)+':'+j), after=patches.get(finish+':'+j)
        let travel=0
        for(const part of ['heel','fore']) {
          assert.ok(Math.max(before[part].minMm,after[part].minMm)<1)
          for(const [k,v] of before[part].vertices.entries()) {
            const w=after[part].vertices[k]
            travel=Math.max(travel,1000*Math.hypot(w.x-v.x,w.z-v.z))
          }
        }
        const heel=1000*Math.hypot(before.heel.x-after.heel.x,before.heel.z-after.heel.z)
        assert.ok(travel<soleLimit && heel<heelLimit,JSON.stringify({id,interval,gap,travel,heel}))
      }
    }
  } finally { full.dispose();for(const view of views) view.model.dispose() }
})

test('Osk replay preserves a released swing and rejects a farther landing on the offset stream',async ()=>{
  const {create,step}=await import('../integration/simulation.mjs')
  const {command}=await import('../sim-qa/support.mjs')
  const s=create({matchId:'live',seed:42,clubs:['CBA','VGR'],lineups:undefined,room:undefined,settings:undefined})
  const id='CBA-osk'
  const schedule=[
    {pass:[182,451,468,484,498,779,1952],through:[1282,1516,2249],loft:[1125]},
    {loft:[303,587,808,1754,2007],pass:[432],through:[1467]}
  ]
  const models=[0,1,2].map(()=>modelFor(landingActor(s,id)))
  const tail=[]
  const steps=[0,0,0]
  try {
    for(let i=1;i<=2262;i++) {
      const inputs=schedule.map((actions,team)=>{
        const c=command(s,team)
        for(const [action,ticks] of Object.entries(actions)) for(const start of ticks) {
          const age=i-start
          if (age>=0 && age<=6) Object.assign(c,{action,held:age/60,
            edge:age===0?'press':age===6?'release':'hold'})
        }
        return c
      })
      step(s,inputs,[true,true])
      if (i===2248 || i===2255) {
        assert.equal(s.lastTouch?.playerId,id)
        assert.equal(s.lastTouch?.tick,i)
        assert.equal(s.lastTouch?.kind,i===2248?'dribble':'through')
        assert.equal(s.lastTouch?.foot,'L')
      }
      const m=models[i%3]
      const prev=m.joints.rightFoot.getWorldPosition(vector())
      m.draw(s,20,{replay:true,tickFraction:1},landingActor(s,id))
      if (i>=2255 && i<=2257) {
        steps[i%3]=prev.distanceTo(m.joints.rightFoot.getWorldPosition(vector()))
      }
      if (i>=2238 && i%3===2) tail.push({frame:structuredClone(s),pose:rigPose(m)})
    }
    // The regular and +1 phases show a swing. On +2 the prior ankle
    // is already much closer to the eventual support.
    assert.ok(steps[0]>.04 && steps[0]<.09 && steps[1]>.10 && steps[1]<.16 && steps[2]<.035,
      JSON.stringify(steps))
    const m=models[2],fresh=models[0]
    for(const {frame,pose} of [...tail.slice().reverse(),...tail]) {
      for(let retry=0;retry<2;retry++) {
        m.draw(frame,20,{replay:true,tickFraction:1},landingActor(frame,id))
        assert.deepEqual(rigPose(m),pose)
      }
    }
    for(const {frame} of tail) {
      frame.matchId='new-clip'
      for (const model of [m,fresh]) model.draw(frame,20,{replay:true,tickFraction:1},landingActor(frame,id))
      assert.deepEqual(rigPose(m),rigPose(fresh))
    }
  } finally {for(const m of models)m.dispose()}
})

test('a same-foot release leaves the outgoing ball lane clear of the support',async ()=>{
  const {createPractice}=await import('../integration/practice.mjs')
  const {command,xy}=await import('../sim-qa/support.mjs')
  const game=createPractice({mode:'offline',seed:513,clubs:['VGR','CBA']})
  const s=game.getState()
  const id='CBA-ban'
  const m=modelFor(landingActor(s,id),clubs[0])
  try {
    for(let i=1;i<=2682;i++) {
      game.step(command(s,0,{assist:.5,aim:xy(),...s.restart?.team===0 &&
        {action:'pass',edge:'release',held:.18,aim:xy(s.attack[0],.18907516657198842)}}))
      if(i%3===0) m.draw(s,20,{tickFraction:1},landingActor(s,id))
    }
    assert.equal(s.lastTouch?.tick,2681)
    assert.equal(s.lastTouch?.playerId,id)
    assert.equal(s.lastTouch?.foot,'R')
    for(const mesh of surfaces(m.root)) assert.ok(bootDistance(mesh,'left',s.ball.pos)>.11)
  } finally {m.dispose()}
})

test('an opposite-foot exchange retains its own landing across a skipped dribble', () => {
  const frames = landingFrames(true)
  const m = modelFor(frames[0].players[0])
  for (const s of frames) if (s.tick%2===0) {
    const before = m.joints.rightFoot.getWorldPosition(vector())
    m.draw(s,30,{tickFraction:1},s.players[0])
    if (s.tick===5154) {
      const after = m.joints.rightFoot.getWorldPosition(vector())
      // A new anchor behind the dribbling foot reverses the landing.
      // Compare with the original exchange across these two samples.
      assert.ok(after.x>before.x && after.distanceTo(before)<.06)
    }
  }
  m.dispose()
})

function skinGap(mesh, part, point) {
  const v = vector()
  const { position, skinIndex } = mesh.geometry.attributes
  let min = Infinity
  for (let i = 0; i < position.count; i++) {
    if (!part.includes(mesh.skeleton.bones[skinIndex.getX(i)].name)) continue
    mesh.getVertexPosition(i,v).applyMatrix4(mesh.matrixWorld)
    min = Math.min(min,v.distanceTo(point))
  }
  return min
}

test('B02 surface warp, C04 anatomical side and central CBA-sar reception, both attack directions', async t => {
  const { matchFactory } = await import('../sim-qa/match.mjs')
  const { place, launch, xyz, xy } = await import('../sim-qa/support.mjs')
  const make = await matchFactory(42)
  for (const hz of [30,60,120]) {
    let error = 0, slip = 0, step = 0, angle = 0
    for (const dir of [-1,1]) for (const side of [-1,0,1]) for (const moving of [false,true]) {
      const { s, runner, tick } = make()
      const p = side ? runner : s.players.find(q => q.id === 'CBA-sar')
      place(p,0,0)
      p.facing.x = dir
      s.attack = [dir,-dir]
      s.selected[0] = s.nextSelected[0] = p.id
      const impact = moving ? 21 : 1
      launch(s, xyz((moving ? 3.468 : .58)*dir,.11,-.13*side*dir), xyz(moving ? -8*dir : 0))
      const model = modelFor(p)
      const {root, joints} = model
      const name = side < 0 ? 'right' : 'left'
      const free = joints[name+'Foot']
      const standing = joints[side < 0 ? 'leftFoot' : 'rightFoot']
      let anchor, old
      for (let i = 0; i <= impact+25; i++) {
        if (i) tick({move:xy(moving ? dir*.36 : 0), aim:xy(dir),
          ...(i === impact ? {action:'pass',edge:'release',held:.4} : {})})
        if (i < impact) assert.equal(s.lastTouch,null)
        if (hz === 30 && i && i%2 === 0) continue
        const copy = structuredClone(s)
        model.draw(s,hz)
        assert.deepEqual(s,copy)
        const pose = anglesOf(joints)
        const feet = [free,standing].map(b => b.getWorldPosition(vector()))
        if (old) {
          const elapsed = i-old.tick
          step = Math.max(step, ...feet.map((v,k) => v.distanceTo(old.feet[k])/elapsed))
          angle = Math.max(angle, angularStep(pose,old.pose)/elapsed)
        }
        old = { pose, feet, tick:i }
        if (i < impact) anchor = feet[1]
        if (i >= impact && i <= impact+(moving ? 5 : 7)) slip = Math.max(slip, anchor.distanceTo(feet[1]))
        if (i !== impact) continue
        const hit = s.lastTouch
        assert.equal(hit.kind,'pass')
        assert.equal(hit.foot,side < 0 ? 'R' : 'L')
        if (moving) close(hit.t,side ? .35846 : .37848,.0001)
        const part = [name+'Toe', name+'Foot']
        for (const mesh of surfaces(root)) {
          error = Math.max(error,Math.abs(skinGap(mesh,part,hit.pos)-.11),
            skinGap(mesh,part,hit.contactPoint))
        }
      }
      model.dispose()
    }
    t.diagnostic(`${hz} Hz, 12 passes, surface error ${(error*1000).toFixed(3)} mm, support drift ${(slip*1000).toFixed(3)} mm, peak per tick ${step.toFixed(3)} m / ${angle.toFixed(3)} rad`)
    assert.ok(error < .005 && slip < .000001 && step < .25 && angle < .56)
  }
})

test('C08 dive uses the leading glove on each side, including skipped and repeated ticks', async t => {
  const { matchFactory } = await import('../sim-qa/match.mjs')
  const { place, launch, xyz } = await import('../sim-qa/support.mjs')
  const make = await matchFactory(20260064)
  for (const hz of [30,60,120]) {
    let error = 0, step = 0, angle = 0
    for (const z of [-1.5,1.5,-3.25,3.25]) {
      const { s, teams, tick } = make()
      const p = place(teams[1].find(q => q.position === 'GK'),51,0)
      s.selected[1] = p.id
      launch(s,xyz(40,1,z),xyz(27,2))
      const model = modelFor(p)
      const {root,joints} = model
      const name = z > 0 ? 'left' : 'right'
      const hand = joints[name+'Hand']
      const reachable = Math.abs(z) < 2
      let old
      for (let i = 0; i <= (reachable ? 58 : 31); i++) {
        if (i) tick()
        if (hz === 30 && i && !(i%2)) continue
        const copy = structuredClone(s)
        model.draw(s,hz)
        assert.deepEqual(s,copy)
        close(root.position.distanceTo({...p.pos,y:0}),0)
        const wrist = hand.getWorldPosition(vector())
        const pose = anglesOf(joints)
        if (old && reachable) {
          step = Math.max(step,wrist.distanceTo(old.wrist)/(i-old.tick))
          angle = Math.max(angle,angularStep(old.pose,pose)/(i-old.tick))
        }
        old = {wrist,pose,tick:i}
        if (i === 25) {
          if (reachable) {
            assert.equal(s.lastTouch?.kind,'parry')
            for (const mesh of surfaces(root)) {
              error = Math.max(error,Math.abs(skinGap(mesh,[hand.name],s.lastTouch.pos)-.11))
            }
          } else {
            assert.ok(!s.lastTouch?.save)
            for (const mesh of surfaces(root)) assert.ok(skinGap(mesh,[hand.name],s.ball.pos) > .5)
          }
        }
      }
      if (reachable) assert.ok(joints.hips.position.y > .83)
      else assert.deepEqual(s.score,[1,0])
      model.dispose()
    }
    t.diagnostic(`${hz} Hz, leading glove error ${(error*1000).toFixed(2)} mm, peak wrist step ${step.toFixed(3)} m / joint step ${angle.toFixed(3)} rad per tick`)
    assert.ok(error < .015 && step < .26 && angle < .6)
  }
})

test('pose search selects distinct movement families and inertializes transitions', async () => {
  const {createMatcher} = await import('../motion/matching.mjs')
  const root = new THREE.Group()
  const legs = [1,-1].map(sign => ({target:{x:sign*.12,y:.08,z:0},reach:.85,sole:.08}))
  const match = createMatcher()
  for (const [family,x,z,accel,turn] of [
    ['idle',0,0,0,0], ['start',0,1.6,7,0], ['walk',0,1.6,0,0],
    ['run',0,4.8,0,0], ['sprint',0,8.6,0,0], ['brake',0,5,-10,0],
    ['backpedal',0,-2.5,0,0], ['lateral',-2.8,0,0,0], ['turn',0,0,0,8], ['cut',-3,3,-7,5]
  ]) {
    const pose = match(root,legs,.33,.2,x,z,accel,turn,DT,false)
    assert.equal(pose.name,family)
    for (const channel of [...pose.left,...pose.right,pose.pump,pose.pitch]) assert.ok(Number.isFinite(channel))
  }
  const atSprint = reset => match(root,legs,.6,.18,0,8.6,0,0,DT,reset).left[1]
  const transition = atSprint(false)
  const fresh = atSprint(true)
  assert.ok(fresh > .4 && transition < fresh*.6)
})

test('height-classified foot and toe plants through B03 starts, reversal, pivot, shuffle and stop', t => {
  for (const hz of [30,60,120]) {
    const {motion,s,p,height,at,joints} = scene(t)
    const counts = [0,0], slip = [0,0]
    let old, peak = 0, angle = 0
    for (let i = 0; i < 470; i++) {
      const move = {x:i<120 ? 1 : i<265 ? -1 : 0, z:i>=342 && i<423 ? 1 : 0}
      if (i) movePlayer(p,{move,sprint:true,shield:i>=310,aim:{x:1,z:0}},{dt:DT})
      s.tick++
      if (hz === 30 && i%2) continue
      motion.update(p,s,1/hz)
      if (hz === 120) motion.update(p,s,1/hz)
      const feet = ['left','right'].map(name => {
        const foot = at(name+'Foot'), toe = at(name+'Toe')
        const flat = Math.abs(foot.y-.045*height)<.0001 && Math.abs(toe.y-.02*height)<.0001
        return {foot,toe,flat}
      })
      const pose = anglesOf(joints)
      if (old) {
        const elapsed = i-old.tick
        angle = Math.max(angle,angularStep(old.pose,pose)/elapsed)
        feet.forEach(({foot,toe,flat},k) => {
          const prior = old.feet[k]
          const travel = foot.distanceTo(prior.foot)
          peak = Math.max(peak,travel/elapsed)
          if (flat && prior.flat && Math.hypot(p.vel.x,p.vel.z)>.05) {
            counts[k]++
            slip[k] = Math.max(slip[k],travel,toe.distanceTo(prior.toe))
          }
        })
      }
      old = {tick:i,feet,pose}
    }
    t.diagnostic(`${hz} Hz, L/R ${counts.join('/')} plants, worst ankle/toe drift ${slip.map(v => (1000*v).toFixed(3)).join('/')} mm, peak step ${peak.toFixed(3)} m / ${angle.toFixed(3)} rad per tick`)
    assert.ok(Math.min(...counts)>25 && Math.max(...slip)<.001 && peak<.25 && angle<.55)
  }
})

test('C05 miss evidence cannot warp a boot to the tackle point', t => {
  const miss = scene(t), control = scene(t)
  for (const model of [miss,control]) model.frame()
  const {p,s} = miss
  s.events.push({id:'c05:miss',tick:s.tick+1,playerId:p.id,type:'tackle',kind:'tackle',
    outcome:'miss',pos:{x:.69,z:-.15},t:.4})
  for (let i=0; i<20; i++) {
    miss.frame()
    control.frame()
    for (const name of ['leftFoot','rightFoot']) close(miss.at(name).distanceTo(control.at(name)),0)
  }
  assert.equal(s.lastTouch,null)
})

test('low left parry at tick 183 with supplied C08 intercept and fractional touch', t => {
  for (const hz of [30,60,120]) {
    const s = samples().live
    const p = s.players.find(q => q.id === 'VGR-ave')
    const model = modelFor(p)
    t.after(() => model.dispose())
    let before, step = 0, gap = 0
    // Isolate the capture from changes in earlier AI decisions. Interpolate
    // the approach to the recorded root and glove midpoint at impact.
    const ball = {x:47.524361,y:.318684,z:6.151132}
    for (let tick = 165; tick <= 205; tick++) {
      const dt = tick-183
      if (hz === 30 && !(tick%2)) continue
      s.tick = tick
      p.pos = {x:48.121634,z:5.090473+.046*dt}
      p.vel = {x:0,z:2.76}
      p.stride = (.85+.0215*dt)%1
      p.facing = {x:-.55,z:Math.sqrt(1-.55**2)}
      p.keeper = {mode:tick<173 ? 'reach' : tick<=183 ? 'dive' : 'recover',sign:-1,
        hand:{x:-.42,y:.314628,z:Math.min(.96,5.886915-p.pos.z)},
        target:dt<0 ? {x:48.13111,y:.31463,z:5.8224,t:.22917-(tick-173)/60} : null}
      s.ball.pos = {...ball,x:ball.x+.22*dt}
      if (!dt) s.lastTouch = {tick,t:.922962,pos:ball,playerId:p.id,kind:'parry',save:true}
      model.draw(s,hz)
      const now = model.joints.leftHand.getWorldPosition(vector())
      if (before) step = Math.max(step,now.distanceTo(before)/(hz===30 ? 2 : 1))
      before = now
      if (!dt) {
        for (const mesh of surfaces(model.root)) {
          gap = Math.max(gap,Math.abs(skinGap(mesh,['leftHand'],ball)-.11))
          assert.ok(surfaceHeight(mesh)>-.001)
        }
      }
    }
    t.diagnostic(`${hz} Hz, low parry error ${(gap*1000).toFixed(2)} mm, peak wrist step ${step.toFixed(3)} m per tick`)
    assert.ok(gap < .015 && step < .26)
  }
})

// A wrist can stay inside the travel bound even when a rotating glove tip
// does not. Track the same weighted vertices on both meshes through the save.
function gloveProbe(mesh) {
  const {skinIndex, skinWeight} = mesh.geometry.attributes
  const samples = []
  for (let i = 0; i < skinIndex.count; i++) {
    for (let j = 0; j < skinIndex.itemSize; j++) {
      if (!skinWeight.getComponent(i,j)) continue
      const bone = mesh.skeleton.bones[skinIndex.getComponent(i,j)]
      if (!bone.name.endsWith('Hand')) continue
      samples.push({i,previous:vector()})
      break
    }
  }
  assert.ok(samples.length > 0)
  const v = vector()
  let last
  return tick => {
    let peak = 0
    for (const {i,previous} of samples) {
      mesh.getVertexPosition(i,v).applyMatrix4(mesh.matrixWorld)
      if (last !== undefined) peak = Math.max(peak,v.distanceTo(previous)/(tick-last))
      previous.copy(v)
    }
    last = tick
    return peak
  }
}

test('live curved shot keeps both skinned gloves continuous through the left parry', async t => {
  const {playCurvedShot} = await import('../sim-qa/opening.mjs')
  for (const hz of [30,60,120]) {
    let model, probes, impact
    const frames = []
    const {save} = await playCurvedShot(42,(_,s) => {
      if (hz === 30 && !(s.tick%2)) return
      const p = s.players.find(q => q.id === 'VGR-ave')
      if (!model) {
        model = modelFor(p)
        probes = surfaces(model.root).map(gloveProbe)
        t.after(() => model.dispose())
      }
      model.draw(s,hz)
      const steps = probes.map(probe => probe(s.tick))
      frames.push({tick:s.tick,steps})
      if (s.lastTouch?.tick === s.tick && s.lastTouch.save) {
        const point = s.lastTouch.pos
        impact = surfaces(model.root).map(mesh => {
          const left = skinGap(mesh,['leftHand'],point)
          assert.ok(left < skinGap(mesh,['rightHand'],point))
          return left-.11
        })
      }
    })
    assert.equal(save?.kind,'parry')
    assert.ok(impact && impact.every(gap => Math.abs(gap) <= .025))
    const near = frames.filter(f => f.tick >= save.tick-4 && f.tick <= save.tick)
    const peaks = probes.map((_,k) => Math.max(...near.map(f => f.steps[k])))
    t.diagnostic(`${hz} Hz, parry ${save.tick}, gap ${impact.map(x=>x.toFixed(5))} m, peak glove step ${peaks.map(x=>x.toFixed(5))} m/tick`)
    assert.ok(peaks.every(step => step <= .26))
  }
})

async function replayGoal() {
  const {createPractice} = await import('../integration/practice.mjs')
  const {step} = await import('../integration/simulation.mjs')
  const {command} = await import('../sim-qa/support.mjs')
  const {playOpeningGoal} = await import('../sim-qa/opening.mjs')
  const {createReplay} = await import('../replay/index.mjs')
  const {encodeSnapshot,createSync} = await import('../sync/index.mjs')
  const commands = []
  await playOpeningGoal(42,(c,s) => { commands[s.tick] = structuredClone(c) })
  const s = createPractice({seed:42}).getState()
  const replay = createReplay({seat:0,send:assert.fail})
  let now, base
  const sync = createSync({seat:0,send:assert.fail,now:()=>now})
  const live = [], clip = [], resume = []
  for (let i=1; i<=362; i++) {
    const away = i===135 || i===136 ? command(s,1,{
      action:'slide', edge:i===135 ? 'press' : 'release', held:(i-135)*DT,
      move:{x:0,z:-1}, aim:{x:0,z:-1}, sprint:true
    }) : null
    const phase = s.phase
    step(s,[commands[i] ?? command(s,0),away],[true,!!away])
    if (i%3 && phase===s.phase && i<357) continue
    now = i*1000/60
    assert.ok(sync.receive(encodeSnapshot(s,base,i,now)))
    base = structuredClone(s)
    // Let C01's interpolation cursor reach the packet time.
    const frame = sync.sample(now+100)
    if (i>=33 && i<=181) live.push(frame)
    if (i>=357) resume.push(frame)
    if (i<=264) replay.record(frame)
  }
  assert.equal(live.at(-1).phase,'goal')
  assert.ok(s.events.some(e => e.type==='net' && e.tick===187))
  replay.sample(0)
  for (let tick=33; tick<=264; tick++) {
    if (tick%3 && tick!==181) continue
    // First 118 approach ticks play at double speed in this C16 clip.
    const elapsed = tick-33
    const frame = replay.sample((elapsed-Math.min(elapsed,118)/2)*1000/60+.001)
    assert.equal(frame.tick,tick)
    clip.push(frame)
  }
  sync.dispose()
  replay.dispose()
  return {live,clip,resume}
}

function rigPose(model) {
  return [model.root,...Object.values(model.joints)].flatMap(j => j.matrixWorld.toArray())
}

test('C01 and C16 rewind 180 to 165, continue through the goal, then resume isolated live motion', async t => {
  const {live,clip,resume} = await replayGoal()
  const original = JSON.stringify({live,clip,resume})
  for (const id of ['VGR-ave','CBA-orl','VGR-ven']) {
    const actor = s => s.players.find(p => p.id===id)
    const make = () => modelFor(actor(live[0]))
    const seek = make(), straight = make(), liveOnly = make()
    t.after(() => { seek.dispose(); straight.dispose(); liveOnly.dispose() })
    const draw = (model,s,replay) => {
      model.draw(s,60,replay===undefined ? undefined : {replay},actor(s))
      return rigPose(model)
    }
    for (const s of live) {
      draw(seek,s)
      draw(straight,s)
      draw(liveOnly,s)
    }
    const expected = new Map()
    for (const s of clip) {
      const pose = draw(straight,s,true)
      expected.set(s.tick,pose)
      assert.deepEqual(draw(seek,s,true),pose)
      if (s.tick===180) {
        for (const f of clip.filter(f => f.tick>=165 && f.tick<=180)) {
          assert.deepEqual(draw(seek,structuredClone(f),true),expected.get(f.tick))
        }
        // Jump directly out of the cached portion into the next new sample.
        assert.deepEqual(draw(seek,clip.find(f => f.tick===165),true),expected.get(165))
      }
    }
    for (const s of resume) {
      const pose = draw(liveOnly,s)
      assert.deepEqual(draw(seek,s,false),pose)
      assert.deepEqual(draw(straight,s),pose)
    }
  }
  assert.equal(JSON.stringify({live,clip,resume}),original)
})

test('in-place replay corrections rebuild history, isolate clips and restore a paused live rig', t => {
  const s = samples().live
  const p = s.players[9]
  const model = modelFor(p), reference = modelFor(p), clean = modelFor(p)
  t.after(() => { model.dispose(); reference.dispose(); clean.dispose() })
  const draw = (m,replay=true) => {
    m.draw(s,60,{replay})
    return rigPose(m)
  }
  const live = structuredClone(s)
  const paused = draw(model,false)
  for (let i=0; i<15; i++) {
    s.tick++
    movePlayer(p,{move:{x:1,z:0},sprint:true},{dt:DT})
    draw(model)
    if (i<14) draw(reference)
  }
  const prior = draw(model)
  // Same tick, stride, heading and position. Only the contact changed.
  s.lastTouch = {tick:s.tick,kind:'pass',foot:'L',playerId:p.id,t:.25,
    pos:{x:p.pos.x+.59,y:.11,z:p.pos.z-.13}}
  const hit = draw(model)
  assert.notDeepEqual(hit,prior)
  assert.deepEqual(hit,draw(reference))
  for (let i=0; i<12; i++) {
    s.tick++
    movePlayer(p,{move:{x:1,z:0}},{dt:DT})
    assert.deepEqual(draw(model),draw(reference))
  }
  model.draw(live,60,undefined,live.players[9])
  assert.deepEqual(rigPose(model),paused)
  assert.deepEqual(draw(model),draw(clean))
})

test('practice slide keeps the contact, clears the standing player and rises over the brake foot', async t => {
  const { playPracticeSlide } = await import('../sim-qa/opening.mjs')
  const runs = [30,60,120].flatMap(hz => [1,-1].map(dir => ({hz,dir})))
  let peak = 0, step = 0, gap = 0, drift = 0, lowest = Infinity
  await playPracticeSlide(42,(_,s) => {
    if (s.tick > 155) return
    const rotated = structuredClone(s)
    function turn(v) {
      if (v) { v.x *= -1; v.z *= -1 }
    }
    for (const p of rotated.players) {
      turn(p.pos)
      turn(p.vel)
      turn(p.facing)
      if (p.impact) { p.impact.dx *= -1; p.impact.dz *= -1 }
    }
    turn(rotated.ball.pos)
    turn(rotated.ball.vel)
    for (const e of [...rotated.events,rotated.lastTouch]) {
      turn(e?.pos)
      turn(e?.contactPoint)
    }
    for (const r of runs) {
      const {hz,dir} = r
      if (hz === 30 && s.tick % 2 === 0) continue
      const state = dir === 1 ? s : rotated
      const p = state.players.find(q => q.id === 'CBA-sar')
      if (!r.model) {
        r.model = modelFor(p)
        t.after(() => r.model.dispose())
      }
      const {joints,root} = r.model
      const old = anglesOf(joints)
      const y = joints.hips.position.y
      r.model.draw(state,hz,{replay:true},p)
      if (s.tick === 95 || s.tick === 96) {
        assert.equal(p.impact.kind,'pressure')
        assert.ok(joints.hips.position.y<.83,'load the brace before leaving the feet')
        for (const mesh of surfaces(root)) {
          const gap = skinGap(mesh,['rightFoot','rightToe'],vector().copy(state.ball.pos))-.11
          assert.ok(gap > 0,'free boot entered the blocked ball before the slide')
        }
      }
      if (s.tick < 97) continue
      const at = name => joints[name].getWorldPosition(vector())
      const hip = at('hips')
      close(root.position.x,p.pos.x)
      close(root.position.z,p.pos.z)
      if (s.tick === 97) {
        assert.ok(hip.y<.84,'retain the brace through contact')
        assert.equal(state.lastTouch.kind,'slide')
        const point = vector().copy(state.lastTouch.pos)
        for (const mesh of surfaces(root)) {
          gap = Math.max(gap,Math.abs(skinGap(mesh,['rightFoot','rightToe'],point)-.11))
        }
      }
      if (s.tick > 97 && hz !== 30) {
        step = Math.max(step,Math.abs(y-hip.y))
        peak = Math.max(peak,angularStep(old,anglesOf(joints)))
      }
      if (s.tick === 104) assert.ok(hip.y < .60)
      if (s.tick === 111) {
        assert.ok(hip.y < .24)
        assert.ok(at('rightFoot').distanceTo(hip) > .76)
        assert.ok(at('leftFoot').distanceTo(hip) < .42)
      }
      if (s.tick === 135) r.brace = at('leftToe')
      if (s.tick >= 135 && s.tick <= 141) {
        const toe = at('leftToe')
        drift = Math.max(drift,Math.hypot(toe.x-r.brace.x,toe.z-r.brace.z))
      }
      if (s.tick === 155) assert.ok(hip.y > .81)
      lowest = Math.min(lowest,hip.y)
    }
  })
  t.diagnostic(`slide contact error ${gap.toFixed(5)} m, lowest hip ${lowest.toFixed(3)} m, peak hip step ${step.toFixed(3)} m, joint ${peak.toFixed(3)} rad, braking drift ${drift.toFixed(3)} m`)
  assert.ok(step < .13 && peak < .65)
  assert.ok(gap < .001 && drift < 1e-6)
})

test('practice slide has no triangle crossings in either B10 detail level', {
  skip: !existsSync(new URL('../sim-qa/slide.mjs', import.meta.url))
}, async () => {
  const { scanSlide } = await import('../sim-qa/slide.mjs')
  const { frames,onset,recovered } = await scanSlide(42)
  assert.equal(frames.length,recovered-onset+1)
  for (const f of frames) {
    for (const level of ['close','broadcast']) {
      assert.equal(f[level].intersections,0,level+' at '+f.tick)
    }
  }
})

test('cutback run meets all accepted dribble and reverse kick surfaces on the numbered tick', async t => {
  const { scanBootContacts } = await import('../sim-qa/boot-contacts.mjs')
  for (const seed of [42,20260054]) {
    const { contacts,goalTick } = await scanBootContacts(seed)
    assert.equal(goalTick,415)
    assert.equal(contacts.length,13)
    let gap = 0, point = 0, estimate = 0
    for (const {hit,close,broadcast} of contacts) {
      // The dribble collider has no wire foot. Inspect the anatomical
      // side of the approach even if the other boot is closer to the ball.
      const side = hit.foot ?? (hit.playerId === 'CBA-orl' ? 'L' : 'R')
      for (const level of [close,broadcast]) {
        const sample = level[side]
        gap = Math.max(gap,Math.abs(sample.gapMm))
        point = Math.max(point,sample.pointDistanceMm)
        estimate = Math.max(estimate,Math.abs(sample.estimatedGapMm))
        assert.ok(Math.abs(sample.gapMm) < 10 && sample.pointDistanceMm < 10,
          hit.kind+' '+hit.tick+' '+side)
      }
    }
    assert.ok(estimate < 35, `linear subframe gap ${estimate} mm`)
    t.diagnostic(`seed ${seed}, worst sphere gap ${gap.toFixed(2)} mm, surface point ${point.toFixed(2)} mm, linear estimate ${estimate.toFixed(2)} mm`)
  }
})

test('running touches alternate fixed supports in live play and Pitchside replay', async t => {
  const {createPractice} = await import('../integration/practice.mjs')
  const {playOpening} = await import('../sim-qa/opening.mjs')
  const game = createPractice({seed:20260054})
  const actor = s => s.players.find(q => q.id === 'CBA-orl')
  const initial = game.getState()
  const tracks = [60,120,30].map(hz => {
    const model = modelFor(actor(initial))
    t.after(() => model.dispose())
    return {hz,model,prev:0,levels:surfaces(model.root).map(mesh =>
      ({mesh,air:0,max:0,plants:[0,0],old:[]}))}
  })
  const v = vector()
  function draw(_,s) {
    const p = actor(s), tick = s.tick
    for (const track of tracks) {
      const {hz,model,levels} = track
      const pitch = hz === 30
      if (tick > (pitch ? 265 : 308)) continue
      if (pitch && (tick <= 88 ? tick%11 : tick < 92 || tick%2 !== +(tick >= 109))) continue
      const hips = model.joints.hips.getWorldPosition(vector())
      model.draw(s,pitch ? 60/(tick-track.prev || 1) : hz,{replay:pitch && tick>91},p)
      track.prev = tick
      if (tick < (pitch ? 110 : 150)) continue
      if (tick >= 304) assert.ok(hips.distanceTo(model.joints.hips.getWorldPosition(v)) < .14)
      const feet = ['leftFoot','rightFoot'].map(j=>model.joints[j].getWorldPosition(vector()))
      for (const level of levels) {
        const {mesh,old,plants} = level
        const {position} = mesh.geometry.attributes
        const low = [Infinity,Infinity]
        for (let i=0;i<position.count;i++) {
          if (position.getY(i) > .11) continue
          const k = Number(position.getX(i)<0)
          mesh.getVertexPosition(i,v).applyMatrix4(mesh.matrixWorld)
          low[k] = Math.min(low[k],v.y)
        }
        level.air = Math.min(...low) > .02 ? level.air+1 : 0
        level.max = Math.max(level.air,level.max)
        for (const k of [0,1]) {
          if (low[k] > .001) { old[k] = null; continue }
          if (old[k]) assert.ok(old[k].distanceTo(feet[k]) < 1e-6, 'stance drift at '+tick)
          else plants[k]++
          old[k] = feet[k]
        }
      }
    }
  }
  draw(null,initial)
  await playOpening(game,'cutback',draw)
  for (const {hz,levels} of tracks) for (const {max,plants} of levels) {
    assert.ok(max <= (hz===30 ? 3 : 6), 'flight at '+hz+' Hz lasted '+max+' samples')
    assert.ok(Math.min(...plants) >= 5, 'plant counts '+plants)
  }
})

// A closest point may lie between the coarser broadcast mesh vertices.
function bootDistance(mesh,side,point) {
  const {index,attributes:{skinIndex}} = mesh.geometry
  const bones = mesh.skeleton.bones
  const tri = new THREE.Triangle(), nearest = vector()
  const vertices = new Map()
  for (let i=0;i<skinIndex.count;i++) {
    if (bones[skinIndex.getX(i)].name!==side+'Foot') continue
    const second = bones[skinIndex.getY(i)].name
    if (second===side+'Foot' || second===side+'Toe')
      vertices.set(i,mesh.getVertexPosition(i,vector()).applyMatrix4(mesh.matrixWorld))
  }
  let gap = Infinity
  for (let i=0;i<index.count;i+=3) {
    const a=vertices.get(index.getX(i)), b=vertices.get(index.getX(i+1)), c=vertices.get(index.getX(i+2))
    if (a && b && c)
      gap = Math.min(gap,tri.set(a,b,c).closestPointToPoint(point,nearest).distanceTo(point))
  }
  return gap
}

// Short, post-step extract of a roll from the flank in offline 11v11.
// Position, velocity, facing, stride, then ball position and velocity (XZ).
// Keep the input independent of subsequent changes to AI decisions.
const lateralTrack = [
  [2343,-4.22453,-12.624175,0.365336,-0.34236,0.730933,-0.682449,0.480784,-4.993575,-14.925521,4.560016,5.707963],
  [2344,-4.217677,-12.63059,0.457104,-0.427484,0.732843,-0.680398,0.487531,-4.917771,-14.830635,4.536433,5.678444],
  [2345,-4.209291,-12.638421,0.549229,-0.512222,0.73538,-0.677655,0.495532,-4.84236,-14.736239,4.512942,5.649039],
  [2346,-4.199365,-12.64766,0.641811,-0.596461,0.738556,-0.674193,0.504715,-4.767339,-14.642333,4.489543,5.619749],
  [2347,-4.187892,-12.658298,0.73496,-0.680072,0.742393,-0.669965,0.515014,-4.692708,-14.548913,4.466234,5.590572],
  [2348,-4.174861,-12.670323,0.828795,-0.762912,0.746925,-0.664908,0.526368,-4.618464,-14.45598,4.443015,5.561508],
  [2349,-4.160259,-12.68372,0.923448,-0.844816,0.752199,-0.658936,0.53872,-4.544607,-14.363529,4.419885,5.532555],
  [2350,-4.144071,-12.698474,1.01907,-0.925588,0.75828,-0.65193,0.55202,-4.471134,-14.271561,4.396844,5.503714],
  [2351,-4.12628,-12.714562,1.115828,-1.004994,0.765248,-0.643735,0.566219,-4.398045,-14.180072,4.373891,5.474983],
  [2352,-4.106866,-12.73196,1.213917,-1.08275,0.773213,-0.634146,0.581272,-4.325337,-14.08906,4.351026,5.446362],
  [2353,-4.085804,-12.750637,1.313563,-1.158502,0.782313,-0.622885,0.597138,-4.25301,-13.998525,4.328249,5.41785],
  [2354,-4.063065,-12.770556,1.415027,-1.2318,0.792727,-0.609577,0.613778,-4.181062,-13.908465,4.305557,5.389447],
  [2355,-4.038618,-12.791672,1.518616,-1.302063,0.804684,-0.593704,0.631155,-4.109491,-13.818877,4.282952,5.361151],
  [2356,-4.012424,-12.813926,1.624688,-1.368518,0.818482,-0.574532,0.649234,-4.038296,-13.729759,4.260432,5.332962],
  [2357,-3.986518,-12.837585,1.483995,-1.470573,0.743439,-0.668803,0.667548,-3.967476,-13.641111,4.237997,5.304879],
  [2358,-3.963045,-12.862809,1.332803,-1.556309,0.657186,-0.753728,0.685655,-3.897029,-13.552929,4.215646,5.276901],
  [2359,-3.941774,-12.887648,1.219747,-1.424294,0.560774,-0.827969,0.703169,-3.906526,-13.534929,-0.716337,0.904038],
  [2360,-3.922387,-12.910286,1.106691,-1.292278,0.453522,-0.891245,0.719654,-3.918088,-13.520335,-0.677005,0.854654],
  [2361,-3.904884,-12.930724,0.993634,-1.160263,0.336428,-0.941709,0.73504,-3.929267,-13.506222,-0.664462,0.83882],
  [2362,-3.889266,-12.948961,0.880578,-1.028248,0.210806,-0.977528,0.749249,-3.940237,-13.492374,-0.65194,0.823011],
  [2363,-3.875531,-12.964999,0.767522,-0.896232,0.078308,-0.996929,0.762197,-3.950998,-13.478788,-0.639438,0.807228],
  [2364,-3.863682,-12.978836,0.654466,-0.764217,-0.059046,-0.998255,0.773788,-3.961551,-13.465466,-0.626955,0.791471],
  [2365,-3.853716,-12.990473,0.541409,-0.632202,-0.198857,-0.980029,0.783918,-3.971897,-13.452406,-0.614493,0.775739],
  [2366,-3.845635,-12.999909,0.428353,-0.500186,-0.338329,-0.941028,0.792466,-3.982035,-13.439608,-0.602051,0.760032],
  [2367,-3.839438,-13.007145,0.315297,-0.368171,-0.474279,-0.880374,0.799298,-3.991965,-13.427071,-0.589629,0.74435],
  [2368,-3.835125,-13.012182,0.202241,-0.236156,-0.603144,-0.797632,0.804264,-4.202499,-13.536233,-15.130299,-8.064209],
  [2369,-3.832696,-13.015017,0.089185,-0.104141,-0.721018,-0.692916,0.80719,-4.45414,-13.670354,-15.066531,-8.030221],
  [2370,-3.831967,-13.01747,-0.001672,-0.190238,-0.688094,-0.725622,0.809233,-4.70481,-13.803948,-15.019754,-8.003635],
  [2371,-3.833383,-13.020228,-0.168262,-0.140665,-0.795606,-0.605814,0.811687,-4.954537,-13.937021,-14.947521,-7.965144],
  [2372,-3.837193,-13.022295,-0.288933,-0.107409,-0.88212,-0.471025,0.815052,-5.203063,-14.069454,-14.875658,-7.92685],
]

/** @param {boolean} mirror @param {'receive'|'intercept'|'wide'} route */
function lateralFrames(mirror,route) {
  const sign = mirror ? -1 : 1
  const scene = samples().live
  const actor = scene.players.find(p=>p.id==='VGR-nas')
  if (!actor) throw Error('missing receiver')
  scene.players = [actor]
  scene.events = []
  scene.lastTouch = null
  scene.possession = null
  const abort = lateralTrack.find(row=>row[0]===2355)
  if (!abort) throw Error('missing approach')
  return lateralTrack.map(([tick,x,z,vx,vz,fx,fz,stride,bx,bz,dx,dz])=>{
    scene.tick = tick
    actor.pos = {x,z:sign*z}
    actor.vel = {x:vx,z:sign*vz}
    actor.facing = {x:fx,z:sign*fz}
    actor.stride = (stride+(mirror ? .5 : 0))%1
    actor.balance = 1
    // Identical history up to the visible deflection. Never send a future
    // foot or pass request to the motion graph.
    if (route==='intercept' && tick>2355) {
      dx = -abort[10]
      dz = -abort[11]
      bx = abort[8]+dx*(tick-2355)*DT
      bz = abort[9]+dz*(tick-2355)*DT
      scene.possession = 0
    } else if (route==='wide') {
      dx = abort[10]
      dz = abort[11]
      bx = abort[8]+dx*(tick-2355)*DT+.42
      bz = abort[9]+dz*(tick-2355)*DT-.35
    }
    scene.ball.pos = {x:bx,y:.11,z:sign*bz}
    scene.ball.vel = {x:dx,y:0,z:sign*dz}
    if (route==='receive' && (tick===2359 || tick===2368)) {
      const first = tick===2359
      scene.possession = first ? 1 : null
      scene.lastTouch = {
        tick,playerId:actor.id,team:1,kind:first?'dribble':'through',deliberate:true,save:false,
        foot:first!==mirror?'L':'R',t:first ? .03409679 : .17328224,
        pos:first ? {x:-3.894635,y:.11,z:sign*-13.549933} : {x:-3.993664,y:.11,z:sign*-13.424927},
        contactPoint:first ? {x:-3.905303,y:.11,z:sign*-13.440451} : {x:-3.896596,y:.108080,z:sign*-13.373215}
      }
    }
    return structuredClone(scene)
  })
}

test('lateral reception plants before the roll and transfers support for the pass', () => {
  for (const mirror of [false,true]) {
    const frames = lateralFrames(mirror,'receive')
    const original = JSON.stringify(frames)
    for (const replay of [false,true]) for (const hz of [60,120,30]) for (const phase of hz===30?[0,1]:[0]) {
      const m = modelFor(frames[0].players[0])
      const [near,far] = mirror ? ['right','left'] : ['left','right']
      const foot = (side='left')=>m.joints[side+'Foot'].getWorldPosition(vector())
      const draws = frames.filter(s=>hz!==30 || s.tick%2===phase)
      let contacts = 0, previous = 0
      const poses = new Map()
      for (const s of draws) {
        const before = [foot(near),foot(far)]
        const hit = s.lastTouch?.tick===s.tick ? s.lastTouch : null
        m.draw(s,hz,{replay,tickFraction:hit?.t},s.players[0])
        const steps = [foot(near).distanceTo(before[0]),foot(far).distanceTo(before[1])]
        if (previous>=2353 && s.tick<=2363) assert.ok(steps[1]<1e-6,'opposite plant '+s.tick)
        if (previous>=2366 && s.tick<=2372) assert.ok(steps[0]<1e-6,'transfer '+s.tick)
        if (hit) {
          contacts++
          const side = hit.foot==='L'?'left':'right'
          if (s.tick===2359) assert.ok(steps[0]<.010,'ankle already in range')
          for (const mesh of surfaces(m.root)) {
            close(bootDistance(mesh,side,hit.pos),.11,.010)
            assert.ok(bootDistance(mesh,side,hit.contactPoint)<.010)
          }
          m.draw(s,hz,{replay,tickFraction:1},s.players[0])
        }
        if (s.tick===2359 || s.tick===2360) for (const mesh of surfaces(m.root))
          close(bootDistance(mesh,near,s.ball.pos),.11,s.tick===2359 ? .01 : .025)
        poses.set(s.tick,[foot(near),foot(far)])
        previous = s.tick
      }
      assert.equal(contacts,hz===30?1:2)
      if (replay) for (const s of draws.reverse()) {
        m.draw(s,hz,{replay,tickFraction:s.lastTouch?.tick===s.tick?1:undefined},s.players[0])
        assert.deepEqual([foot(near),foot(far)],poses.get(s.tick))
      }
      m.dispose()
    }
    assert.equal(JSON.stringify(frames),original)
  }
})

test('lateral step needs forward travel, closing distance and a stable heading', async () => {
  const {createLeg} = await import('../motion/legs.mjs')
  const {createLateralReception} = await import('../motion/lateral.mjs')
  const s = samples().live
  s.possession = null
  const p = s.players[0]
  p.pos = {x:0,z:0}
  const model = modelFor(p)
  for (const sign of [-1,1]) {
    // All four rolls enter the control radius from the flank. Standing
    // still, travelling with the roll and rapidly turning need no new plant.
    for (const [speed,vz,spin,load] of [[1.5,0,0,1],[.12,0,0,0],[2,1.7,0,0],[1.5,0,9,0]]) {
      const legs = [createLeg(THREE,model.joints,'left',1),createLeg(THREE,model.joints,'right',-1)]
      const roll = createLateralReception(THREE,model.root,legs)
      s.ball.pos = {x:sign*1.3,y:.11,z:.46}
      s.ball.vel = {x:-sign*7,y:0,z:vz}
      roll.sample(s,p.pos,0,sign*spin,speed,.46,sign*1.3,speed,0,0,DT,true,false,false,null,Infinity)
      assert.equal(roll.limit>0,!!load,JSON.stringify({speed,vz,spin,sign}))
    }
  }
  model.dispose()
})

test('an early support release comes through the turn without a last-frame chase', () => {
  for (const mirror of [false,true]) for (const phase of [.2,.24]) {
    const frames = lateralFrames(mirror,'receive').filter(s=>s.tick%2)
    const m = modelFor(frames[0].players[0])
    const trail = mirror ? m.joints.leftFoot : m.joints.rightFoot
    for (const s of frames) {
      const p = s.players[0]
      // Vary the approach and stride before the first reachable roll.
      const offset = Math.max(0,2350-s.tick)*.02
      p.pos.x -= offset
      p.pos.z += mirror ? -offset : offset
      p.stride = (p.stride+phase)%1
      const before = trail.getWorldPosition(vector())
      m.draw(s,30,{tickFraction:1},p)
      if (s.tick===2359) for (const mesh of surfaces(m.root))
        close(bootDistance(mesh,mirror?'right':'left',s.ball.pos),.11,.01)
      if (s.tick>2359 && s.tick<=2369) {
        const step = trail.getWorldPosition(vector()).distanceTo(before)
        assert.ok(step<.32,JSON.stringify({mirror,phase,tick:s.tick,step}))
      }
    }
    m.dispose()
  }
})

test('lateral reception releases an aborted load and leaves wide rolls and online poses alone', () => {
  for (const mirror of [false,true]) {
    const live = lateralFrames(mirror,'receive')
    const aborted = lateralFrames(mirror,'intercept')
    const wide = lateralFrames(mirror,'wide')
    /** @param {import('../contracts/index.mjs').State} frame */
    const rising = frame=>({...frame,ball:{...frame.ball,vel:{...frame.ball.vel,y:2}}})
    const models = Array.from({length:6},()=>modelFor(live[0].players[0]))
    const [normal,miss,far,farControl,online,onlineControl] = models
    for (const [i,s] of live.entries()) {
      if (s.tick>2365) break
      const b = aborted[i], w = wide[i]
      normal.draw(s,60,{},s.players[0])
      const feet = [miss.joints.leftFoot,miss.joints.rightFoot]
      const prev = feet.map(j=>j.getWorldPosition(vector()))
      miss.draw(b,60,{},b.players[0])
      if (s.tick<=2355) assert.deepEqual(anglesOf(normal.joints),anglesOf(miss.joints))
      if (s.tick===2355) {
        const near = feet[mirror ? 1 : 0]
        const support = feet[mirror ? 0 : 1]
        assert.ok(near.getWorldPosition(vector()).distanceTo(b.ball.pos)<.75,'approach before contact')
        assert.ok(support.getWorldPosition(vector()).y<.09,'brace before learning of the interception')
      }
      if (s.tick>=2356) {
        for (const [k,j] of feet.entries()) assert.ok(j.getWorldPosition(vector()).distanceTo(prev[k])<.17)
        for (const mesh of surfaces(miss.root)) for (const side of ['left','right'])
          assert.ok(bootDistance(mesh,side,b.ball.pos)>.11)
      }
      // A rising ball with the same XZ cannot initiate a ground trap.
      far.draw(w,60,{},w.players[0])
      farControl.draw(rising(w),60,{},w.players[0])
      assert.deepEqual(anglesOf(far.joints),anglesOf(farControl.joints))
      if (s.tick<2359) {
        online.draw(s,60,{poseTick:s.tick},s.players[0])
        onlineControl.draw(rising(s),60,{poseTick:s.tick},s.players[0])
        assert.deepEqual(anglesOf(online.joints),anglesOf(onlineControl.joints))
      }
    }
    for (const m of models) m.dispose()
  }
})

test('rear reception clears both boots and transfers to the named through-pass foot', async t => {
  const {createPractice} = await import('../integration/practice.mjs')
  const {playOpening} = await import('../sim-qa/opening.mjs')
  for (const replay of [false,true]) {
    const game = createPractice({seed:replay ? 20260054 : 42})
    const actor = s => s.players.find(q=>q.id==='CBA-sar')
    const tracks = [60,120,30,30].map((hz,k) => {
      const m = modelFor(actor(game.getState()))
      t.after(()=>m.dispose())
      return {hz,m,odd:k%2,hits:[]}
    })
    await playOpening(game,'cutback',(_,s)=>{
      if (s.tick > 54 || (replay && s.tick < 18)) return
      for (const {hz,m,odd,hits} of tracks) {
        if (hz===30 && s.tick%2!==odd) continue
        const legs = [m.joints.leftFoot,m.joints.rightFoot]
        const old = legs.map(j=>j.getWorldPosition(vector()))
        const angles = anglesOf(m.joints)
        m.draw(s,hz,{replay},actor(s))
        if (s.tick<29) continue
        const ticks = hz===30 ? 2 : 1
        const travel = legs.map((j,i)=>j.getWorldPosition(vector()).distanceTo(old[i]))
        assert.ok(Math.max(...travel) <= .25*ticks, 'ankle travel at '+s.tick)
        assert.ok(angularStep(angles,anglesOf(m.joints)) < .55*ticks, 'joint step at '+s.tick)
        if (s.tick >= 45+ticks) assert.ok(travel[1]<1e-6,'plant at '+s.tick)
        const hit = s.lastTouch?.tick === s.tick ? s.lastTouch : null
        if (hit) hits.push(hit.tick)
        if (s.tick < 33 || s.tick > 45) continue
        for (const mesh of surfaces(m.root)) {
          for (const side of ['left','right']) {
            if (hit && side === (hit.foot==='L'?'left':'right')) {
              assert.ok(bootDistance(mesh,side,hit.contactPoint)<.01)
              assert.ok(Math.abs(bootDistance(mesh,side,hit.pos)-.11)<.01)
            } else {
              assert.ok(bootDistance(mesh,side,hit?.pos ?? s.ball.pos)>.11, side+' at '+s.tick)
              assert.ok(bootDistance(mesh,side,s.ball.pos)>.11, side+' after '+s.tick)
            }
          }
        }
      }
    })
    for (const {hz,odd,hits} of tracks)
      assert.deepEqual(hits,hz===30 ? (odd ? [33,45] : [44]) : [33,44,45])
  }
})

test('mirrored receipt, planted cut, missed challenge and release use both shoulders and gaze', async t => {
  const {matchFactory} = await import('../sim-qa/match.mjs')
  const {place,launch,xy,xyz} = await import('../sim-qa/support.mjs')
  const make = await matchFactory(42)
  for (const dir of [-1,1]) {
    const {s,runner,marker,tick} = make()
    place(runner,0,0)
    place(marker,3.9,1.3*dir)
    launch(s,xyz(3.35,.11,.14*dir),xyz(-8,0,0))
    const attacker = modelFor(runner), defender = modelFor(marker)
    t.after(()=>{attacker.dispose(); defender.dispose()})
    const poses = [], frames = []
    for (let i=1;i<=95;i++) {
      const move = i<=23 ? xy(.24) : i<=42 ? xy(.82,.36*dir) : i<=68 ? xy(.16,-.95*dir) : xy(.9)
      tick({move,aim:xy(1,-.03*dir),sprint:i>=25,action:i===78?'pass':'none',
        edge:i===78?'release':'hold',held:.32},
      {move:i<40?xy(-.45,-.08*dir):xy(-.25,-.68*dir),aim:xy(-1),
        action:i===51?'tackle':'contain',edge:i===51?'press':'hold'})
      frames.push(structuredClone(s))
      attacker.draw(s,60,{replay:true},runner)
      defender.draw(s,60,{replay:true},marker)
      const a=attacker.joints,b=defender.joints
      poses.push(anglesOf(b))
      if (i===20) {
        assert.equal(s.lastTouch.playerId,runner.id)
        assert.ok(Math.abs(a.leftShoulder.rotation.z)+Math.abs(a.rightShoulder.rotation.z)>.08)
        assert.ok(a.head.rotation.x>.19)
      }
      if (i===40) assert.ok(b.hips.position.y < .49*clubs[1].players.find(q=>q.id===marker.id).height)
      if (i===51) assert.ok(s.events.some(e=>e.tick===51 && e.outcome==='miss'))
      if (i===78) assert.equal(s.lastTouch.kind,'pass')
      for (const j of [a,b]) for (const side of ['left','right']) {
        const elbow = j[side+'ForeArm'].rotation.x
        assert.ok(elbow<0 && elbow>=-2.28)
      }
    }
    assert.ok(angularStep(poses[57],poses[81])>.35)
    for (const i of [60,38,51,77,94]) {
      const frame=frames[i]
      defender.draw(frame,60,{replay:true},frame.players.find(p=>p.id===marker.id))
      close(angularStep(poses[i],anglesOf(defender.joints)),0)
    }
  }
})

test('slide and fall preserve arm momentum on entry, seek and restart', {
  skip:!existsSync(new URL('../sim-qa/duel-inputs.mjs',import.meta.url))
},async t => {
  const {playDuel} = await import('../sim-qa/duel-inputs.mjs')
  const {playPracticeSlide} = await import('../sim-qa/opening.mjs')
  for (const [kind,id,onset] of [['slide','CBA-sar',97],['fall','CBA-orl',120]]) {
    const frames = []
    const record = (_,s)=>{if (s.tick<=onset+60) frames.push(structuredClone(s))}
    if (kind==='slide') await playPracticeSlide(42,record)
    else await playDuel(42,'fall',record)
    const actor = s=>s.players.find(p=>p.id===id)
    const names = ['leftArm','leftForeArm','leftHand','rightArm','rightForeArm','rightHand']
    for (const rate of [30,60,120]) {
      const m = modelFor(actor(frames[0]))
      t.after(()=>m.dispose())
      const pose = ()=>names.map(k=>m.joints[k].getWorldPosition(vector()))
      const cache = []
      let step=0, angle=0
      for (const s of frames) {
        const elapsed = rate===30 ? 2 : 1
        if ((s.tick-onset)%elapsed) continue
        const old = pose()
        const previous = names.map(k=>m.joints[k].quaternion.clone())
        m.draw(s,rate,{replay:true},actor(s))
        close(m.root.position.x,actor(s).pos.x)
        close(m.root.position.z,actor(s).pos.z)
        if (s.tick<onset || s.tick>onset+7) continue
        const positions = pose()
        cache.push({s,positions})
        for (const [i,k] of names.entries()) {
          if (s.tick===onset) assert.ok(positions[i].distanceTo(old[i])/elapsed < .15)
          step = Math.max(step,positions[i].distanceTo(old[i])/elapsed)
          angle = Math.max(angle,previous[i].angleTo(m.joints[k].quaternion)/elapsed)
        }
      }
      t.diagnostic(kind+' '+rate+' Hz arm step '+step.toFixed(3)+' m / '+angle.toFixed(3)+' rad')
      assert.ok(step<.26 && angle<.5)
      for (const {s,positions} of cache.reverse()) {
        m.draw(s,rate,{replay:true},actor(s))
        pose().forEach((v,i)=>close(v.distanceTo(positions[i]),0))
      }
      const restart = frames.find(s=>s.events.some(e=>e.tick===s.tick && e.type==='restart' && e.reason==='ready'))
      if (restart) {
        const fresh = modelFor(actor(restart))
        t.after(()=>fresh.dispose())
        fresh.draw(restart,rate,{},actor(restart))
        m.draw(frames[restart.tick-2],rate,{},actor(frames[restart.tick-2]))
        m.draw(restart,rate,{},actor(restart))
        close(angularStep(anglesOf(m.joints),anglesOf(fresh.joints)),0)
      }
    }
  }
})

test('11v11 cuts keep the support fixed and reach the accepted tangent on either side', {
  skip:!existsSync(new URL('../sim-qa/duel.mjs',import.meta.url))
},async t => {
  const {scanDuel} = await import('../sim-qa/duel.mjs')
  const {stances} = await import('../sim-qa/stance.mjs')
  for (const route of ['inside','loss','outside']) {
    const {tracks} = await scanDuel(42,route,{rates:[30,60,120]})
    for (const track of tracks) {
      const live = track.mode==='live'
      for (const player of Object.values(track.players)) {
        if (!player.samples) continue
        for (const level of [player.close,player.broadcast]) {
          const label = route+' '+track.hz+' '+track.mode
          assert.ok(level.slip.count>=2 && level.slip.max<20,label+' stance')
          if (live) {
            assert.ok(level.air.every(run=>run.end-run.start<=6),label+' flight')
            for (const hit of level.contacts) {
              assert.ok(Math.abs(hit.impactGapMm)<10 && hit.pointMm<10,label+' contact '+hit.tick)
            }
          }
          // Impact at t<1 and the ball endpoint are distinct samples.
          assert.ok(level.overlaps.every(o=>o.confirmed || o.mm<5),label+' loose ball')
        }
      }
      // Repeat the independent 5 mm load classification with one more
      // millimetre of heel and forefoot clearance on approach.
      if (live) for (const i of [0,1]) for (const side of ['L','R']) {
        for (const level of ['close','broadcast']) {
          const samples = track.frames.map(({tick,players})=>{
            const {heel,fore,yaw} = players[i][level][side]
            return {tick,yaw,heel:{...heel,minMm:heel.minMm-1},fore:{...fore,minMm:fore.minMm-1}}
          })
          const measured = stances(samples)
          assert.ok(measured.slip.max<20)
        }
      }
      if (route==='loss' && live) {
        const [carrier,challenger] = track.frames.find(f=>f.tick===138).players
        assert.ok(carrier.forwardLean-challenger.forwardLean>16)
        assert.ok(carrier.hipsY-challenger.hipsY>.065)
      }
      if (live && track.hz===60) {
        const touches = Object.values(track.players).flatMap(p=>p.close.contacts)
        const lead = touches.find(c=>c.tick===({inside:145,loss:150,outside:151})[route])
        assert.equal(lead?.foot,'L')
        t.diagnostic(route+' named L gap '+lead.impactGapMm.toFixed(2)+' mm, end '+lead.endGapMm.toFixed(2)+' mm')
      }
    }
  }
})

test('both 30 Hz phases preserve the loaded support and delayed turn contacts', {
  skip:!existsSync(new URL('../sim-qa/duel.mjs',import.meta.url))
},async t => {
  const {scanDuel} = await import('../sim-qa/duel.mjs')
  const loss = await scanDuel(42,'loss',{rates:[30],phase:'both'})
  if (!loss.tracks[0].phase) return t.skip('requires D02 draw phase support')
  assert.deepEqual(loss.tracks.map(track=>track.phase),['even','odd'])
  for (const {players,phase} of loss.tracks) {
    for (const level of ['close','broadcast']) {
      const foot = players['VGR-ven'][level].R
      const plant = foot.windows.find(w=>w.start<=(phase==="odd" ? 135 : 140) && w.end>=160)
      assert.ok(plant?.type==='loaded' && plant.vertexMm<1e-3)
    }
  }
  for (const [route,id,tick,foot] of [
    ['loss-late','VGR-ven',169,'L'], ['outside-late','CBA-orl',157,'R']
  ]) {
    const {tracks} = await scanDuel(42,route,{phase:'both'})
    for (const track of tracks) {
      const p = track.players[id]
      const live = track.mode==='live'
      for (const level of [p.close,p.broadcast]) {
        assert.ok(level.slip.count>=2 && level.slip.max<20)
        const hit = level.contacts.find(c=>c.tick===tick)
        if (!live || track.phase==='even') continue
        assert.equal(hit?.foot,foot)
        assert.ok(Math.abs(hit.impactGapMm)<10 && hit.pointMm<10)
        assert.ok(hit.endGapMm>0)
      }
      if (!live) continue
      const i = Object.keys(track.players).indexOf(id)
      const steps = track.frames.filter(f=>f.tick>=146 && f.tick<=tick+1)
        .map(f=>f.players[i].jointStep)
      for (const s of steps) {
        const elapsed = s.tick-s.from
        assert.ok(s.ankleMm<=250.01*elapsed,route+' ankle '+s.tick)
        assert.ok(s.angleRad<.8*elapsed,route+' angle '+s.tick)
      }
    }
  }
})

test('turn release and incoming pass acquisition keep adjacent joints continuous', {
  skip:!existsSync(new URL('../sim-qa/duel.mjs',import.meta.url))
},async () => {
  const {scanDuel} = await import('../sim-qa/duel.mjs')
  for (const [route,centre] of [['outside',141],['fall',113]]) {
    const {tracks} = await scanDuel(42,route,{phase:'both',rates:[30,60,120]})
    for (const track of tracks) {
      if (track.mode!=='live') continue
      for (const frame of track.frames) {
        if (Math.abs(frame.tick-centre)>1) continue
        const step = frame.players[0].jointStep
        const elapsed = frame.tick-step.from
        const limit = route==='fall' ? .23 : .105
        assert.ok(step.distanceMm<1000*elapsed*(limit+.08))
        assert.ok(step.angleRad<.5*elapsed && step.hipVerticalMm<35*elapsed)
        if (step.ankleMm!==undefined) assert.ok(step.ankleMm<1000*elapsed*limit)
      }
      if (route==='fall' && track.phase!=='odd') {
        for (const level of ['close','broadcast']) {
          const hit = track.players['CBA-orl'][level].contacts.find(c=>c.tick===114)
          assert.ok(Math.abs(hit.impactGapMm)<10 && hit.pointMm<10)
        }
      }
    }
  }
})

test('a timed boot yields after the tangent, including retries, seek and the next step', {
  skip:!existsSync(new URL('../sim-qa/duel-inputs.mjs',import.meta.url))
},async t => {
  const {playDuel} = await import('../sim-qa/duel-inputs.mjs')
  const frames = []
  await playDuel(42,'outside',(_,s)=>{
    if (s.tick<=120) frames[s.tick] = structuredClone(s)
  })
  for (const [id,tick,side] of [['CBA-sar',44,'right'],['CBA-orl',117,'left']]) {
    const s = frames[tick], hit = s.lastTouch
    const actor = frame => frame.players.find(p=>p.id===id)
    assert.equal(hit.tick,tick)
    const hold = side==='left' ? 'rightFoot' : 'leftFoot'
    for (const replay of [false,true]) for (const hz of [30,60,120]) {
      const dt = hz===30 ? 2 : 1
      const model = modelFor(actor(s))
      const {joints,root} = model
      const pose = ()=>Object.values(joints).flatMap(j=>j.matrixWorld.toArray())
      const at = part=>joints[part].getWorldPosition(vector())
      const draw = (frame,tickFraction)=>model.draw(frame,hz,{tickFraction,replay},actor(frame))
      for (let k=dt===1 || tick%2 ? 1 : 2;k<tick;k+=dt) draw(frames[k],1)
      const before = at(side+'Foot')
      draw(s,hit.t)
      const contactPose = pose(), support = at(hold)
      for (const mesh of surfaces(root)) {
        assert.ok(bootDistance(mesh,side,hit.contactPoint)<.001)
        close(bootDistance(mesh,side,hit.pos),.11,.001)
      }
      draw(s,undefined)
      assert.deepEqual(pose(),contactPose)
      for (const fraction of [-1,1.1,NaN]) {
        draw(s,fraction)
        assert.deepEqual(pose(),contactPose)
      }
      let last = at(side+'Foot')
      for (const u of [.25,.5,.75,1]) {
        const sample = u===1 ? s : structuredClone(s)
        if (u!==1) sample.ball.pos = vector().copy(hit.pos).lerp(s.ball.pos,u)
        draw(sample,hit.t+u*(1-hit.t))
        const ankle = at(side+'Foot')
        close(at(hold).distanceTo(support),0)
        assert.ok(ankle.distanceTo(last)<.027)
        last = ankle
      }
      draw(s,1)
      const endPose = pose()
      assert.notDeepEqual(endPose,contactPose)
      assert.ok(last.distanceTo(before)<.25*dt)
      for (const mesh of surfaces(root)) {
        const gap = bootDistance(mesh,side,s.ball.pos)-.11
        assert.ok(gap>=-1e-5 && gap<.01,id+' endpoint gap '+gap)
      }
      draw(s,1)
      assert.deepEqual(pose(),endPose)
      draw(s,hit.t)
      assert.deepEqual(pose(),contactPose)
      draw(s,1)
      assert.deepEqual(pose(),endPose)
      const old = anglesOf(joints)
      draw(frames[tick+dt],1)
      const next = pose()
      assert.ok(angularStep(old,anglesOf(joints))<.55*dt)
      assert.ok(at(side+'Foot').distanceTo(last)<.25*dt)
      if (replay) {
        draw(s,1)
        assert.deepEqual(pose(),endPose)
        draw(frames[tick+dt],1)
        assert.deepEqual(pose(),next)
      }
      model.dispose()
    }
  }
})

test('slide starts from the loaded sole, rolls off and folds behind the leading leg', async t=>{
  const {playPracticeSlide} = await import('../sim-qa/opening.mjs')
  const {bootGeometry} = await import('../sim-qa/boot-contacts.mjs')
  const frames = []
  await playPracticeSlide(42,(_,s)=>{
    if (s.tick<=154) frames.push(structuredClone(s))
  })
  for (const [hz,phase] of [[30,0],[30,1],[60,0],[120,0]]) {
    const actor = s=>s.players.find(p=>p.id==='CBA-sar')
    const m = modelFor(actor(frames[0]))
    const boots = surfaces(m.root).map(mesh=>bootGeometry(mesh,'left'))
    let worst = 0, release = 0
    for (const s of frames) {
      if (hz===30 && s.tick%2!==phase) continue
      m.draw(s,hz,{tickFraction:1,replay:true},actor(s))
      if (s.tick<93 || s.tick>104) continue
      for (const boot of boots) {
        boot.draw()
        const points = boot.points()
        if (!boot.anchor) boot.anchor = points.map(v=>v.clone())
        if (s.tick<=97) {
          close(boot.clearanceMm(),0,.5)
          for (const [i,v] of points.entries()) {
            const a = boot.anchor[i]
            worst = Math.max(worst,Math.hypot(v.x-a.x,v.z-a.z))
          }
        }
        if (s.tick===98) {
          const foot = m.joints.leftFoot.getWorldPosition(vector())
          const base = m.joints.leftFoot.position.length()
          assert.ok(foot.y>.045*(base/.235)+.008)
        }
        if (s.tick>=99) release = Math.max(release,boot.clearanceMm())
      }
    }
    t.diagnostic(hz+' Hz phase '+phase+' support drift '+(worst*1000).toFixed(3)+' mm, clearance '+release.toFixed(1)+' mm')
    assert.ok(worst<.001 && release>50)
    m.dispose()
  }
})

test('committed penalties launch from turf and reach the swept inner or outer glove', async t => {
  const {create,step} = await import('../integration/simulation.mjs')
  const {createSync,encodeSnapshot} = await import('../sync/index.mjs')
  const {command,xy} = await import('../sim-qa/support.mjs')
  let impact = 0, surface = 0, peak = 0, streamed = 0
  for (const team of [0,1]) for (const sign of [-1,1]) for (const width of [.45,.60,.68,.8]) {
    for (const wrong of [false,true]) {
      const s = create({clubs:['CBA','VGR'],matchId:'test',seed:42})
      const dir = s.attack[team]
      s.phase = 'restart'
      s.restart = {kind:'penalty',team,pos:xy(41.5*dir,0)}
      const p = s.players.find(q=>q.team!==team && q.position==='GK')
      const m = modelFor(p)
      const meshes = surfaces(m.root)
      const probes = meshes.map(gloveProbe)
      const at = name => m.joints[name].getWorldPosition(vector())
      const leading = sign===dir ? 'left' : 'right'
      const side = width>.45 ? leading : leading==='left' ? 'right' : 'left'
      let time, base, prior, parry, dive
      const clients = wrong ? [] : [0,1].map(seat=>({
        sync:createSync({send(){},seat,now:()=>time}), view:modelFor(p), seen:false
      }))
      for (let tick=1;tick<=76;tick++) {
        const input = [0,1].map(i=>command(s,i,
          tick===11 && i!==team ? {action:'rush',edge:'press',aim:xy(0,sign)} :
          tick===16 && i===team ? {action:'shot',edge:'release',held:.5,
            aim:xy(.6*dir,sign*width*(wrong ? -1 : 1))} : {}))
        step(s,input,[true,true])
        time = tick*1000/60
        const packet = tick%3 ? null : encodeSnapshot(s,base,0,time)
        if (packet) base = structuredClone(s)
        for (const client of clients) {
          const {sync,view} = client
          if (packet) assert.ok(sync.receive(packet))
          const out = sync.sample(time)
          if (!out) continue
          view.draw(out,60,{tickFraction:1},out.players.find(q=>q.id===p.id))
          if (!client.seen && out.lastTouch?.save) {
            client.seen = true
            for (const mesh of surfaces(view.root)) {
              streamed = Math.max(streamed,Math.abs(skinGap(mesh,[side+'Hand'],out.lastTouch.pos)-.11))
            }
          }
        }
        m.draw(s,120,{replay:true,tickFraction:1})
        const steps = probes.map(probe=>probe(tick))
        if (p.keeper?.mode==='dive' && !dive) {
          dive = tick
          close(at(leading+'Foot').y,m.root.userData.height*.045,.002)
        }
        if (dive) peak = Math.max(peak,...steps)
        close(m.root.position.distanceTo({...p.pos,y:0}),0)
        const pair = p.keeper && vector().copy(p.keeper.hand).add(m.root.position)
        if (s.lastTouch?.tick===tick && s.lastTouch.save) {
          assert.ok(!wrong && dive)
          parry = s.lastTouch
          const centre = prior.clone().lerp(pair,parry.t)
          centre.z += sign*(width>.45 ? .11 : -.11)
          close(centre.distanceTo(parry.pos),.235,.0001)
          const target = vector().copy(parry.pos).lerp(centre,.11/.235)
          assert.ok(at(side+'Arm').distanceTo(target)<m.root.userData.height*.409)
          for (const mesh of meshes) {
            const gap = skinGap(mesh,[side+'Hand'],parry.pos)-.11
            impact = Math.max(impact,Math.abs(gap))
            surface = Math.max(surface,skinGap(mesh,[side+'Hand'],target))
            // The outgoing rebound is already separated at the integer tick.
            assert.ok(skinGap(mesh,[side+'Hand'],s.ball.pos)>.105)
          }
        }
        prior = pair
      }
      assert.ok(dive)
      if (wrong) {
        assert.equal(parry,undefined)
        assert.equal(s.score[team],1)
      } else assert.equal(parry?.kind,'parry')
      for (const {view,sync,seen} of clients) {
        assert.ok(seen)
        view.dispose()
        sync.dispose()
      }
      m.dispose()
    }
  }
  t.diagnostic(JSON.stringify({impact,surface,streamed,peak}))
  assert.ok(impact<.01 && surface<.02 && streamed<.025 && peak<.26)
})

test('distance-driven jockey, sprint arm opposition and staggered braking in practice', {
  skip:!existsSync(new URL('../sim-qa/locomotion-inputs.mjs',import.meta.url))
}, async t => {
  const {playLocomotion} = await import('../sim-qa/locomotion-inputs.mjs')
  for (const route of ['jockey','stride']) {
    const jockey = route==='jockey'
    const id = jockey ? 'CBA-sar' : 'CBA-orl'
    const frames = []
    await playLocomotion(42,route,(_,s)=>frames.push(structuredClone(s)))
    for (const [hz,phase] of [[30,0],[30,1],[60,0],[120,0]]) {
      const player = s=>s.players.find(q=>q.id===id)
      const m = modelFor(player(frames[0]))
      const at = name=>m.joints[name].getWorldPosition(vector())
      const arms = [], sprint=[]
      let grounded=0, air=0, peak=0, compressed=0, spread=0
      for (const s of frames) {
        if (hz===30 && s.tick%2!==phase) continue
        const p = player(s)
        m.draw(s,hz,{tickFraction:1},p)
        close(m.root.position.distanceTo({...p.pos,y:0}),0)
        const left=at('leftFoot'), right=at('rightFoot')
        if (jockey && s.tick>=78 && s.tick<=112) {
          const loaded = Math.min(left.y,right.y)-.045*m.root.userData.height < .02
          if (loaded) grounded++
          air = loaded ? 0 : air+1
          peak=Math.max(peak,air)
        }
        if (jockey && s.tick>=134 && s.tick<=175) {
          if (m.joints.hips.position.y<.85 && m.joints.leftForeArm.rotation.x<-.8) compressed++
        }
        if (!jockey && s.tick>=174 && s.tick<=205) {
          arms.push(m.joints.leftArm.rotation.x-m.joints.rightArm.rotation.x)
        }
        if (!jockey && s.tick>=199 && s.tick<=214) {
          const reach=left.clone().sub(right).dot(m.root.getWorldDirection(vector()))
          assert.ok(Math.abs(reach)<.87,'late sprint leg split at '+s.tick)
          for (const [tick,h] of sprint) {
            if (s.tick-tick<=4) assert.ok(h-at('hips').y<.085,'late sprint dip at '+s.tick)
          }
          sprint.push([s.tick,at('hips').y])
        }
        if (!jockey && s.tick>=260) spread=Math.max(spread,left.distanceTo(right))
      }
      if (jockey) {
        assert.ok(peak*60/hz<=5 && grounded>=10)
        assert.ok(compressed>=10)
      } else {
        assert.ok(Math.max(...arms)>.6 && Math.min(...arms)<-.6)
        assert.ok(spread<.45)
      }
      m.dispose()
    }
  }
})

test('a speed-limited landing bears weight at the ankle actually reached', async t => {
  const {createLeg} = await import('../motion/legs.mjs')
  const {joints,root} = scene(t)
  for (const sign of [-1,1]) {
    const leg = createLeg(THREE,joints,sign===1?'left':'right',sign)
    const step = (x,h,reset=false)=>{
      leg.target.set(sign*x,leg.sole+h,0)
      leg.constrain(DT,5.7,reset,root,false)
    }
    step(.09,.013,true)
    step(.23,0)
    const first = leg.target.clone()
    assert.ok(first.y-leg.sole<.005 && first.x*sign<.20)
    step(.23,0)
    close(leg.target.x,first.x)
    close(leg.target.y,leg.sole)
  }
})

test('heel transfer follows observed travel before release, including a no-pass continuation', {
  skip:!existsSync(new URL('../sim-qa/locomotion-inputs.mjs',import.meta.url))
}, async t => {
  const {playLocomotion} = await import('../sim-qa/locomotion-inputs.mjs')
  const history = new Map()
  const observed = new Set()
  let gap = 0, point = 0
  for (const [route,id,contacts] of [
    ['stride','CBA-sar',{33:'right',44:'right',45:'left'}],
    ['pass','CBA-sar',{33:'right',38:'right'}],
    ['stride','CBA-orl',{127:'left'}],
    ['jockey','CBA-sar',{74:'right',94:'left'}],
    ['cutback','CBA-sar',{376:'right',379:'right'}]
  ]) {
    const end = Math.max(...Object.keys(contacts).map(Number))
    const tracks = [[30,0],[30,1],[60,0],[120,0]].map(([hz,phase])=>({hz,phase}))
    await playLocomotion(42,route,(_,s)=>{
      if (s.tick>end) return
      const p = s.players.find(q=>q.id===id)
      for (const track of tracks) {
        const {hz,phase} = track
        if (hz===30 && s.tick%2!==phase) continue
        const m = track.model ??= modelFor(p)
        const side = contacts[s.tick]
        const touch = side && s.lastTouch
        const options = {replay:hz===120,tickFraction:touch ? touch.t : 1}
        m.draw(s,hz,options,p)
        if (id==='CBA-sar' && s.tick>=33 && s.tick<=37 && ['stride','pass'].includes(route)) {
          const key = [hz,phase,s.tick].join('/')
          const pose = JOINTS.map(name=>m.joints[name].matrixWorld.toArray())
          if (route==='stride') history.set(key,pose)
          else assert.deepEqual(pose,history.get(key))
        }
        if (!touch) continue
        assert.equal(touch.tick,s.tick)
        assert.equal(touch.playerId,id)
        observed.add(s.tick)
        for (const mesh of surfaces(m.root)) {
          gap = Math.max(gap,Math.abs(bootDistance(mesh,side,touch.pos)-.11))
          point = Math.max(point,bootDistance(mesh,side,touch.contactPoint))
        }
        m.draw(s,hz,{...options,tickFraction:1},p)
      }
    })
    for (const track of tracks) track.model.dispose()
  }
  t.diagnostic(JSON.stringify({gap,point}))
  assert.equal(observed.size,9)
  assert.ok(gap<.01 && point<.01)
})

test('diagonal receipt keeps a reachable support through delayed release and a change of foot', {
  skip:!existsSync(new URL('../sim-qa/locomotion-inputs.mjs',import.meta.url))
}, async t=>{
  const {playPassTransfer} = await import('../sim-qa/locomotion-inputs.mjs')
  if (!playPassTransfer) return t.skip('requires D02 pass transfer input fixture')
  const history = []
  let angle=0, step=0, impact=0
  for (const [release,x,z] of [
    ...Array.from({length:10},(_,i)=>[45-i,.8,.6]),[38,.6,-.8],[38,1,0],[40,.6,.8]
  ]) {
    let model, prior, angles
    await playPassTransfer(42,release,(_,s)=>{
      const p = s.players.find(q=>q.id==='CBA-sar')
      model ??= modelFor(p)
      const m = model
      const hit = s.lastTouch?.tick===s.tick && s.lastTouch.playerId===p.id ? s.lastTouch : null
      m.draw(s,60,{tickFraction:hit?.t??1},p)
      const pose = JOINTS.map(name=>m.joints[name].matrixWorld.toArray())
      if (s.tick<release) {
        history[s.tick] ??= pose
        assert.deepEqual(pose,history[s.tick])
      }
      const ankles = ['left','right'].map(k=>m.joints[k+'Foot'].getWorldPosition(vector()))
      const current = anglesOf(m.joints)
      if (s.tick>=34 && s.tick<=release+4) {
        angle = Math.max(angle,angularStep(current,angles))
        for (const [i,a] of ankles.entries()) step = Math.max(step,prior[i].distanceTo(a))
      }
      if (s.tick===release) {
        assert.equal(hit?.kind,'pass')
        const side = hit.foot==='L'?'left':'right'
        if (side==='right') close(ankles[0].distanceTo(prior[0]),0)
        for (const mesh of surfaces(m.root)) {
          impact = Math.max(impact,bootDistance(mesh,side,hit.contactPoint),
            Math.abs(bootDistance(mesh,side,hit.pos)-.11))
        }
      }
      if (hit) m.draw(s,60,{tickFraction:1},p)
      if (s.tick>=release) for (const mesh of surfaces(m.root)) {
        for (const side of ['left','right']) assert.ok(bootDistance(mesh,side,s.ball.pos)>=.11-1e-6)
      }
      prior = ankles
      angles = current
    },{x,z})
    model.dispose()
  }
  t.diagnostic(JSON.stringify({step,angle,impact}))
  assert.ok(impact<.01 && step<=.250001 && angle<.72)
})

test('a keeper can depart the replanted stance smoothly when live play resumes', async t=>{
  const {createPractice}=await import('../integration/practice.mjs')
  const {playOpening}=await import('../sim-qa/opening.mjs')
  const game=createPractice({seed:42})
  const s=game.getState()
  const p=s.players.find(q=>q.id==='VGR-ave')
  const m=modelFor(p)
  t.after(()=>m.dispose())
  let previous, angles, goal, step=0, angle=0
  function draw() {
    m.draw(s,60,{tickFraction:1})
    if (s.phase==='goal') goal ??= s.tick
    const feet=['leftFoot','rightFoot'].map(k=>m.joints[k].getWorldPosition(vector()))
    const current=anglesOf(m.joints)
    if (goal && s.phase==='live') {
      step=Math.max(step,...feet.map((pt,i)=>pt.distanceTo(previous[i])))
      angle=Math.max(angle,angularStep(current,angles))
    }
    previous=feet
    angles=current
  }
  await playOpening(game,'cutback',draw)
  assert.equal(goal,415)
  while (s.tick<goal+200) {
    game.step()
    draw()
  }
  assert.equal(s.phase,'live')
  t.diagnostic(JSON.stringify({step,angle}))
  assert.ok(step<.1 && angle<.32)
})

test('a confirmed goal finishes a frozen dive in live play, C16 and corrected seeks', async t=>{
  const {createPractice} = await import('../integration/practice.mjs')
  const {playOpening} = await import('../sim-qa/opening.mjs')
  const {createReplay} = await import('../replay/index.mjs')
  const {command} = await import('../sim-qa/support.mjs')
  const game = createPractice({seed:42}), s = game.getState()
  const replay = createReplay({send(){},seat:0})
  t.after(()=>replay.dispose())
  await playOpening(createPractice({seed:42}),'cutback',c=>{
    if (c.tick<337) game.step(c)
  })
  const frames=[]
  const keeper = s=>s.players.find(q=>q.id==='VGR-ave')
  for (let tick=337;tick<=669;tick++) {
    const chip = tick>=341 && tick<=379
    const a = -39*Math.PI/180
    game.step(command(s,0,chip ? {assist:.5,action:'chip',aim:{x:Math.cos(a),z:Math.sin(a)},
      edge:tick===341?'press':tick===379?'release':'hold',held:Math.min(tick-340,38)/60} :
      {assist:.5,aim:{x:0,z:0}}))
    if (tick%3===0 && tick<=573) replay.record(s)
    if (tick>=450) frames.push(structuredClone(s))
  }
  const score = frames.find(s=>s.phase==='goal')
  assert.equal(score.tick,487)
  assert.equal(keeper(score).keeper.mode,'dive')
  const before = structuredClone(score)
  for (const dir of [1,-1]) {
    const actor = modelFor(keeper(score))
    const y = name=>actor.joints[name].getWorldPosition(vector()).y
    let old
    for (const state of frames) {
      const row = dir===1 ? state : structuredClone(state)
      const p = keeper(row)
      if (dir<0) {
        for (const q of row.players) for (const v of [q.pos,q.vel,q.facing]) {
          v.x*=-1
          v.z*=-1
        }
        if (p.keeper) p.keeper.sign *= -1
        for (const v of [p.keeper?.hand,p.keeper?.target,row.ball.pos,row.ball.vel]) if (v) {
          v.x*=-1
          v.z*=-1
        }
      }
      actor.draw(row,60,{tickFraction:1},p)
      const current = anglesOf(actor.joints)
      if (row.tick===487) assert.ok(Math.max(y('leftHand'),y('rightHand'))>y('head'))
      if (row.tick>=488) assert.ok(angularStep(old,current)<.46,'landing at '+row.tick)
      if (row.tick>=512 && row.tick<=667) {
        const sole = .045*actor.root.userData.height
        const elapsed = (row.tick-score.tick)*DT
        close(Math.min(y('leftFoot'),y('rightFoot')),sole,.002)
        for (const side of ['left','right']) {
          assert.ok(y(side+'Hand')<y('chest'))
          if (elapsed>.5 && elapsed<1.3) assert.ok(y(side+'Foot')<=sole+.056)
          else close(y(side+'Foot'),sole,.002)
        }
      }
      old=current
    }
    actor.dispose()
  }
  assert.deepEqual(score,before)
  const m = modelFor(keeper(score))
  const draw = frame=>m.draw(frame,60,{replay:true,tickFraction:1},keeper(frame))
  const pose = ()=>JOINTS.map(name=>m.joints[name].matrixWorld.toArray())
  const sample = ms=>{
    const f = replay.sample(ms,draw)
    draw(f)
    return f
  }
  sample(0)
  const f = sample(2350)
  assert.ok(f.tick>512)
  const late = pose()
  sample(1700)
  sample(2350)
  assert.deepEqual(pose(),late)
  const corrected = structuredClone(f)
  corrected.events.find(e=>e.type==='goal').tick=f.tick-2
  draw(corrected)
  assert.notDeepEqual(pose(),late)
  draw(f)
  assert.deepEqual(pose(),late)
  // Seek across the recovery, check the real every-third-tick clip,
  // then leave C16 for the live goal hold immediately before kickoff.
  const feet = ()=>['leftFoot','rightFoot'].map(k=>m.joints[k].getWorldPosition(vector()))
  const sole = m.root.userData.height*.045
  let old, lift=0, step=0, slip=0
  for (let ms=2000;ms<=2900;ms+=50) {
    sample(ms)
    const pair = feet()
    close(Math.min(...pair.map(p=>p.y)),sole,.002)
    for (const [i,pt] of pair.entries()) {
      lift=Math.max(lift,pt.y-sole)
      if (!old) continue
      step=Math.max(step,pt.distanceTo(old[i]))
      if (Math.max(pt.y,old[i].y)<sole+.005) {
        slip=Math.max(slip,Math.hypot(pt.x-old[i].x,pt.z-old[i].z))
      }
    }
    old=pair
  }
  const tail=pose()
  sample(2000)
  assert.equal(sample(2900).tick,573)
  assert.deepEqual(pose(),tail)
  const live=frames.find(s=>s.tick===666)
  m.draw(live,60,{tickFraction:1},keeper(live))
  const exit=Math.max(...feet().map((p,i)=>p.distanceTo(old[i])))
  t.diagnostic(JSON.stringify({lift,step,slip,exit}))
  assert.ok(lift>.04 && lift<.065 && step<.105 && slip<.001 && exit<.002)
  m.dispose()
})

test('shootout push-off and mirrored retake release the set foot without crossing boots', async t=>{
  const {create,step} = await import('../integration/simulation.mjs')
  const {stepMatch} = await import('../match/index.mjs')
  const {command,xy} = await import('../sim-qa/support.mjs')
  const probe = existsSync(new URL('../sim-qa/probe.mjs',import.meta.url)) ?
    await import('../sim-qa/probe.mjs') : null
  for (const retake of [false,true]) {
    const s = create({clubs:['CBA','VGR'],matchId:'shoot',seed:42,settings:{knockout:true}})
    const ctx = {dt:DT,clubs,emit(){}}
    Object.assign(s,{phase:'live',period:4,clock:900,tick:1,restart:null})
    stepMatch(s,null,ctx)
    const p = s.players.find(q=>q.id==='VGR-ave')
    const m = modelFor(p)
    t.after(()=>m.dispose())
    const held=[]
    let prior, saved=false
    for (let tick=1;tick<=165;tick++) {
      if (retake && tick===31) {
        s.tick++
        stepMatch(s,{type:'restart',team:0,reason:'encroachment',restart:{kind:'penalty',team:0}},ctx)
      }
      const side = retake && tick>30 ? -1 : 1
      const elapsed = side<0 ? tick-30 : tick
      const inputs = [command(s,0),command(s,1)]
      if (elapsed===11) inputs[1]=command(s,1,{action:'rush',edge:'press',aim:xy(0,side)})
      if (elapsed===16) inputs[0]=command(s,0,{action:'shot',edge:'release',held:.5,aim:xy(.6,side*.45)})
      step(s,inputs,[true,true])
      held.push(structuredClone(s))
      m.draw(s,60,{tickFraction:1})
      const feet = ['left','right'].map(k=>m.joints[k+'Foot'].getWorldPosition(vector()))
      if (s.lastTouch?.tick===s.tick && s.lastTouch.save) {
        saved = true
        for (const mesh of surfaces(m.root)) {
          assert.ok(Math.abs(skinGap(mesh,['leftHand','rightHand'],s.lastTouch.pos)-.11)<.01)
        }
      }
      if (elapsed>=86 && p.keeper?.mode==='set') {
        for (const i of [0,1]) assert.ok(feet[i].distanceTo(prior[i])<.071)
      }
      if (probe && feet[0].distanceTo(feet[1])<.37) for (const mesh of surfaces(m.root)) {
        const g=probe.skin(mesh)
        function boot(name) {
          const take = q=>q.bone===name+'Foot' || q.bone===name+'Toe'
          const points=g.points.filter(take)
          return {points,faces:g.faces.filter(take),box:new THREE.Box3().setFromPoints(points)}
        }
        assert.equal(probe.measure(boot('left'),boot('right')).intersections,0,'boots at '+s.tick)
      }
      prior=feet
    }
    assert.ok(saved)
    const draw = row=>{
      m.draw(row,60,{replay:true,tickFraction:1},row.players.find(q=>q.id===p.id))
      return JOINTS.map(k=>m.joints[k].matrixWorld.toArray())
    }
    const poses=held.map(draw)
    for (const i of [151,32,28,40,70,90,152,164]) assert.deepEqual(draw(held[i]),poses[i])
  }
})

test('live player clocks turn prediction and fractional interpolation independently of packet cadence',t=>{
  const s=samples().live
  const tracks=s.players.slice(7,10).map(p=>{
    const m=modelFor(p)
    t.after(()=>m.dispose())
    return {p,m}
  })
  s.selected[0]=tracks[0].p.id
  const matrices=m=>JOINTS.map(k=>m.joints[k].matrixWorld.toArray())
  const draw=(track,time)=>{
    const {p,m}=track
    m.draw(s,120,{poseTick:time})
    close(Math.sin(m.root.rotation.y),p.facing.x)
    close(Math.cos(m.root.rotation.y),p.facing.z)
    const pose=matrices(m)
    m.draw(s,60,{poseTick:time})
    assert.deepEqual(matrices(m),pose)
  }
  for (let i=0;i<80;i++) {
    s.tick=600+Math.floor(i/6)*3
    for (const [j,track] of tracks.entries()) {
      const cursor=j===0 ? Math.floor(i/2) : j===1 ? i*.5 : 0
      const {p}=track
      const yaw=Math.PI/2+.074*cursor
      p.facing={x:Math.sin(yaw),z:Math.cos(yaw)}
      p.stride=(.036*cursor)%1
      p.pos={x:cursor*.055,z:j*5}
      p.vel={x:j===2?0:3.3,z:0}
      draw(track,600+cursor-j*3)
    }
  }
  const track=tracks[0]
  for (const [cursor,seat] of [[636,0],[634,1],[671,1]]) {
    s.selected[0]=tracks[seat].p.id
    track.p.facing={x:seat?1:-1,z:0}
    draw(track,cursor)
    const fresh=modelFor(track.p)
    fresh.draw(s,60,{poseTick:cursor})
    assert.deepEqual(matrices(track.m),matrices(fresh))
    fresh.dispose()
  }
  const a=modelFor(track.p),b=modelFor(track.p)
  for (let i=0;i<5;i++){
    s.tick++
    a.draw(s,60,{replay:true,poseTick:100-i})
    b.draw(s,60,{replay:true})
    assert.deepEqual(matrices(a),matrices(b))
  }
  a.dispose()
  b.dispose()
})

function banRun() {
  const s=samples().live
  const p=landingActor(s,'CBA-ban')
  Object.assign(s,{players:[p],possession:null,lastTouch:null,events:[],selected:[null,null]})
  s.ball.pos={x:30,y:.11,z:0}
  p.facing={x:1,z:0}
  return {s,p}
}

test('live sprint dribble discards a previous support only on a cursor reset',()=>{
  for (const [before,after,from,to] of /** @type {const} */ ([
    [false,true,137,140], [true,false,137,140],
    [false,true,137,137], [true,false,137,134.5], [false,true,131.5,141],
    [false,false,137,140], [true,true,137,140]
  ])) {
    const {s,p}=banRun()
    const model=modelFor(p),fresh=modelFor(p)
    try {
      const foot=()=>model.joints.rightFoot.getWorldPosition(vector())
      s.tick=137
      s.selected[0]=before?p.id:'CBA-sar'
      p.pos={x:-.36,z:0}
      p.vel={x:7.2,z:0}
      p.stride=.631316
      model.draw(s,60,{poseTick:from})
      const plant=foot()
      assert.ok(plant.y<.09)
      s.tick=140
      s.selected[0]=after?p.id:'CBA-sar'
      p.pos={x:0,z:0}
      p.stride=.73
      s.ball.pos={x:.5,y:.11,z:-.13}
      s.lastTouch={tick:s.tick,t:.3,playerId:p.id,kind:'dribble',team:p.team,
        foot:'L',pos:s.ball.pos,save:false,deliberate:true}
      const options={poseTick:to,tickFraction:1}
      model.draw(s,60,options)
      const pose=rigPose(model)
      if (before!==after) {
        fresh.draw(s,60,options)
        const airborne=fresh.joints.rightFoot.getWorldPosition(vector())
        assert.ok(airborne.y>plant.y+.025)
        close(foot().distanceTo(airborne),0)
        assert.deepEqual(pose,rigPose(fresh))
      } else close(foot().distanceTo(plant),0)
      model.draw(s,120,options)
      assert.deepEqual(rigPose(model),pose)
    } finally { model.dispose(); fresh.dispose() }
  }
})

test('sparse replay retains teammates in glance range on intermediate ticks',()=>{
  for (const z of [16,17]) {
    const {s,p}=banRun()
    const mate=landingActor(samples().live,'CBA-sar')
    mate.pos={x:12,z}
    s.players.push(mate)
    p.vel={x:0,z:-7.2}
    const straight=modelFor(p),insert=modelFor(p),correct=modelFor(p)
    try {
      /** @param {ReturnType<typeof modelFor>} model @param {number} tick */
      function draw(model,tick) {
        s.tick=tick
        p.pos={x:0,z:-(tick-140)*.12}
        p.stride=(tick-140)*.03289
        model.draw(s,60,{replay:true})
        return rigPose(model)
      }
      for (const model of [straight,insert,correct]) {
        draw(model,140)
        draw(model,143)
      }
      // Tick 143 is outside 21 m for z=17 but its first substep is inside.
      // Rebuild this prefix by inserting 146 or correcting an existing 146.
      mate.pos.z=12
      draw(correct,146)
      draw(correct,149)
      mate.pos.z=z
      draw(insert,149)
      for (const tick of [146,149,143,146,149,152]) {
        const expected=draw(straight,tick)
        for (const model of [insert,correct]) assert.deepEqual(draw(model,tick),expected)
      }
    } finally { straight.dispose();insert.dispose();correct.dispose() }
  }
})

test('a closing shuffle keeps distinct lanes, alternates support and tracks hip heading',async t=>{
  const {bootGeometry}=await import('../sim-qa/boot-contacts.mjs')
  for (const z of [-1,1]) for (const [hz,phase] of [[30,0],[30,1],[60,0],[120,0]]) {
    const s=samples().live
    const p=s.players.find(q=>q.id==='CBA-ban')
    Object.assign(p,{pos:{x:0,z:0},vel:{x:0,z:0},facing:{x:1,z:0}})
    Object.assign(s,{players:[p],possession:null,lastTouch:null,selected:[p.id,null]})
    s.ball.pos={x:20,y:.11,z:25}
    const m=modelFor(p)
    const boots=surfaces(m.root).map(mesh=>['left','right'].map(name=>bootGeometry(mesh,name)))
    const at=k=>m.joints[k].getWorldPosition(vector())
    const step=hz===30 ? 2 : 1
    let gap=0,flight=0,span=Infinity,slip=0,last
    const support=[0,0]
    for(s.tick=79;s.tick<=290;s.tick++) {
      if(s.tick>79) {
        const move=s.tick<201 ? {x:1,z:0} : {x:0,z}
        movePlayer(p,{move,shield:true,sprint:false,aim:{x:1,z:0}},{dt:DT})
      }
      if(s.tick%step!==phase) continue
      m.draw(s,hz)
      if(s.tick<201) continue
      close(m.root.rotation.y,Math.PI/2)
      const feet=[at('leftFoot'),at('rightFoot')]
      span=Math.min(span,feet[1].z-feet[0].z)
      const heights=boots.map(pair=>pair.map(boot=>{boot.draw();return boot.clearanceMm()}))
      gap=heights.some(pair=>Math.min(...pair)>20) ? gap+step : 0
      flight=Math.max(flight,gap)
      for(let i=0;i<2;i++) {
        if(heights.every(pair=>pair[i]<1) && last?.heights.every(pair=>pair[i]<1)) {
          support[i]+=step
          slip=Math.max(slip,feet[i].distanceTo(last.feet[i]))
        }
      }
      last={heights,feet}
    }
    m.dispose()
    t.diagnostic(JSON.stringify({z,hz,phase,flight,span,slip,support}))
    assert.ok(flight<=5 && span>.07 && slip<.02 && Math.min(...support)>10)
  }
})

test('named carrier cuts reach the accepted foot on both meshes and clear the displayed endpoint',{
  skip:!existsSync(new URL('../sim-qa/turn-display.mjs',import.meta.url))
},async t=>{
  const {inspectTurnContacts}=await import('../sim-qa/turn-display.mjs')
  if (!inspectTurnContacts) return t.skip('requires skinned contact probe')
  let count=0, peak=0, overlap=0
  for(const [angle,rate] of [[-45,{fps:60}],[90,{fps:30,odd:true}],[-90,{fps:30,odd:true}],
      [-135,{fps:30}],[180,{fps:120}]]) {
    const hits=inspectTurnContacts({mode:'practice',gear:'jog',angle,from:199,to:255},rate)
    for (const hit of hits) {
      if (!hit.drawn || !hit.foot) continue
      count++
      for(const [i,pair] of hit.impact.entries()) {
        const error=Math.abs(pair[Number(hit.foot==='R')])
        const inside=-Math.min(...hit.endpoint[i])
        peak=Math.max(peak,error)
        overlap=Math.max(overlap,inside)
        assert.ok(error<=10 && inside<=10,JSON.stringify({angle,tick:hit.tick,rate,error,inside}))
      }
    }
  }
  if (!count) return t.skip('legacy dribbles have no anatomical foot')
  t.diagnostic(JSON.stringify({count,peak,overlap}))
})

test('the heel clears a reversing roll through the two frames after impact',{
  skip:!existsSync(new URL('../sim-qa/turn-display.mjs',import.meta.url))
},async t=>{
  const {inspectTurnContacts}=await import('../sim-qa/turn-display.mjs')
  if (!inspectTurnContacts) return t.skip('requires skinned contact probe')
  let count=0
  for(const angle of [-135,180]) {
    const trace={mode:'practice',gear:'jog',angle,from:210,to:210}
    for(const fps of [30,60]) {
      const [hit]=inspectTurnContacts(trace,{fps})
      if (!hit?.foot) continue
      assert.ok(hit.drawn)
      const after=hit.adjacent.filter(([tick])=>tick>hit.tick)
      assert.equal(after.length,fps/30)
      for (const [tick,levels] of after) for (const pair of levels) {
        count++
        assert.ok(Math.min(...pair)>=-10,JSON.stringify({angle,fps,tick,pair}))
      }
    }
  }
  if (!count) return t.skip('requires the named short roll')
})

test('sprint cuts keep both boots clear through the transfer and the outside foot ready',{
  skip:!existsSync(new URL('../sim-qa/turn-display.mjs',import.meta.url))
},async t=>{
  const {inspectTurnContacts}=await import('../sim-qa/turn-display.mjs')
  if (!inspectTurnContacts) return t.skip('requires skinned contact probe')
  let samples=0
  for (const [cut,angle,from,to,rate] of [
    [199,45,252,252,{fps:60}],
    [201,-180,212,245,{fps:60}],
    [201,180,212,245,{fps:120}],
    [202,135,212,245,{fps:30}],
    [201,-135,212,245,{fps:30,odd:true}]
  ]) {
    const trace={mode:'practice',gear:'sprint',cut,angle,from,to}
    const hits=inspectTurnContacts(trace,rate)
    for (const hit of hits) {
      if (!hit.drawn || !hit.foot) continue
      samples++
      for (const [i,pair] of hit.impact.entries()) {
        const error=Math.abs(pair[Number(hit.foot==='R')])
        const inside=-Math.min(...hit.endpoint[i])
        assert.ok(error<=10 && inside<=10,JSON.stringify({angle,cut,tick:hit.tick,rate,error,inside}))
      }
    }
  }
  if (!samples) return t.skip('requires sprint retouches')
  t.diagnostic(`${samples} sprint contacts at the displayed cadence`)
})

test('the outside support holds through a stumbling turn at half cadence',{
  skip:!existsSync(new URL('../sim-qa/turn-display.mjs',import.meta.url))
},async t=>{
  const {playTurn}=await import('../sim-qa/turn-inputs.mjs')
  const {bootGeometry}=await import('../sim-qa/boot-contacts.mjs')
  let m,boots,start,count=0
  playTurn({angle:135,gear:'jog'},s=>{
    if (!(s.tick%2) || s.tick>263) return
    const p=s.players.find(q=>q.id==='CBA-orl')
    if (!m) {
      m=modelFor(p)
      boots=surfaces(m.root).map(mesh=>bootGeometry(mesh,'right'))
      t.after(()=>m.dispose())
    }
    m.draw(s,30,{tickFraction:1},p)
    if (s.tick<259 || p.impact?.kind!=='stumble') return
    const foot=m.joints.rightFoot.getWorldPosition(vector())
    start??=foot
    for (const boot of boots) {
      boot.draw()
      assert.ok(boot.clearanceMm()<1)
    }
    assert.ok(foot.distanceTo(start)<.02)
    count++
  })
  if (!count) return t.skip('requires a paired stumble')
  assert.equal(count,3)
})

test('the trailing boot loads under the sprinting carrier between mirrored pushes',{
  skip:!existsSync(new URL('../sim-qa/turn-display.mjs',import.meta.url))
},async t=>{
  const {playTurn}=await import('../sim-qa/turn-inputs.mjs')
  const {bootGeometry}=await import('../sim-qa/boot-contacts.mjs')
  for (const angle of [-45,45]) {
    let m,boots,count=0,minHip=Infinity,maxSpan=0,flight=0,maxFlight=0,plant
    playTurn({angle,gear:'sprint'},s=>{
      if (s.tick>252) return
      const p=s.players.find(q=>q.id==='CBA-orl')
      if (!m) {
        m=modelFor(p)
        boots=surfaces(m.root).map(mesh=>['left','right'].map(side=>bootGeometry(mesh,side)))
        t.after(()=>m.dispose())
      }
      m.draw(s,60,{tickFraction:1},p)
      if (s.tick<218 || s.tick>232 || s.lastTouch?.playerId!==p.id || !s.lastTouch.foot) return
      const [l,r]=['left','right'].map(side=>m.joints[side+'Foot'].getWorldPosition(vector()))
      minHip=Math.min(minHip,m.joints.hips.getWorldPosition(vector()).y)
      maxSpan=Math.max(maxSpan,Math.hypot(l.x-r.x,l.z-r.z))
      const soles=boots.map(pair=>pair.map(boot=>{boot.draw();return boot.clearanceMm()}))
      flight=soles.some(pair=>Math.min(...pair)>20) ? flight+1 : 0
      maxFlight=Math.max(flight,maxFlight)
      if (soles.every(pair=>pair[Number(angle>0)]<1)) {
        const foot=angle>0?r:l
        plant??=foot
        assert.ok(foot.distanceTo(plant)<.02)
        count++
      }
    })
    if (!maxSpan) return t.skip('requires the named sprint roll')
    t.diagnostic(JSON.stringify({angle,minHip,maxSpan,maxFlight,count}))
    assert.ok(minHip>.74 && maxSpan<.75 && maxFlight<9 && count>=3)
  }
})

test('after a foul the recovering foot clears the frozen ball until actual placement',{
  skip:!existsSync(new URL('../sim-qa/turn-display.mjs',import.meta.url))
},async t=>{
  const {playTurn}=await import('../sim-qa/turn-inputs.mjs')
  const {bootGeometry}=await import('../sim-qa/boot-contacts.mjs')
  for (const [hz,odd] of [[60,false],[30,false],[30,true],[120,false]]) {
    let m,boots,stopped=0,ground=0,clearance=Infinity
    playTurn({angle:-135,gear:'jog'},s=>{
      if (s.tick>271 || (hz===30 && !!(s.tick%2)!==odd)) return
      const p=s.players.find(q=>q.id==='CBA-orl')
      if (!m) {
        m=modelFor(p)
        boots=surfaces(m.root).map(mesh=>['left','right'].map(side=>bootGeometry(mesh,side)))
        t.after(()=>m.dispose())
      }
      m.draw(s,hz,{tickFraction:1,replay:hz===120},p)
      if (s.tick<240 || s.tick>270 || !['stoppage','restart'].includes(s.phase)) return
      stopped++
      for (const pair of boots) {
        for (const boot of pair) {
          boot.draw()
          clearance=Math.min(clearance,boot.distanceTo(s.ball.pos)-.11)
        }
        if (pair.some(boot=>boot.clearanceMm()<1)) ground++
      }
    })
    if (!stopped) return t.skip('requires the foul and award')
    t.diagnostic(JSON.stringify({hz,odd,stopped,ground,clearance}))
    assert.ok(clearance>=0 && ground>=2*(stopped-4))
  }
})

test('releasing sprint early lets a cushioning boot become the next support',{
  skip:!existsSync(new URL('../sim-qa/turn-display.mjs',import.meta.url))
},async t=>{
  const {playTurn}=await import('../sim-qa/turn-inputs.mjs')
  const {createPractice}=await import('../integration/practice.mjs')
  const {bootGeometry}=await import('../sim-qa/boot-contacts.mjs')
  const game=createPractice({seed:42})
  const s=game.getState()
  const p=s.players.find(q=>q.id==='CBA-orl')
  const m=modelFor(p)
  t.after(()=>m.dispose())
  const boots=surfaces(m.root).map(mesh=>bootGeometry(mesh,'left'))
  let anchor,loaded=0,slip=0
  playTurn({angle:-135,gear:'sprint',cut:201},(_,c)=>{
    if (s.tick>=221) return
    if (c) game.step({...c,sprint:c.sprint && c.tick<189})
    m.draw(s,60,{tickFraction:1})
    if (s.tick<213 || s.tick>220) return
    if (boots.every(boot=>{boot.draw();return boot.clearanceMm()<1})) {
      const foot=m.joints.leftFoot.getWorldPosition(vector())
      anchor??=foot
      loaded++
      slip=Math.max(slip,anchor.distanceTo(foot))
    } else anchor=undefined
  })
  t.diagnostic(JSON.stringify({loaded,slip}))
  assert.ok(loaded>=4 && slip<.02)
})

test('the opposite heel clears a short roll through a sprint reversal',{
  skip:!existsSync(new URL('../sim-qa/turn-display.mjs',import.meta.url))
},async t=>{
  const {inspectTurnContacts}=await import('../sim-qa/turn-display.mjs')
  if (!inspectTurnContacts) return t.skip('requires skinned contact probe')
  let samples=0
  for (const [cut,angle,rate] of [[201,-180,{fps:60}],[201,-180,{fps:120}],
      [201,180,{fps:30}],[202,180,{fps:60}],
      [203,180,{fps:120}],[201,135,{fps:60}]]) {
    const [hit]=inspectTurnContacts({mode:'practice',gear:'sprint',cut,angle,from:234,to:234},rate)
    if (!hit?.foot) continue
    for (const levels of [hit.impact,hit.endpoint,
      ...hit.adjacent.filter(([tick])=>tick>hit.tick).map(row=>row[1])]) {
      for (const pair of levels) {
        assert.ok(Math.min(...pair)>=-10,JSON.stringify({cut,angle,rate,pair}))
        samples++
      }
    }
  }
  if (!samples) return t.skip('requires sprint retouches')
})

test('a late sprint cushion and a full reversal both load the opposite foot',{
  skip:!existsSync(new URL('../sim-qa/turn-display.mjs',import.meta.url))
},async t=>{
  const {playTurn}=await import('../sim-qa/turn-inputs.mjs')
  const {bootGeometry}=await import('../sim-qa/boot-contacts.mjs')
  for (const [cut,angle,from,to,side] of [[199,45,250,253,'left'],[199,-45,250,253,'right'],
      [201,180,208,212,'right']]) {
    let m,boots,start,hits=0,slip=0,loaded=0
    playTurn({gear:'sprint',cut,angle},s=>{
      if (s.tick>to) return
      const p=s.players.find(q=>q.id==='CBA-orl')
      if (!m) {
        m=modelFor(p)
        boots=surfaces(m.root).map(mesh=>bootGeometry(mesh,side))
        t.after(()=>m.dispose())
      }
      m.draw(s,60,{tickFraction:1},p)
      if (s.tick<from) return
      if (s.lastTouch?.playerId===p.id && s.lastTouch.foot && s.tick===s.lastTouch.tick) hits++
      if (boots.every(boot=>{boot.draw();return boot.clearanceMm()<1})) {
        const foot=m.joints[side+'Foot'].getWorldPosition(vector())
        start??=foot
        slip=Math.max(slip,start.distanceTo(foot))
        loaded++
      }
    })
    if (!hits) return t.skip('requires long sprint push')
    t.diagnostic(JSON.stringify({angle,loaded,slip}))
    assert.ok(loaded>=3 && slip<.02)
  }
})

test('a defender assigned keeper duty braces and settles in live play and replay',()=>{
  for (const team of [0,1]) {
    const s=samples().live
    const p=s.players.find(q=>q.team===team && q.position==='DF')
    const sign=team ? -1 : 1
    Object.assign(p,{pos:{x:-sign*52,z:0},vel:{x:0,z:0},facing:{x:sign,z:0}})
    const acting=modelFor(p),reference=modelFor(p)
    const matrices=m=>JOINTS.map(key=>m.joints[key].matrixWorld.toArray())
    const frames=[]
    try {
      s.players=[p]
      s.lastTouch=null
      s.ball.pos={x:p.pos.x+sign*2,y:.6,z:1}
      for(let i=0;i<60;i++) {
        s.tick=i
        s.phase=i<8?'shootout':i<22?'live':'goal'
        s.restart=i<8?{kind:'penalty',team:1-team,keeperId:p.id,dive:sign}:null
        s.events=i<22?[]:[{type:'goal',tick:22,team:1-team}]
        p.keeper={mode:i<8?'set':'dive',sign,hand:{x:sign*.42,y:.8,z:sign*.8},
          committed:{z:sign*1.72},dive:.48-Math.min(14,i-8)/60,penaltySide:sign}
        acting.draw(s,60)
        reference.draw(s,60,{}, {...p,position:'GK'})
        assert.deepEqual(matrices(acting),matrices(reference))
        frames.push({s:structuredClone(s),expected:matrices(acting)})
      }
      for(const row of [...frames,frames[22],frames[59]]) {
        acting.draw(row.s,60,{replay:true},row.s.players[0])
        assert.deepEqual(matrices(acting),row.expected)
      }
      delete p.keeper
      s.tick+=15
      s.phase='live'
      s.events=[]
      acting.draw(s,60)
      reference.draw(s,60)
      assert.deepEqual(matrices(acting),matrices(reference))
      assert.equal(p.position,'DF')
    } finally { acting.dispose(); reference.dispose() }
  }
})

// A glove can meet the ball between the coarser LOD's vertices.
function gloveSurface(mesh) {
  const {index,attributes:{skinIndex}}=mesh.geometry
  const vertices=new Map(), faces=[], nearest=vector()
  for (let i=0;i<skinIndex.count;i++) {
    if (mesh.skeleton.bones[skinIndex.getX(i)].name.endsWith('Hand')) vertices.set(i,vector())
  }
  for (let i=0;i<index.count;i+=3) {
    const points=[0,1,2].map(j=>vertices.get(index.getX(i+j)))
    if (points.every(Boolean)) faces.push(new THREE.Triangle(...points))
  }
  assert.ok(faces.length)
  return centre=>{
    for (const [i,v] of vertices) mesh.getVertexPosition(i,v).applyMatrix4(mesh.matrixWorld)
    let gap=Infinity
    for (const face of faces)
      gap=Math.min(gap,face.closestPointToPoint(centre,nearest).distanceTo(centre))
    return gap-.11
  }
}

// These shot trajectories require the gameplay build with the B02 gather.
test('scoop, overhead catch, moving gather and low parry use the swept and held ball centres', {
  skip:!existsSync(new URL('../sim-qa/turn-display.mjs',import.meta.url))
}, async t=>{
  const {matchFactory}=await import('../sim-qa/match.mjs')
  const {place,launch,xyz,xy}=await import('../sim-qa/support.mjs')
  const make=await matchFactory(20260064)
  let impact=0, follow=0, step=0, rebound=0
  for (const [weather,action,x,z,held,save] of [
    ['dry','shot',25,.3,.3,91], ['rain','chip',35,.85,.3,113],
    ['dry','chip',35,1.5,.45,97], ['dry','placed',35,2.7,.45,49],
    ['dry','loft',40,2.7,.15,61], ['rain',null,35,1.45,0,44], ['rain',null,35,-1.45,0,44]
  ]) for (const turn of action?[false,true]:[false]) {
    const {s,teams,tick}=make({weather})
    const p=place(teams[1].find(q=>q.position==='GK'),51,0)
    const shooter=place(teams[0].find(q=>q.id==='CBA-orl'),x,0)
    if (action) {
      s.selected[0]=shooter.id
      launch(s,xyz(x+.55,.11,.13))
    } else {
      place(shooter,12,-21)
      s.selected[1]=p.id
      launch(s,xyz(x,1.3,z),xyz(26,-4.5,0),xyz(0,0,19))
    }
    const views=[[30,0],[30,1],[60],[120]].map(([hz,phase])=>{
      const m=modelFor(p), meshes=surfaces(m.root)
      return {hz,phase,m,gaps:meshes.map(gloveSurface),motions:meshes.map(gloveProbe)}
    })
    try {
      for (let i=1;i<=save+12;i++) {
        tick(i===1 && action ? {action,edge:'release',held,aim:xy(1,z/(51-x))} : undefined,
          turn && i>save ? {move:xy(0,1)} : undefined)
        for (const {hz,phase,m,gaps,motions} of views) {
          if (hz===30 && i%2!==phase) continue
          m.draw(s,hz,{tickFraction:1,replay:hz===120})
          if (i<save-6) continue
          for (const measure of motions) step=Math.max(step,measure(i))
          if (i<save) continue
          const centre=vector().copy(s.ball.pos)
          if (i===save) {
            assert.equal(s.lastTouch.tick,i)
            assert.equal(s.lastTouch.playerId,p.id)
            assert.equal(s.lastTouch.kind,action?'catch':'parry')
            // The ball can travel a radius before the next
            // displayed frame. Compare the two poses at their own times.
            const collision=vector().copy(s.lastTouch.pos)
            const contact={...s,ball:{...s.ball,pos:{...s.lastTouch.pos}}}
            const pose=()=>JOINTS.map(key=>m.joints[key].matrixWorld.toArray())
            const endpoint=pose()
            if (!action) for (const gap of gaps) rebound=Math.max(rebound,Math.abs(gap(centre)))
            m.draw(contact,hz,{tickFraction:s.lastTouch.t,replay:hz===120})
            for (const gap of gaps) impact=Math.max(impact,Math.abs(gap(collision)))
            const hit=pose()
            m.draw(contact,hz,{replay:hz===120})
            assert.deepEqual(pose(),hit)
            m.draw(s,hz,{tickFraction:1,replay:hz===120})
            assert.deepEqual(pose(),endpoint)
          }
          if (action) {
            assert.equal(s.ball.heldBy,p.id)
            for (const gap of gaps) follow=Math.max(follow,Math.abs(gap(centre)))
          } else if (i>save) for (const gap of gaps) assert.ok(gap(centre)>-.01)
        }
      }
    } finally { for (const {m} of views) m.dispose() }
  }
  t.diagnostic('Peak mm for contact, gather, glove travel/tick and separate parry endpoint '+
    [impact,follow,step,rebound].map(v=>(v*1000).toFixed(2)))
  assert.ok(impact<.025 && follow<.025 && step<.26)
  assert.ok(rebound<.01,'inside parry endpoint '+rebound)
})

test('a low central parry lets the rebound-side palm open on an outfield rig',()=>{
  for (const team of [0,1]) for (const side of [-1,1]) {
    const s=samples().live, sign=team ? -1 : 1
    const p=s.players.find(q=>q.team===team && q.position==='DF')
    const m=modelFor(p), gaps=surfaces(m.root).map(gloveSurface)
    s.players=[p]
    s.lastTouch=null
    s.events=[]
    s.phase='shootout'
    s.restart=null
    p.facing={x:sign,z:0}
    p.pos={x:-52.5*sign,z:0}
    p.vel={x:0,z:0}
    const centre={x:p.pos.x+sign*.627,y:.11,z:0}
    p.keeper={mode:'reach',sign,hand:{x:sign*.42,y:.125,z:0},
      target:{x:p.pos.x+sign*.42,y:.11,z:0,t:.016}}
    try {
      s.ball.pos=centre
      for (s.tick=1;s.tick<18;s.tick++) m.draw(s,60)
      const t=.055
      s.lastTouch={kind:'parry',playerId:p.id,team,tick:s.tick,t,pos:centre,save:true}
      m.draw(s,60,{tickFraction:t})
      for (const gap of gaps) assert.ok(Math.abs(gap(vector().copy(centre)))<.025)
      s.ball.pos={x:centre.x+sign*.054,y:.129,z:side*.073}
      m.draw(s,60,{tickFraction:1})
      for (const gap of gaps) assert.ok(Math.abs(gap(vector().copy(s.ball.pos)))<.015)
    } finally {m.dispose()}
  }
})

for (const [action,x,z,held,caught,release] of [
  ['loft',40,2.7,.15,61,91],
  ['chip',35,1.5,.45,97,98],
  ['chip',35,1.5,.45,97,109],
  ['chip',35,1.5,.45,97,145]
]) for (const sign of [1,-1]) {
  test(`keeper carries a high catch into a running throw without a wrist reset, ${release} direction ${sign}`,async t=>{
    const {matchFactory}=await import('../sim-qa/match.mjs')
    const {place,launch,xyz,xy}=await import('../sim-qa/support.mjs')
    const make=await matchFactory(20260064)
    const {s,teams,tick}=make()
    const p=place(teams[1].find(q=>q.position==='GK'),51,0)
    s.selected[0]=place(teams[0].find(q=>q.id==='CBA-orl'),x,0).id
    launch(s,xyz(x+.55,.11,.13))
    const views=[[30,0],[30,1],[60],[120]].map(([hz,phase])=>{
      const m=modelFor(p), meshes=surfaces(m.root)
      t.after(()=>m.dispose())
      return {hz,phase,m,gaps:meshes.map(gloveSurface),motions:meshes.map(gloveProbe)}
    })
    let peak=0, impact=0, overlap=0
    for (let i=1;i<=release+27;i++) {
      tick(i===1 ? {action,edge:'release',held,aim:xy(1,z/(51-x))} : undefined,
        i<=caught ? undefined : {move:xy(0,sign),sprint:true,
          ...(i===release ? {action:'pass',edge:'release',held:.3,aim:xy(-1,0)} : {})})
      if (i===caught) assert.equal(s.lastTouch.kind,'catch')
      if (i===release) {
        assert.equal(s.lastTouch.kind,'throw')
        assert.equal(s.lastTouch.tick,i)
      }
      for (const {hz,phase,m,gaps,motions} of views) {
        if (hz===30 && i%2!==phase) continue
        const replay=hz===120
        m.draw(s,hz,{tickFraction:1,replay})
        if (i<release-3) continue
        for (const measure of motions) peak=Math.max(peak,measure(i))
        if (i<release) continue
        for (const gap of gaps) overlap=Math.max(overlap,-gap(vector().copy(s.ball.pos)))
        if (i===release) {
          const endpoint=gaps.map(gap=>gap(vector().copy(s.ball.pos)))
          const pos=s.lastTouch.pos
          m.draw({...s,ball:{...s.ball,pos}},hz,{tickFraction:s.lastTouch.t,replay})
          for (const gap of gaps) impact=Math.max(impact,Math.abs(gap(vector().copy(pos))))
          m.draw(s,hz,{tickFraction:1,replay})
          gaps.forEach((gap,k)=>close(gap(vector().copy(s.ball.pos)),endpoint[k]))
        }
      }
    }
    t.diagnostic('Peak mm for glove travel/tick, release error and overlap '+
      [peak,impact,overlap].map(v=>(v*1000).toFixed(2)))
    assert.ok(peak<.26 && impact<.025 && overlap<.01)
  })
}

// A release on a packet boundary can be displayed several times while the
// keeper switches from local prediction to the remote interpolation cursor.
for (const phase of [0,1]) {
  test(`running throw keeps both seats clear through a playerTicks handoff, phase ${phase}`,async t=>{
    const {matchFactory}=await import('../sim-qa/match.mjs')
    const {place,launch,xyz,xy,command}=await import('../sim-qa/support.mjs')
    const {encodeSnapshot,createSync}=await import('../sync/index.mjs')
    const make=await matchFactory(20260064)
    const {s,teams,tick}=make()
    const p=place(teams[1].find(q=>q.position==='GK'),51,0)
    s.selected[0]=place(teams[0].find(q=>q.id==='CBA-orl'),40,0).id
    launch(s,xyz(40.55,.11,.13))
    let now=0,base
    const views=[0,1].map(seat=>{
      const model=modelFor(p), meshes=surfaces(model.root)
      t.after(()=>model.dispose())
      return {seat,model,sync:createSync({seat,send(){},now:()=>now}),
        gaps:meshes.map(gloveSurface),steps:meshes.map(gloveProbe),seen:0}
    })
    for (let i=0;i<=126;i++) {
      now=i*1000/60
      if (i) {
        const shot=i===1 ? {action:'loft',edge:'release',held:.15,aim:xy(1,2.7/11)} : {}
        const run=i<=61 ? {} : {move:xy(0,1),sprint:true,
          ...(i===91 ? {action:'pass',edge:'release',held:.3,aim:xy(-1,0)} : {})}
        for (const {sync,seat} of views) sync.input(command(s,seat,seat ? run : shot))
        tick(shot,run)
      }
      if (!i || i%3===phase) {
        const packet=encodeSnapshot(s,base,i,1.8e12+now)
        base=structuredClone(s)
        for (const {sync} of views) assert.ok(sync.receive(packet))
      }
      for (const half of [0,.5]) {
        now=(i+half)*1000/60
        for (const v of views) {
          const timing={},frame=v.sync.sample(now,timing)
          const actor=frame.players.find(q=>q.id===p.id)
          const options={poseTick:timing.playerTicks[p.id]}
          assert.ok(Number.isFinite(options.poseTick))
          const touch=frame.lastTouch, fraction=timing.ballTick-frame.tick+1
          if (touch?.playerId===p.id && touch.tick===frame.tick && fraction>=touch.t && fraction<=1)
            options.tickFraction=fraction
          v.model.draw(frame,120,options,actor)
          if (i>=90) {
            const angles=Object.values(v.model.joints).map(j=>j.quaternion.toArray())
            v.model.draw(frame,120,options,actor)
            assert.deepEqual(Object.values(v.model.joints).map(j=>j.quaternion.toArray()),angles)
          }
          if (i<90) continue
          for (const step of v.steps) assert.ok(step(2*i+2*half)<.26,`seat ${v.seat} draw ${i+half}`)
          if (i<91) continue
          if (touch?.kind==='throw' && touch.tick===91) v.seen++
          for (const gap of v.gaps) assert.ok(gap(vector().copy(frame.ball.pos))>-.01,`seat ${v.seat} draw ${i+half}`)
        }
      }
    }
    for (const {seen} of views) assert.ok(seen>0)
  })
}

// Host events precede every third tick's snapshot. A release can therefore
// change selection while either the ball or the keeper still trails by a packet.
for (const [label,weather,start,caught,release,seat,draw,poseTick,ballTick] of [
  ['loft from dive','dry',2,63,66,0,66,63,66],
  ['immediate rain chip','rain',0,113,114,1,117,117,114],
  ['running rain chip','rain',1,114,144,1,147,147,144]
]) {
  test(`host throw handoff on ${label} keeps the displayed glove path clear`,async t=>{
    const {matchFactory}=await import('../sim-qa/match.mjs')
    const {place,launch,xyz,xy,command}=await import('../sim-qa/support.mjs')
    const {encodeSnapshot,createSync}=await import('../sync/index.mjs')
    const make=await matchFactory(20260064)
    const rain=weather==='rain'
    const {s,teams,tick}=make({weather})
    s.tick=start
    const keeper=place(teams[1].find(p=>p.id==='VGR-ave'),51,0)
    const x=rain?35:40
    s.selected[0]=place(teams[0].find(p=>p.id==='CBA-orl'),x,0).id
    launch(s,xyz(x+.55,.11,.13))
    let now=0,prior
    const sync=createSync({seat,send(){},now:()=>now})
    const poses=m=>JOINTS.map(k=>m.joints[k].matrixWorld.toArray())
    const views=[[60],[120],[30,0],[30,1]].map(([hz,phase])=>{
      const m=modelFor(keeper), meshes=surfaces(m.root)
      t.after(()=>m.dispose())
      return {hz,phase,m,steps:meshes.map(gloveProbe),gaps:meshes.map(gloveSurface),seen:false}
    })
    for (let i=start;i<=draw+9;i++) {
      now=i*1000/60
      if (i>start) {
        const shot=i===start+1 ? {action:rain?'chip':'loft',edge:'release',
          held:rain?.3:.15,aim:xy(1,(rain?.85:2.7)/(51-x))} : {}
        const out={
          ...(rain && i>caught ? {move:xy(0,1),sprint:true} : {}),
          ...(i===release ? {action:'pass',edge:'release',held:.3,aim:xy(-1,0)} : {})
        }
        sync.input(command(s,seat,seat ? out : shot))
        tick(shot,out)
      }
      if (i===caught || i===release) {
        assert.equal(s.lastTouch.tick,i)
        assert.equal(s.lastTouch.kind,i===caught?'catch':'throw')
        assert.equal(s.lastTouch.playerId,keeper.id)
      }
      for (const event of s.events) if (event.tick===i) sync.receive({v:1,type:'event',event})
      if (i===start || i%3===0) {
        assert.ok(sync.receive(encodeSnapshot(s,prior,i,1.8e12+now)))
        prior=structuredClone(s)
      }
      for (const half of [0,.5]) {
        now=(i+half)*1000/60
        const timing={},frame=sync.sample(now,timing)
        const actor=frame.players.find(p=>p.id===keeper.id)
        const options={poseTick:timing.playerTicks[actor.id]}
        const touch=frame.lastTouch, fraction=timing.ballTick-frame.tick+1
        if (touch?.playerId===actor.id && touch.tick===frame.tick && fraction>=touch.t && fraction<=1)
          options.tickFraction=fraction
        if (i===draw && !half) {
          close(options.poseTick,poseTick,1e-5)
          close(timing.ballTick,ballTick,1e-5)
          assert.equal(touch.kind,'throw')
          assert.equal(touch.tick,release)
        }
        for (const view of views) {
          const {hz,phase,m,steps,gaps}=view
          if ((half && hz!==120) || (hz===30 && i%2!==phase)) continue
          m.draw(frame,hz,options,actor)
          if (i<draw-2) continue
          const at=`${hz} Hz at ${i+half}`
          for (const step of steps) {
            const travel=step((i+half)*hz/60)
            if (i>=draw && i<=draw+2) assert.ok(travel<.26*Math.max(1,60/hz),`${at} glove step ${travel}`)
          }
          if (i<draw) continue
          view.seen=true
          for (const gap of gaps) {
            const d=gap(vector().copy(frame.ball.pos))
            assert.ok(d>-.01,`${at} glove overlap ${-d}`)
            if (i===draw && !half) assert.ok(d<.025,`${at} glove separation ${d}`)
          }
          if (i===draw && !half) {
            const shown=poses(m)
            m.draw(frame,hz,{replay:true,tickFraction:1},actor)
            m.draw(frame,hz,options,actor)
            assert.deepEqual(poses(m),shown,`${at} live pose after replay`)
          }
          if (i===draw+9 && !half && hz===60) {
            // The old release can remain lastTouch after a later selection.
            // That switch must be equivalent to starting a fresh live track.
            const changed={...frame,selected:[...frame.selected]}
            changed.selected[1]=frame.selected[1]===keeper.id ? teams[1].find(p=>p.id!==keeper.id).id : keeper.id
            assert.notEqual(changed.selected[1],frame.selected[1])
            const fresh=modelFor(actor)
            t.after(()=>fresh.dispose())
            fresh.draw(changed,hz,options,actor)
            m.draw(changed,hz,options,actor)
            assert.deepEqual(poses(m),poses(fresh),`${at} stale throw on selection`)
          }
        }
      }
    }
    assert.ok(views.every(v=>v.seen))
  })
}

/**
 * @param {string} id
 * @param {number} yaw
 * @param {number} speed
 * @param {number} stride
 * @param {number} lateral
 * @param {number} offset
 * @param {number} distance
 */
async function heelDrill(id,yaw,speed,stride,lateral,offset,distance) {
  const {planTouches,updatePossession} = await import('../dribble/index.mjs')
  const {stepBall} = await import('../ball/index.mjs')
  const s = samples().live
  const p = s.players.find(q=>q.id===id)
  if (!p) throw Error('missing receiver '+id)
  /** @param {number} x @param {number} z */
  const world = (x,z)=>({x:x*Math.cos(yaw)+z*Math.sin(yaw),z:z*Math.cos(yaw)-x*Math.sin(yaw)})
  Object.assign(s,{players:[p],tick:0,selected:[null,null],possession:null,lastTouch:null,events:[]})
  s.selected[p.team] = p.id
  Object.assign(p,{pos:world(0,0),vel:world(0,0),facing:world(0,1),balance:.92,
    stride,recovery:0})
  // Cross the midline just before arrival. Let the real planner and
  // physics decide the foot, contact time and subsequent slowing roll.
  const start = offset-lateral*(distance-.48)/speed
  s.ball = {pos:{...world(start,-distance),y:.11},vel:{...world(lateral,speed),y:0},spin:{x:0,y:0,z:0}}
  const frames = [structuredClone(s)]
  const hits = []
  for (let i=0;i<54;i++) {
    /** @type {import('../contracts/index.mjs').Context} */
    const ctx = {tick:++s.tick,dt:DT,clubs,commands:{},contacts:[],touches:[],evidence:[],path:[],
      prevBall:{...s.ball.pos},rng:()=>.5,emit:(type,data)=>({id:'heel-'+s.tick,type,tick:s.tick,...data})}
    movePlayer(p,undefined,ctx)
    planTouches(s,ctx)
    stepBall(s,ctx)
    updatePossession(s,ctx)
    if (s.lastTouch?.tick===s.tick) hits.push(s.lastTouch)
    frames.push(structuredClone(s))
  }
  return {p,frames,hits}
}

test('a pass crossing behind a stationary receiver loads the stride foot and leaves room to settle', async () => {
  const {bootGeometry} = await import('../sim-qa/boot-contacts.mjs')
  const {soleProbe,stances} = await import('../sim-qa/stance.mjs')
  for (const [id,yaw,speed,stride,lateral,offset,distance,feet] of /** @type {const} */ ([
    ['CBA-osk',.72,10.4,.28,-.66,-.023,3.12,'LL'],
    ['CBA-osk',-.72,10.4,.78,.66,.023,3.12,'RR'],
    ['VGR-ven',-1.6,12.1,.78,.66,.023,3.12,'RR'],
    ['CBA-orl',Math.PI/2,9,.28,-.66,-.023,3.12,'LL'],
    ['VGR-ven',0,8.6,.61,-.72,-.049,2.55,'LR']
  ])) {
    const {p,frames,hits} = await heelDrill(id,yaw,speed,stride,lateral,offset,distance)
    assert.equal(hits.slice(0,2).map(h=>h.foot).join(''),feet)
    const transfer = feet[0]!==feet[1]
    for (const [hz,phase,replay] of [[60,0,false],[120,0,false],[30,0,false],[30,1,true],[60,0,true]]) {
      const model = modelFor(p)
      const levels = []
      for (const mesh of surfaces(model.root)) {
        const boots = ['left','right'].map(side=>bootGeometry(mesh,side))
        /** @type {(ReturnType<ReturnType<typeof soleProbe>> & {tick:number})[][]} */
        const samples = [[],[]]
        /** @type {typeof samples[number]} */
        const recovery = []
        levels.push({boots,probes:boots.map(boot=>soleProbe(mesh,boot)),samples,recovery})
      }
      const label = [id,feet,hz,phase,replay].join('/')
      /** @type {ReturnType<typeof vector>[]} */
      let prior = []
      let gap=0, step=0, inside=0, span=Infinity, seen=0
      for (const state of frames) {
        if (hz===30 && state.tick%2!==phase) continue
        const hit = state.lastTouch
        if (hit?.tick===state.tick && hit.tick<=hits[1].tick) {
          model.draw(state,hz,{replay,tickFraction:hit.t},state.players[0])
          seen++
          for (const {boots} of levels) {
            const boot = boots[Number(hit.foot==='R')]
            boot.draw()
            gap = Math.max(gap,Math.abs(boot.distanceTo(hit.pos)-.11),boot.distanceTo(hit.contactPoint))
          }
        }
        model.draw(state,hz,{replay,tickFraction:1},state.players[0])
        const ankles = ['leftFoot','rightFoot'].map(k=>model.joints[k].getWorldPosition(vector()))
        for (let k=0;k<prior.length;k++) step=Math.max(step,ankles[k].distanceTo(prior[k]))
        prior=ankles
        for (const {boots,probes,samples,recovery} of levels) {
          for (const boot of boots) {
            boot.draw()
            inside=Math.max(inside,.11-boot.distanceTo(state.ball.pos))
          }
          if (!transfer && state.tick>=hits[1].tick+15) {
            const support = probes[Number(feet[0]==='L')]
            recovery.push({...support(),tick:state.tick})
          }
          if (state.tick>=hits[0].tick-2 && state.tick<=hits[1].tick) {
            probes.forEach((probe,k)=>samples[k].push({...probe(),tick:state.tick}))
            /** @param {{x:number,z:number}} v */
            const lateral = v=>v.x*Math.cos(yaw)-v.z*Math.sin(yaw)
            span = Math.min(span,Math.min(...boots[0].points().map(lateral))-
              Math.max(...boots[1].points().map(lateral)))
          }
        }
      }
      model.dispose()
      assert.equal(seen,hits.slice(0,2).filter(h=>hz!==30||h.tick%2===phase).length)
      assert.ok(gap<.01 && inside<.01 && span>0 && step<(hz===30 ? .30 : .20),
        JSON.stringify({label,gap,inside,span,step}))
      for (const {samples,recovery} of levels) {
        const loads = samples.map(sequence=>stances(sequence))
        for (const support of loads)
          assert.ok((support.vertices.max??0)<20,label+' loaded slip')
        const count = samples[0].length
        if (transfer) {
          assert.ok(loads.every(load=>load.loadedSamples>=2),label+' weight transfer')
          assert.ok(samples[0].every((q,i)=>Math.min(q.minMm,samples[1][i].minMm)<5),label+' support')
        } else {
          assert.ok(loads[Number(feet[0]==='L')].loadedSamples>=count-1,label+' support')
          // A stopped ball should not trigger a late lift between 30 Hz draws.
          const settled = stances(recovery)
          assert.ok(recovery.length>=4 && settled.loadedSamples===recovery.length,label+' late lift')
          assert.ok((settled.vertices.max??Infinity)<20,label+' recovery drift')
        }
      }
    }
  }
})

for (const transfer of [false,true]) {
  const name = transfer ? 'a crossing roll frees the other heel' : 'a central roll keeps the same heel ready'
  test(name+' through the second touch, mirrored at both 30 Hz phases and 60/120 Hz', async () => {
    const {bootGeometry} = await import('../sim-qa/boot-contacts.mjs')
    const {soleProbe,stances} = await import('../sim-qa/stance.mjs')
    // Straddle the lane boundary, then vary arrival speed so the second
    // touch falls on either side of an even-frame draw.
    const rolls = transfer
      ? [[10.4,-.037],[10.7,-.03425],[10.7,-.0345],[10.1,-.0365]]
      : [[10.4,-.032],[10.4,-.035],[10.4,-.036]]
    for (const [speed,offset] of rolls) for (const sign of [1,-1]) {
      const first = sign===1 ? 'L' : 'R'
      const second = transfer ? (sign===1 ? 'R' : 'L') : first
      const {p,frames,hits} = await heelDrill('CBA-osk',.72*sign,speed,sign===1 ? .28 : .78,
        -.66*sign,offset*sign,3.12)
      assert.deepEqual(hits.map(hit=>hit.foot),[first,second])
      const end = hits[1]
      assert.equal(end.t,0)
      for (const [hz,phase,replay] of /** @type {const} */ ([
        [60,0,false],[120,0,false],[30,0,false],[30,1,false],[30,0,true],[30,1,true],[60,0,true],[120,0,true]
      ])) {
        const label = [speed,offset,first,second,hz,phase,replay].join('/')
        const model = modelFor(p)
        const levels = surfaces(model.root).map(/** @param {THREE.SkinnedMesh} mesh */ mesh=>{
          const boots = ['left','right'].map(side=>bootGeometry(mesh,side))
          /** @type {(ReturnType<ReturnType<typeof soleProbe>> & {tick:number})[][]} */
          const samples = [[],[]]
          return {boots,probes:boots.map(boot=>soleProbe(mesh,boot)),samples}
        })
        let previous,seen=false
        for (const state of frames) {
          const tick = state.tick
          if (hz===30 && tick%2!==phase) continue
          const hit = state.lastTouch?.tick===tick
          model.draw(state,hz,{replay,tickFraction:hit ? 1 : undefined},state.players[0])
          if (tick<hits[0].tick) continue
          const ankle = model.joints[second==='L' ? 'leftFoot' : 'rightFoot'].getWorldPosition(vector())
          // Check the actual consecutive draws, including a skipped hit on
          // odd/even playback. Do not insert a synthetic impact frame.
          if (!seen && tick>=end.tick) {
            assert.ok(previous,label+' missing approach')
            const step = previous.distanceTo(ankle)
            assert.ok(step < (transfer ? .15 : .05),label+' step '+step)
            seen=true
          }
          previous=ankle
          for (const {boots,probes,samples} of levels) {
            for (const [i,boot] of boots.entries()) {
              boot.draw()
              samples[i].push({...probes[i](),tick})
              assert.ok(boot.distanceTo(state.ball.pos)>.10,label+' overlap at '+tick)
            }
            if (tick===end.tick) {
              const boot = boots[Number(second==='R')]
              assert.ok(Math.abs(boot.distanceTo(end.pos)-.11)<.01,label+' missed heel')
            }
          }
          if (tick>=end.tick+4) break
        }
        model.dispose()
        assert.ok(seen,label)
        for (const {samples} of levels) {
          for (const foot of samples) assert.ok((stances(foot).vertices.max??0)<20,label+' drift')
          for (const [i,q] of samples[0].entries())
            assert.ok(Math.min(q.minMm,samples[1][i].minMm)<5,label+' no support at '+q.tick)
        }
      }
    }
  })
}

test('a roll across the heels transfers support clear of the second touch in replay', async () => {
  const {createPractice} = await import('../integration/practice.mjs')
  const {command,xy} = await import('../sim-qa/support.mjs')
  const {bootGeometry} = await import('../sim-qa/boot-contacts.mjs')
  const {soleProbe,stances} = await import('../sim-qa/stance.mjs')
  /** @param {number} degrees */
  const direction = degrees=>xy(Math.cos(degrees*Math.PI/180),Math.sin(degrees*Math.PI/180))
  for (const angle of [60.07,60.1]) {
    const game = createPractice({mode:'offline',seed:42}), s = game.getState()
    const receiver = s.players.find(/** @param {import('../contracts/index.mjs').Player} p */ p=>p.id==='CBA-osk')
    if (!receiver) throw Error('missing receiver')
    const tracks = [1,2,3].map(interval=>{
      const model = modelFor(receiver)
      const levels = surfaces(model.root).map(/** @param {THREE.SkinnedMesh} mesh */ mesh=>{
        const boots = ['left','right'].map(side=>bootGeometry(mesh,side))
        const support = soleProbe(mesh,boots[0])
        /** @type {(ReturnType<typeof support> & {tick:number})[]} */
        const samples = []
        return {boots,support,samples}
      })
      return {interval,model,levels,previous:0,seen:false}
    })
    // Replay the pass, one-two and return pass with fixed world axes.
    const passes = /** @type {const} */ ([
      [192,214,'pass',xy()],[456,486,'oneTwo',direction(-90)],[527,552,'pass',direction(angle)]
    ])
    const hits = []
    for (let tick=1;tick<=651;tick++) {
      const move = tick>=314 && tick<=486 ? direction(-30) : xy()
      const c = command(s,0,{move,aim:move,assist:.5})
      for (const [start,end,action,aim] of passes) {
        if (tick<start || tick>end) continue
        c.action=action
        c.aim=aim
        c.held=(Math.min(tick+1,end)-start)*DT
        c.edge=tick===start ? 'press' : tick===end ? 'release' : 'hold'
      }
      game.step(c)
      const hit = s.lastTouch?.playerId===receiver.id && s.lastTouch.tick===tick ? s.lastTouch : null
      if (hit && tick>=610) hits.push([tick,hit.foot])
      for (const track of tracks) {
        const {interval,model,levels} = track
        if (interval===2 && tick%2===0 || interval===3 && (tick<480 || tick%3)) continue
        const before = tick>=614 && hit?.foot==='R' ? model.joints.rightFoot.getWorldPosition(vector()) : null
        model.draw(s,60/(tick-track.previous),{replay:true,tickFraction:hit ? 1 : undefined},receiver)
        if (before && interval<=2) {
          const step = before.distanceTo(model.joints.rightFoot.getWorldPosition(vector()))
          assert.ok(step<.15,JSON.stringify({angle,interval,tick,step}))
        }
        track.previous=tick
        if (tick<614) continue
        for (const {boots,support,samples} of levels) {
          for (const boot of boots) {
            boot.draw()
            const gap = boot.distanceTo(s.ball.pos)-.11
            assert.ok(gap>=-.01,JSON.stringify({angle,interval,tick,gap}))
          }
          if (hit?.foot==='R') {
            assert.ok(Math.abs(boots[1].distanceTo(hit.pos)-.11)<.01)
            track.seen=true
          }
          if (track.seen) samples.push({...support(),tick})
        }
      }
    }
    assert.deepEqual(hits,[[616,'L'],[627,'R']])
    for (const {seen,levels,model} of tracks) {
      model.dispose()
      assert.ok(seen)
      for (const {samples} of levels) {
        const load = stances(samples)
        assert.ok(load.loadedSamples===samples.length && (load.vertices.max??Infinity)<20)
      }
    }
  }
})

// Short log from the seed 42 ground pass, independent of subsequent AI
// decisions. Post-step XZ, velocity, facing, stride, ball XZ and velocity.
const passTrack = [
  [948,1.470299,.184212,0,0,-.513213,-.858261,.295938,3.283918,.416139,-5.054972,.416189],
  [951,1.462712,.179647,-.318664,-.151919,-.856573,-.516026,.302885,3.037289,.436445,-4.810585,.396068],
  [954,1.458265,.177623,.103052,.060616,-.517282,-.855815,.308314,2.802821,.455749,-4.568517,.376138],
  [957,1.471162,.185061,.422966,.211206,-.064123,-.997942,.319672,2.5804,.474061,-4.328639,.356388],
  [960,1.501035,.197689,.770946,.297817,.378286,-.925689,.342442,2.347478,.578531,-5.995034,7.742855],
  [963,1.546794,.217599,1.027686,.532947,.728028,-.685547,.374827,2.049964,.962834,-5.90634,7.62936],
  [966,1.599001,.252956,1.005237,.875125,.940641,-.339404,.413586,1.756823,1.341491,-5.819483,7.517165]
]
const remotePass = {
  playerId:'CBA-osk',team:0,kind:'pass',foot:'R',tick:960,t:.29399667518,deliberate:true,save:false,
  pos:{x:2.418391854,y:.11,z:.487400049}, contactPoint:{x:2.481130884,y:.11,z:.397046222}
}
const passTime = remotePass.tick-1+remotePass.t
const splitId = {playerId:remotePass.playerId,tick:remotePass.tick,t:remotePass.t}

function passSample(cursor,paired,marked) {
  const s = samples().live
  const p = s.players.find(q=>q.id===remotePass.playerId)
  const i = Math.floor((cursor-948)/3)
  const a = passTrack[i], b = passTrack[i+1], u = (cursor-a[0])/3
  const value = j=>a[j]+(b[j]-a[j])*u
  const yaw = Math.atan2(a[5],a[6]) + u*Math.atan2(b[5]*a[6]-a[5]*b[6],a[5]*b[5]+a[6]*b[6])
  Object.assign(p,{pos:{x:value(1),z:value(2)},vel:{x:value(3),z:value(4)},
    facing:{x:Math.sin(yaw),z:Math.cos(yaw)},stride:value(7),balance:1,recovery:0})
  s.players=[p]
  s.selected=['CBA-sul','VGR-ves']
  s.possession=null
  s.tick=paired ? (cursor<951 ? 954 : cursor<957 ? 960 : 966) : 3*Math.floor(cursor/3)+3
  s.lastTouch=s.tick>=960 ? remotePass : null
  s.events=s.lastTouch ? [{...remotePass,type:'kick',id:'test-pass'}] : []
  const before=cursor<passTime
  const split=a[0]===957
  const weight=split ? before ? (cursor-957)/(passTime-957) : (cursor-passTime)/(960-passTime) : u
  const body=split && !before ? b : a
  s.ball.vel={x:body[10],y:0,z:body[11]}
  s.ball.pos={y:.11}
  for (const [j,key] of [[8,'x'],[9,'z']]) {
    const from=split && !before ? remotePass.pos[key] : a[j]
    const to=split && before ? remotePass.pos[key] : b[j]
    s.ball.pos[key]=from+(to-from)*weight
  }
  const options={poseTick:cursor,ballTick:cursor,splitTouch:s.lastTouch && marked ? splitId : undefined}
  return {s,p,options}
}

test('Remote pass follows the displayed centre through packet holds, skipped impact and retries', async t=>{
  const {bootGeometry}=await import('../sim-qa/boot-contacts.mjs')
  for (const paired of [true,false]) for (const [fps,offset] of [[60,0],[30,0],[30,1],[120,0]]) {
    const model=modelFor(passSample(948,paired,false).p)
    t.after(()=>model.dispose())
    const boots=surfaces(model.root).map(mesh=>bootGeometry(mesh,'right'))
    assert.equal(boots.length,2)
    let crossed=false, plant, checks=0
    for (let cursor=948+(paired ? .5024 : 0)+offset; cursor<964; cursor+=60/fps) {
      const {s,p,options}=passSample(cursor,paired,!crossed)
      const before=JSON.stringify(s)
      model.draw(s,fps,options,p)
      const pose=rigPose(model)
      model.draw(s,fps,options,p)
      assert.deepEqual(rigPose(model),pose)
      assert.equal(JSON.stringify(s),before)
      if (cursor>=955) {
        const support=model.joints.leftFoot.getWorldPosition(vector())
        plant??=support
        assert.ok(plant.distanceTo(support)<.001)
      }
      if (cursor<passTime) continue
      for (const boot of boots) {
        boot.draw()
        const actual=boot.distanceTo(s.ball.pos)-.11
        if (!crossed) {
          const gap=boot.distanceTo(remotePass.pos)-.11
          assert.ok(Math.abs(gap)<.01,JSON.stringify({paired,fps,cursor,gap}))
          assert.ok(boot.distanceTo(remotePass.contactPoint)<.01)
        }
        assert.ok(actual>0,'the outbound ball clears the boot')
      }
      crossed=true
      checks++
    }
    assert.ok(checks>=2)
  }
})

test('A split pass has one crossing and retires a cancelled event even when its envelope survives',async ()=>{
  const {createSplit}=await import('../motion/split.mjs')
  const event={...remotePass,type:'kick'}
  for(const cancel of ['none','marker','switch','rewind','phase','replace']) {
    const split=createSplit()
    function step(cursor,marker,change=false) {
      const {s,p}=passSample(cursor,true,true)
      if (change && cancel==='phase') s.phase='stoppage'
      if (change && cancel==='replace') s.lastTouch={...remotePass,playerId:'CBA-sul'}
      split.begin(p,s,false,cursor,cursor,change && cancel==='switch',marker)
      split.advance(1,1)
      return split.select(event)
    }
    assert.equal(step(951.5,splitId),null)
    assert.equal(step(957.5,splitId),null)
    assert.equal(step(cancel==='rewind'?956:958.5,cancel==='marker'?undefined:splitId,true),null)
    const result=step(960.5,splitId)
    if (cancel!=='none') {
      assert.equal(result,null)
      assert.equal(step(961.5,undefined),null)
      continue
    }
    assert.equal(result,remotePass)
    close(split.now,960.5)
    split.begin(passSample(960.5,true,true).p,passSample(960.5,true,true).s,false,960.5,960.5,false,splitId)
    split.advance(1,0)
    close(split.now,960.5)
    assert.equal(step(961.5,undefined),remotePass)
    close(split.now,961.5)
    assert.equal(step(956,undefined),null)
  }
})

test('Offline, selected and replay poses ignore remote split metadata',t=>{
  for (const mode of ['offline','selected','replay']) {
    const a=modelFor(passSample(948,true,false).p), b=modelFor(passSample(948,true,false).p)
    t.after(()=>{a.dispose();b.dispose()})
    for (let cursor=948;cursor<964;cursor++) {
      const {s,p,options}=passSample(cursor,true,true)
      if (mode==='selected') s.selected[0]=p.id
      const reference=mode==='replay'?{replay:true}:mode==='selected'?{poseTick:cursor}:{}
      a.draw(s,60,reference,p)
      b.draw(s,60,{...reference,ballTick:cursor,splitTouch:options.splitTouch},p)
      assert.deepEqual(rigPose(a),rigPose(b))
    }
  }
})
