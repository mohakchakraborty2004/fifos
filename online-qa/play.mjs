import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { until } from './client.mjs'

// B12 clock and added are game seconds, even for compressed halves.
const playedSeconds = s => (s.clock - s.added) * s.settings.halfSeconds / 2700
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)

function direction(a, b) {
  const scale = Math.max(0.001, distance(a, b))
  return { x: (b.x - a.x) / scale, z: (b.z - a.z) / scale }
}

/** Real controls only. Both drivers chase the ball until a contested tackle,
 * then give the attacker space to run and shoot. */
function drive(peer, bot, evidence, duelTick) {
  const s = peer.state
  const side = peer.seat
  const player = s.players.find(p => p.id === s.selected[side])
  if (!player) return
  const ball = s.ball.pos
  const goal = { x: 52.5 * s.attack[side], z: 0 }
  const near = distance(player.pos, ball) < 1.8
  const ours = s.restart ? s.restart.team === side : s.possession === side
  const forward = direction(player.pos, goal)
  const keeper = s.players.find(p => p.team !== side && p.position === 'GK')
  const target = { x: goal.x, z: keeper?.pos.z > 0 ? -2.6 : 2.6 }
  const chase = direction(player.pos, ball)
  const move = ours && near ? forward : evidence.tackle && !ours && s.possession != null
    ? { x: 0, z: 0 } : chase
  const base = { move, aim: forward, sprint: true }
  if (bot.pending) {
    const { action, aim, start, duration, press } = bot.pending
    const held = (performance.now() - start) / 1000
    const edge = held >= duration && bot.pending.hold ? 'release' : 'hold'
    const command = peer.command({ ...base, action, aim, edge, held })
    if (edge === 'hold') bot.pending.hold = command.seq
    else {
      if (action !== 'tackle') bot.attempts.push({
        command, playerId: s.restart?.takerId ?? player.id, peer, press, hold: bot.pending.hold,
        openPlay: s.phase === 'live' && !s.restart
      })
      bot.pending = null
    }
    return command
  }
  let action
  if (duelTick != null) action = 'tackle'
  else if (s.tick >= bot.next) {
    if (s.restart || s.phase === 'kickoff') {
      if (s.restart ? ours : side === s.period - 1) action = 'pass'
    } else if (near && (ours || s.possession == null)) {
      if (!evidence.pass) action = 'pass'
      else if (distance(ball, goal) < 30 || playedSeconds(s) > 9) action = 'shot'
    } else if (!ours && !evidence.tackle && distance(player.pos, ball) < 2.6) action = 'tackle'
  }
  if (!action) return peer.command(base)
  if (action === 'pass') {
    const others = s.players.filter(p => p.team === side && p.id !== player.id && !p.red)
    const target = others.sort((a, b) => distance(a.pos, ball) - distance(b.pos, ball))[0]
    base.aim = direction(player.pos, target.pos)
  }
  // A short receiving tap can meet an incoming ball before the marker
  // closes. Aim for the far post, then follow up if the first attempt misses.
  if (action === 'shot') base.aim = direction(ball, target)
  const held = action === 'shot' ? 0.09 : 0.15
  const command = peer.command({ ...base, tick: duelTick ?? s.tick, action, edge: 'press', held: 0 })
  bot.next = s.tick + (action === 'shot' ? 30 : 21)
  bot.pending = { action, duration: held, aim: base.aim, start: performance.now(), press: command.seq }
  if (action === 'tackle') bot.attempts.push({ command, playerId: player.id, peer })
  return command
}

export async function kickOff(peers) {
  const bots = peers.map(() => ({ attempts: [], next: 0 }))
  let next = 0
  await until(peers, 'live before timeout', () => {
    if (peers.every(p => p.state.phase === 'live')) return true
    if (performance.now() > next) {
      peers.forEach((p, i) => drive(p, bots[i], {}))
      next = performance.now() + 34
    }
    return false
  }, 12_000)
}

