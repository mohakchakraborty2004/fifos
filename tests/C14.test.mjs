import test from 'node:test'
import assert from 'node:assert/strict'
import { createHUD } from '../hud/index.mjs'
import { present } from '../hud/presentation.mjs'

const clubs = [
  { id: 'CBA', players: [{ id: 'a', shortName: 'Bando', height: 1.83 }, { id: 'b', shortName: 'Orlen' }] },
  { id: 'VGR', players: [{ id: 'c', shortName: 'Vesk' }, { id: 'd', shortName: 'Kirr' }] }
]
const roster = new Map(clubs.flatMap(c => c.players.map(p => [p.id, p])))
const player = (id, team, number, x, z) => ({
  id, team, number, pos: { x, z }, stamina: 0.62, red: false, role: 'ST'
})
// Only fields read by the HUD. The dependency branches need not be checked out.
function frame(changes = {}) {
  return {
    matchId: 'm', tick: 600, phase: 'live', period: 1, clock: 10, added: 0,
    attack: [1, -1], score: [0, 0], clubs: ['CBA', 'VGR'], stats: [{}, {}],
    selected: ['a', 'c'], nextSelected: ['b', 'd'], ball: { pos: { x: 0, y: 1, z: 0 } },
    players: [player('a', 0, 9, -3, 0), player('b', 0, 7, -52.5, 34),
      player('c', 1, 10, 4, 5), player('d', 1, 8, 52.5, -34)],
    events: [], restart: null, advantage: null, ...changes
  }
}
const view = (s, seat = 0, options = {}) => present(s, roster, seat, options)
const event = (type, n, data = {}) => ({ id: 'm:' + n, type, tick: 600, team: 0, playerId: 'a', ...data })

test('replicated decisions stay identical across seats and repeated, reordered event lists', () => {
  const cases = [
    ['live', 'tackle', 'Tackle'], ['live', 'save', 'Save'], ['live', 'post', 'Woodwork'],
    ['live', 'whistle', 'Whistle'], ['live', 'card', 'Card'], ['live', 'sub', 'Substitution'],
    ['goal', 'goal', 'Goal'], ['restart', 'restart', 'Restart'],
    ['halftime', 'half', 'Half-time'], ['fulltime', 'fulltime', 'Full-time']
  ]
  for (const [phase, type, text] of cases) {
    const cue = event(type, 1)
    const s = frame({ phase, events: [cue, event('touch', 2), cue], score: [1, 0] })
    const before = structuredClone(s)
    const home = view(s, 0, { power: 0.4, ping: 180 })
    const other = structuredClone(s)
    other.events = other.events.slice(0, 2).reverse()
    const away = view(other, 1, { status: 'reconnecting' })
    assert.deepEqual(home.broadcast, away.broadcast)
    const { summary, lines } = home.broadcast
    assert.ok((summary?.result ?? lines[0]).startsWith(text))
    assert.ok(lines.length <= 1)
    assert.deepEqual(s, before)
  }
})

test('contact never awards a goal and stale, future and foreign events do not surface', () => {
  const s = frame({ events: [
    event('net', 1), event('kick', 2), event('touch', 3), event('save', 4, { tick: 510 }),
    event('card', 5, { tick: 601 }), event('post', 6, { matchId: 'other' })
  ] })
  assert.deepEqual(view(s).broadcast.lines, [])
  assert.deepEqual(view(s).broadcast.score, [0, 0])
  s.events.push(event('goal', 7))
  s.phase = 'goal'
  s.score = [3, 1]
  assert.deepEqual(view(s).broadcast.lines, ['Goal · CBA · Bando'])
  assert.deepEqual(view(s).broadcast.score, [3, 1])
})

test('restart and card share space, independently of local selection or delivery order', () => {
  const s = frame({ phase: 'restart', restart: { kind: 'direct', team: 1, takerId: 'd' },
    events: [event('whistle', 1), event('card', 2, { color: 'red' })] })
  const expected = ['Free kick · VGR · Kirr', 'red card · CBA · Bando']
  assert.deepEqual(view(s).broadcast.lines, expected)
  s.events.reverse()
  assert.deepEqual(view(s, 1).broadcast.lines, expected)
  s.tick += 180
  assert.deepEqual(view(s).broadcast.lines, expected.slice(0, 1))
})

