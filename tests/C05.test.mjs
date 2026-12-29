import test from 'node:test'
import assert from 'node:assert/strict'
import { planDuels } from '../duels/index.mjs'

const dt = 1/60
const v = (x = 0, z = 0) => ({ x, z })
const xyz = (x = 0, y = 0, z = 0) => ({ x, y, z })

function player(id, team, x) {
  return { id, team, position: 'DF', role: 'CB', number: 4, pos: v(x), home: v(x),
    facing: v(team ? -1 : 1), vel: v(), stamina: 1, balance: 1, stride: 0,
    recovery: 0, yellow: 0, red: false, attributes: { pace: 75, acceleration: 75,
      passing: 60, shooting: 60, control: 75, strength: 75, tackling: 80, stamina: 80,
      handling: 10, composure: 80 } }
}

function command(action, aim = v(1)) {
  return { tick: 120, seq: 1, matchId: 'duel', action, edge: 'press', aim, move: v(),
    held: 0, sprint: false, shield: false, assist: 0.5 }
}

// B03 end-of-tick poses and B02 pre-step ball. Tests inspect planned contacts
// directly, without simulating touches, free kicks or cards.
function fixture(action = 'tackle') {
  const a = player('home', 0, 0), b = player('away', 1, 2)
  const s = { matchId: 'duel', tick: 120, seed: 42, phase: 'live', period: 1, clock: 2,
    added: 0, score: [0, 0], attack: [1, -1], clubs: ['CBA', 'VGR'], players: [a, b],
    settings: { halfSeconds: 360, knockout: false, weather: 'dry', stadium: 'Harbour' },
    ball: { pos: xyz(0.94, 0.11), vel: xyz(), spin: xyz(), heldBy: null },
    possession: 1, lastTouch: null, selected: [a.id, b.id], nextSelected: [a.id, b.id],
    restart: null, advantage: null, offside: null, events: [], stats: [{}, {}] }
  const ctx = { dt, commands: { home: command(action) }, contacts: [], evidence: [],
    touches: [], prevBall: { ...s.ball.pos }, path: [],
    clubs: s.players.map(p => ({ id: s.clubs[p.team], players: [{ id: p.id, height: 1.8 }] })),
    rng: () => assert.fail('duels need no random draw'),
    emit(type, data) {
      const event = { type, tick: s.tick, id: 'duel:' + s.events.length, ...data }
      s.events.push(event)
      return event
    } }
  return { s, ctx, a, b }
}

test('clean win plans a reachable, bounded impulse and leaves the ball to physics', () => {
  const { s, ctx, a } = fixture()
  const ball = structuredClone(s.ball)
  planDuels(s, ctx)
  assert.equal(ctx.contacts.length, 1)
  const [hit] = ctx.contacts
  assert.equal(hit.playerId, a.id)
  assert.equal(hit.kind, 'tackle')
  assert.ok(hit.t > 0 && hit.t < 1)
  assert.ok(Math.abs(Math.hypot(s.ball.pos.x-hit.pos.x, s.ball.pos.y-hit.pos.y)
    - hit.radius - 0.11) < 1e-8)
  assert.ok(hit.impulse.x > 0 && hit.impulse.x <= 4.3)
  assert.deepEqual(ctx.evidence, [{ type: 'challenge', kind: 'tackle', outcome: 'win',
    playerId: a.id, team: 0, victimId: null, pos: v(hit.pos.x), t: hit.t,
    ballFirst: true, ballT: hit.t, playerT: null, speed: 0, force: 0,
    behind: false, reckless: false, dangerous: false }])
  assert.equal(s.events[0].type, 'tackle')
  assert.deepEqual(s.ball, ball)
  assert.equal(s.possession, 1)
  assert.equal(s.lastTouch, null)
  assert.deepEqual(ctx.touches, [])
})

