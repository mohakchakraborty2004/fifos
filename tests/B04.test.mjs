import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createInput } from '../input/index.mjs'

const dt = 1 / 60
const zero = { x: 0, z: 0 }

function seat(bindings) {
  const pad = { connected: true, axes: [0, 0, 0, 0], buttons: [] }
  const target = Object.assign(new EventTarget(), {
    navigator: { getGamepads: () => [null, pad] },
    document: Object.assign(new EventTarget(), { activeElement: null }),
  })
  const input = createInput({ target, bindings })
  let tick = 0
  function key(code, down = true, options = {}) {
    const event = new Event(down ? 'keydown' : 'keyup', { cancelable: true })
    target.dispatchEvent(Object.assign(event, { code, ...options }))
    return event.defaultPrevented
  }
  function button(index, pressed = true) {
    pad.buttons[index] = { pressed, value: +pressed }
  }
  function frame(attacking = true, options = {}) {
    return input.sample({
      tick: ++tick, matchId: 'friendly', attacking, forward: { x: 1, z: 0 }, dt, ...options,
    })
  }
  return { target, input, pad, key, button, frame }
}

const cases = [
  ['KeyJ', 0, 'pass', 'contain'],
  ['KeyK', 1, 'shot', 'tackle'],
  ['KeyL', 2, 'cross', 'slide'],
  ['KeyI', 3, 'through', 'rush'],
  ['KeyQ', 4, 'run', 'switch'],
]

for (const [key, button, attack, defence] of cases) {
  test(`keyboard and gamepad emit identical ${attack} and ${defence} commands`, () => {
    for (const attacking of [true, false]) {
      const kb = seat()
      const gp = seat()
      for (const code of ['KeyW', 'ArrowRight', 'ShiftLeft', 'ControlLeft', key]) kb.key(code)
      gp.pad.axes = [0, -1, 1, 0]
      gp.button(button)
      gp.button(6)
      gp.pad.buttons[7] = { value: 0.8 }
      for (const [index, edge] of ['press', 'hold', 'release'].entries()) {
        if (edge === 'release') {
          kb.key(key, false)
          gp.button(button, false)
        }
        const expected = {
          tick: index + 1, seq: index + 1, matchId: 'friendly',
          move: { x: 1, z: 0 }, aim: { x: 0, z: 1 },
          action: attacking ? attack : defence, edge, held: Math.min(index + 1, 2) * dt,
          sprint: true, shield: true, assist: 0.5,
        }
        assert.deepEqual(kb.frame(attacking), expected)
        assert.deepEqual(gp.frame(attacking), expected)
      }
    }
  })
}

for (const device of ['key', 'button']) {
  test(`${device} cannot turn a pending or charging kick into a challenge`, () => {
    for (const [key, button, attack, defence] of cases.slice(1, 3)) {
      for (const stage of ['between ticks', 'charging', 'queued', 'released']) {
        const s = seat()
        const fire = down => s[device](device === 'key' ? key : button, down)
        s.frame()
        if (stage === 'queued') {
          s[device](device === 'key' ? 'KeyJ' : 0)
          assert.equal(s.frame().action, 'pass')
        }
        fire(true)
        if (stage !== 'between ticks') {
          assert.equal(s.frame().action, stage === 'queued' ? 'pass' : attack)
        }
        if (stage === 'released') fire(false)
        assert.equal(s.frame(false).action, stage === 'between ticks' ? 'none' : 'cancel')
        for (const context of [false, true, false]) assert.equal(s.frame(context).action, 'none')
        fire(false)
        assert.equal(s.frame(false).action, 'none')
        fire(true)
        const fresh = s.frame(false)
        assert.equal(fresh.action, defence)
        assert.equal(fresh.edge, 'press')
      }
    }
  })

  test(`${device} cancel interrupts a wind-up without committing the release`, () => {
    const s = seat()
    const shoot = device === 'key' ? 'KeyK' : 1
    s[device](shoot)
    assert.equal(s.frame().action, 'shot')
    s[device](device === 'key' ? 'Space' : 11)
    assert.equal(s.frame().action, 'cancel')
    assert.equal(s.frame().action, 'none')
    s[device](shoot, false)
    assert.equal(s.frame().action, 'none')
  })
}