test('award whistles separate the offender from the restart and its taker on both seats and restore', () => {
  for (const { team, playerId, takerId, award, offender } of [
    { team: 1, playerId: 'a', takerId: 'd', award: 'VGR · Kirr', offender: 'CBA · Bando' },
    { team: 0, playerId: 'c', takerId: 'b', award: 'CBA · Orlen', offender: 'VGR · Vesk' }
  ]) {
    for (const [kind, reason, label] of [
      ['direct', 'charging the goalkeeper', 'Free kick'],
      ['direct', 'careless challenge', 'Free kick'],
      ['penalty', 'holding', 'Penalty'],
      ['penalty', 'advantage recalled', 'Penalty'],
      ['direct', 'advantage recalled', 'Free kick'],
      ['indirect', 'dangerous play', 'Indirect free kick']
    ]) {
      const restart = { kind, team }
      const whistle = event('whistle', 1, { decision: 'restart', team, reason, playerId, restart })
      const stop = frame({ phase: 'stoppage', restart, events: [whistle] })
      const ready = frame({ ...stop, phase: 'restart', tick: 640, restart: { ...restart, takerId } })
      for (const seat of [0, 1]) {
        assert.deepEqual(view(stop, seat).broadcast.lines,
          [label + ' · ' + stop.clubs[team], 'Foul by ' + offender])
        assert.deepEqual(view(JSON.parse(JSON.stringify(ready)), seat).broadcast.lines,
          [label + ' · ' + award, 'Foul by ' + offender])
      }
    }
  }
})

test('unverified awards omit the player, while advantage and ordinary taker whistles keep their cues', () => {
  const restart = { kind: 'direct', team: 1 }
  const award = { team: 1, decision: 'restart', reason: 'careless challenge', restart }
  for (const seat of [0, 1]) {
    for (const changes of [
      { playerId: 'c' }, { playerId: 'unknown' }, { playerId: undefined },
      { restart: undefined }, { restart: { kind: 'direct', team: 0 } },
      { reason: 'offside', restart: { kind: 'indirect', team: 1 } },
      { reason: 'secondTouch', restart: { kind: 'indirect', team: 1 } },
      { reason: 'keeper delay', restart: { kind: 'corner', team: 1 } },
      { reason: 'penaltyRetake', restart: { kind: 'penalty', team: 1 } },
      { reason: 'clock' }, { reason: undefined }
    ]) {
      const cue = event('whistle', 1, { ...award, ...changes })
      assert.deepEqual(view(frame({ events: [cue] }), seat).broadcast.lines, ['Whistle · VGR'])
    }
    const missing = frame({ players: [], events: [event('whistle', 1, award)] })
    assert.deepEqual(view(missing, seat).broadcast.lines, ['Whistle · VGR'])
    assert.deepEqual(view(frame({ advantage: { team: 1 } }), seat).broadcast.lines, ['Advantage'])
    const taker = event('whistle', 2, { team: 1, playerId: 'd', reason: 'penalty',
      restart: { kind: 'penalty', team: 1, takerId: 'd' } })
    assert.deepEqual(view(frame({ events: [taker] }), seat).broadcast.lines, ['Whistle · VGR · Kirr'])
  }
})

test('period time, stoppage allowance and extra time use game seconds', () => {
  for (const [period, clock, time] of [[1, 2701.9, '45:01'], [2, 0, '45:00'], [3, 60, '91:00'], [4, 900, '120:00']]) {
    const { broadcast } = view(frame({ period, clock, added: 180 }))
    assert.equal(broadcast.clock, time)
    assert.equal(broadcast.added, '+3')
  }
  assert.equal(view(frame()).broadcast.added, '')
})

