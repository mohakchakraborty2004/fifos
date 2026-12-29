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
        command, playerId: s.restart?.takerId ?? player.id, peer, press, hold: bot.pending.hold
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
      else if (distance(ball, goal) < 23 || playedSeconds(s) > 12) action = 'shot'
    } else if (!ours && !evidence.tackle && distance(player.pos, ball) < 2.6) action = 'tackle'
  }
  if (!action) return peer.command(base)
  if (action === 'pass') {
    const others = s.players.filter(p => p.team === side && p.id !== player.id && !p.red)
    const target = others.sort((a, b) => distance(a.pos, ball) - distance(b.pos, ball))[0]
    base.aim = direction(player.pos, target.pos)
  }
  const held = action === 'shot' ? 0.42 : 0.15
  const command = peer.command({ ...base, tick: duelTick ?? s.tick, action, edge: 'press', held: 0 })
  bot.next = s.tick + (action === 'shot' ? 100 : 21)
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

function observations(peer, bots, evidence) {
  for (const event of peer.events.values()) {
    for (const action of ['pass', 'shot', 'tackle']) {
      if (evidence[action] || event.type !== (action === 'tackle' ? 'tackle' : 'kick')) continue
      const kind = event.action ?? event.kind ?? event.kickType
      if (action !== 'tackle' && kind && kind !== 'kick' && kind !== action) continue
      const attempt = bots.flatMap(bot => bot.attempts).find(({ command: c, peer, playerId }) =>
        c.action === action && event.playerId === playerId && peer.ack >= c.seq &&
        event.tick >= c.tick && event.tick - c.tick <= 45)
      if (attempt) {
        const { seq, tick } = attempt.command
        evidence[action] = { press: attempt.press, hold: attempt.hold, seq, tick, eventTick: event.tick, id: event.id, playerId: event.playerId }
      }
    }
  }
}

function inspect(s, history, evidence) {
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

/** Drive 30 Hz inputs while comparing authoritative ticks. A verdict requires
 * matching gameplay events, not merely sent commands or received acks. */
export async function play(peers, compare, evidence, reconnect, skipReplay) {
  const [home] = peers
  const bots = peers.map(() => ({ attempts: [], next: 0 }))
  const history = { events: home.events, positions: new Map() }
  Object.assign(evidence, { moved: [false, false], comparisons: 0, simultaneous: [] })
  const deadline = performance.now() + 120_000
  let checked = -1, duplicate, firstCommand
  let recovered = false
  let next = performance.now()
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
    if (s.phase === 'live' && reconnect && !recovered && playedSeconds(s) >= 2 && bots.every(b => !b.pending)) {
      await reconnect()
      recovered = true
      evidence.recoveredAt = home.state.tick
      continue
    }
    if (['live', 'kickoff', 'restart'].includes(s.phase)) {
      const duel = s.phase === 'live' && !evidence.simultaneous.length &&
        bots.every(bot => !bot.pending) && s.selected.every(id => {
          const player = s.players.find(p => p.id === id)
          return player && distance(player.pos, s.ball.pos) < 3
        })
      const commands = peers.map((p, i) => drive(p, bots[i], evidence, duel ? s.tick : null))
      firstCommand ??= commands[0]
      if (duel && commands.every(c => c?.action === 'tackle' && c.tick === s.tick)) {
        evidence.simultaneous.push({ tick: s.tick, seq: commands.map(c => c.seq) })
      }
      const shot = bots.flatMap(bot => bot.attempts).find(a =>
        a.command.action === 'shot' && a.peer === peers[a.peer.seat] &&
        evidence.shot?.seq === a.command.seq && evidence.shot.playerId === a.playerId)
      if (!duplicate && shot && shot.peer.ack > shot.command.seq && s.tick > shot.command.tick + 30) {
        duplicate = shot
        shot.peer.send('input', { command: shot.command })
        evidence.repeatedShot = { seq: shot.command.seq, at: s.tick }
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
  const scored = goals.find(goal => bots[goal.team]?.attempts.some(({ command, peer, playerId }) =>
    command.action === 'shot' && peer.ack >= command.seq && events.some(e =>
      e.type === 'kick' && e.playerId === playerId && e.tick >= command.tick &&
      e.tick - command.tick <= 45 && e.tick <= goal.tick && goal.tick - e.tick <= 240 &&
      (!e.action || e.action === 'shot'))))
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
  const verify = () => {
    assert.deepEqual(s.score, [0, 1].map(side => goals.filter(e => e.team === side).length),
      'score does not match distinct goal events')
    assert.ok(!reconnect || recovered, 'never disconnected in live play')
    assert.ok(acked && evidence.moved.every(Boolean), 'no two-sided movement')
    assert.ok(evidence.pass, 'missing acknowledged pass and resulting kick')
    assert.ok(evidence.simultaneous.length, 'no same-tick contested tackle attempt')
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
  }
  return { oldCommand: duplicate?.command ?? firstCommand, verify }
}