test('two sub-tick taps survive in order, while a stale buffered kick expires', () => {
  const s = seat()
  for (let i = 0; i < 2; i++) {
    s.key('KeyK')
    s.key('KeyK', false)
  }
  for (const edge of ['press', 'release', 'press', 'release']) {
    const c = s.frame()
    assert.deepEqual([c.action, c.edge, c.held], ['shot', edge, dt])
  }
  s.key('KeyJ')
  s.frame()
  s.key('KeyK')
  s.key('KeyK', false)
  for (let i = 0; i < 12; i++) assert.equal(s.frame().action, 'pass')
  s.key('KeyJ', false)
  assert.equal(s.frame().edge, 'release')
  assert.equal(s.frame().action, 'none')
})

test('camera reverses with unchanged inputs, including diagonals and independent aim', () => {
  const s = seat()
  s.key('KeyW')
  s.key('KeyD')
  const diagonal = s.frame()
  assert.deepEqual(diagonal.move, diagonal.aim)
  assert.ok(Math.abs(diagonal.move.x - Math.SQRT1_2) < 1e-12)
  assert.equal(diagonal.move.x, diagonal.move.z)
  s.key('ArrowLeft')
  const second = s.frame(true, { forward: { x: -3, z: 0 } })
  assert.deepEqual(second.move, { x: -diagonal.move.x, z: -diagonal.move.z })
  assert.deepEqual(second.aim, { x: 0, z: 1 })
  const gp = seat()
  gp.pad.axes = [0.09, -0.07, 0, 0]
  assert.deepEqual(gp.frame().move, zero)
  gp.pad.axes = [0.575, 0, 0.01, 0]
  const walk = gp.frame()
  assert.ok(Math.abs(walk.move.z - 0.5) < 1e-12)
  assert.deepEqual(walk.aim, { x: 0, z: 1 })
})

test('modifiers match on both devices and stay latched until release', () => {
  for (const [index, modifiers, action] of [
    [1, [5], 'placed'], [1, [12], 'chip'], [1, [5, 12], 'power'],
    [1, [13], 'volley'], [1, [5, 13], 'header'], [0, [5], 'driven'],
    [0, [12], 'oneTwo'], [3, [12], 'loft'], [2, [5], 'cutback'], [1, [5], 'shoulder'],
  ]) {
    const kb = seat()
    const gp = seat()
    const attacking = action !== 'shoulder'
    const codes = { 5: 'KeyR', 12: 'KeyE', 13: 'KeyF' }
    for (const id of modifiers) {
      kb.key(codes[id])
      gp.button(id)
    }
    kb.key(cases[index][0])
    gp.button(index)
    assert.deepEqual(kb.frame(attacking), gp.frame(attacking))
    for (const id of modifiers) {
      kb.key(codes[id], false)
      gp.button(id, false)
    }
    kb.key(cases[index][0], false)
    gp.button(index, false)
    const release = kb.frame(attacking)
    assert.deepEqual(release, gp.frame(attacking))
    assert.deepEqual([release.action, release.edge], [action, 'release'])
  }
})

test('bindings round-trip without leaking between seats or changing the defensive key', () => {
  const s = seat({ shot: 'KeyH' })
  s.input.rebind('shot', 10)
  const snapshot = s.input.getBindings()
  assert.deepEqual(snapshot.shot, { key: 'KeyH', button: 10 })
  const restored = seat(snapshot)
  snapshot.shot.key = 'KeyP'
  assert.equal(s.input.getBindings().shot.key, 'KeyH')
  s.key('KeyH')
  restored.button(10)
  assert.equal(s.frame().action, 'shot')
  assert.equal(restored.frame().action, 'shot')
  assert.equal(seat().input.getBindings().shot.key, 'KeyK')
  assert.equal(snapshot.tackle.key, 'KeyK')
})