test('radar preserves absolute pitch axes through end changes, clamps out-of-play ball and omits red cards', () => {
  const s = frame({ period: 2, attack: [-1, 1], ball: { pos: { x: 57, y: 3, z: 41 } } })
  s.players[2].red = true
  const { dots, ball, local } = view(s, 1)
  assert.equal(local, null)
  assert.deepEqual(ball, { left: 100, top: 100 })
  assert.deepEqual(dots.map(p => [p.id, p.top]), [['a', 50], ['b', 100], ['d', 0]])
  assert.equal(dots[1].left, 0)
  assert.equal(dots[2].left, 100)
  assert.equal(view(frame({ players: [] })).local, null)
})

test('local stamina, projected position, power, network and next selection follow the seat', () => {
  const s = frame()
  const home = view(s, 0, { ping: 149, power: 2 })
  const away = view(s, 1, { ping: 150, power: -1 })
  assert.equal(home.warning, '')
  assert.equal(away.warning, '150 ms')
  assert.equal(view(s, 1, { ping: 200, status: 'reconnecting' }).warning, 'reconnecting')
  assert.deepEqual(home.local, { id: 'a', name: 'Bando', number: 9, stamina: 0.62, power: 1,
    next: 7, head: { x: -3, z: 0, y: 1.83 + 0.18 } })
  assert.equal(away.local.power, 0)
  assert.equal(away.dots.find(d => d.selected).id, 'c')
  assert.equal(away.dots.find(d => d.next).id, 'd')
  s.selected[0] = 'b'
  assert.equal(view(s).local.next, undefined)
  assert.equal(view(s).local.name, 'Orlen')
})

test('summary distinguishes missing stats from zero and hides live cues', () => {
  const s = frame({ phase: 'fulltime', score: [0, 2], stats: [{ shots: 0, saves: 1 }, { shots: 8 }] })
  const { broadcast, local, dots } = view(s)
  assert.deepEqual(broadcast.summary, {
    result: 'Full-time · VGR win', events: [], rows: [
      { label: 'Shots', home: 0, away: 8 }, { label: 'Saves', home: 1, away: '—' }
    ]
  })
  assert.equal(local, null)
  assert.deepEqual(dots, [])
  assert.deepEqual(view(frame({ phase: 'halftime' })).broadcast.summary.rows, [])
})

// Minimal DOM surface to exercise the exported lifecycle without a browser dependency.
class Element {
  children = []
  attributes = new Map()
  style = { setProperty(key, value) { this[key] = value } }
  ownerDocument = { createElement: () => new Element() }
  append(child) { if (child.parent) child.remove(); this.children.push(child); child.parent = this }
  remove() { this.parent.children = this.parent.children.filter(c => c !== this) }
  replaceChildren() { this.children = [] }
  getAttribute(key) { return this.attributes.get(key) }
  setAttribute(key, value) { this.attributes.set(key, value) }
  attachShadow() { return this }
  querySelectorAll() {
    this.ui = Object.fromEntries([...this.innerHTML.matchAll(/ id="(\w+)"/g)]
      .map(([, id]) => [id, Object.assign(new Element(), { id })]))
    return Object.values(this.ui)
  }
}

test('two public HUDs render equal scores, reject late snapshots and dispose independently', () => {
  const root = new Element()
  const [a, b] = [0, 1].map(seat => createHUD({ root, clubs, seat }))
  const [home, away] = root.children.map(host => host.ui)
  const s = frame({ phase: 'goal', events: [event('goal', 1)], score: [1, 0] })
  a.update(s, { power: 0.3, project: () => ({ x: 80, y: 42 }) })
  b.update(structuredClone(s), { ping: 210 })
  assert.equal(home.first.textContent, away.first.textContent)
  assert.equal(home.name.textContent, 'Bando')
  assert.equal(away.name.textContent, 'Vesk')
  assert.equal(home.power.getAttribute('aria-valuenow'), '30')
  assert.equal(home.cursor.hidden, false)
  assert.equal(away.cursor.hidden, true)
  a.update(frame({ tick: 599 }))
  assert.equal(home.score.textContent, '1 – 0')
  a.update(s, { seat: 1 })
  assert.equal(home.name.textContent, 'Vesk')
  assert.equal(home.players.children.length, 4)
  a.update(frame({ matchId: 'rematch', tick: 0, players: [] }))
  a.update(s)
  assert.equal(home.players.children.length, 0)
  assert.equal(home.score.textContent, '0 – 0')
  a.dispose()
  assert.equal(root.children.length, 1)
  b.dispose()
  assert.equal(root.children.length, 0)
})

