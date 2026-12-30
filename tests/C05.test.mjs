import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { planDuels, confirmDuels } from '../duels/index.mjs'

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
  assert.deepEqual(s.events, []) // B02 emits the confirmed tackle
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
  assert.equal(s.events[0].outcome, 'miss')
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

function shoulderPair(speed, sign, reverse, homeStrength = 75, awayStrength = 75) {
  const match = fixture('shoulder')
  const { s, ctx, a, b } = match
  if (reverse) s.players.reverse()
  b.pos = v(0, sign*0.54)
  b.facing = v(1)
  a.attributes.strength = homeStrength
  b.attributes.strength = awayStrength
  a.vel = v(4, sign*speed)
  b.vel = v(4, -sign*speed)
  ctx.commands.away = command('shoulder')
  planDuels(s, ctx)
  assert.equal(ctx.evidence.length, 2)
  assert.ok(ctx.evidence.every(e => e.outcome === 'shoulder' && Math.abs(e.speed-2*speed) < 1e-12))
  assert.equal(ctx.contacts.length, 0)
  assert.equal(s.events.length, 2)
  assert.equal(a.impact.dz, -sign)
  assert.equal(b.impact.dz, sign)
  assert.equal(a.vel.x, 4)
  assert.equal(b.vel.x, 4)
  assert.ok(Math.abs(a.vel.z-b.vel.z) < 1e-12)
  return match
}

test('equal reciprocal shoulder charges brace both players in either direction and lineup order', () => {
  for (const [speed, kind] of [[1.5, 'pressure'], [4, 'stumble'], [7, 'fall']]) {
    for (const sign of [-1, 1]) {
      const { a, b, ctx } = shoulderPair(speed, sign, false)
      const reversed = shoulderPair(speed, sign, true)
      assert.deepEqual([a,b,ctx.evidence], [reversed.a,reversed.b,reversed.ctx.evidence])
      assert.equal(a.impact.kind, kind)
      assert.equal(b.impact.kind, kind)
      assert.equal(a.impact.strength, b.impact.strength)
      assert.equal(a.balance, b.balance)
      assert.equal(a.recovery, b.recovery)
      assert.ok(Math.abs(a.vel.z) < 1e-12)
    }
  }
})

test('the stronger shoulder still carries momentum and takes less load when both brace', () => {
  for (const sign of [-1, 1]) {
    const { a, b } = shoulderPair(4, sign, false, 99)
    const reversed = shoulderPair(4, sign, true, 99)
    assert.deepEqual([a,b], [reversed.a,reversed.b])
    // Swap which ID has the stronger player, preserving each player's approach.
    const swapped = shoulderPair(4, -sign, false, 75, 99)
    assert.deepEqual([a.impact,b.impact], [swapped.b.impact,swapped.a.impact])
    assert.deepEqual([a.vel,b.vel], [swapped.b.vel,swapped.a.vel])
    assert.ok(a.vel.z*sign > 0 && a.vel.z*sign < 4)
    assert.ok(a.impact.strength < b.impact.strength)
  }
})

test('passive teammates separate even at coincident positions without foul evidence', () => {
  const { s, ctx, a, b } = fixture('none')
  b.team = 0
  b.pos = { ...a.pos }
  planDuels(s, ctx)
  assert.ok(b.pos.x !== a.pos.x)
  assert.deepEqual(ctx.evidence, [])
  assert.equal(a.impact, undefined)
  assert.equal(b.impact, undefined)
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s)
})

test('passive pressure has one onset, preserves travel along the contact and expires', () => {
  const { s, ctx, a, b } = fixture('none')
  b.pos = v(0, 0.53)
  a.vel = v(4, 1)
  b.vel = v(4)
  planDuels(s, ctx)
  assert.deepEqual(ctx.evidence, [])
  assert.equal(b.impact.kind, 'pressure')
  assert.equal(a.impact.dz, -1)
  assert.equal(b.impact.dz, 1)
  assert.equal(b.vel.x, 4)
  assert.ok(b.vel.z > 0 && b.vel.z < 1)
  const once = structuredClone(b)
  s.tick++
  planDuels(s, ctx)
  assert.deepEqual(b, once)
  s.tick = once.impact.tick + once.impact.durationTicks
  planDuels(s, ctx)
  assert.equal(b.impact, undefined)
  assert.deepEqual(s.events, [])
})

test('balance loss responds to facing, foot support, shielding and relative motion', () => {
  function charge(fields = {}, shield = false) {
    const { s, ctx, a, b } = fixture('shoulder')
    a.vel = v(4)
    Object.assign(b, { pos: v(0.54), ...fields })
    ctx.commands[b.id] = { ...command('none'), shield }
    planDuels(s, ctx)
    return b
  }
  const planted = charge()
  assert.ok(charge({ stride: 0.25 }).balance < planted.balance)
  assert.ok(charge({ facing: v(1) }).balance < planted.balance)
  assert.ok(charge({}, true).vel.x < planted.vel.x)
  assert.ok(charge({ vel: v(2) }).balance > planted.balance)
  assert.equal(charge({ vel: v(5) }).impact, undefined)
})

test('crowd projection does not invent a third impact and is independent of lineup order', () => {
  function run(reverse) {
    const { s, ctx, a, b } = fixture('none')
    b.pos.x = 0.46
    a.vel.x = 3
    const c = player('third', 0, 1.03)
    s.players.push(c)
    if (reverse) s.players.reverse()
    planDuels(s, ctx)
    assert.ok(b.pos.x-a.pos.x >= 0.5599 && c.pos.x-b.pos.x >= 0.5599)
    assert.equal(c.impact, undefined)
    assert.equal(c.vel.x, 0)
    return [a, b, c]
  }
  assert.deepEqual(run(false), run(true))
})