// Attempt a curling shot directly from the opening kickoff. The defending
// client covers the flank and calls its keeper out. Keep the two inputs
// independent, including while the ball is in flight.
function openingShot(peers, bots, start, evidence, power) {
  const [home, away] = peers
  const bot = bots[0]
  const held = (performance.now() - start) / 1000
  if (held > 4.5 || home.state.phase === 'goal') return false
  if (evidence.shot && home.state.tick > evidence.shot.eventTick + 200) return false
  const move = { x: 0, z: power ? 1 : 0.5 }
  const aim = direction({ x: 0, z: 0 }, power ? { x: 1, z: 0.20800395216 } : { x: 52.5, z: -4 })
  away.command({ move: { x: 0, z: 1 }, action: 'rush', edge: away.seq ? 'hold' : 'press', held })
  if (!bot.attempts.length) {
    const edge = !bot.press ? 'press' : held < (power ? 0.85 : 0.9) ? 'hold' : 'release'
    const command = home.command({ move, aim, action: power ? 'power' : 'shot', shield: power, edge, held })
    if (edge === 'press') bot.press = command.seq
    if (edge === 'hold') bot.hold = command.seq
    if (edge === 'release') bot.attempts.push({
      command, playerId: home.state.restart?.takerId ?? home.state.selected[0],
      peer: home, press: bot.press, hold: bot.hold
    })
  } else home.command({})
  return true
}

function observations(peer, bots, evidence) {
  for (const event of peer.events.values()) {
    for (const action of ['pass', 'shot', 'tackle']) {
      if (evidence[action] || event.type !== (action === 'tackle' ? 'tackle' : 'kick')) continue
      const kind = event.action ?? event.kind ?? event.kickType
      const expected = action === 'shot' && kind === 'power' ? 'power' : action
      if (action !== 'tackle' && kind !== expected) continue
      const attempt = bots.flatMap(bot => bot.attempts).find(({ command: c, peer, playerId }) =>
        c.action === expected && event.playerId === playerId && peer.ack >= c.seq &&
        event.tick >= c.tick && event.tick - c.tick <= 45)
      if (attempt) {
        const { seq, tick } = attempt.command
        evidence[action] = { kind, team: event.team, press: attempt.press, hold: attempt.hold, seq, tick, eventTick: event.tick, id: event.id, playerId: event.playerId }
      }
    }
  }
}

// Record only public observations. Positions are metres, sampled every
// quarter second from matching authoritative frames, not a local replay.
function traceShot(s, evidence) {
  const shot = evidence.shot
  if (!shot || s.tick < shot.eventTick || s.tick > shot.eventTick + 240) return
  const path = shot.path ??= []
  if (path.length && s.tick < path.at(-1).tick + 15 && s.phase === path.at(-1).phase) return
  const goalkeeper = s.players.find(p => p.position === 'GK' && p.team !== shot.team)
  const point = p => [p.x, p.y, p.z].filter(Number.isFinite).map(n => +n.toFixed(2))
  path.push({ tick: s.tick, phase: s.phase, ball: point(s.ball.pos),
    keeper: goalkeeper && point(goalkeeper.pos), mode: goalkeeper?.keeper?.mode,
    lastTouch: s.lastTouch && [s.lastTouch.playerId, s.lastTouch.kind, s.lastTouch.tick] })
}

function inspect(s, history, evidence) {
  traceShot(s, evidence)
  for (const side of [0, 1]) {
    const player = s.players.find(p => p.id === s.selected[side] && p.team === side)
    if (!player) continue
    const initial = history.positions.get(player.id)
    if (s.phase !== 'live') history.positions.clear()
    else if (!initial) history.positions.set(player.id, player.pos)
    else if (distance(initial, player.pos) > 0.5) evidence.moved[side] = true
  }
  const goals = [...history.events.values()].filter(e => e.type === 'goal')
  assert.ok(s.score[0] + s.score[1] <= goals.length, 'score without unique goals')
}

/** Drive 30–60 Hz inputs while comparing authoritative ticks. A verdict requires
 * matching gameplay events, not merely sent commands or received acks. */
