/** @typedef {import('../contracts/index.mjs').V2} V2 */
/** @typedef {import('../contracts/index.mjs').Command} Command */
/** @typedef {Command['action']} Action */
/** @typedef {string|number} Code */
/** @typedef {{right:number,up:number,diagonal:boolean}} ScreenAim */
/**
 * @typedef {{code:Code, overlap:number, held:number, start?:number, end?:number,
 *   sentHold?:boolean, resumed?:boolean, releaseAim?:ScreenAim, finesse:boolean, lob:boolean, aerial:boolean}} Tap
 */
/** @typedef {{key:string,button?:number,axis?:number}} Binding */

// Signed axes are one-based so that both halves of axis zero can be bound.
/** @type {Record<string, Binding>} */
const defaults = {
  forward:  { key: 'KeyW', axis: -2 },
  backward: { key: 'KeyS', axis: 2 },
  left:     { key: 'KeyA', axis: -1 },
  right:    { key: 'KeyD', axis: 1 },
  aimUp:    { key: 'ArrowUp', axis: -4 },
  aimDown:  { key: 'ArrowDown', axis: 4 },
  aimLeft:  { key: 'ArrowLeft', axis: -3 },
  aimRight: { key: 'ArrowRight', axis: 3 },
  sprint:   { key: 'ShiftLeft', button: 7 },
  shield:   { key: 'KeyC', button: 6 },
  pass:     { key: 'KeyJ', button: 0 },
  contain:  { key: 'KeyJ', button: 0 },
  shot:     { key: 'KeyK', button: 1 },
  tackle:   { key: 'KeyK', button: 1 },
  cross:    { key: 'KeyL', button: 2 },
  slide:    { key: 'KeyL', button: 2 },
  through:  { key: 'KeyI', button: 3 },
  rush:     { key: 'KeyI', button: 3 },
  run:      { key: 'KeyQ', button: 4 },
  switch:   { key: 'KeyQ', button: 4 },
  finesse:  { key: 'KeyR', button: 5 },
  lob:      { key: 'KeyE', button: 12 },
  aerial:   { key: 'KeyF', button: 13 },
  cancel:   { key: 'Space', button: 11 },
}

/** @type {Action[]} */
const attack = ['pass', 'shot', 'cross', 'through', 'run']
/** @type {Action[]} */
const defence = ['contain', 'tackle', 'slide', 'rush', 'switch']
const bufferSeconds = 0.15
const stepSeconds = 1 / 60
const deadZone = 0.15

/** @param {string} name */
function contextOf(name) {
  if (attack.some(action => action === name)) return 'attack'
  if (defence.some(action => action === name)) return 'defence'
  return 'both'
}

/** @param {Action} action @param {Tap} tap @returns {Action} */
function modified(action, { finesse, lob, aerial }) {
  if (action === 'shot') {
    if (aerial) return finesse ? 'header' : 'volley'
    if (lob) return finesse ? 'power' : 'chip'
    if (finesse) return 'placed'
  }
  if (action === 'pass' && lob) return 'oneTwo'
  if (action === 'pass' && finesse) return 'driven'
  if (action === 'through' && lob) return 'loft'
  if (action === 'cross' && finesse) return 'cutback'
  if (action === 'tackle' && finesse) return 'shoulder'
  return action
}

/** @param {EventTarget|null|undefined} target */
function editing(target) {
  const node = /** @type {HTMLElement|null} */ (target)
  return !!node && (node.isContentEditable ||
    /^(INPUT|TEXTAREA|SELECT|BUTTON)$/i.test(node.tagName) ||
    !!node.closest?.('form, [contenteditable]:not([contenteditable="false"]), [role="textbox"]'))
}

/** Rotate screen coordinates into the current camera basis, preserving analog speed.
 * @param {number} right @param {number} up @param {V2} forward @param {boolean} unit
 */
function world(right, up, forward, unit) {
  const magnitude = Math.hypot(right, up)
  if (magnitude <= deadZone) return { x: 0, z: 0 }
  const length = Math.hypot(forward.x, forward.z)
  const fx = length ? forward.x / length : 0
  const fz = length ? forward.z / length : -1
  const speed = unit ? 1 : Math.min(1, (magnitude - deadZone) / (1 - deadZone))
  const scale = magnitude / speed
  return {
    x: (up * fx - right * fz) / scale || 0,
    z: (up * fz + right * fx) / scale || 0,
  }
}