// The isolated fixture starts with empty contact and evidence arrays. Type the
// reports each drill reads back after planDuels, keeping the two kinds distinct.
/** @typedef {import('../contracts/index.mjs').V2} V2 */
/** @typedef {import('../contracts/index.mjs').Player} Player */
/** @typedef {Player & {impact:import('../contracts/index.mjs').Impact}} ImpactedPlayer */
/** @typedef {import('../contracts/index.mjs').Command} Command */
/** @typedef {import('../contracts/index.mjs').Context} Context */
/** @typedef {import('../contracts/index.mjs').State} State */
/** @typedef {{type:'keeperContact', playerId:string, team:Player['team'], victimId:string,
 * pos:V2, t:number, depth:number, playerIn:number, keeperIn:number, speed:number,
 * drive:number, moveStrength:number}} KeeperContact */
/** @typedef {{type:'keeperApproach', playerId:string, team:Player['team'], victimId:string,
 * preIn:number, targetIn:number, deltaIn:number, playerIn?:never}} KeeperApproach */
/**
 * @template {object[]} E
 * @typedef {Object} KeeperFixture
 * @property {Pick<State,'tick'|'ball'|'players'|'events'>} s
 * @property {Player} a
 * @property {Player} b
 * @property {Pick<Context,'contacts'|'commands'|'dt'> & {
 *   evidence:E, keeperTargets?:Map<string,V2>, recoveryLocked?:ReadonlySet<string>
 * }} ctx
 */

test('held keeper evidence captures both pair orientations before a new stumble', () => {
  for (const homeKeeper of [false, true]) for (const reverse of [false, true]) {
    const { s, ctx, a, b } = /** @type {KeeperFixture<KeeperContact[]>} */ (fixture('none'))
    const [keeper, p] = /** @type {[Player, ImpactedPlayer]} */ (homeKeeper ? [a, b] : [b, a])
    const sign = homeKeeper ? -1 : 1
    keeper.position = 'GK'
    keeper.pos = v(0.5 * sign)
    p.pos = v()
    p.vel = v(6 * sign)
    s.ball.heldBy = keeper.id
    ctx.commands[p.id] = { ... /** @type {Command} */ (command('tackle')), move: v(3 * sign, 4) }
    if (reverse) s.players.reverse()
    planDuels(/** @type {State} */ (s), /** @type {Context} */ (ctx))
    assert.equal(ctx.evidence.length, 1)
    const [{ t, ...e }] = ctx.evidence
    assert.ok(Math.abs(t - 0.4) < 1e-10)
    assert.deepEqual(e, { type: 'keeperContact', playerId: p.id, team: p.team, victimId: keeper.id,
      pos: v(), depth: 0.56 - 0.5, playerIn: 6, keeperIn: 0, speed: 6, drive: 0.6, moveStrength: 1 })
    assert.equal(p.impact.kind, 'stumble')
    assert.ok(p.recovery > 0 && p.vel.x * sign < 6 && p.pos.x * sign < 0)
    assert.deepEqual(ctx.contacts, [])
    assert.deepEqual(s.events, [])
  }
})

test('inward drive is distinct from speed, keeper motion and pre-existing recovery', () => {
  /** @param {V2} move @param {V2} vel */
  function observe(move, vel, recovery = 0) {
    const { s, ctx, a, b } = /** @type {KeeperFixture<KeeperContact[]>} */ (fixture('none'))
    s.ball.heldBy = b.id
    b.pos = v(0, 0.55)
    b.vel = v(0, -2)
    a.vel = vel
    a.recovery = recovery
    ctx.commands[a.id].move = move
    planDuels(/** @type {State} */ (s), /** @type {Context} */ (ctx))
    return ctx.evidence[0]
  }
  const coast = observe(v(), v(3, 4))
  assert.equal(coast.playerIn, 4)
  assert.equal(coast.speed, 5)
  assert.equal(coast.keeperIn, 2)
  assert.equal(coast.drive, 0)
  assert.equal(coast.moveStrength, 0)
  assert.equal(observe(v(0, 0.25), v()).drive, 0.25)
  const locked = observe(v(0, 1), v(0, 2), dt)
  assert.equal(locked.drive, 0)
  assert.equal(locked.moveStrength, 0)
  assert.equal(observe(v(0, -1), v(0, -1)).playerIn, -1)
  assert.equal(observe(v(0, -1), v(0, -1)).drive, 0)
  assert.equal(observe(v(1), v(3)).playerIn, 0)
})

test('keeper contact keeps analog strength separate from inward heading', () => {
  /** @param {V2} move */
  function sample(move) {
    const { s, ctx, a, b } = /** @type {KeeperFixture<KeeperContact[]>} */ (fixture('none'))
    s.ball.heldBy = b.id
    b.pos.x = 0.54
    a.vel = v(3)
    ctx.commands[a.id].move = move
    planDuels(/** @type {State} */ (s), /** @type {Context} */ (ctx))
    const [e] = ctx.evidence
    return e
  }
  for (const scale of [0, 1e-8, 0.7, 0.85, 1, 2]) {
    for (const degrees of [0, 29, 44.9, 45.1, 120]) {
      const angle = degrees*Math.PI/180
      const { drive, moveStrength } = sample(v(scale*Math.cos(angle), scale*Math.sin(angle)))
      assert.ok(Math.abs(moveStrength - Math.min(1, scale)) < 1e-12)
      assert.ok(Math.abs(drive - moveStrength*Math.max(0, Math.cos(angle))) < 1e-12)
    }
  }
})