test('miss costs recovery without inventing a victim or repeating the strike', () => {
  const { s, ctx, a } = fixture()
  s.ball.pos.z = 0.42
  planDuels(s, ctx)
  assert.equal(ctx.contacts.length, 0)
  const [miss] = ctx.evidence
  assert.equal(miss.outcome, 'miss')
  assert.equal(miss.victimId, null)
  assert.equal(miss.ballFirst, false)
  assert.equal(miss.force, 0)
  assert.equal(miss.reckless || miss.dangerous, false)
  assert.ok(a.recovery > 0 && a.balance < 1)
  s.tick++
  s.ball.pos.z = 0
  planDuels(s, ctx)
  assert.equal(ctx.evidence.length, 1)
  assert.equal(ctx.contacts.length, 0)
})

test('fast slide through the ball still records a later dangerous impact', () => {
  const { s, ctx, a, b } = fixture('slide')
  a.vel = v(8)
  b.pos.x = 1.4
  b.facing = v(1)
  s.ball.pos.x = 1.14
  planDuels(s, ctx)
  const [e] = ctx.evidence
  assert.equal(e.outcome, 'followThrough')
  assert.equal(e.victimId, b.id)
  assert.ok(e.ballFirst && e.behind && e.reckless && e.dangerous)
  assert.equal(e.speed, 8)
  assert.ok(e.force >= 0.9 && e.force <= 1)
  assert.equal(e.ballT, ctx.contacts[0].t)
  assert.ok(e.ballT < e.playerT && e.playerT === e.t && e.t <= 1)
  assert.ok(b.recovery > 0 && b.balance < 1)
  assert.equal(b.red, false)
  assert.equal(a.yellow, 0)
})

test('a nearer opponent obstructs the boot before it can hit the ball', () => {
  const { s, ctx, b } = fixture()
  b.pos.x = 0.74
  planDuels(s, ctx)
  assert.equal(ctx.contacts.length, 0)
  const [e] = ctx.evidence
  assert.equal(e.outcome, 'playerFirst')
  assert.equal(e.victimId, b.id)
  assert.equal(e.ballFirst, false)
  assert.equal(e.ballT, null)
  assert.ok(e.force > 0 && !e.dangerous)
})

test('swept blocks account for moving defenders, height and travel direction', () => {
  for (const [height, kind] of [[0.11, 'block'], [1.32, 'body'], [2.4, null]]) {
    const { s, ctx, a } = fixture('none')
    a.vel.x = 3
    s.ball.pos = xyz(0.65, height)
    s.ball.vel.x = -33
    planDuels(s, ctx)
    assert.equal(ctx.contacts.length, kind ? 1 : 0)
    if (!kind) continue
    const [hit] = ctx.contacts
    assert.equal(hit.kind, kind)
    assert.ok(hit.t > 0 && hit.t < 1)
    assert.equal(hit.vel.x, 3)
    assert.equal(hit.impulse, undefined)
    assert.deepEqual(ctx.evidence, [])
  }
})

test('contain extends a foot to intercept while a passive body stays out of reach', () => {
  for (const action of ['none', 'contain']) {
    const { s, ctx } = fixture(action)
    s.ball.pos.x = 0.72
    s.ball.vel.x = -12
    planDuels(s, ctx)
    assert.equal(ctx.contacts[0]?.kind, action === 'contain' ? 'interception' : undefined)
  }
})

test('only the first reachable header contests a descending ball, independent of lineup order', () => {
  for (const reversed of [true, false]) {
    const { s, ctx, b } = fixture('header')
    b.pos.x = 0.6
    ctx.commands.away = command('header', v(-1))
    ctx.clubs[0].players[0].height = 1.91
    s.ball.pos = xyz(0.3, 2.45)
    s.ball.vel.y = -14
    if (reversed) s.players.reverse()
    planDuels(s, ctx)
    assert.equal(ctx.contacts.length, 1)
    const [hit] = ctx.contacts
    assert.equal(hit.kind, 'header')
    assert.equal(hit.playerId, 'home')
    assert.ok(hit.impulse.x > 0 && hit.t > 0 && hit.t < 1)
  }
})

test('a header cannot pull down a high ball', () => {
  const { s, ctx } = fixture('header')
  s.ball.pos = xyz(0.18, 2.8)
  planDuels(s, ctx)
  assert.deepEqual(ctx.contacts, [])
})