// Mount the same partial DOM and match fixtures on a fresh client or a restored frame.
/** @param {0|1} seat */
function keeperCard(seat) {
  const root = new Element()
  const options = /** @type {unknown} */ ({ root, clubs, seat })
  const hud = createHUD(/** @type {Parameters<typeof createHUD>[0]} */ (options))
  const ui = root.children[0].ui
  const keeper = frame().selected[seat]
  const players = frame().players.map(p => ({ ...p, position: p.id === keeper ? 'GK' : 'FW' }))
  /** @param {object} changes @param {Parameters<typeof hud.update>[1]} feedback
   * @param {string|number|null} expected Cue text, meter percent or hidden card. */
  function check(changes, feedback, expected) {
    const state = /** @type {unknown} */ (frame({ players, ...changes }))
    hud.update(/** @type {Parameters<typeof hud.update>[0]} */ (state),
      { ...feedback, project: () => ({ x: 70, y: 50 }) })
    const cue = typeof expected === 'string'
    assert.equal(ui.throwCue.hidden, !cue)
    assert.equal(ui.throwCue.textContent, cue ? expected : '')
    assert.equal(ui.card.hidden, expected === null)
    if (expected === null) return
    assert.equal(ui.powerLabel.hidden, cue)
    assert.equal(ui.power.hidden, cue)
    assert.equal(ui.power.getAttribute('aria-valuenow'), cue ? '0' : String(expected))
    assert.equal(ui.power.style['--fill'], cue ? '0%' : expected + '%')
  }
  return { keeper, ui, check }
}

for (const seat of /** @type {const} */ ([0, 1])) {
  test(`seat ${seat} sees an idle or active throw cue only for its own live holder, including on restore`, () => {
    const { keeper, ui, check } = keeperCard(seat)
    const held = { ball: { ...frame().ball, heldBy: keeper } }
    const idle = 'Aim · Pass to throw'
    const active = 'Aim · Release to throw'
    check({}, { power: .48, throwActive: true }, 48) // keeper playing with feet
    check(held, {}, idle)
    check(held, { power: 0, throwActive: true }, active) // online press and hold
    check(held, { power: 1, throwActive: true }, active)
    assert.equal(ui.stamina.getAttribute('aria-valuenow'), '62')
    assert.equal(ui.cursor.hidden, false)
    assert.equal(ui.radar.hidden, false)
    check(held, { power: .5, throwActive: false }, idle) // offline chip
    check(held, { throwActive: true }, active)
    check(held, { power: 1 }, idle) // omission must not retain an earlier hold
    keeperCard(seat).check(structuredClone(held), {}, idle)
    keeperCard(seat).check(structuredClone(held), { throwActive: true }, active)
    check(held, { throwActive: true }, active)
    check(held, { throwActive: false }, idle) // cancel or release before the next snapshot
    const lastTouch = { kind: 'throw', playerId: keeper, team: seat, tick: frame().tick }
    check({ lastTouch }, {}, 0)
    const feedback = { power: .41, throwActive: true }
    check({ ball: { ...frame().ball, heldBy: frame().selected[1 - seat] } }, feedback, 41)
    check({ ...held, phase: 'stoppage' }, feedback, 41)
    const restart = { kind: 'goalKick', team: seat, takerId: keeper }
    check({ phase: 'restart', restart }, feedback, 41)
    check({ ...held, restart }, feedback, 41)
  })

  test(`seat ${seat} clears throw feedback across interruptions, handoffs and a fresh match`, () => {
    const { keeper, check } = keeperCard(seat)
    const held = { ball: { ...frame().ball, heldBy: keeper } }
    const idle = 'Aim · Pass to throw'
    const active = { throwActive: true }
    check(held, active, 'Aim · Release to throw')
    check(held, { ...active, replayActive: true }, null)
    check(held, {}, idle)
    check(held, active, 'Aim · Release to throw')
    check(held, { throwActive: false }, idle) // integration clears on pause or suspension
    check(held, active, 'Aim · Release to throw')
    check({ ...held, selected: frame().nextSelected }, { ...active, power: .7 }, 70)
    check({ ...held, selected: ['', ''] }, active, null)
    check(held, active, 'Aim · Release to throw')
    check({ ...held, matchId: 'again', tick: 0 }, {}, idle)
  })

  test(`seat ${seat} clears auto-throw power on release without masking another player's charge`, () => {
    const { keeper, check } = keeperCard(seat)
    const { tick, selected, nextSelected, ball } = frame()
    const lastTouch = { kind: 'throw', playerId: keeper, team: seat, tick }
    const down = { power: 1, throwActive: true }
    check({ tick: tick - 1, ball: { ...ball, heldBy: keeper } }, down, 'Aim · Release to throw')
    check({ lastTouch }, down, 0)
    keeperCard(seat).check({ lastTouch }, down, 0)
    selected[seat] = nextSelected[seat]
    check({ lastTouch, selected }, { power: .7, throwActive: true }, 70)
    const lastRestart = { kind: 'throw', tick, team: seat }
    check({ lastTouch, lastRestart }, { power: .4 }, 40)
    check({ lastTouch, tick: tick + 1 }, { power: .55 }, 55)
  })
}

