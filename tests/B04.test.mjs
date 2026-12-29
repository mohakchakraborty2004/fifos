import test from 'node:test'
import assert from 'node:assert/strict'
import { createInput } from '../input/index.mjs'

const dt = 1 / 60
const zero = { x: 0, z: 0 }

function seat(bindings) {
  const pad = { connected: true, axes: [0, 0, 0, 0], buttons: [] }
  const target = Object.assign(new EventTarget(), {
    navigator: { getGamepads: () => [null, pad] },
    document: { activeElement: null },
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
