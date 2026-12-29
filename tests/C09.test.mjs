import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// The isolated C09 branch lacks pitch and keeper contracts. In integration
// always load the actual dependencies and propagate any import failure.
async function loadEvaluator() {
  if (existsSync(new URL('../pitch/index.mjs', import.meta.url))) {
    return import('../offside/index.mjs')
  }
  const dir = mkdtempSync(join(tmpdir(), 'fifos-C09-'))
  try {
    mkdirSync(join(dir, 'pitch'))
    mkdirSync(join(dir, 'offside'))
    mkdirSync(join(dir, 'contracts'))
    // Only the two lineup cases exercised here, normal and dismissed.
    writeFileSync(join(dir, 'contracts/keeper.mjs'), `export function effectiveKeeper(s, team) {
      const side = s.players.filter(p => p.team === team)
      const gk = side.find(p => p.position === 'GK')
      return gk?.red ? side.find(p => !p.red) : gk
    }`)
    writeFileSync(join(dir, 'pitch/index.mjs'), `export const pitch = {
      halfLength:52.5, halfWidth:34, lineWidth:0.12, goalWidth:7.32,
      goalHeight:2.44, ballRadius:0.11, goalArea:{frontX:47,halfWidth:9.16}
    }`)
    const file = join(dir, 'offside/index.mjs')
    copyFileSync(new URL('../offside/index.mjs', import.meta.url), file)
    return await import(pathToFileURL(file))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
const { evaluateOffside } = await loadEvaluator()

const point = (x, z = 0, y = 0.11) => ({ x, y, z })
const player = (id, team, x, position = 'DF') =>
  ({ id, team, position, pos: { x, z: 0 }, vel: { x: 0, z: 0 }, red: false })

function match(x = 32) {
  return {
    phase: 'live', period: 1, attack: [1, -1], tick: 40, offside: null, restart: null,
    players: [player('passer', 0, 10, 'MF'), player('runner', 0, x, 'FW'),
      player('back', 1, 30), player('keeper', 1, 50, 'GK'), player('cover', 1, 20)]
  }
}

function touch(s, playerId, t, props = {}) {
  const { team, pos } = s.players.find(p => p.id === playerId)
  return { playerId, team, t, tick: s.tick, kind: 'pass', deliberate: true,
    save: false, pos: point(pos.x, pos.z), ...props }
}

function step(s, touches = [], options = {}) {
  const result = evaluateOffside(s, { dt: 1 / 60, touches, contacts: [], path: [], ...options })
  s.tick++
  return result
}

function play(s, id, props) {
  return step(s, [touch(s, id, 0.5, props)])
}

test('level with second-last opponent or last two remains onside after breaking away', () => {
  for (const keeperX of [30, 50]) {
    const s = match(30)
    s.players[3].pos.x = keeperX
    assert.equal(play(s, 'passer'), null)
    s.players[1].pos.x = 40
    assert.equal(play(s, 'runner'), null)
  }
})

test('level with the leading ball surface or on halfway paint is onside', () => {
  for (const [x, ballX] of [[35.11, 35], [0.06, -3], [-1, -3]]) {
    const s = match(x)
    s.players[2].pos.x = s.players[4].pos.x = -2
    play(s, 'passer', { pos: point(ballX) })
    assert.equal(play(s, 'runner'), null)
  }
})

test('eligible points of both teams count, arms and hands do not', () => {
  for (const part of ['leftHand', 'rightForeArm', 'leftArm', 'head', 'chest', 'rightToe']) {
    const s = match(30)
    s.players[1].joints = { [part]: point(30.2) }
    s.players[2].joints = { rightHand: point(31), leftFoot: point(30.1) }
    play(s, 'passer')
    const call = play(s, 'runner')
    assert.equal(Boolean(call), ['head', 'chest', 'rightToe'].includes(part), part)
    if (call) assert.equal(call.snapshot.opponentX, 30.1)
  }
})

test('inactive runner is not penalised and an onside teammate replaces the snapshot', () => {
  const s = match()
  s.players.push(player('wing', 0, 22))
  assert.equal(play(s, 'passer'), null)
  assert.equal(step(s, [], { path: [{ t: 0, pos: point(31.9) }, { t: 1, pos: point(32.1) }] }), null)
  s.players[1].pos.x = 28
  assert.equal(play(s, 'wing'), null)
  assert.equal(play(s, 'runner'), null)
})

test('first contact for open play, release for a live goalkeeper throw', () => {
  for (const kind of ['pass', 'throw']) {
    const s = match(30.05)
    s.players[1].vel.x = 6
    s.players[0].position = 'GK'
    s.lastRestart = { team: 0, kind: 'throw', tick: 5, t: 0.9, takerId: 'passer' }
    const touches = [touch(s, 'passer', 0.9, { kind }), touch(s, 'passer', 0.1, { kind })]
    assert.equal(step(s, touches), null)
    assert.equal(touches[0].t, 0.9)
    const result = play(s, 'runner')
    if (kind === 'throw') assert.equal(result.snapshot.t, 0.9)
    else assert.equal(result, null)
  }
})

test('ordered same-tick touches retain saves and deflections, reset on deliberate play', () => {
  for (const [kind, deliberate, save, expected] of [
    ['parry', true, true, 'save'], ['block', false, false, 'deflection'],
    ['clearance', true, false, null], ['handball', true, false, null]
  ]) {
    const s = match()
    const call = step(s, [touch(s, 'runner', 0.72), touch(s, 'passer', 0.1),
      touch(s, 'back', 0.4, { kind, deliberate, save }), touch(s, 'keeper', 0.9)])
    if (!expected) assert.equal(call, null)
    else {
      assert.equal(call.snapshot.rebound, expected)
      assert.equal(call.t, 0.72)
      assert.equal(call.tick, 40)
      assert.equal(call.playerId, 'runner')
      assert.equal(call.type, 'restart')
      assert.equal(call.reason, 'offside')
      assert.equal(call.team, 1)
      assert.deepEqual(call.restart, { kind: 'indirect', team: 1, pos: { x: 32, z: 0 } })
      assert.equal(s.offside, null)
    }
  }
})

test('an accidental teammate touch can create a second active snapshot', () => {
  const s = match()
  s.players.push(player('awayRunner', 1, -8, 'FW'))
  play(s, 'passer')
  play(s, 'back', { deliberate: false })
  assert.equal(play(structuredClone(s), 'awayRunner').team, 0)
  assert.equal(play(s, 'runner').team, 1)
})

test('save and post rebound survive JSON round-trip until actual involvement in own half', () => {
  const s = match()
  play(s, 'passer', { kind: 'shot' })
  play(s, 'keeper', { kind: 'tip', save: true })
  s.events = [{ type: 'post', tick: s.tick }]
  assert.equal(step(s), null)
  const copy = JSON.parse(JSON.stringify(s))
  copy.players[1].pos.x = -4
  const call = play(copy, 'runner', { pos: point(-4.2, 8) })
  assert.deepEqual(call.restart.pos, { x: -4.2, z: 8 })
  assert.equal(call.snapshot.tick, 40)
  assert.equal(call.snapshot.runners[0].x, 32)
})

for (const kind of ['throw', 'corner', 'goalKick', 'direct', 'indirect']) {
  test(`C12 ${kind} delivery applies the correct exemption only to the initial play`, () => {
    const s = match()
    s.players.push(player('wing', 0, 35, 'FW'))
    s.lastRestart = { kind, tick: s.tick, t: 0.1, team: 0, takerId: 'passer', otherTouched: false }
    const call = step(s, [touch(s, 'passer', 0.1, { kind }), touch(s, 'runner', 0.6)])
    if (kind === 'direct' || kind === 'indirect') {
      assert.equal(call.playerId, 'runner')
    } else {
      assert.equal(call, null)
      assert.equal(play(s, 'wing').playerId, 'wing')
    }
    assert.equal(s.lastRestart.otherTouched, false)
  })
}

test('ends switch and goal-area placement uses the side awarded the kick', () => {
  for (const [x, z, expectedX, expectedZ] of [[49, 3, 47, 3], [-49, 3, -49, 3],
    [49, 10, 49, 10], [-51, 34.05, -51, 34]]) {
    const s = match()
    s.period = 2
    s.attack = [-1, 1]
    for (const p of s.players) p.pos.x *= -1
    play(s, 'passer')
    const call = play(s, 'runner', { pos: point(x, z) })
    assert.deepEqual(call.pos, { x, z })
    assert.deepEqual(call.restart.pos, { x: expectedX, z: expectedZ })
  }
})

test('planned attempt near the ball must also challenge an opponent before clearance', () => {
  for (const opponentZ of [0, 3]) {
    const s = match()
    play(s, 'passer')
    s.players[2].pos = { x: 32.5, z: opponentZ }
    const call = step(s, [touch(s, 'back', 0.6)], {
      contacts: [{ id: 'boot', playerId: 'runner', team: 0, kind: 'volley', t: 0.4,
        pos: point(32, 0.32), radius: 0.1, impulse: point(2), vel: point(1) }],
      path: [{ t: 0, pos: point(31.9) }, { t: 1, pos: point(32.1) }]
    })
    if (opponentZ) assert.equal(call, null)
    else {
      assert.equal(call.involvement, 'challenge')
      assert.equal(call.t, 0.4)
    }
  }
})

test('goal-bound shot screened close to keeper, clear sightline allows play', () => {
  for (const z of [0, 1]) {
    const s = match(48)
    s.players[1].pos.z = z
    const call = step(s, [touch(s, 'passer', 0.2, { kind: 'shot' })], {
      path: [{ t: 0, pos: point(10) }, { t: 0.2, pos: point(10) }, { t: 1, pos: point(10.3) }]
    })
    if (z) assert.equal(call, null)
    else {
      assert.equal(call.involvement, 'screen')
      assert.equal(call.t, 0.2)
      assert.deepEqual(call.restart.pos, { x: 48, z: 0 })
    }
  }
})

test('a live shot can screen either team’s emergency keeper after dismissal with no subs left', () => {
  for (const team of [0, 1]) for (const z of [0, 1]) {
    const s = match(48)
    const [, runner, standIn, dismissed] = s.players
    const defending = 1 - team
    const sign = s.attack[team]
    for (const p of s.players) {
      if (team === 1) p.team = 1 - p.team
      p.pos.x *= sign
    }
    dismissed.red = true
    standIn.id = defending === 1 ? 'VGR-blu' : 'CBA-dem'
    standIn.pos = { x: 50 * sign, z: 0 }
    s.competition = { subs: 5 }
    s.personnel = [{}, {}]
    s.personnel[defending] = { used: 5, dismissed: [dismissed.id], injuries: [], waiting: [] }
    runner.pos.z = z
    play(s, 'passer', { kind: 'shot' })
    const call = step(s, [], { path: [
      { t: 0, pos: point(36 * sign) }, { t: 1, pos: point(36.36 * sign) }
    ] })
    assert.equal(standIn.position, 'DF')
    if (z) assert.equal(call, null)
    else {
      assert.equal(call?.involvement, 'screen', standIn.id)
      assert.equal(call.playerId, runner.id)
      assert.deepEqual(call.restart, { kind: 'indirect', team: defending, pos: runner.pos })
    }
  }
})

test('dismissed defenders are excluded, stoppages and shootouts clear memory', () => {
  for (const phase of ['stoppage', 'restart', 'halftime', 'shootout']) {
    const s = match(27)
    s.players[2].red = true
    play(s, 'passer')
    assert.equal(s.offside.frames[0].lineX, 20)
    s.phase = phase
    assert.equal(play(s, 'runner'), null)
    assert.equal(s.offside, null)
  }
})