test('both seats show the C10 countdown including zero, then restore normal captions', () => {
  for (const [kind, label] of [['keeper', 'Keeper hold'], ['throw', 'Throw-in'], ['goalKick', 'Goal kick']]) {
    const root = new Element()
    const clients = [0, 1].map(seat => createHUD({ root, clubs, seat }))
    const holding = kind === 'keeper'
    const team = holding ? 1 : 0
    const s = frame({
      phase: holding ? 'live' : 'restart',
      restart: holding ? null : { kind, team, takerId: 'a', taking: false },
      advantage: holding ? { team } : null,
      discipline: { countdown: null, cards: [] },
      events: [event('card', 1)]
    })
    const normal = holding ? 'Advantage' : label + ' · CBA · Bando'
    const context = holding ? label + ' · VGR' : normal
    for (const seconds of [null, 5, 1, 0, null]) {
      s.tick++
      if (s.restart) s.restart.taking = seconds === 0
      s.discipline.countdown = seconds === null ? null : { kind, team, seconds }
      const before = structuredClone(s)
      for (const [seat, client] of clients.entries()) {
        client.update(s)
        const { first, second } = root.children[seat].ui
        assert.equal(first.textContent, seconds === null ? normal : `${seconds}s · ${context}`)
        assert.equal(first.className, seconds === null ? '' : 'countdown')
        if (seconds !== null) assert.equal(second.textContent, holding ? 'Advantage' : 'Card · CBA · Bando')
      }
      assert.deepEqual(s, before)
    }
    for (const client of clients) client.dispose()
  }
})

function finalFrame() {
  const goal = event('goal', 1, { tick: 440 })
  return frame({
    phase: 'fulltime', period: 2, clock: 2700, score: [1, 0],
    events: [goal, event('save', 2, { tick: 599 }), goal, event('fulltime', 3)],
    stats: [
      { goals: 1, shots: 1, shotsOnTarget: 1, saves: 1, passes: 2, tackles: 1,
        corners: 0, fouls: 0, yellowCards: 0, redCards: 0, possessionTicks: 1, possession: 33 },
      { goals: 0, shots: 1, shotsOnTarget: 1, saves: 0, passes: 0, tackles: 1,
        corners: 0, fouls: 0, yellowCards: 0, redCards: 0, possessionTicks: 2, possession: 67 }
    ]
  })
}