test('a held keeper gets signed approach samples throughout a collision-free gap', () => {
  for (const sign of [-1, 1]) {
    const { s, ctx, a, b } = /** @type {KeeperFixture<KeeperApproach[]>} */ (fixture('none'))
    const [keeper, p] = sign > 0 ? [b, a] : [a, b]
    keeper.pos = v(0.6*sign, 0.8)
    s.ball.heldBy = keeper.id
    p.pos = v()
    p.vel = v(3*sign, 4)
    const other = /** @type {Player} */ (player('other', p.team, keeper.pos.x + 2*sign))
    other.pos.z = keeper.pos.z
    other.vel = v(sign)
    const teammate = /** @type {Player} */ (player('friend', keeper.team, 5*sign))
    s.players.push(other, teammate)
    for (const speed of [-5, 0, 5]) {
      s.tick++
      ctx.evidence = []
      ctx.keeperTargets = new Map([[keeper.id, v()], [teammate.id, v(sign)],
        [p.id, v(0.6*sign*speed, 0.8*speed)], [other.id, v()]])
      const before = structuredClone(s)
      planDuels(/** @type {State} */ (s), /** @type {Context} */ (ctx))
      assert.deepEqual(ctx.evidence, [
        { type: 'keeperApproach', playerId: p.id, team: p.team, victimId: keeper.id,
          preIn: 5, targetIn: speed, deltaIn: 0 },
        { type: 'keeperApproach', playerId: other.id, team: p.team, victimId: keeper.id,
          preIn: -1, targetIn: 0, deltaIn: 0 }
      ])
      assert.deepEqual(s, before)
      assert.deepEqual(ctx.contacts, [])
    }
  }
})

test('approach requires a mapped active opponent and a current holder', () => {
  for (const omit of ['map', 'target', 'opponent', 'hold']) {
    const { s, ctx, a, b } = /** @type {KeeperFixture<KeeperApproach[]>} */ (fixture('none'))
    if (omit !== 'hold') s.ball.heldBy = b.id
    if (omit !== 'map') ctx.keeperTargets = new Map([[b.id, v()], [a.id, v(2)]])
    if (omit === 'target') /** @type {Map<string,V2>} */ (ctx.keeperTargets).delete(a.id)
    if (omit === 'opponent') a.red = true
    planDuels(/** @type {State} */ (s), /** @type {Context} */ (ctx))
    assert.deepEqual(ctx.evidence, [])
  }
})

test('approach sums signed exchanges on the original axis before separation', () => {
  for (const sign of [-1, 1]) {
    const { s, ctx, a, b } = /** @type {KeeperFixture<KeeperApproach[]>} */ (fixture('none'))
    s.ball.heldBy = b.id
    b.pos = v(2*sign)
    // The rear player adds speed, then the front player takes some away.
    const rear = /** @type {Player} */ (player('first', a.team, -0.5*sign))
    const front = /** @type {Player} */ (player('last', a.team, 0.55*sign))
    rear.vel = v(3*sign)
    a.vel = v(sign)
    s.players.push(rear, front)
    ctx.keeperTargets = new Map([a, rear, front].map(p => [p.id, v()]))
    planDuels(/** @type {State} */ (s), /** @type {Context} */ (ctx))
    assert.equal(ctx.evidence.length, 3)
    /** @param {Player} p */
    const report = p => /** @type {KeeperApproach} */ (ctx.evidence.find(e => e.playerId === p.id))
    assert.ok(report(rear).deltaIn < 0 && report(front).deltaIn > 0)
    for (const p of [a, rear, front]) {
      const { preIn, deltaIn } = report(p)
      assert.ok(Math.abs(preIn + deltaIn - sign*p.vel.x) < 1e-12)
    }
  }
})

test('holder response and crowd projection add no approach speed or new contact', () => {
  for (const gap of [0, 0.54, 0.58]) {
    /** @param {boolean} mapped */
    function run(mapped) {
      const { s, ctx, a, b } = /** @type {KeeperFixture<(KeeperContact | KeeperApproach)[]>} */ (fixture('none'))
      s.ball.heldBy = b.id
      b.pos.x = gap
      if (gap > 0.56) s.players.push(/** @type {Player} */ (player('rear', b.team, -0.46)))
      else a.vel = v(3)
      if (mapped) ctx.keeperTargets = new Map([[a.id, v(2)]])
      planDuels(/** @type {State} */ (s), /** @type {Context} */ (ctx))
      return { s, contacts: ctx.contacts, evidence: ctx.evidence }
    }
    const result = run(true)
    const sample = /** @type {KeeperApproach} */ (result.evidence.pop())
    assert.deepEqual(sample, { type: 'keeperApproach', playerId: 'home', team: 0, victimId: 'away',
      preIn: gap === 0.54 ? 3 : 0, targetIn: gap ? 2 : 0, deltaIn: 0 })
    assert.deepEqual(result, run(false))
    if (gap === 0.58) {
      assert.ok(result.s.players[0].pos.x > 0)
      assert.deepEqual(result.evidence, [])
    } else {
      assert.equal(result.evidence[0].type, 'keeperContact')
      assert.equal(result.evidence[0].playerIn, sample.preIn)
      assert.ok(result.s.players[0].vel.x < 3)
    }
  }
})

test('only original opposing pairs with the holder supply evidence', () => {
  const { s, ctx, a, b } = /** @type {KeeperFixture<KeeperContact[]>} */ (fixture('none'))
  s.ball.heldBy = b.id
  b.pos.x = 0.57
  const teammate = /** @type {Player} */ (player('third', b.team, 1))
  s.players.push(teammate)
  planDuels(/** @type {State} */ (s), /** @type {Context} */ (ctx))
  assert.ok(b.pos.x < 0.57 && a.pos.x < 0) // projection reached the opponent
  assert.deepEqual(ctx.evidence, [])
  // At the next step there are two real opposing contacts. The first
  // impulse must not change the keeper velocity sampled for the second.
  teammate.team = a.team
  b.pos = v(0.5)
  a.pos = v()
  a.vel = v(6)
  b.vel = v(1)
  teammate.pos = v(1)
  planDuels(/** @type {State} */ (s), /** @type {Context} */ (ctx))
  assert.deepEqual(ctx.evidence.map(e => [e.playerId, e.keeperIn]), [[a.id, -1], [teammate.id, 1]])
})