test('shoulder contact respects shielding and separates bodies without extra speed', () => {
  function run(shield) {
    const { s, ctx, a, b } = fixture('shoulder')
    b.pos = v(0, 0.52)
    a.vel = v(4, 2)
    b.vel = v(4)
    ctx.commands.away = { ...command('none'), shield }
    planDuels(s, ctx)
    assert.equal(ctx.evidence[0].outcome, 'shoulder')
    assert.ok(b.pos.z-a.pos.z >= 0.56-1e-8)
    assert.equal(a.vel.x, 4)
    assert.ok(Math.abs(a.vel.z-b.vel.z) < 1e-8)
    assert.deepEqual(ctx.contacts, [])
    return b
  }
  const protectedPlayer = run(true), exposed = run(false)
  assert.ok(protectedPlayer.balance > exposed.balance)
  assert.ok(protectedPlayer.pos.z < exposed.pos.z)
})

test('passive teammates separate even at coincident positions without foul evidence', () => {
  const { s, ctx, a, b } = fixture('none')
  b.team = 0
  b.pos = { ...a.pos }
  planDuels(s, ctx)
  assert.ok(b.pos.x !== a.pos.x)
  assert.deepEqual(ctx.evidence, [])
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s)
})

test('held balls and dead play ignore tackle inputs', () => {
  for (const phase of ['live', 'restart', 'stoppage']) {
    const { s, ctx, a } = fixture()
    s.phase = phase
    if (phase === 'live') s.ball.heldBy = 'away'
    planDuels(s, ctx)
    assert.deepEqual(ctx.contacts, [])
    assert.deepEqual(ctx.evidence, [])
    assert.equal(a.recovery, 0)
  }
})

test('preserves planned throw, allows a defender to block, and skips departing own kick', () => {
  const { s, ctx, b } = fixture()
  const release = { id: 'throw:120', kind: 'throw', team: 0, playerId: 'home', t: 0,
    pos: xyz(0, 1.3), radius: 0.1, vel: xyz(10), deliberate: true, save: false }
  ctx.contacts.push(release)
  b.pos.x = 0.75
  s.ball.pos = xyz(0.16, 1.3)
  s.ball.vel.x = 20
  planDuels(s, ctx)
  assert.deepEqual(ctx.evidence, [])
  assert.equal(ctx.contacts[0], release)
  assert.equal(ctx.contacts[1].playerId, b.id)
  s.lastTouch = { ...release, tick: s.tick }
  s.tick++
  ctx.contacts = []
  ctx.commands.home = command('header')
  s.ball.pos = xyz(0.16, 2.08)
  planDuels(s, ctx)
  assert.deepEqual(ctx.contacts, [])
})

test('opposing slides plan before either impact changes balance or recovery', () => {
  const { s, ctx, a, b } = fixture('slide')
  b.pos.x = 1.4
  a.vel.x = 5
  b.vel.x = -5
  s.ball.pos.x = 0.7
  ctx.commands.away = command('slide', v(-1))
  planDuels(s, ctx)
  assert.equal(ctx.evidence.length, 2)
  assert.ok(ctx.evidence.every(e => e.ballFirst && e.dangerous))
  assert.equal(ctx.contacts.length, 2)
  assert.equal(ctx.contacts[0].t, ctx.contacts[1].t)
  assert.equal(ctx.contacts[0].impulse.x, -ctx.contacts[1].impulse.x)
  assert.equal(a.recovery, b.recovery)
  assert.equal(a.balance, b.balance)
  assert.equal(s.possession, 1)
})

test('aerial ties favour the better planted jumper and require recovery', () => {
  const { s, ctx, a, b } = fixture('header')
  b.pos.x = 0.6
  b.balance = 0.8
  ctx.commands.away = command('header', v(-1))
  s.ball.pos = xyz(0.3, 2.04)
  planDuels(s, ctx)
  assert.equal(ctx.contacts.length, 1)
  assert.equal(ctx.contacts[0].t, 0)
  assert.equal(ctx.contacts[0].playerId, a.id)
  assert.ok(a.recovery > 0)
})
