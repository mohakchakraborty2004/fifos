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
      for (const code of ['KeyW', 'ArrowRight', 'ShiftLeft', 'KeyC', key]) kb.key(code)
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

test('C and LT shield or jockey independently of forward movement in either press order', () => {
  for (const attacking of [true, false]) {
    for (const first of ['KeyC', 'KeyW']) {
      const kb = seat()
      const gp = seat()
      assert.deepEqual(kb.input.getBindings().shield, { key: 'KeyC', button: 6 })
      const second = first === 'KeyC' ? 'KeyW' : 'KeyC'
      let shield = false
      for (const [index, code] of [first, second, first, second].entries()) {
        const down = index < 2
        assert.equal(kb.key(code, down), down)
        if (code === 'KeyC') {
          shield = down
          gp.button(6, down)
        } else gp.pad.axes[1] = down ? -1 : 0
        for (let i = 0; i < 3; i++) {
          const command = kb.frame(attacking)
          assert.deepEqual(command, gp.frame(attacking))
          assert.equal(command.shield, shield)
          assert.deepEqual(command.move, gp.pad.axes[1] ? { x: 1, z: 0 } : zero)
          assert.equal(command.action, 'none')
        }
      }
    }
  }
})

test('default controls leave Ctrl shortcuts alone and accept keyup under Ctrl', () => {
  for (const attacking of [true, false]) {
    const s = seat()
    const ctrl = { ctrlKey: true }
    for (const code of ['ControlLeft', 'ControlRight', 'KeyW', 'KeyC', 'KeyD', 'KeyJ', 'KeyL', 'KeyR']) {
      assert.equal(s.key(code, true, ctrl), false)
      const c = s.frame(attacking)
      assert.deepEqual([c.move, c.shield, c.action], [zero, false, 'none'])
      s.key(code, false, ctrl)
    }
    s.key('KeyC')
    s.key('KeyW')
    s.key('KeyC', false, ctrl)
    s.key('KeyW', false, ctrl)
    const released = s.frame(attacking)
    assert.deepEqual([released.move, released.shield], [zero, false])
  }
})