test('chat, forms, blur, key repeats, rematches and disposal do not leak input', () => {
  const s = seat()
  for (const field of [{ tagName: 'INPUT' }, { tagName: 'textarea' }, { isContentEditable: true }]) {
    s.target.document.activeElement = field
    assert.equal(s.key('KeyJ'), false)
    assert.equal(s.frame().action, 'none')
  }
  s.target.document.activeElement = null
  assert.equal(s.key('KeyK', true, { repeat: true }), true)
  assert.equal(s.frame().action, 'none')
  assert.equal(s.key('KeyW'), true)
  s.key('KeyK')
  s.frame()
  s.target.dispatchEvent(new Event('blur'))
  assert.deepEqual(s.frame().move, zero)
  s.target.dispatchEvent(new Event('focus'))
  assert.equal(s.frame().action, 'none')
  s.key('KeyK')
  s.frame()
  assert.equal(s.frame(false, { matchId: 'rematch' }).action, 'none')
  s.input.dispose()
  assert.equal(s.key('KeyK'), false)
  s.button(1)
  assert.equal(s.frame().action, 'none')
})

test('controller loss cancels a charge and keyboard still works with gamepad access blocked', () => {
  const s = seat()
  s.button(1)
  assert.equal(s.frame().action, 'shot')
  s.pad.connected = false
  assert.equal(s.frame().action, 'cancel')
  s.target.navigator.getGamepads = () => { throw new DOMException('denied', 'SecurityError') }
  s.key('KeyJ')
  assert.equal(s.frame().action, 'pass')
})

test('rebinding to an occupied button keeps both actions reachable', () => {
  const s = seat()
  s.input.rebind('shot', 0)
  s.input.rebind('shot', 'KeyJ')
  const bindings = s.input.getBindings()
  assert.deepEqual(bindings.shot, { key: 'KeyJ', button: 0 })
  assert.deepEqual(bindings.pass, { key: 'KeyK', button: 1 })
  assert.deepEqual(bindings.contain, { key: 'KeyJ', button: 0 })
  const restored = seat(bindings)
  s.button(0)
  restored.key('KeyJ')
  assert.equal(s.frame().action, 'shot')
  assert.equal(restored.frame().action, 'shot')
  s.button(0, false)
  s.frame()
  s.button(1)
  assert.equal(s.frame().action, 'pass')
})

test('restoring shared and contextual swaps preserves the complete layout', () => {
  const { input } = seat()
  input.rebind('contain', 'KeyK')
  input.rebind('slide', 'Space')
  input.rebind('slide', 'KeyK')
  const layout = input.getBindings()
  assert.deepEqual(seat(layout).input.getBindings(), layout)
})

// A controlled Window clock and DOM timestamps. Synthetic Event in seat()
// deliberately has no trusted timestamps and exercises the dt fallback.
function timedSeat() {
  const s = seat()
  let now = 0
  s.target.performance = { now: () => now }
  class PhysicalKey extends Event {
    get isTrusted() { return true }
  }
  function key(code, down, time, stamp = time) {
    now = time
    const event = new PhysicalKey(down ? 'keydown' : 'keyup', { cancelable: true })
    Object.defineProperty(event, 'timeStamp', { value: stamp })
    s.target.dispatchEvent(Object.assign(event, { code }))
  }
  function sample(time, attacking = true, options = {}) {
    now = time
    return s.frame(attacking, { dt: 0.1, ...options })
  }
  return { ...s, key, sample }
}

test('150ms J then 250ms K between slow wakes retain their own edges and durations', () => {
  for (const attacking of [true, false]) {
    const s = timedSeat()
    s.key('KeyD', true, 10)
    s.key('KeyJ', true, 20)
    s.key('KeyJ', false, 170)
    s.key('KeyK', true, 171)
    s.key('KeyK', false, 421)
    s.key('KeyD', false, 422)
    const actions = attacking ? ['pass', 'shot'] : ['contain', 'tackle']
    for (let i = 0; i < 6; i++) {
      const c = s.sample(529 + i * 635, attacking)
      assert.deepEqual([c.seq, c.action, c.edge, c.held, c.move], [
        i + 1, actions[Math.floor(i / 3)], ['press', 'hold', 'release'][i % 3],
        i < 3 ? 0.15 : 0.25, zero,
      ])
    }
    assert.equal(s.sample(4500, attacking).action, 'none')
  }
})