test('B12 stats and recent events have stable home-away order for both seats', () => {
  const s = finalFrame()
  const before = structuredClone(s)
  const summary = view(s).broadcast.summary
  assert.deepEqual(view(s, 1).broadcast.summary, summary)
  assert.deepEqual(summary.rows.map(r => [r.home, r.label, r.away]), [
    ['33%', 'Control share', '67%'], [1, 'Shots', 1], [1, 'Shots on target', 1], [1, 'Saves', 0],
    [0, 'Corners', 0], [0, 'Fouls', 0], [2, 'Passes', 0], [1, 'Tackles', 1],
    [0, 'Yellow cards', 0], [0, 'Red cards', 0]
  ])
  assert.deepEqual(summary.events, ['Save · CBA · Bando', 'Goal · CBA · Bando'])
  assert.deepEqual(s, before)
  for (const seat of [0, 1]) {
    const partial = { ...s, stats: [null, { possession: 0, goals: 0, possessionTicks: 200 }] }
    assert.deepEqual(view(partial, seat).broadcast.summary.rows, [{
      label: 'Control share', home: '—', away: '0%',
      detail: 'VGR 3.33 s\nShare of combined control time.\nLoose-ball time excluded.'
    }])
    const missing = view({ ...s, stats: undefined }, seat).broadcast.summary
    assert.deepEqual(missing.rows, [])
    assert.deepEqual(missing.events, summary.events)
  }
})

test('control share excludes loose time and distinguishes no control from one-sided control', () => {
  const s = finalFrame()
  s.tick = 1800
  for (const seat of [0, 1]) {
    for (const [home, away, percentages, expected, basis] of [
      [60, 120, [33, 67], ['33%', '67%'], 'Share of 3.00 s under control.'],
      [0, 0, [0, 0], ['—', '—'], 'No controlled time recorded.'],
      [0, 1, [0, 100], ['0%', '100%'], 'Share of 0.02 s under control.'],
      [1, 0, [100, 0], ['100%', '0%'], 'Share of 0.02 s under control.']
    ]) {
      const stats = [home, away].map((possessionTicks, team) => ({
        ...s.stats[team], possessionTicks, possession: percentages[team]
      }))
      const { rows } = view({ ...s, stats }, seat).broadcast.summary
      assert.equal(rows.length, 10)
      assert.deepEqual([rows[0].home, rows[0].away], expected)
      assert.deepEqual(rows[0].detail.split('\n'), [
        `CBA ${(home / 60).toFixed(2)} s · VGR ${(away / 60).toFixed(2)} s`, basis, 'Loose-ball time excluded.'
      ])
    }
  }
})

test('shootout keeps match goals separate from official penalties on both seats, even after reload', () => {
  // Seed 42, one-second knockout halves. At tick 1828 the eighth taker
  // is ready, then restart clears while the ball is in flight.
  const kick = (tick, attempt, score, restart = null) => frame({
    seed: 42, tick, period: 4, phase: 'shootout', clock: 900, restart,
    shootout: { attempt, score }, events: []
  })
  const ready = { kind: 'penalty', team: 1, takerId: 'c' }
  const eighth = kick(1828, 8, [4, 2], ready)
  for (const seat of [0, 1]) {
    const root = new Element()
    const hud = createHUD({ root, clubs, seat })
    const { ui } = root.children[0]
    hud.update(frame({ period: 4, phase: 'restart', restart: ready }))
    assert.equal(ui.period.textContent, 'ET2')
    assert.equal(ui.penalties.hidden, true)
    for (const state of [kick(1240, 1, [0, 0]), eighth, kick(1829, 8, [4, 2]),
      kick(2110, 12, [6, 5], ready)]) {
      const before = structuredClone(state)
      hud.update(state)
      assert.equal(ui.period.textContent, 'Shootout')
      assert.equal(ui.score.textContent, '0 – 0')
      assert.equal(ui.penalties.hidden, false)
      assert.equal(ui.penalties.textContent, 'Penalties ' + state.shootout.score.join(' – '))
      assert.equal(ui.finalPenalties.hidden, true)
      assert.deepEqual(state, before)
    }
    hud.update(eighth)
    assert.equal(ui.penalties.textContent, 'Penalties 6 – 5')
    hud.dispose()

    const resumed = createHUD({ root, clubs, seat })
    const fresh = root.children[0].ui
    resumed.update(eighth)
    assert.equal(fresh.penalties.textContent, 'Penalties 4 – 2')
    const slot = new Element()
    const final = frame({ phase: 'fulltime', period: 4, tick: 1882, score: [0, 0],
      shootout: { score: [5, 3] }, winner: 0, endReason: 'shootout' })
    resumed.update(final)
    assert.equal(fresh.result.textContent, 'Full-time · CBA win')
    resumed.update(final, { summaryRoot: slot })
    assert.equal(fresh.result.textContent, 'CBA win')
    assert.equal(fresh.endTime.textContent, 'Shootout')
    assert.equal(fresh.finalScore.textContent, '0 – 0')
    assert.equal(fresh.finalPenalties.textContent, 'Penalties 5 – 3')
    assert.equal(fresh.finalPenalties.hidden, false)
    assert.equal(fresh.penalties.hidden, true)
    resumed.update(frame({ matchId: 'next', tick: 0 }))
    resumed.update(final)
    assert.equal(fresh.period.textContent, '1H')
    assert.equal(fresh.endTime.textContent, '')
    for (const tally of [fresh.penalties, fresh.finalPenalties]) {
      assert.equal(tally.hidden, true)
      assert.equal(tally.textContent, '')
    }
    resumed.dispose()
  }
})