/**
 * One local seat. Sample once per sim step, including while idle. Pass the
 * taker's attacking context on restarts. Arrows/right stick aim independently
 * of movement. Zero aim leaves target choice to the contextual planner.
 *
 * getBindings() returns a snapshot by control name. Attack and defence keys
 * can be changed independently. rebind('shot', 'KeyH') replaces the keyboard
 * code, rebind('shot', 10) replaces the standard Gamepad button. Occupied
 * codes swap in the affected context (both for shared controls). Supply the
 * snapshot as bindings to restore it. Modifiers are latched at button down.
 *
 * @param {{target?:Window,bindings?:Record<string,string|number|Binding>}} [options]
 */
export function createInput({ target = globalThis.window, bindings = {} } = {}) {
  /** @type {Record<string, Binding>} */
  const controls = structuredClone(defaults)
  let restoring = Object.keys(defaults).every(name => Object.hasOwn(bindings, name))
  // A blocked control remains physically down until its own up transition.
  /** @type {Map<Code, Tap|null|'blocked'>} */
  const down = new Map()
  /** @type {Tap[]} */
  const pending = []
  /** @type {{tap:Tap,action:Action}|undefined} */
  let active
  /** @type {boolean|undefined} */
  let context
  /** @type {string|undefined} */
  let match
  let seq = 0
  let blurred = false
  let disposed = false
  let cancelling = false
  let cancelPressed = false
  let suspended = false
  let freshSince = -Infinity
  /** @type {number|undefined} */
  let actionFloor
  let firstContextPoll = false
  let padId = ''
  let padInterrupted = false

  /** @param {string} name @param {Code} code */
  const matches = (name, code) => controls[name].key === code || controls[name].button === code
  /** @param {GamepadButton|undefined} button */
  const buttonDown = button => !!button && (button.pressed || button.value >= 0.5)

  /** @param {string} name @param {readonly GamepadButton[]} [buttons] */
  function pressed(name, buttons) {
    const { key, button } = controls[name]
    if (down.has(key) && down.get(key) !== 'blocked') return true
    if (button === undefined || down.get(button) === 'blocked') return false
    return buttons ? !padInterrupted && buttonDown(buttons[button]) : down.has(button)
  }

  /** @param {Code} code */
  function block(code) {
    down.set(code, 'blocked')
    if (matches('cancel', code) && active && (suspended || active.tap.resumed)) cancel()
  }

  // Each press has a unique identity, even for two taps between samples.
  /** @param {Code} code @param {number} [start] */
  function press(code, start) {
    down.set(code, null)
    if (matches('cancel', code)) {
      cancel()
      cancelPressed = true
    } else if (attack.some(name => matches(name, code)) || defence.some(name => matches(name, code))) {
      // A pad poll has no button-down timestamp. On the first poll after a
      // confirmed change, only a provably new keyboard event may start play.
      const ambiguous = typeof code === 'number' || start === undefined || !Number.isFinite(actionFloor)
      const stale = typeof code === 'string' && start !== undefined && actionFloor !== undefined && start <= actionFloor
      if ((firstContextPoll && ambiguous) || stale) {
        block(code)
        return
      }
      const token = {
        code, start, overlap: 0, held: 0,
        finesse: pressed('finesse'), lob: pressed('lob'), aerial: pressed('aerial'),
      }
      down.set(code, token)
      if (pending.length === 8) pending.shift()
      pending.push(token)
    }
  }

  /** @param {Code} code @param {number} [end] */
  function release(code, end) {
    const tap = down.get(code)
    if (tap && tap !== 'blocked') {
      // A late up from before the turnover cannot release a fresh re-press.
      if (actionFloor !== undefined && end !== undefined && end <= actionFloor &&
          tap.start !== undefined && tap.start > actionFloor) return
      if (end !== undefined && end < freshSince && tap.start !== undefined && tap.start >= freshSince) return
      if (tap === active?.tap && (suspended || (end !== undefined && end < freshSince))) {
        // A delayed keyup can arrive after resume, even after the first hold.
        // Neutralize only this charge, preserving any genuinely fresh presses.
        active = undefined
        cancelling = true
      }
      if (tap.start !== undefined && end !== undefined && end >= tap.start) tap.end = end
      // Direction keys can change before the next poll, even for several
      // completed taps. Keep neutral as an explicit choice on this tap.
      if (typeof code === 'string' && (tap === active?.tap || pending.includes(tap))) {
        tap.releaseAim = directions(readPad()).aim
      }
    }
    down.delete(code)
  }

  function cancel() {
    if (active) cancelling = true
    active = undefined
    pending.length = 0
  }

  function markActionBoundary() {
    firstContextPoll = true
    const now = target?.performance?.now()
    actionFloor = now !== undefined && Number.isFinite(now) ? now : -Infinity
  }

  /**
   * Seed a new input instance and report every confirmed possession context
   * before the next poll. Duplicate confirmations leave the charge untouched.
   * Keep physical downs until up. Any owed cancel precedes the next fresh tap.
   * @param {boolean} attacking
   */
  function confirmContext(attacking) {
    if (disposed || context === attacking) return
    cancel()
    context = attacking
    markActionBoundary()
  }

  function clearKeys() {
    cancel()
    for (const code of down.keys()) if (typeof code === 'string') down.delete(code)
  }

  /** Stop delivery during a freshness probe. Listeners keep tracking physical ups. */
  function suspend() {
    if (disposed || suspended) return
    suspended = true
    pending.length = 0
    cancelPressed = false
    pollPad(true, target?.performance?.now())
    if (active && down.get(active.tap.code) !== active.tap) cancel()
    for (const [code, tap] of down) {
      if (tap && tap !== active?.tap) down.set(code, 'blocked')
    }
  }

  /**
   * Resume on the first fresh authoritative frame. The caller must verify
   * uninterrupted match, phase, restart, possession and selection throughout
   * the gap. freshAt uses this window's performance.now() milliseconds.
   * @param {{continuous?:boolean,freshAt?:number}} [options]
   */
  function resume({ continuous = false, freshAt = target?.performance?.now() } = {}) {
    if (disposed || !suspended) return
    if (freshAt !== undefined && Number.isFinite(freshAt)) freshSince = Math.max(freshSince, freshAt)
    pollPad(true, target?.performance?.now())
    if (!continuous || blurred || target?.document?.hidden || editing(target?.document?.activeElement)) {
      cancel()
      for (const code of down.keys()) down.set(code, 'blocked')
    } else if (active) {
      // The press already went out. A fresh up must take the next slot,
      // even if the probe prevented every intermediate hold sample.
      active.tap.resumed = true
    }
    suspended = false
  }

  // Swap occupied controls so a new binding can never mask an existing one.
  /** @param {string} action @param {'button'|'key'|'axis'} field @param {Code} value */
  function swap(action, field, value) {
    const previous = controls[action][field]
    if (restoring || previous === value) return
    const group = contextOf(action)
    const names = Object.keys(controls)
    const shared = group === 'both' ||
      names.some(name => controls[name][field] === value && contextOf(name) === 'both')
    for (const name of names) {
      if (!shared && contextOf(name) !== group) continue
      const current = controls[name][field]
      if (current === value) {
        if (previous === undefined) throw new RangeError('Bind to an unused button first')
        controls[name] = { ...controls[name], [field]: previous }
      } else if (shared && previous !== undefined && current === previous) {
        controls[name] = { ...controls[name], [field]: value }
      }
    }
  }

  /** @param {string} action @param {Code|Binding} key */
  function rebind(action, key) {
    if (!Object.hasOwn(controls, action)) throw new RangeError('Unknown control')
    const old = controls[action]
    const next = typeof key === 'string' ? { ...old, key }
      : typeof key === 'number' ? { key: old.key, button: key } : key
    if (!next || typeof next.key !== 'string' || !next.key) throw new TypeError('Expected a key code')
    const { button, axis } = next
    if (button !== undefined && Number.isInteger(button) && button >= 0) {
      swap(action, 'button', button)
      swap(action, 'key', next.key)
      controls[action] = { key: next.key, button }
    } else if (axis && Number.isInteger(axis) && Object.hasOwn(defaults[action], 'axis')) {
      swap(action, 'axis', axis)
      swap(action, 'key', next.key)
      controls[action] = { key: next.key, axis }
    } else throw new TypeError('Expected a button index or signed axis')
    clearKeys()
  }
  // A full snapshot already includes every displaced binding. Replaying
  // intermediate swaps while restoring it can change an earlier entry.
  for (const [action, key] of Object.entries(bindings)) rebind(action, key)
  restoring = false

  // Only mix DOM timestamps with the same window's monotonic clock. Older
  // epoch-based events, synthetic events and headless hosts use sampled dt.
  /** @param {KeyboardEvent} event */
  function eventTime(event) {
    const now = target?.performance?.now()
    const stamp = event.timeStamp
    if (event.isTrusted && now !== undefined && stamp > 0 && stamp <= now) return stamp
  }

  /** @param {KeyboardEvent} event */
  function keydown(event) {
    if (blurred || target?.document?.hidden || event.isComposing || event.defaultPrevented || event.metaKey ||
        event.altKey || editing(event.target) || editing(target?.document?.activeElement)) return
    const code = event.code
    // Leave Ctrl shortcuts to the browser. An explicit Control binding can
    // still be sampled with other keys if the browser delivers the chord.
    if (event.ctrlKey && code !== 'ControlLeft' && code !== 'ControlRight' &&
        !down.has('ControlLeft') && !down.has('ControlRight')) return
    if (!Object.values(controls).some(binding => binding.key === code)) return
    if (!event.ctrlKey) event.preventDefault?.()
    if (event.repeat || down.has(code)) return
    const time = eventTime(event)
    if (suspended || (time !== undefined && time < freshSince)) block(code)
    else press(code, time)
  }

  function visibility() {
    if (target?.document?.hidden) clearKeys()
    else if (actionFloor !== undefined) markActionBoundary()
  }

  /** @param {GamepadEvent} [event] */
  function disconnectPad(event) {
    const pad = event?.gamepad
    if (pad && padId !== `${pad.index}:${pad.id}`) return
    padInterrupted = true
    if (typeof active?.tap.code === 'number') cancel()
    for (let i = pending.length - 1; i >= 0; i--) {
      if (typeof pending[i].code === 'number') pending.splice(i, 1)
    }
    for (const code of down.keys()) if (typeof code === 'number') down.set(code, 'blocked')
  }

  const handlers = {
    keydown,
    /** @param {KeyboardEvent} event */
    keyup: event => release(event.code, eventTime(event)),
    /** @param {FocusEvent} event */
    focusin: event => { if (editing(event.target)) clearKeys() },
    blur: () => { blurred = true; clearKeys() },
    focus: () => {
      if (blurred && actionFloor !== undefined) markActionBoundary()
      blurred = false
    },
    gamepaddisconnected: disconnectPad,
  }
  target?.document?.addEventListener?.('visibilitychange', visibility)
  const listeners = /** @type {[string, EventListener][]} */ (Object.entries(handlers))
  for (const [type, handler] of listeners) target?.addEventListener(type, handler)

  // A keyboard up can read a mixed stick direction without consuming pad edges.
  function readPad() {
    const nav = target?.navigator ?? globalThis.navigator
    try {
      return Array.from(nav?.getGamepads?.() ?? []).find(p => p && p.connected !== false)
    } catch (error) {
      if (!(error instanceof Error) || error.name !== 'SecurityError') throw error
    }
  }

  /** @param {boolean} muted @param {number} [now] */
  function pollPad(muted, now) {
    const pad = readPad()
    const id = pad ? `${pad.index}:${pad.id}` : ''
    if (padId && padId !== id) disconnectPad()
    padId = id
    const buttons = pad?.buttons ?? []
    for (const code of down.keys()) {
      if (typeof code !== 'number') continue
      if (!buttonDown(buttons[code])) release(code, now)
    }
    // Read modifiers before face buttons even when both change on this tick.
    const fresh = []
    for (let i = 0; i < buttons.length; i++) {
      if (!down.has(i) && buttonDown(buttons[i])) {
        down.set(i, null)
        fresh.push(i)
      }
    }
    for (const code of fresh) {
      if (muted || padInterrupted) block(code)
      else press(code, now)
    }
    if (pad) padInterrupted = false
    return pad
  }

  /**
   * @param {boolean} attacking @param {number} dt @param {number} [now]
   * @returns {Pick<Command, 'action'|'edge'|'held'> & {releaseAim?:ScreenAim}}
   */
  function actionEdge(attacking, dt, now) {
    if (suspended) return { action: 'none', edge: 'hold', held: 0 }
    if (cancelling || cancelPressed) {
      cancelling = cancelPressed = false
      return { action: 'cancel', edge: 'press', held: 0 }
    }
    /** @type {Command['edge']} */
    let edge = 'hold'
    while (!active && pending.length) {
      const tap = pending[0]
      pending.shift()
      if (tap.overlap > bufferSeconds) continue
      const name = (attacking ? attack : defence).find(name => matches(name, tap.code))
      if (name) {
        active = { tap, action: modified(name, tap) }
        edge = 'press'
      }
    }
    if (!active) return { action: 'none', edge, held: 0 }
    const { tap, action } = active
    const released = down.get(tap.code) !== tap
    const end = released ? tap.end : now
    const measured = tap.start !== undefined && end !== undefined && end >= tap.start
      ? (end - tap.start) / 1000 : undefined

    // Only physical overlap spends the game buffer. Delivering an earlier
    // completed press/hold/release on separate wakes must not age its successor.
    for (const next of pending) {
      if (tap.end !== undefined && next.start !== undefined) {
        next.overlap = Math.max(next.overlap, (tap.end - next.start) / 1000)
      } else if (!released && (tap.start === undefined || next.start === undefined)) {
        next.overlap += dt
      }
    }

    // A real hold can begin and end between two polls. Represent it once,
    // without synthesizing a stream of catch-up samples or stretching a tap.
    if (edge === 'hold') {
      if (released && (tap.resumed || tap.sentHold || measured === undefined || measured < 2 * stepSeconds)) {
        edge = 'release'
        active = undefined
      } else {
        tap.sentHold = true
      }
    }
    tap.held = Math.min(60, measured ?? (edge === 'release' ? tap.held : tap.held + dt))
    const releaseAim = edge === 'release' && attacking && action !== 'run' ? tap.releaseAim : undefined
    return { action, edge, held: tap.held, releaseAim }
  }

  /** @param {Gamepad|null|undefined} pad @param {boolean} [muted] */
  function directions(pad, muted = false) {
    const axes = pad?.axes ?? []
    const buttons = pad?.buttons ?? []
    /** @param {string} name */
    function analog(name) {
      const { axis } = controls[name]
      if (!axis) return 0
      const value = (axes[Math.abs(axis) - 1] ?? 0) * Math.sign(axis)
      return Math.max(0, value)
    }

    /** @param {string} name */
    function amount(name) {
      if (muted) return 0
      return pressed(name, buttons) ? 1 : analog(name)
    }

    /** @param {string} east @param {string} west @param {string} north @param {string} south */
    function digitalDiagonal(east, west, north, south) {
      return pressed(east, buttons) !== pressed(west, buttons) &&
        pressed(north, buttons) !== pressed(south, buttons) &&
        Math.hypot(analog(east) - analog(west), analog(north) - analog(south)) <= deadZone
    }

    const right = amount('right') - amount('left')
    const up = amount('forward') - amount('backward')
    const aimX = amount('aimRight') - amount('aimLeft')
    const aimY = amount('aimUp') - amount('aimDown')
    const explicit = Math.hypot(aimX, aimY) > deadZone
    const aim = explicit
      ? { right: aimX, up: aimY, diagonal: digitalDiagonal('aimRight', 'aimLeft', 'aimUp', 'aimDown') }
      : { right, up, diagonal: digitalDiagonal('right', 'left', 'forward', 'backward') }
    return { right, up, aim }
  }

  /**
   * Set penaltyTaker only for the selected human taking an unreleased
   * regulation or shootout penalty. Recheck on every sample, including up.
   * @param {{tick:number,matchId:string,attacking:boolean,forward:V2,dt:number,penaltyTaker?:boolean}} frame
   * @returns {Command}
   */
  function sample({ tick, matchId, attacking, forward = { x: 0, z: -1 }, dt = 1 / 60, penaltyTaker = false }) {
    const inactive = disposed || blurred || !!target?.document?.hidden || editing(target?.document?.activeElement)
    const muted = inactive || suspended
    const now = target?.performance?.now()
    const pad = disposed ? undefined : pollPad(muted, now)
    // Invalidate queued presses BEFORE resolving their contextual meaning.
    // Keep down identities until physical release, including on a second flip.
    if (inactive || (context !== undefined && context !== attacking)) cancel()
    if (match !== undefined && match !== matchId) {
      clearKeys()
      cancelling = cancelPressed = false
    }
    match = matchId
    context = attacking
    firstContextPoll = false

    const { right, up, aim: live } = directions(pad, muted)
    const { action, edge, held, releaseAim } = actionEdge(attacking, dt, now)
    const source = releaseAim ?? live
    const aim = world(source.right, source.up, forward, true)
    // Penalties use world Z for placement. Keep the camera-relative quadrant,
    // but give both digital diagonals the same 45° width regardless of yaw.
    // Movement remains camera-relative, including its contribution to curl.
    if (penaltyTaker && attacking && aim.x && aim.z && source.diagonal) {
      aim.x = Math.sign(aim.x) * Math.SQRT1_2
      aim.z = Math.sign(aim.z) * Math.SQRT1_2
    }
    return {
      tick, seq: ++seq, matchId,
      move: world(right, up, forward, false),
      aim, action, edge, held,
      sprint: !muted && pressed('sprint'), shield: !muted && pressed('shield'), assist: 0.5,
    }
  }

  function dispose() {
    for (const [type, handler] of listeners) target?.removeEventListener(type, handler)
    target?.document?.removeEventListener?.('visibilitychange', visibility)
    disposed = true
    cancel()
    cancelling = cancelPressed = false
    down.clear()
  }

  return { sample, confirmContext, suspend, resume, getBindings: () => structuredClone(controls), rebind, dispose }
}