test('short taps and untrusted or incompatible clocks never inflate into a hold', () => {
  for (const stamp of [100, undefined, NaN, 1_800_000_000_000]) {
    const s = timedSeat()
    if (stamp === undefined) {
      // Untrusted DOM event with a performance clock available.
      for (const type of ['keydown', 'keyup']) s.target.dispatchEvent(Object.assign(new Event(type), { code: 'KeyJ' }))
    } else {
      s.key('KeyJ', true, 100, stamp)
      s.key('KeyJ', false, 112, stamp + 12)
    }
    assert.equal(s.sample(650, true, { dt }).edge, 'press')
    const up = s.sample(1200, true, { dt })
    assert.deepEqual([up.edge, up.held], ['release', stamp === 100 ? 0.012 : dt])
  }
})

test('slow samples delivering a prior release do not expire the next keyboard or pad press', () => {
  for (const device of ['key', 'button']) {
    const s = seat()
    const frame = () => s.frame(true, { dt: 0.1 })
    const [j, k] = device === 'key' ? ['KeyJ', 'KeyK'] : [0, 1]
    s[device](j)
    assert.equal(frame().action, 'pass')
    s[device](j, false)
    s[device](k)
    assert.equal(frame().edge, 'release')
    s[device](k, false)
    for (const edge of ['press', 'release']) {
      const c = frame()
      assert.deepEqual([c.action, c.edge], ['shot', edge])
    }
    assert.equal(frame().action, 'none')
  }
})

test('a physically overlapping kick beyond the game buffer expires even between polls', () => {
  const s = timedSeat()
  s.key('KeyJ', true, 100)
  s.key('KeyK', true, 120)
  s.key('KeyK', false, 130)
  s.key('KeyJ', false, 300)
  for (const t of [600, 1100, 1700]) assert.equal(s.sample(t).action, 'pass')
  assert.equal(s.sample(2200).action, 'none')
})

test('turnover, cancel, blur and match reset flush a measured backlog', () => {
  for (const stop of ['turnover', 'cancel', 'blur', 'reset']) {
    const s = timedSeat()
    s.key('KeyJ', true, 100)
    s.key('KeyJ', false, 250)
    s.key('KeyK', true, 251)
    s.key('KeyK', false, 501)
    assert.equal(s.sample(650).edge, 'press')
    if (stop === 'cancel') s.key('Space', true, 700)
    if (stop === 'blur') s.target.dispatchEvent(new Event('blur'))
    const sample = t => s.sample(t, stop !== 'turnover', stop === 'reset' ? { matchId: 'next' } : {})
    assert.equal(sample(1200).action, stop === 'reset' ? 'none' : 'cancel')
    s.target.dispatchEvent(new Event('focus'))
    for (const t of [1300, 1400, 1500]) assert.equal(sample(t).action, 'none')
  }
})

test('same kickoff after a 1750ms draw stall preserves only the published press', () => {
  const s = timedSeat()
  s.key('KeyJ', true, 100)
  assert.equal(s.sample(110).edge, 'press')
  s.key('KeyK', true, 120)
  s.input.suspend()
  s.input.suspend()
  assert.equal(s.sample(1500).action, 'none')
  s.input.resume({ continuous: true, freshAt: 1860 })
  s.key('KeyJ', false, 1900)
  const release = s.sample(1901)
  assert.deepEqual([release.action, release.edge, release.held], ['pass', 'release', 1.8])
  s.key('KeyK', false, 1910)
  assert.equal(s.sample(1920).action, 'none')
})