test('a catch proposal or immediate release block supplies no held-pair evidence', () => {
  for (const kind of ['catch', 'throw']) {
    const { s, ctx, a, b } = /** @type {KeeperFixture<KeeperContact[]>} */ (fixture('none'))
    a.position = 'GK'
    b.pos.x = 0.52
    s.ball.pos = xyz(0.33, 1.1)
    if (kind === 'catch') s.ball.vel.x = 5
    // On release the shared movement targets outlive hand control within this tick.
    if (kind === 'throw') ctx.keeperTargets = new Map([[a.id, v()], [b.id, v(-1)]])
    ctx.contacts.push({ id: kind, playerId: a.id, team: a.team, kind, t: 0,
      pos: { ...s.ball.pos }, radius: 0.1, vel: xyz(), ...(kind === 'throw' ? { impulse: xyz(4.3) } : {}) })
    planDuels(/** @type {State} */ (s), /** @type {Context} */ (ctx))
    assert.deepEqual(ctx.evidence, [])
    assert.equal(ctx.contacts[1].kind, 'body')
    assert.equal(ctx.contacts[1].t, 0)
  }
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
  assert.ok(a.recovery > 0 && b.recovery > 0)
})

test('C10 still distinguishes fair, reckless and dangerous reciprocal shoulders', {
  skip: existsSync(new URL('../discipline/index.mjs', import.meta.url)) ? false : 'requires C10'
}, async () => {
  const { evaluateFouls } = await import('../discipline/index.mjs')
  for (const [speed, color, strength] of [[1.5, null], [4, 'yellow'], [4, 'yellow', 99], [7, 'red']]) {
    for (const sign of [-1, 1]) {
      const decide = reverse => {
        const { s, ctx } = shoulderPair(speed, sign, reverse, strength)
        return evaluateFouls(s, ctx)
      }
      const decision = decide(false)
      assert.deepEqual(decision, decide(true))
      if (color === null) assert.equal(decision, null)
      else {
        assert.equal(decision.type, 'restart')
        assert.equal(decision.restart.kind, 'direct')
        assert.equal(decision.team, 0)
        assert.equal(decision.cards[0].playerId, 'away')
        assert.equal(decision.cards[0].color, color)
      }
    }
  }
})

