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

test('summary shows paired stats including zero and hides live cues', () => {
  const s = frame({ phase: 'fulltime', score: [0, 2], stats: [{ shots: 0, saves: 1 }, { shots: 8 }] })
  const { broadcast, local, dots } = view(s)
  assert.deepEqual(broadcast.summary, {
    result: 'Full-time · VGR win', rows: [{ label: 'Shots', home: 0, away: 8 }]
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
  append(child) { this.children.push(child); child.parent = this }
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