test('delayed stale keys cannot commit a charge or become a fresh press', () => {
  const s = timedSeat()
  s.key('KeyJ', true, 100)
  s.sample(110)
  s.input.suspend()
  s.input.resume({ continuous: true, freshAt: 2000 })
  assert.equal(s.sample(2001).edge, 'hold')
  s.key('KeyJ', false, 2010, 1800)
  s.key('KeyK', true, 2020, 1810)
  s.key('KeyD', true, 2025, 1820)
  const c = s.sample(2030)
  assert.deepEqual([c.action, c.edge, c.move], ['cancel', 'press', zero])
  s.key('KeyK', true, 2035)
  assert.equal(s.sample(2040).action, 'none')
  s.key('KeyK', false, 2050)
  s.key('KeyK', true, 2060)
  assert.equal(s.sample(2070).action, 'shot')
})

test('stale-only presses, modifiers and completed buffered taps are discarded', () => {
  const s = seat()
  s.key('KeyJ')
  s.key('KeyJ', false)
  s.input.suspend()
  s.key('KeyK')
  s.key('KeyK', false)
  s.key('KeyR')
  s.key('ShiftLeft')
  s.key('KeyD')
  s.input.resume({ continuous: true })
  const c = s.frame()
  assert.deepEqual([c.action, c.sprint, c.move], ['none', false, zero])
  s.key('KeyK', true, { repeat: true })
  assert.equal(s.frame().action, 'none')
  s.key('KeyK')
  assert.equal(s.frame().action, 'shot')
})

for (const cause of ['released before probe', 'released during probe', 're-press',
  'phase change', 'unknown', 'blur', 'hidden', 'cancel', 'turnover']) {
  test(`probe interruption neutralizes a charge once after ${cause}`, () => {
    const s = seat()
    s.key('KeyK')
    assert.equal(s.frame().action, 'shot')
    if (cause === 'released before probe') s.key('KeyK', false)
    s.input.suspend()
    if (cause === 'released during probe' || cause === 're-press') s.key('KeyK', false)
    if (cause === 're-press') s.key('KeyK')
    if (cause === 'cancel') s.key('Space')
    if (cause === 'blur') {
      s.target.dispatchEvent(new Event('blur'))
      s.target.dispatchEvent(new Event('focus'))
    }
    if (cause === 'hidden') {
      s.target.document.hidden = true
      s.target.document.dispatchEvent(new Event('visibilitychange'))
      s.target.document.hidden = false
    }
    if (cause === 'unknown') s.input.resume()
    else s.input.resume({ continuous: cause !== 'phase change' })
    const attacking = cause !== 'turnover'
    const c = s.frame(attacking)
    assert.deepEqual([c.action, c.edge, c.held], ['cancel', 'press', 0])
    s.key('KeyK', true, { repeat: true })
    assert.equal(s.frame(attacking).action, 'none')
    s.key('KeyK', false)
    assert.equal(s.frame(attacking).action, 'none')
    s.key('KeyK')
    assert.equal(s.frame(attacking).action, attacking ? 'shot' : 'tackle')
  })
}

test('pad held across both probe boundaries can release, stale pad presses stay blocked', () => {
  const s = seat()
  s.button(0)
  assert.equal(s.frame().action, 'pass')
  s.input.suspend()
  s.button(1)
  s.button(7)
  s.input.resume({ continuous: true })
  const hold = s.frame()
  assert.deepEqual([hold.action, hold.edge, hold.sprint], ['pass', 'hold', false])
  s.button(0, false)
  assert.equal(s.frame().edge, 'release')
  assert.equal(s.frame().action, 'none')
  s.button(1, false)
  s.frame()
  s.button(1)
  assert.equal(s.frame().action, 'shot')
})

test('observed pad release, replacement or disconnect during a probe cannot fire', () => {
  for (const change of ['up', 're-press', 'replacement', 'disconnect']) {
    const s = seat()
    s.button(1)
    s.frame()
    s.input.suspend()
    if (change === 'up' || change === 're-press') s.button(1, false)
    if (change === 're-press') {
      assert.equal(s.frame().action, 'none')
      s.button(1)
    }
    if (change === 'replacement') s.pad.id = 'other'
    if (change === 'disconnect') s.pad.connected = false
    s.input.resume({ continuous: true })
    assert.equal(s.frame().action, 'cancel')
    assert.equal(s.frame().action, 'none')
  }
})