// An isolated C05 branch has no solver. In the combined tree exercise the
// published modules end to end using the actual starting XIs and keyboard.
const combined = existsSync(new URL('../ball/index.mjs', import.meta.url))
test('B04 input through B03, C04, C05 and B02', {
  skip: combined ? false : 'requires the combined simulation tree'
}, async t => {
  const { samples } = await import('../contracts/samples.mjs')
  const { clubs } = await import('../roster/index.mjs')
  const { createInput } = await import('../input/index.mjs')
  const { movePlayer } = await import('../movement/index.mjs')
  const { planStrikes } = await import('../strike/index.mjs')
  const { stepBall } = await import('../ball/index.mjs')

  await t.test('the last B03 recovery step has no drive even after its timer expires', () => {
    const { s, ctx, a, b } = /** @type {KeeperFixture<KeeperContact[] | [KeeperContact, KeeperApproach]>} */ (fixture('none'))
    s.ball.heldBy = b.id
    b.pos = v(0.54)
    a.vel = v(1)
    a.recovery = dt
    ctx.commands[a.id].move = v(1)
    ctx.recoveryLocked = new Set([a.id])
    ctx.keeperTargets = new Map([[a.id, v()]])
    movePlayer(a, ctx.commands[a.id], ctx)
    assert.equal(a.recovery, 0)
    planDuels(/** @type {State} */ (s), /** @type {Context} */ (ctx))
    assert.ok(ctx.evidence[0].playerIn > 0)
    assert.equal(ctx.evidence[0].drive, 0)
    assert.equal(ctx.evidence[0].moveStrength, 0)
    assert.deepEqual(ctx.evidence[1], { type: 'keeperApproach', playerId: a.id, team: a.team,
      victimId: b.id, preIn: ctx.evidence[0].playerIn, targetIn: 0, deltaIn: 0 })
  })

  function play(x, attacking, index = 1) {
    const { live: s } = samples()
    const p = s.players[index], q = s.players[12]
    p.pos = v()
    q.pos = v(15)
    // Keep both lanes clear of unrelated players in the starting formation.
    if (index !== 9) s.players[9].pos.z = 8
    s.players[20].pos.z = 10
    s.possession = attacking ? 0 : 1
    s.ball.pos = xyz(x, 0.11)
    s.ball.vel = xyz()
    s.ball.spin = xyz()
    const target = new EventTarget()
    const input = createInput({ target })
    const sample = () => input.sample({ tick: s.tick, matchId: s.matchId, attacking, dt })
    sample()
    function keys(type, ...codes) {
      for (const code of codes) target.dispatchEvent(Object.assign(new Event(type), { code }))
    }
    const touches = []
    function step(duels = true, defence) {
      s.tick++
      const ctx = { dt, tick: s.tick, clubs, prevBall: { ...s.ball.pos }, commands: { [p.id]: sample() },
        contacts: [], evidence: [], touches: [], path: [],
        emit(type, data) {
          const event = { type, tick: s.tick, id: s.matchId + ':' + s.events.length, ...data }
          s.events.push(event)
          return event
        } }
      if (defence) ctx.commands[q.id] = { ...defence, tick: s.tick, matchId: s.matchId }
      for (const player of s.players) movePlayer(player, ctx.commands[player.id], ctx)
      planStrikes(s, ctx)
      const strikes = [...ctx.contacts]
      if (duels) planDuels(s, ctx)
      stepBall(s, ctx)
      touches.push(...ctx.touches)
      return { ...ctx, strikes }
    }
    return { s, p, q, keys, step, touches }
  }

  for (const outcome of ['win', 'miss', 'followThrough']) {
    await t.test(outcome, () => {
      const slide = outcome === 'followThrough'
      const { s, p, q, keys, step, touches } = play(slide ? 1.14 : 0.94, false)
      if (outcome === 'miss') s.ball.pos.z = 0.42
      if (slide) {
        p.pos.x = -8*dt
        p.vel.x = 8
        q.pos.x = 1.4
        q.facing.x = 1
        keys('keydown', 'KeyD', 'ShiftLeft')
      }
      keys('keydown', slide ? 'KeyL' : 'KeyK')
      const [e] = step().evidence
      assert.equal(e.outcome, outcome)
      assert.equal(e.dangerous, slide)
      assert.equal(s.events.filter(ev => ev.type === 'tackle').length, 1)
      if (outcome === 'miss') return assert.deepEqual(touches, [])
      assert.deepEqual(touches.map(hit => hit.kind), [slide ? 'slide' : 'tackle'])
      assert.equal(s.lastTouch.playerId, p.id)
      assert.ok(Math.abs(s.lastTouch.t - e.ballT) < 0.01)
      assert.ok(s.ball.vel.x > 4)
      if (slide) {
        assert.ok(s.lastTouch.t < e.playerT)
        assert.equal(p.impact.kind, 'slide')
        assert.equal(q.impact.kind, 'fall')
        const durations = [p.impact.durationTicks, q.impact.durationTicks]
        // Isolate recovery from any further player contact.
        q.pos = v(15)
        keys('keyup', 'KeyL', 'KeyD', 'ShiftLeft')
        for (let age = 0; age <= Math.max(...durations); age++) {
          for (const [i, player] of [p, q].entries()) {
            assert.equal(player.recovery > 0, age < durations[i])
            assert.equal(!!player.impact, age < durations[i])
          }
          step()
        }
      }
    })
  }

  await t.test('side-on pressure, stumble and fall increase with shoulder and tackle speed', () => {
    for (const action of ['shoulder', 'tackle']) {
      let previous = 0
      for (const [speed, kind] of [[1, 'pressure'], [4, 'stumble'], [8, 'fall']]) {
        const { p, q, step, s } = play(0.7, true, 9)
        q.pos = v(0, action === 'shoulder' ? 0.57 : 1.09)
        q.vel = v(0, -speed)
        q.facing = v(0, -1)
        const ctx = step(true, { ...command(action, q.facing), move: q.facing, sprint: true })
        assert.equal(ctx.evidence[0].victimId, p.id)
        assert.equal(p.impact.kind, kind)
        assert.equal(p.impact.tick, s.tick)
        assert.ok(p.impact.strength > previous && p.impact.strength <= 1)
        previous = p.impact.strength
        assert.equal(p.impact.dz, -1)
        assert.ok(p.vel.z < 0 && q.vel.z <= 0)
        assert.ok(p.vel.z**2 + q.vel.z**2 <= ctx.evidence[0].speed**2 + 1e-8)
        assert.ok(q.pos.z - p.pos.z >= 0.56-1e-8)
        assert.deepEqual(JSON.parse(JSON.stringify(p.impact)), p.impact)
        if (kind !== 'pressure') {
          const duration = p.impact.durationTicks
          q.pos = v(15)
          for (let i = 0; i < duration; i++) step()
          assert.equal(p.impact, undefined)
          assert.equal(p.recovery, 0)
        }
      }
    }
  })

  await t.test('follow-through stops at the fallen player without another push or knockdown', () => {
    for (const [action, gap] of [['slide', 1.44], ['tackle', 1.09], ['shoulder', 0.57]]) {
      const { s, p, q, keys, step } = play(3, true, 9)
      q.pos = v(0, gap)
      q.vel = v(0, -8)
      q.facing = v(0, -1)
      const first = step(true, { ...command(action, q.facing), move: q.facing, sprint: true })
      assert.equal(first.evidence.length, 1)
      assert.equal(p.impact.kind, 'fall')
      const onset = s.tick
      const duration = p.impact.durationTicks
      const stride = p.stride, sliderStride = q.stride
      keys('keydown', 'KeyD')
      for (let age = 1; age <= duration; age++) {
        const speed = Math.hypot(p.vel.x, p.vel.z)
        const ctx = step()
        assert.deepEqual(ctx.evidence, [])
        assert.ok(Math.hypot(p.pos.x-q.pos.x, p.pos.z-q.pos.z) >= 0.56-1e-8)
        assert.ok(Math.hypot(p.vel.x, p.vel.z) <= speed + 1e-9, action + ' at age ' + age)
        if (age < duration) {
          assert.equal(p.impact.tick, onset)
          assert.equal(p.stride, stride)
          assert.equal(p.vel.x, 0)
        }
        if (q.impact?.kind === 'slide') assert.equal(q.stride, sliderStride)
      }
      assert.equal(p.impact, undefined)
      assert.equal(p.recovery, 0)
      assert.equal(q.impact, undefined)
      step()
      assert.ok(p.vel.x > 0 && p.stride !== stride)
      assert.equal(p.impact, undefined)
    }
  })

  await t.test('a new opponent can still collide with a falling player without resetting the fall', () => {
    const { p, q, step, s } = play(3, true, 9)
    q.pos = v(0, 1.44)
    q.vel = v(0, -8)
    q.facing = v(0, -1)
    step(true, { ...command('slide', q.facing), move: q.facing, sprint: true })
    const fall = structuredClone(p.impact)
    assert.equal(fall.kind, 'fall')
    const other = s.players[13]
    other.pos = v(-0.58, p.pos.z)
    other.vel = v(4)
    const ctx = step()
    assert.ok(p.vel.x > 0 && other.vel.x < 4)
    assert.deepEqual(p.impact, fall)
    assert.deepEqual(ctx.evidence, [])
  })

  await t.test('a fall interrupts only strikes later than the player contact', () => {
    for (const earlyHit of [false, true]) {
      const { p, q, keys, step, touches } = play(0.55, true, 9)
      keys('keydown', 'KeyK', 'ArrowRight')
      step()
      keys('keyup', 'KeyK')
      q.pos = v(0, earlyHit ? 1.32 : 1.5)
      q.facing = v(0, -1)
      q.vel = v(0, -8)
      const ctx = step(true, { ...command('slide', q.facing), move: q.facing, sprint: true })
      assert.equal(p.impact.kind, 'fall')
      assert.equal(ctx.strikes[0].kind, 'shot')
      assert.equal(ctx.evidence[0].playerT < ctx.strikes[0].t, earlyHit)
      assert.deepEqual(touches.map(hit => hit.kind), earlyHit ? [] : ['shot'])
    }
  })

  await t.test('a pending C04 tap cannot survive a fall', () => {
    const { s, p, q, keys, step } = play(1.55, true, 9)
    s.ball.vel.x = -5
    keys('keydown', 'KeyJ')
    step()
    keys('keyup', 'KeyJ')
    step()
    assert.ok(p.pendingStrike)
    q.pos = v(0, 1.4)
    q.facing = v(0, -1)
    q.vel = v(0, -8)
    step(true, { ...command('slide', q.facing), move: q.facing, sprint: true })
    assert.equal(p.impact.kind, 'fall')
    assert.equal(p.pendingStrike, undefined)
  })

  await t.test('clear shots and passes match uninterrupted solver flight', () => {
    function release(duels, code, aim, moving, index) {
      const { s, keys, step, touches } = play(0.24, true, index)
      if (moving) keys('keydown', 'KeyD')
      keys('keydown', aim, code)
      for (let i = 0; i < 6; i++) step(duels)
      keys('keyup', code)
      for (let i = 0; i < 13; i++) step(duels)
      assert.deepEqual(touches.map(hit => hit.kind), [code === 'KeyJ' ? 'pass' : 'shot'])
      return s.ball
    }
    for (const code of ['KeyJ', 'KeyK']) for (const aim of ['ArrowLeft', 'ArrowRight', 'ArrowUp']) {
      for (const moving of [false, true]) for (const index of [8, 9]) {
        const args = [code, aim, moving, index]
        assert.deepEqual(release(true, ...args), release(false, ...args))
      }
    }
  })

  await t.test('a nearby defender can still block within the release tick', () => {
    const { s, q, keys, step, touches } = play(0.55, true, 9)
    q.pos.x = 0.96
    keys('keydown', 'ArrowRight', 'KeyK')
    for (let i = 0; i < 42; i++) step()
    keys('keyup', 'KeyK')
    step()
    assert.deepEqual(touches.map(hit => hit.kind), ['shot', 'block'])
    assert.equal(s.lastTouch.playerId, q.id)
    assert.ok(touches[1].t > touches[0].t && s.ball.vel.x < 0)
  })

  await t.test('only a controlled ball moving with its carrier bypasses the passive ankle', () => {
    function run(possession, playerSpeed, ballSpeed) {
      const { s, p, q, step, touches } = play(0.36, true)
      const last = possession === 1 ? q : p
      s.lastTouch = { playerId: last.id, team: last.team, kind: 'block', tick: s.tick,
        t: 0, pos: xyz(0.33, 0.11), deliberate: false, save: false }
      s.possession = possession
      p.vel.x = playerSpeed
      s.ball.vel.x = ballSpeed
      step()
      return touches.map(hit => hit.kind)
    }
    assert.deepEqual(run(0, 3, 1.5), [])
    assert.deepEqual(run(null, 3, 1.5), ['block']) // loose ball
    assert.deepEqual(run(1, 3, 1.5), ['block']) // opponent touched it
    assert.deepEqual(run(0, 1, -2), ['block']) // rebound to the same player
    assert.deepEqual(run(0, 6, 1.5), ['block']) // high closing speed
  })
})

