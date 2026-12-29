import test from 'node:test'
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
    if (c) movePlayer(p, c, { dt: DT })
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
  const mesh = root.children.find(child => child.isSkinnedMesh)
  const ball = new THREE.Vector3(p.pos.x + p.vel.x * DT + .61, .11, .13)
  s.lastTouch = { playerId: p.id, team: p.team, tick: s.tick + 1,
    t: .25, pos: { ...ball }, kind: 'pass', deliberate: true, save: false }
  frame(c)
  const anchor = at('leftFoot')
  close(anchor.y, .045 * height)
  const v = vector()
  let gap = Infinity
  for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
    mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld)
    gap = Math.min(gap, v.distanceTo(ball) - .11)
    assert.ok(v.y > -.001, 'boot penetrates turf')
  }
  t.diagnostic(`moving pass boot clearance ${(gap * 1000).toFixed(2)} mm`)
  close(gap, 0, .005)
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
  frame()
  assert.ok(at('head').y > head + .18)
  close(at('leftFoot').x, at('rightFoot').x)
  for (let i = 0; i < 30; i++) frame()
  close(at('leftFoot').y, ground)
  s.events.push({ type: 'save', tick: s.tick + 1, playerId: p.id, pos: { x: .45, y: 1, z: .2 } })
  frame()
  assert.ok(at('rightHand').x > .2)
  close(at('rightFoot').y, ground)
  for (let i = 0; i < 30; i++) frame()
  assert.ok(joints.leftArm.rotation.x > 0)
})

test('held ball overrides stale glove offsets and follows keeper heading through release', t => {
  const { p, s, frame, at } = scene(t, 0)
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
  frame()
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