export async function play(peers, compare, evidence, reconnect, skipReplay, power = false) {
  const [home] = peers
  const bots = peers.map(() => ({ attempts: [], next: 0 }))
  const history = { events: home.events, positions: new Map() }
  Object.assign(evidence, { moved: [false, false], comparisons: 0, simultaneous: [] })
  const deadline = performance.now() + 120_000
  let checked = -1, duplicate, firstCommand
  let recovered = false
  let next = performance.now()
  const start = next
  let opening = true
  while (performance.now() < deadline) {
    peers.forEach(p => p.check())
    observations(home, bots, evidence)
    const s = compare(peers)
    if (checked !== s.tick) {
      checked = s.tick
      evidence.comparisons++
      inspect(s, history, evidence)
    }
    if (skipReplay && s.phase === 'goal' && !evidence.skipVotes) {
      peers[0].send('skip')
      evidence.skipVotes = [s.tick]
    }
    if (evidence.skipVotes?.length === 1 && s.phase === 'goal' && s.tick >= evidence.skipVotes[0] + 15) {
      peers[1].send('skip')
      evidence.skipVotes.push(s.tick)
    }
    if (peers.every(p => p.state.phase === 'fulltime')) break
    if (peers.some(p => p.ended !== undefined)) throw new Error('socket closed during match')
    if (opening) opening = openingShot(peers, bots, start, evidence, power)
    const shot = bots.flatMap(bot => bot.attempts).find(a =>
      a.command.action === evidence.shot?.kind && a.peer === peers[a.peer.seat] &&
      evidence.shot?.seq === a.command.seq && evidence.shot.playerId === a.playerId)
    if (!duplicate && shot && shot.peer.ack > shot.command.seq && s.tick > shot.command.tick + 30) {
      duplicate = shot
      shot.peer.send('input', { command: shot.command })
      evidence.repeatedShot = { seq: shot.command.seq, at: s.tick }
    }
    if (opening) {
      next = Math.max(next + 1000 / 60, performance.now())
      await sleep(Math.max(1, next - performance.now()))
      continue
    }
    if (s.phase === 'live' && reconnect && !recovered && playedSeconds(s) >= 2 && bots.every(b => !b.pending)) {
      await reconnect()
      recovered = true
      evidence.recoveredAt = home.state.tick
      continue
    }
    if (['live', 'kickoff', 'restart'].includes(s.phase)) {
      const previousDuel = evidence.simultaneous.at(-1)
      // A newer timestamp borrowed from the other seat can make a later
      // hold regress. Keep sending normal controls until both see this tick.
      const duel = s.phase === 'live' && !s.ball.heldBy && evidence.simultaneous.length < 8 &&
        peers.every(p => p.state.tick === s.tick) &&
        (!previousDuel || s.tick - previousDuel.tick > 90) && bots.every(bot => !bot.pending) && s.selected.every(id => {
          const player = s.players.find(p => p.id === id)
          return player && !player.recovery && distance(player.pos, s.ball.pos) < 3
        })
      const duelTick = duel ? s.tick : null
      const commands = peers.map((p, i) => drive(p, bots[i], evidence, duelTick))
      firstCommand ??= commands[0]
      if (duel && commands.every(c => c?.action === 'tackle' && c.tick === duelTick)) {
        evidence.simultaneous.push({ tick: duelTick, seq: commands.map(c => c.seq),
          players: peers.map(p => p.state.selected[p.seat]) })
      }
    } else if (s.phase === 'halftime' && !evidence.halftime) {
      evidence.halftime = s.tick
      peers.forEach(p => p.send('skip'))
    }
    next = Math.max(next + 1000 / 30, performance.now())
    await sleep(Math.max(1, next - performance.now()))
  }
  assert.ok(peers.every(p => p.state.phase === 'fulltime'), 'did not reach full time')
  const s = home.state
  assert.deepEqual(s, peers[1].state, 'different final result')
  const events = [...home.events.values()]
  const goals = events.filter(e => e.type === 'goal')
  evidence.score = s.score
  evidence.goals = goals.map(({ id, tick, team }) => ({ id, tick, team }))
  evidence.eventTypes = [...new Set(events.map(e => e.type))]
  const shot = evidence.shot
  if (shot) {
    shot.contacts = events.filter(e => e.tick >= shot.eventTick && e.tick <= shot.eventTick + 240 &&
      ['kick', 'touch', 'tackle', 'save', 'post', 'whistle', 'goal', 'card', 'half'].includes(e.type))
      .slice(0, 10).map(({ tick, type, kind, playerId, reason, outcome, pos }) =>
        ({ tick, type, kind, playerId, reason, outcome, pos }))
  }
  for (const duel of evidence.simultaneous) {
    // Equal command timestamps need not produce equal consumption ticks over
    // independent links. Record both actual decisions, including missed tackles.
    duel.outcomes = duel.players.map(playerId => {
      const e = events.find(e => e.type === 'tackle' && e.playerId === playerId &&
        e.tick >= duel.tick && e.tick <= duel.tick + 45)
      return e ? { tick: e.tick, id: e.id, outcome: e.outcome ?? e.kind } : null
    })
  }
  const chances = bots.flatMap(bot => bot.attempts).filter(a => a.openPlay && a.command.action === 'shot')
  evidence.openPlayAttempts = chances.length
  evidence.openPlayShots = events.filter(e => e.type === 'kick' && e.kind === 'shot' &&
    chances.some(a => a.playerId === e.playerId && a.peer.ack >= a.command.seq &&
      e.tick >= a.command.tick && e.tick - a.command.tick <= 30))
    .map(e => {
      const next = events.find(x => x.tick > e.tick &&
        ['kick', 'touch', 'tackle', 'save', 'post', 'whistle', 'goal', 'half', 'fulltime'].includes(x.type))
      return { tick: e.tick, playerId: e.playerId, pos: e.pos,
        next: next && [next.tick, next.type, next.kind ?? next.reason, next.playerId] }
    })
  const scored = goals.find(goal => bots[goal.team]?.attempts.some(({ command, peer, playerId }) =>
    ['shot', 'power'].includes(command.action) && peer.ack >= command.seq && events.some(e =>
      e.type === 'kick' && e.kind === command.action && e.playerId === playerId && e.tick >= command.tick &&
      e.tick - command.tick <= 45 && e.tick <= goal.tick && goal.tick - e.tick <= 240 &&
      (!e.action || e.action === command.action))))
  // B12 sets restart during the goal hold. Only the subsequent restart
  // event proves the game actually left that phase for a new kickoff.
  const restart = scored && events.find(e => e.type === 'restart' && e.tick > scored.tick &&
    e.restart?.kind === 'kickoff' && e.team === 1 - scored.team)
  if (restart) {
    evidence.restart = restart.tick
    evidence.goalHoldTicks = restart.tick - scored.tick
  }
  const rejected = duplicate?.peer.errors.includes('STALE_SEQ')
  const acked = peers.every(p => p.ack > 0)
  const staleTick = peers.some(p => p.errors.includes('STALE_TICK'))
  const verify = () => {
    assert.deepEqual(s.score, [0, 1].map(side => goals.filter(e => e.team === side).length),
      'score does not match distinct goal events')
    assert.ok(!reconnect || recovered, 'never disconnected in live play')
    assert.ok(!staleTick, 'input tick rejected during play')
    assert.ok(acked && evidence.moved.every(Boolean), 'no two-sided movement')
    assert.ok(evidence.pass, 'missing acknowledged pass and resulting kick')
    assert.ok(evidence.simultaneous.some(pair => pair.outcomes.every(Boolean)),
      'no two authoritative outcomes from a same-tick tackle attempt')
    assert.ok(evidence.tackle, 'no authoritative tackle following player input')
    assert.ok(shot && scored, 'missing shot followed by a legal goal')
    assert.ok(evidence.restart > scored.tick, 'missing kickoff after goal')
    if (skipReplay) {
      assert.equal(evidence.skipVotes?.length, 2, 'missing replay votes')
      assert.ok(evidence.restart > evidence.skipVotes[1], 'no restart after skip votes')
      assert.ok(evidence.goalHoldTicks < 180, 'mutual skip did not shorten the goal hold')
    } else {
      assert.equal(evidence.goalHoldTicks, 180, 'scheduled goal hold must last three seconds')
    }
    assert.ok(duplicate, 'no delayed duplicate shot sent')
    assert.ok(rejected, 'no stale sequence rejection for repeated shot release')
    assert.equal(duplicate.command.edge, 'release')
    const at = evidence.repeatedShot.at
    assert.ok(s.tick >= at + 30, 'duplicate shot observation window incomplete')
    assert.ok(!events.some(e => e.type === 'kick' && e.playerId === duplicate.playerId &&
      e.tick > at && e.tick <= at + 30), 'replayed kick after repeated shot')
    assert.ok(s.stats?.length === 2 && s.stats.every(team => team && Object.keys(team).length),
      'empty authoritative full-time statistics')
    assert.deepEqual(s.stats.map(team => team.goals), s.score, 'stat goals disagree with score')
    for (const action of ['pass', 'shot', 'tackle']) {
      const field = action === 'pass' ? 'passes' : action + 's'
      assert.ok(s.stats[evidence[action].team][field] > 0, 'missing official ' + field)
    }
  }
  return { oldCommand: duplicate?.command ?? firstCommand, verify }
}