test('practice sprint leaves the carrier’s next touch to dribble timing', {
  skip: existsSync(new URL('../integration/practice.mjs', import.meta.url)) ? false : 'requires the practice pipeline'
}, async () => {
  const { createPractice } = await import('../integration/practice.mjs')
  function run(move, sprint) {
    const drill = createPractice()
    const s = drill.getState()
    const receiver = s.players.find(p => p.id === 'CBA-sar')
    const events = [], frames = []
    for (let tick = 1; tick <= 90; tick++) {
      drill.step(tick < 19 ? null : { ...command('none', move), matchId: s.matchId,
        tick, seq: tick, move, edge: 'hold', assist: 0.5, sprint })
      events.push(...s.events.filter(e => e.tick === tick))
      frames[tick] = { gap: Math.hypot(s.ball.pos.x - receiver.pos.x, s.ball.pos.z - receiver.pos.z),
        speed: Math.hypot(s.ball.vel.x, s.ball.vel.z), possession: s.possession, touch: s.lastTouch }
    }
    return { events, frames }
  }
  const { events, frames } = run(v(-1), true)
  const own = events.filter(e => e.playerId === 'CBA-sar')
  assert.deepEqual(own.filter(e => e.kind === 'block').map(e => e.tick), [])
  const touches = own.filter(e => e.kind === 'dribble').map(e => e.tick)
  assert.equal(touches[0], 31)
  assert.ok(touches.length >= 2)
  for (let i = 1; i < touches.length; i++) assert.ok(touches[i] - touches[i-1] >= 20)
  for (let tick = 32; tick <= 90; tick++) {
    if (!touches.includes(tick)) assert.ok(frames[tick].speed <= frames[tick-1].speed, 'free roll at ' + tick)
  }

  const close = run(v(0.25, 0.4), false).frames
  const loose = run(v(0.25, 0.4), true).frames
  assert.ok(Math.abs(close[60].gap - 0.305) < 0.001)
  assert.ok(Math.abs(loose[60].gap - 1.203) < 0.001)
  assert.equal(close[60].possession, 0)
  assert.equal(loose[60].possession, null)
  assert.equal(loose[67].touch.playerId, 'VGR-obu')
  assert.equal(loose[67].touch.tick, 67)
})