test('reset and disposal still retire the prior seat during a probe', () => {
  for (const dispose of [true, false]) {
    const s = seat()
    s.key('KeyJ')
    s.frame()
    s.input.suspend()
    if (dispose) s.input.dispose()
    s.input.resume({ continuous: true })
    s.key('KeyJ', false)
    assert.equal(s.frame(true, { matchId: dispose ? 'friendly' : 'next' }).action, 'none')
  }
})

const penaltyView = { x: 0.3, z: -Math.sqrt(1 - 0.3 ** 2) }
const diagonal = { x: Math.SQRT1_2, z: Math.SQRT1_2 }

test('penalty placement affects only a digital diagonal on the chosen aim source', () => {
  function command(keys, axes, penaltyTaker, attacking = true) {
    const s = seat()
    for (const code of keys) s.key(code)
    s.pad.axes = axes
    s.key('KeyK')
    return s.frame(attacking, { forward: penaltyView, penaltyTaker })
  }
  for (const [keys, axes, attacking] of [
    [[], []], [['ArrowDown'], []], [['ArrowRight'], []],
    [['ArrowDown', 'ArrowUp', 'ArrowLeft'], []],
    [[], [0.7, 0.7]], [[], [0, 0, 1, 1]],
    [['ArrowRight'], [0, 0, 0, 0.8]],
    [['ArrowRight', 'ArrowDown'], [0, 0, -0.5, 0.25]],
    [['KeyS'], [1, 0]], [['KeyS', 'KeyD'], [0, 0, 0.6, -0.8]],
    [['KeyS', 'KeyD'], [], false], [['ArrowRight', 'ArrowDown'], [], false],
  ]) {
    assert.deepEqual(command(keys, axes, true, attacking), command(keys, axes, false, attacking))
  }
  for (const [keys, axes] of [
    [['ArrowRight', 'ArrowDown'], []], [['KeyD', 'KeyS'], []],
    [['ArrowRight', 'ArrowDown'], [-0.5, 0.75, 0, 0]],
    [['KeyD', 'KeyS'], [0, 0, 0.02, -0.05]],
  ]) {
    const ordinary = command(keys, axes, false)
    assert.notDeepEqual(ordinary.aim, diagonal)
    assert.deepEqual(command(keys, axes, true), { ...ordinary, aim: diagonal })
  }
  const pad = seat({ aerial: 10, aimRight: 15, aimDown: 13 })
  pad.button(15)
  pad.button(13)
  assert.deepEqual(pad.frame(true, { forward: penaltyView, penaltyTaker: true }).aim, diagonal)
})

test('penalty aim follows the current context through release and turnover', () => {
  for (const taker of [true, false]) {
    const s = seat()
    const frame = penaltyTaker => s.frame(true, { penaltyTaker, forward: penaltyView })
    s.key('ArrowRight')
    s.key('ArrowDown')
    const normal = frame(false).aim
    s.key('KeyK')
    assert.deepEqual(frame(taker).aim, taker ? diagonal : normal)
    s.key('KeyK', false)
    const release = frame(!taker)
    assert.equal(release.edge, 'release')
    assert.deepEqual(release.aim, taker ? normal : diagonal)
    s.key('KeyK')
    frame(true)
    const turnover = s.frame(false, { penaltyTaker: true, forward: penaltyView })
    assert.deepEqual([turnover.action, turnover.aim], ['cancel', normal])
  }
})