test('official shootout whistles label the kicking side once, including the deciding kick', () => {
  for (const seat of [0, 1]) {
    const root = new Element()
    const hud = createHUD({ root, clubs, seat })
    const { ui } = root.children[0]
    const goal = event('whistle', 1, { tick: 580, shootout: true, decision: 'goal' })
    const miss = event('whistle', 2, { team: 1, playerId: 'c', shootout: true, decision: 'miss', reason: 'settled' })
    const next = event('whistle', 3, { tick: 601, reason: 'penalty' })
    const s = frame({ phase: 'shootout', period: 4, tick: 581, score: [2, 2],
      shootout: { score: [4, 3] }, events: [goal, goal] })
    hud.update(s)
    assert.equal(ui.first.textContent, 'Shootout goal · CBA · Bando')
    s.tick = 601
    s.events.push(next, miss, miss)
    if (seat) s.events.reverse()
    hud.update(s)
    assert.equal(ui.first.textContent, 'Shootout miss · VGR · Vesk')
    assert.equal(ui.second.textContent, '')
    assert.equal(ui.score.textContent, '2 – 2')
    assert.equal(ui.penalties.textContent, 'Penalties 4 – 3')

    const final = { ...s, tick: 602, phase: 'fulltime', winner: 0, endReason: 'shootout',
      events: [...s.events, event('fulltime', 4, { tick: 602 })] }
    for (const snapshot of [final, structuredClone(final)]) {
      hud.update(snapshot)
      assert.deepEqual(ui.events.children.map(li => li.textContent),
        ['Shootout miss · VGR · Vesk', 'Shootout goal · CBA · Bando'])
      assert.equal(ui.finalScore.textContent, '2 – 2')
      assert.equal(ui.finalPenalties.textContent, 'Penalties 4 – 3')
    }
    hud.dispose()
  }
})

test('ordinary whistles remain generic and only confirmed shootout decisions enter the summary', () => {
  const ordinary = event('whistle', 1, { decision: 'goal' })
  const retake = event('whistle', 2, { shootout: true, decision: 'restart' })
  const deciding = event('whistle', 3, { shootout: true, decision: 'goal', team: 1, playerId: undefined })
  for (const seat of [0, 1]) {
    for (const cue of [ordinary, retake]) {
      assert.deepEqual(view(frame({ events: [cue] }), seat).broadcast.lines, ['Whistle · CBA · Bando'])
    }
    const s = frame({ phase: 'fulltime', winner: 1, shootout: { score: [5, 6] },
      events: [event('post', 0), ordinary, retake, deciding, event('fulltime', 4)] })
    assert.deepEqual(view(s, seat).broadcast.summary.events,
      ['Shootout goal · VGR', 'Woodwork · CBA · Bando'])
    const unknown = { ...deciding, team: undefined }
    assert.deepEqual(view(frame({ phase: 'shootout', events: [unknown] }), seat).broadcast.lines, ['Shootout goal'])
  }
})