test('contain respects a settled trap but still intercepts a new arrival', {
  skip: combined ? false : 'requires the ball solver'
}, async () => {
  const { samples } = await import('../contracts/samples.mjs')
  const { clubs } = await import('../roster/index.mjs')
  const { stepBall } = await import('../ball/index.mjs')

  function run({ index = 1, speed = 0.25, vx = 0, reenter = false, loose = false,
    lastIndex = -1, deliberate = true, challenge = false } = {}) {
    const { live: s } = samples()
    const p = s.players[index], q = s.players[12]
    p.pos = v(speed*dt)
    p.vel = v(speed)
    p.facing = v(1)
    // Start just clear of the toe for a true swept entry, otherwise well
    // inside its volume but clear of the passive ankle.
    const toe = 0.32 + 0.09*p.attributes.tackling/100
    s.ball.pos = xyz(reenter ? toe + 0.25 : 0.5, 0.11)
    s.ball.vel = xyz(vx)
    s.ball.spin = xyz()
    s.possession = loose ? null : p.team
    const last = lastIndex < 0 ? p : s.players[lastIndex]
    s.lastTouch = { playerId: last.id, team: last.team, kind: 'dribble', tick: s.tick-13,
      t: 0, pos: { ...s.ball.pos }, deliberate, save: false }
    /** @type {import('../contracts/index.mjs').Context} */
    const ctx = { dt, tick: s.tick, clubs, commands: {}, prevBall: { ...s.ball.pos },
      contacts: [], touches: [], evidence: [], path: [], rng: () => 0,
      emit: (type, data) => ({ id: 'trap', type, tick: s.tick, ...data }) }
    ctx.commands[p.id] = { ...command('contain'), edge: 'hold' }
    if (challenge) {
      q.pos = v(1.1)
      ctx.commands[q.id] = { ...command('tackle', v(-1)), edge: 'press' }
    }
    planDuels(s, ctx)
    stepBall(s, ctx)
    return ctx.touches
  }

  for (const index of [0, 1]) { // keeper and defender
    for (const speed of [0.25, 0.499, 0.5]) assert.deepEqual(run({index, speed}), [])
    for (const changes of [{speed: 0.501}, {vx: -0.05}, {vx: -4}, {loose: true},
      {lastIndex: 2}, {lastIndex: 12}, {deliberate: false}]) {
      assert.deepEqual(run({index, ...changes}).map(h => h.kind), ['interception'])
    }
    const [entry] = run({index, reenter: true})
    assert.equal(entry.kind, 'interception')
    assert.ok(entry.t > 0 && entry.t < 1)
    assert.deepEqual(run({index, challenge: true}).map(h => [h.team, h.kind]), [[1, 'tackle']])
  }
})

for (const sign of [-1, 1]) test('post rebound on Z side ' + sign + ' stays trapped until foot distribution', {
  skip: existsSync(new URL('../integration/simulation.mjs', import.meta.url)) ? false : 'requires live simulation'
}, async () => {
  const { create, step } = await import('../integration/simulation.mjs')
  const s = create({matchId: 'post', seed: 42, clubs: ['CBA', 'VGR'],
    settings: {}, room: undefined, lineups: undefined})
  Object.assign(s, {phase: 'live', tick: 301, countdown: 0, restart: null, possession: 0})
  s.lifecycle.started = true
  const passer = s.players.find(p => p.id === 'CBA-sul')
  if (!passer) throw new Error('Missing starting passer')
  s.selected[0] = passer.id
  passer.pos = v(-39.5, sign*0.2)
  passer.facing = v(-1)
  s.ball.pos = xyz(-40, 0.11, sign*0.2)
  const angle = 17.25*Math.PI/180
  /** @type {import('../contracts/index.mjs').Command} */
  const pass = { ...command('pass', v(-Math.cos(angle), -sign*Math.sin(angle))),
    matchId: s.matchId, tick: 302, edge: 'release', held: 0.5, assist: 0 }
  step(s, [pass, null])
  while (s.tick < 500) {
    step(s)
    assert.equal(s.ball.heldBy, null)
    if (s.tick >= 475) {
      assert.equal(s.lastTouch?.tick, 475)
      assert.deepEqual(s.ball.vel, xyz())
    }
  }
  // Replay the release from the same trapped ball with an opponent closing.
  const pressed = structuredClone(s)
  const opponent = pressed.players.find(p => p.team === 1 && p.position === 'FW')
  if (!opponent) throw new Error('Missing opposing forward')
  opponent.pos = v(pressed.ball.pos.x+3, pressed.ball.pos.z)
  opponent.vel = v()
  step(pressed)
  assert.equal(pressed.lastTouch?.playerId, 'CBA-nal')
  assert.equal(pressed.lastTouch?.kind, 'loft')
  assert.equal(pressed.ball.heldBy, null)

  while (s.tick < 548) step(s)
  assert.equal(s.phase, 'live')
  assert.deepEqual(s.events.filter(e => e.type === 'post').map(e => e.tick), [361])
  assert.deepEqual(s.events.filter(e => e.playerId === 'CBA-nal').map(e => [e.tick, e.type, e.kind]),
    [[475, 'kick', 'dribble'], [501, 'kick', 'pass']])
})