test('explicit Ctrl and custom C bindings survive snapshot restore without claiming shortcuts', () => {
  const source = seat()
  source.input.rebind('shield', 'ControlLeft')
  source.input.rebind('shot', 'KeyC')
  const snapshot = source.input.getBindings()
  const restored = seat(snapshot)
  assert.deepEqual(restored.input.getBindings(), snapshot)
  assert.equal(restored.key('ControlLeft', true, { ctrlKey: true }), false)
  assert.equal(restored.key('KeyW', true, { ctrlKey: true }), false)
  const held = restored.frame()
  assert.deepEqual([held.move, held.shield], [{ x: 1, z: 0 }, true])
  restored.key('ControlLeft', false)
  restored.key('KeyC')
  const shot = restored.frame()
  assert.deepEqual([shot.shield, shot.action], [false, 'shot'])
  assert.equal(seat().input.getBindings().shield.key, 'KeyC')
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
  s.key('KeyC')
  s.key('KeyK')
  assert.equal(s.frame().shield, true)
  s.target.dispatchEvent(new Event('blur'))
  assert.deepEqual(s.frame().move, zero)
  s.target.dispatchEvent(new Event('focus'))
  const refocused = s.frame()
  assert.deepEqual([refocused.action, refocused.shield], ['none', false])
  s.key('KeyC')
  s.key('KeyK')
  assert.equal(s.frame().shield, true)
  const rematch = s.frame(false, { matchId: 'rematch' })
  assert.deepEqual([rematch.action, rematch.shield], ['none', false])
  s.input.dispose()
  assert.equal(s.key('KeyC'), false)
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
  function confirm(time, attacking) {
    now = time
    s.input.confirmContext(attacking)
  }
  return { ...s, key, sample, confirm }
}

for (const before of [true, false]) {
  const after = !before
  const old = before ? 'cross' : 'slide'
  const fresh = before ? 'slide' : 'cross'

  test(`confirmed ${old} to ${fresh} turnover accepts only fresh KeyL taps`, () => {
    for (const active of [false, true]) for (const released of [false, true]) {
      const s = timedSeat()
      s.confirm(10, before)
      s.key('KeyL', true, 12)
      if (active) assert.equal(s.sample(16, before).action, old)
      if (released) s.key('KeyL', false, 18)
      s.confirm(20, after)
      if (!released) s.key('KeyL', false, 21)
      s.key('KeyL', true, 22)
      s.key('KeyL', false, 28)
      const commands = [32, 48, 64, 80].map(time => s.sample(time, after))
      const expected = active ? [['cancel', 'press']] : []
      expected.push([fresh, 'press'], [fresh, 'release'])
      while (expected.length < 4) expected.push(['none', 'hold'])
      assert.deepEqual(commands.map(c => [c.action, c.edge]), expected)
      assert.equal(commands.find(c => c.edge === 'release').held, 0.006)
    }
  })

  test(`two confirmations between polls discard the intermediate ${fresh} tap`, () => {
    const s = timedSeat()
    s.key('KeyL', true, 10)
    assert.equal(s.sample(12, before).action, old)
    s.confirm(14, after)
    s.key('KeyL', false, 15)
    s.key('KeyL', true, 16)
    s.key('KeyL', false, 17)
    s.confirm(18, before)
    s.key('KeyL', true, 20)
    s.key('KeyL', false, 24)
    assert.deepEqual([26, 42, 58, 74].map(t => s.sample(t, before).action), ['cancel', old, old, 'none'])
  })

  test(`stable ${old} context preserves held keyboard and pad actions and movement`, () => {
    for (const pad of [true, false]) {
      const s = timedSeat()
      s.confirm(1, before)
      if (pad) {
        s.pad.axes = [1, 0, 0, -1]
        s.button(6)
        s.button(7)
      } else {
        for (const code of ['KeyD', 'ArrowUp', 'KeyC', 'ShiftLeft']) s.key(code, true, 2)
      }
      const state = c => [c.move, c.aim, c.sprint, c.shield]
      const initial = state(s.sample(3, before))
      assert.deepEqual(initial, [{ x: 0, z: 1 }, { x: 1, z: 0 }, true, true])
      if (pad) s.button(2)
      else s.key('KeyL', true, 4)
      for (const [t, edge] of [[5, 'press'], [21, 'hold'], [37, 'hold']]) {
        s.confirm(t, before)
        const c = s.sample(t, before)
        assert.deepEqual([c.action, c.edge], [old, edge])
      }
      s.confirm(40, after)
      for (const [t, action] of [[42, 'cancel'], [58, 'none']]) {
        const c = s.sample(t, after)
        assert.equal(c.action, action)
        assert.deepEqual(state(c), initial)
      }
      if (pad) s.button(2, false)
      else s.key('KeyL', false, 59)
      assert.equal(s.sample(60, after).action, 'none')
    }
  })
}

test('a same-side resume preserves a published charge but a confirmed flip retires it', () => {
  for (const flip of [false, true]) {
    const s = timedSeat()
    s.confirm(1, true)
    s.key('KeyK', true, 10)
    assert.equal(s.sample(16).action, 'shot')
    s.input.suspend()
    s.input.resume({ continuous: !flip, freshAt: 2000 })
    s.confirm(2000, !flip)
    s.key('KeyK', false, 2001)
    if (flip) s.key('KeyK', true, 2002)
    const next = s.sample(2003, !flip)
    assert.deepEqual([next.action, next.edge], flip ? ['cancel', 'press'] : ['shot', 'release'])
    assert.equal(s.sample(2019, !flip).action, flip ? 'tackle' : 'none')
  }
})

test('a fresh tap after confirmation survives the first poll without changing legacy sampling', () => {
  for (const hook of [false, true]) {
    const s = timedSeat()
    s.sample(1550)
    if (hook) s.confirm(1551, false)
    s.key('KeyL', true, 1553)
    s.key('KeyL', false, 1560)
    const edges = [1567, 1583, 1600].map(t => s.sample(t, false))
    assert.deepEqual(edges.map(c => c.action), hook ? ['slide', 'slide', 'none'] : ['none', 'none', 'none'])
    if (hook) assert.deepEqual(edges.map(c => c.edge), ['press', 'release', 'hold'])
  }
})

test('ambiguous turnover inputs wait for up, including the first pad poll', () => {
  for (const stamp of [19, 20, NaN, 1_800_000_000_000, undefined]) {
    const s = timedSeat()
    s.sample(10)
    s.confirm(20, false)
    if (stamp === undefined) s.target.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyL' }))
    else s.key('KeyL', true, 22, stamp)
    s.button(2)
    assert.equal(s.sample(25, false).action, 'none')
    assert.equal(s.sample(41, false).action, 'none')
    s.button(2, false)
    s.key('KeyL', false, 42)
    assert.equal(s.sample(43, false).action, 'none')
    s.button(2)
    assert.equal(s.sample(44, false).action, 'slide')
  }
  const s = seat()
  s.frame()
  s.input.confirmContext(false)
  s.key('KeyK')
  assert.equal(s.frame(false).action, 'none')
  s.key('KeyK', false)
  s.key('KeyK')
  assert.equal(s.frame(false).action, 'tackle')
})

test('delayed turnover events cannot start a challenge or release a fresh press', () => {
  const s = timedSeat()
  s.sample(10)
  s.confirm(20, false)
  s.sample(25, false)
  s.key('KeyK', true, 30, 18)
  s.key('KeyK', false, 31, 19)
  assert.equal(s.sample(32, false).action, 'none')
  s.key('KeyK', true, 33)
  s.key('KeyK', false, 34, 20)
  assert.equal(s.sample(35, false).edge, 'press')
  assert.equal(s.sample(51, false).edge, 'hold')
  s.key('KeyK', false, 52)
  assert.equal(s.sample(53, false).edge, 'release')
})

test('focus, visibility and reconnect retire older taps even when the side stays unchanged', () => {
  for (const interruption of ['focus', 'visibility', 'reconnect']) {
    const s = timedSeat()
    s.confirm(1, true)
    s.sample(10)
    s.key('KeyL', true, 12)
    s.key('KeyL', false, 13)
    let input = s.input
    if (interruption === 'reconnect') {
      input.dispose()
      input = createInput({ target: s.target })
      input.confirmContext(true)
    } else if (interruption === 'focus') {
      s.target.dispatchEvent(new Event('blur'))
      s.target.dispatchEvent(new Event('focus'))
    } else {
      for (const hidden of [true, false]) {
        s.target.document.hidden = hidden
        s.target.document.dispatchEvent(new Event('visibilitychange'))
      }
    }
    const sample = tick => input.sample({ tick, matchId: 'friendly', attacking: true })
    s.key('KeyL', true, 16, 11)
    assert.equal(sample(2).action, 'none')
    s.key('KeyL', false, 17)
    s.key('KeyL', true, 18)
    assert.equal(sample(3).action, 'cross')
    input.dispose()
  }
})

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

test('a keyboard strike uses direction at keyup, including neutral, with live movement and shield', () => {
  for (const before of [true, false]) for (const moving of [true, false]) {
    const s = seat()
    const frame = () => s.frame(true, { forward: penaltyView, penaltyTaker: true })
    const keys = moving ? ['KeyD', 'KeyS'] : ['ArrowRight', 'ArrowDown']
    s.key('KeyK')
    assert.deepEqual(frame().aim, zero)
    for (const key of keys) s.key(key)
    assert.deepEqual(frame().aim, diagonal)
    if (before) s.key('KeyK', false)
    for (const key of keys) s.key(key, false)
    if (!before) s.key('KeyK', false)
    s.key('ArrowLeft')
    s.key('KeyW')
    s.key('KeyC')
    const up = frame()
    const live = frame()
    assert.deepEqual([up.action, up.edge, up.aim], ['shot', 'release', before ? diagonal : zero])
    assert.deepEqual([up.move, up.shield], [live.move, true])
    assert.ok(live.move.x > 0 && live.aim.x < 0)
  }
})

test('queued remapped strikes each keep their own aim through later taps and camera rotation', () => {
  const s = seat({ shot: 'KeyH', aimLeft: 'KeyP', forward: 'KeyT' })
  const taps = [
    { key: 'KeyH', action: 'placed', direction: 'KeyP', aim: { x: 0, z: 1 } },
    { key: 'KeyJ', action: 'pass', direction: 'KeyT', aim: { x: -1, z: 0 } },
    { key: 'KeyH', action: 'shot', direction: 'ArrowRight', aim: { x: 0, z: -1 } },
    { key: 'KeyL', action: 'cross', direction: 'KeyS', aim: { x: 1, z: 0 } },
    { key: 'KeyI', action: 'through', direction: 'ArrowDown', aim: { x: 1, z: 0 } },
  ]
  s.key('KeyR')
  for (const { key, direction } of taps) {
    s.key(direction)
    s.key(key)
    s.key(key, false)
    s.key(direction, false)
    s.key('KeyR', false)
  }
  for (const { action, aim } of taps) {
    assert.equal(s.frame().edge, 'press')
    const up = s.frame(true, { forward: { x: -1, z: 0 } })
    assert.deepEqual([up.action, up.edge, up.aim, up.move], [action, 'release', aim, zero])
  }
  assert.deepEqual(s.frame().aim, zero)
})

test('keyboard keyup resolves mixed aim over movement while pad releases use the current poll', () => {
  const s = seat()
  s.key('KeyW')
  s.key('KeyK')
  s.frame()
  s.pad.axes = [0, 0, -1, 0]
  s.key('KeyK', false)
  s.pad.axes[2] = 1
  assert.deepEqual(s.frame().aim, { x: 0, z: -1 })
  s.button(1)
  assert.deepEqual(s.frame().aim, { x: 0, z: 1 })
  s.pad.axes[2] = 0
  s.button(1, false)
  const up = s.frame()
  assert.deepEqual([up.edge, up.aim], ['release', { x: 1, z: 0 }])
})

test('a remapped pad direction at keyboard release does not consume other pad edges', () => {
  const s = seat({ aimLeft: 14 })
  s.key('KeyJ')
  s.frame()
  s.button(14)
  s.button(1)
  s.key('KeyJ', false)
  s.button(14, false)
  const up = s.frame()
  assert.deepEqual([up.action, up.edge, up.aim], ['pass', 'release', { x: 0, z: -1 }])
  const next = s.frame()
  assert.deepEqual([next.action, next.edge, next.aim], ['shot', 'press', zero])
})

test('defensive actions and run calls keep live aim on keyboard release', () => {
  for (const attacking of [false, true]) {
    const s = seat()
    const code = attacking ? 'KeyQ' : 'KeyK'
    s.key('ArrowRight')
    s.key(code)
    s.frame(attacking)
    s.key(code, false)
    s.key('ArrowRight', false)
    const up = s.frame(attacking)
    assert.deepEqual([up.action, up.edge, up.aim], [attacking ? 'run' : 'tackle', 'release', zero])
  }
})

test('a canceled, blurred or stale release cannot supply aim to a fresh strike', () => {
  for (const cause of ['cancel', 'blur', 'probe', 'turnover']) {
    const s = seat()
    s.key('ArrowRight')
    s.key('KeyK')
    s.frame()
    s.key('KeyK', false)
    s.key('ArrowRight', false)
    if (cause === 'cancel') s.key('Space')
    if (cause === 'blur') {
      s.target.dispatchEvent(new Event('blur'))
      s.target.dispatchEvent(new Event('focus'))
    }
    if (cause === 'probe') {
      s.input.suspend()
      s.input.resume({ continuous: true })
    }
    if (cause === 'turnover') s.input.confirmContext(false)
    const c = s.frame(cause !== 'turnover')
    assert.deepEqual([c.action, c.aim], ['cancel', zero])
    s.frame()
    s.key('KeyK')
    s.frame()
    s.key('KeyK', false)
    const fresh = s.frame()
    assert.deepEqual([fresh.action, fresh.edge, fresh.aim], ['shot', 'release', zero])
  }
})

test('seed 42 home penalty has the same shot with or without a poll before arrow keyup', {
  skip: !existsSync(new URL('../integration/simulation.mjs', import.meta.url)) && 'requires the integrated game',
}, async () => {
  const { create, step } = await import('../integration/simulation.mjs')
  for (const samePoll of [false, true]) {
    const s = create({ clubs: ['CBA', 'VGR'], matchId: 'penalty-keys', seed: 42,
      settings: undefined, lineups: undefined, room: undefined })
    s.phase = 'restart'
    s.restart = { kind: 'penalty', team: 0, pos: { x: 41.5, z: 0 } }
    step(s)
    const kb = seat()
    const frame = () => kb.frame(true, { forward: { x: 0, z: -1 }, penaltyTaker: true,
      tick: s.tick + 1, matchId: s.matchId })
    const arrowsUp = () => { kb.key('ArrowRight', false); kb.key('ArrowDown', false) }
    for (const key of ['ArrowRight', 'ArrowDown', 'KeyK']) kb.key(key)
    for (let i = 0; i < 30; i++) step(s, [frame(), null])
    kb.key('KeyK', false)
    if (samePoll) arrowsUp()
    const up = frame()
    if (!samePoll) arrowsUp()
    assert.deepEqual([up.tick, up.edge, up.aim], [32, 'release', diagonal])
    step(s, [up, null])
    assert.ok(Math.abs(s.ball.vel.z - 6.81436) < 0.00001)
    while (s.tick < 60) step(s)
    assert.equal(s.phase, 'goal')
  }
})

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