test('shootout and forfeit outcomes use the official winner and retain the match score', () => {
  for (const seat of [0, 1]) {
    const s = { ...finalFrame(), score: [2, 2], winner: 1, endReason: 'shootout', shootout: { score: [3, 4] } }
    const { broadcast } = view(s, seat)
    assert.equal(broadcast.summary.result, 'Full-time · VGR win')
    assert.equal(broadcast.penalties, 'Penalties 3 – 4')
    assert.deepEqual(broadcast.score, [2, 2])
    s.endReason = 'forfeit'
    s.score = [3, 0]
    assert.equal(view(s, seat).broadcast.summary.result, 'VGR win by forfeit')
    s.winner = 0
    assert.equal(view(s, seat).broadcast.summary.result, 'CBA win by forfeit')
  }
})

test('late lobby slot, repeated updates, replacement slot, rematch and exit preserve ownership', () => {
  for (const seat of [0, 1]) {
    const root = new Element()
    const slot = new Element()
    const action = new Element()
    slot.append(action)
    const hud = createHUD({ root, clubs, seat })
    const s = finalFrame()
    hud.update(s)
    const host = root.children[0]
    const { ui } = host
    assert.equal(ui.summary.hidden, false)
    assert.equal(ui.finalScore.textContent, '1 – 0')
    assert.equal(ui.stats.children.length, 10)
    assert.equal(ui.events.children.length, 2)
    hud.update(s, { summaryRoot: slot })
    assert.deepEqual(root.children, [])
    assert.deepEqual(slot.children, [action, host])
    const row = ui.stats.children[0]
    assert.equal(ui.controlNote.hidden, false)
    assert.equal(row.getAttribute('aria-describedby'), ui.controlNote.id)
    assert.equal(row.title, ui.controlNote.textContent)
    assert.match(row.title, /CBA 0.02 s · VGR 0.03 s/)
    ui.statScroll.scrollTop = 90
    ui.events.scrollTop = 10
    hud.update(structuredClone(s), { summaryRoot: slot })
    assert.equal(ui.stats.children[0], row)
    assert.equal(ui.statScroll.scrollTop, 90)
    assert.equal(ui.events.scrollTop, 10)
    const replacement = new Element()
    hud.update(s, { summaryRoot: replacement })
    assert.deepEqual(slot.children, [action])
    assert.deepEqual(replacement.children, [host])
    hud.update(frame({ matchId: 'new', tick: 1 }), { summaryRoot: replacement })
    assert.deepEqual(replacement.children, [])
    assert.equal(root.children[0], host)
    assert.equal(ui.summary.hidden, true)
    assert.equal(ui.statScroll.scrollTop, 0)
    assert.equal(ui.stats.children.length, 0)
    assert.equal(ui.events.children.length, 0)
    assert.equal(ui.controlNote.hidden, true)
    assert.equal(ui.controlNote.textContent, '')
    hud.update({ ...s, matchId: 'new' }, { summaryRoot: slot })
    hud.dispose()
    assert.deepEqual(slot.children, [action])
  }
})

test('replay hides spatial cues, keeps one label, score and ping, then resumes on the same tick', () => {
  for (const seat of [0, 1]) {
    const root = new Element()
    const hud = createHUD({ root, clubs, seat })
    const host = root.children[0]
    const { ui } = host
    const s = frame({ score: [2, 1], phase: 'goal', events: [event('goal', 1)] })
    const options = { power: 0.6, ping: 192, project: () => ({ x: 30, y: 60 }) }
    hud.update(s, options)
    for (const replayActive of [true, true, false, undefined]) {
      const project = replayActive ? () => assert.fail('projected live cursor') : options.project
      hud.update(s, { ...options, replayActive, project })
      assert.equal(host.innerHTML.match(/id="replay"/g).length, 1)
      assert.equal(ui.replay.hidden, !replayActive)
      for (const cue of [ui.card, ui.radar, ui.cursor]) assert.equal(cue.hidden, !!replayActive)
      assert.equal(ui.board.hidden, false)
      assert.equal(ui.score.textContent, '2 – 1')
      assert.equal(ui.network.hidden, false)
      assert.equal(ui.network.textContent, '192 ms')
    }
    hud.dispose()
  }
})