// The isolated input branch has no host, camera or npm dependencies. Exercise
// the real broadcast camera and ball path whenever the integration tree exists.
test('penalty diagonals keep their screen quadrant and remain saveable at both goals', {
  skip: !existsSync(new URL('../integration/simulation.mjs', import.meta.url)) && 'requires the integrated game',
}, async () => {
  const THREE = await import('three')
  const { createCamera } = await import('../camera/index.mjs')
  const { create, step } = await import('../integration/simulation.mjs')

  function prepare(team, shootout) {
    const s = create({ matchId: 'aim', clubs: ['CBA', 'VGR'], seed: 3379855367,
      settings: shootout ? { halfSeconds: 2, knockout: true } : undefined })
    if (shootout) {
      s.competition.shootoutKick = team
      while (s.phase !== 'shootout' && s.tick < 2400) step(s, [null, null], [false, false])
      assert.equal(s.phase, 'shootout')
    } else {
      s.phase = 'restart'
      s.restart = { kind: 'penalty', team, pos: { x: s.attack[team] * 41.5, z: 0 } }
    }
    step(s)
    assert.equal(s.restart.team, team)
    assert.equal(s.selected[team], s.restart.takerId)
    return s
  }

  function view(s, options) {
    const camera = new THREE.PerspectiveCamera(20, 16 / 9, 0.2, 300)
    const rig = createCamera(THREE, camera, options)
    rig.update(s, dt, s.restart.team)
    const { x, z } = camera.getWorldDirection(new THREE.Vector3())
    rig.dispose()
    return { x: x / Math.hypot(x, z), z: z / Math.hypot(x, z) }
  }

  function shoot(initial, forward, keys, ms, dive) {
    const s = structuredClone(initial)
    const team = s.restart.team
    const taker = timedSeat()
    const keeper = seat()
    const samples = Math.ceil(ms / (1000 * dt))
    for (const code of [...keys, 'KeyK']) taker.key(code, true, 100)
    for (let i = 0; i <= samples; i++) {
      if (i === samples - 9) {
        keeper.key(dive > 0 ? 'ArrowDown' : 'ArrowUp')
        keeper.key('KeyI')
      }
      if (i === samples) taker.key('KeyK', false, 100 + ms)
      const frame = { forward, tick: s.tick + 1, matchId: s.matchId, dt }
      const inputs = []
      inputs[team] = taker.sample(100 + i * dt * 1000, true, { ...frame, penaltyTaker: true })
      inputs[1 - team] = keeper.frame(false, frame)
      if (i === samples) assert.equal(inputs[team].held, ms / 1000)
      step(s, inputs)
    }
    assert.equal(s.lastRestart.dive, dive)
    const speed = Math.hypot(s.ball.vel.x, s.ball.vel.z)
    const until = s.tick + 100
    while (s.tick < until && !s.lastTouch?.save && !s.shootout?.kicks.length && s.phase !== 'goal') step(s)
    return { speed, saved: !!s.lastTouch?.save, goal: s.phase === 'goal' || s.shootout?.kicks[0]?.decision === 'goal' }
  }

  for (const shootout of [false, true]) for (const team of [0, 1]) {
    const initial = prepare(team, shootout)
    const views = [undefined, { height: 18, zoom: 1.35 }, { height: 36, zoom: 0.75, reducedMotion: true }]
      .map(options => view(initial, options))
    for (const right of [-1, 1]) for (const down of [-1, 1]) {
      const keys = [right > 0 ? 'ArrowRight' : 'ArrowLeft', down > 0 ? 'ArrowDown' : 'ArrowUp']
      for (const forward of views) {
        const s = seat()
        for (const key of keys) s.key(key)
        const { aim } = s.frame(true, { forward, penaltyTaker: true })
        assert.equal(Math.sign(-forward.z * aim.x + forward.x * aim.z), right)
        assert.equal(Math.sign(-forward.x * aim.x - forward.z * aim.z), down)
        assert.equal(Math.abs(aim.z), Math.SQRT1_2)
      }
      const shot = shoot(initial, views[0], keys, 520, -down)
      assert.ok(shot.goal)
      assert.ok(shoot(initial, views[0], keys, 520, down).saved)
      if (right === down) {
        const light = shoot(initial, views[0], keys, 240, down)
        const full = shoot(initial, views[0], keys, 850, down)
        assert.ok(light.saved && full.saved)
        assert.ok(light.speed < shot.speed && shot.speed < full.speed)
      }
    }
  }
})