test('resolved challenge timing, recovery and attempt accounting', {
  skip: combined ? false : 'requires the combined simulation tree'
}, async () => {
  const { create } = await import('../integration/simulation.mjs')
  const { emitEvent } = await import('../integration/events.mjs')
  const { clubs } = await import('../roster/index.mjs')
  const { planStrikes } = await import('../strike/index.mjs')
  const { stepBall } = await import('../ball/index.mjs')
  const { updatePossession } = await import('../dribble/index.mjs')
  const { evaluateFouls } = await import('../discipline/index.mjs')
  const { stepMatch } = await import('../match/index.mjs')

  /** @param {{team?:0|1,x?:number,runnerX?:number,held?:number,kind?:'tackle'|'slide'}} options */
  function play({ team = 0, x = .95, runnerX = -.5, held = .5, kind = 'tackle' }) {
    const s = create({ matchId:'duel', seed:42, clubs:['CBA','VGR'], settings:{halfSeconds:360},
      room:undefined, lineups:undefined })
    const runner = s.players.find(p => p.team === team && p.position === 'FW')
    const marker = s.players.find(p => p.team !== team && p.position === 'DF')
    if (!runner || !marker) throw new Error('Missing starting pair')
    const sign = s.attack[team]
    s.players.forEach((p,i) => { p.pos = v((i%11-5)*7, p.team ? -29 : 29) })
    s.tick = 31
    s.phase = 'live'
    s.restart = null
    s.possession = team
    runner.pos = v(sign*runnerX)
    marker.pos = v(sign*x)
    /** @type {Context} */
    const ctx = { dt, tick:s.tick, clubs, prevBall:{...s.ball.pos}, prevPossession:team,
      contacts:[], touches:[], evidence:[], path:[], rng:() => assert.fail('Unexpected RNG'),
      emit:(type,data) => emitEvent(s,type,data), commands:{
        [runner.id]:{...command('pass',v(0,sign)), tick:s.tick, action:'pass', edge:'release', held},
        [marker.id]:{...command(kind,v(-sign)), tick:s.tick, action:kind, edge:'press'}
      } }
    planStrikes(s,ctx)
    planDuels(s,ctx)
    const evidence = /** @type {{outcome:string,ballFirst:boolean,ballT:number|null,playerT:number|null,t:number,pos:V2}} */ (ctx.evidence[0])
    const prediction = structuredClone(evidence)
    stepBall(s,ctx)
    function resolve(retain = false) {
      const ball = structuredClone(s.ball)
      const touches = structuredClone(ctx.touches)
      confirmDuels(s,ctx)
      const once = structuredClone([marker,evidence,s.events])
      confirmDuels(s,ctx)
      assert.deepEqual([marker,evidence,s.events], once)
      assert.deepEqual(s.ball, ball)
      assert.deepEqual(ctx.touches, touches)
      assert.equal(s.events.filter(e => e.type === 'tackle').length, 1)
      updatePossession(s,ctx)
      if (retain) s.possession = team // Isolate C10's advantage branch.
      const decision = evaluateFouls(s,ctx)
      stepMatch(s,decision,ctx)
      return decision
    }
    const attempts = () => /** @type {{tackles:number}} */ (s.stats[marker.team]).tackles
    return { s,ctx,marker,evidence,prediction,resolve,attempts }
  }

  for (const team of /** @type {const} */ ([0,1])) {
    for (const x of [.95,1.05]) {
      const r = play({team,x})
      assert.equal(r.prediction.outcome, x === .95 ? 'win' : 'miss')
      assert.equal(r.resolve(), null)
      assert.deepEqual(r.ctx.touches.map(t => [t.kind,t.t]), [['pass',.15]])
      assert.deepEqual([r.evidence.outcome,r.evidence.ballFirst,r.evidence.ballT], ['miss',false,null])
      assert.equal(r.marker.recovery, .48)
      assert.equal(r.attempts(), 1)
    }
    for (const x of [.95,.87]) {
      const r = play({team,x,held:0})
      assert.equal(r.resolve(), null)
      const hits = r.ctx.touches
      assert.deepEqual(hits.map(t => t.kind), x === .95 ? ['pass','tackle'] : ['tackle','pass'])
      assert.equal(r.evidence.ballT, hits[x === .95 ? 1 : 0].t)
      assert.equal(r.evidence.outcome, 'win')
      assert.equal(r.marker.recovery, .32)
      assert.equal(r.attempts(), 1)
    }
  }

  for (const x of [1.29,1.31,1.42]) {
    const r = play({kind:'slide',x})
    assert.equal(r.prediction.outcome, x === 1.42 ? 'miss' : 'win')
    r.resolve()
    assert.equal(r.marker.impact?.durationTicks, 67)
    assert.equal(r.marker.recovery, 67*dt)
    assert.equal(r.attempts(), 1)
  }

  for (const kind of /** @type {const} */ (['slide','fall'])) {
    const r = play({kind:'slide',x:1.29})
    const impact = r.marker.impact
    if (!impact) throw new Error('Missing slide impact')
    impact.kind = kind
    impact.durationTicks = kind === 'slide' ? 78 : 57
    r.marker.recovery = 78*dt
    const before = structuredClone(impact)
    r.resolve()
    assert.deepEqual(r.marker.impact, before)
    assert.equal(r.marker.recovery, 78*dt)
  }

  for (const kind of /** @type {const} */ (['tackle','slide'])) {
    const x = kind === 'slide' ? 1.29 : .95
    const first = play({kind,x,runnerX:-.07})
    assert.equal(first.resolve()?.restart?.kind, 'direct')
    assert.equal(first.evidence.outcome, 'playerFirst')
    assert.deepEqual(first.evidence, first.prediction)
    assert.equal(first.attempts(), 1)
    for (const retain of [false,true]) {
      const r = play({kind,x,runnerX:-.12})
      const decision = r.resolve(retain)
      assert.equal(r.prediction.outcome, 'followThrough')
      assert.equal(r.evidence.outcome, 'playerFirst')
      assert.equal(r.evidence.ballT, null)
      assert.equal(r.evidence.t, r.prediction.playerT)
      assert.deepEqual(r.evidence.pos, r.prediction.pos)
      assert.equal(decision?.type, retain ? 'advantage' : 'restart')
      assert.equal(decision?.t, r.prediction.playerT)
      assert.equal(decision?.team, 0)
      if (!retain) {
        assert.equal(decision?.restart?.kind, 'direct')
        assert.deepEqual(r.s.events.map(e => e.type), ['kick','tackle','whistle'])
      }
      assert.equal(r.marker.recovery, kind === 'slide' ? .95 : .32)
      if (kind === 'slide') assert.equal(r.marker.impact?.durationTicks, 57)
      assert.equal(r.attempts(), 1)
    }
    const win = play({kind,x,runnerX:-.12,held:0})
    assert.equal(win.resolve(), null)
    assert.equal(win.evidence.outcome, 'followThrough')
    assert.equal(win.attempts(), 1)
    if (kind === 'slide') assert.equal(win.marker.impact?.durationTicks, 57)
  }

  const late = play({runnerX:-.102,held:0})
  assert.equal(late.resolve()?.t, late.prediction.playerT)
  assert.equal(late.evidence.outcome, 'playerFirst')
  assert.equal(late.evidence.ballFirst, false)
  assert.equal(late.evidence.ballT, late.ctx.touches[1].t)
  assert.ok(late.ctx.touches[1].t > late.evidence.t)
  assert.equal(late.s.events.find(e => e.type === 'tackle')?.t, late.evidence.ballT)
})
