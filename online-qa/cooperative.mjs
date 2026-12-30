import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'

const right = { x: 1, z: 0 }
const left = { x: -1, z: 0 }
const chase = [{ move: right, aim: right, sprint: true }, { move: left, aim: left, sprint: true }]

/** @typedef {import('../contracts/index.mjs').Event} MatchEvent */
/** @typedef {import('../contracts/index.mjs').Touch} Touch */
/** @typedef {import('../contracts/index.mjs').State} State */
/** @typedef {{seq:number, tick:number}} InputStamp */
/** @typedef {{side:0|1, playerId:string, action:string, press:InputStamp, hold:InputStamp, release:InputStamp}} Gesture */
/**
 * Evidence recorded by the end of a successful run.
 * @typedef {object} CooperativeEvidence
 * @property {Record<string, Gesture[]>} controls
 * @property {string} stage
 * @property {InputStamp} duplicate
 * @property {MatchEvent} shot
 * @property {MatchEvent} catch
 * @property {MatchEvent & Touch & {type:'kick', kind:'throw'}} throw
 * @property {MatchEvent & {type:'goal', team:0|1}} goal
 * @property {Touch} lastTouch
 * @property {MatchEvent} restart
 * @property {MatchEvent} pass
 * @property {MatchEvent[]} tackles
 * @property {State['score']} score
 * @property {State['stats']} stats
 */

/**
 * @template {Pick<CooperativeEvidence, 'controls'> & Partial<CooperativeEvidence>} E
 * @overload
 * @param {object[]} peers
 * @param {Function} compare
 * @param {E} evidence The caller initializes controls. A failed run retains partial observations.
 * @returns {Promise<void>}
 */
/** A single cooperative own goal. The away player takes control after a
 * catch and deliberately distributes into the away goal. Neither the keeper
 * nor the referee is replaced. All durations are in 60 Hz input samples.
 * @param {object[]} peers Independent loopback WebSocket clients
 * @param {Function} compare Compare authoritative frames at a shared tick
 * @param {CooperativeEvidence} evidence Public observations, retained even on failure
 */
export async function cooperativeGoal(peers, compare, evidence) {
  const [home, away] = peers
  const started = performance.now()
  let next = started
  const events = () => [...home.events.values()]
  const read = () => {
    peers.forEach(p => p.check())
    assert.ok(performance.now() - started < 25_000, 'timeout during ' + evidence.stage)
    assert.ok(peers.every(p => p.ended === undefined), 'socket closed during ' + evidence.stage)
    return compare(peers)
  }

  async function sample(inputs) {
    const commands = peers.map((p, i) => p.command({ assist: 0, ...inputs[i] }))
    next = Math.max(performance.now(), next + 1000 / 60)
    await sleep(Math.max(1, next - performance.now()))
    return commands
  }

  async function wait(stage, predicate, inputs = [{}, {}]) {
    evidence.stage = stage
    for (;;) {
      const s = read()
      if (predicate(s)) return s
      await sample(inputs)
    }
  }

  async function gesture(name, sides, action, duration, inputs) {
    evidence.stage = name
    const records = evidence.controls[name] = sides.map(side => ({
      side, playerId: peers[side].state.selected[side], action
    }))
    let sent
    for (let frame = 0; frame <= duration; frame++) {
      read()
      const edge = frame === 0 ? 'press' : frame === duration ? 'release' : 'hold'
      sent = await sample(inputs.map((c, i) => sides.includes(i)
        ? { ...c, action, edge, held: frame / 60 } : c))
      for (const record of records) {
        const { seq, tick } = sent[record.side]
        record[edge] = { seq, tick }
      }
    }
    return sent
  }

  function kick(record, kind) {
    const { side, playerId, press, hold, release } = record
    assert.ok(press.seq < hold.seq && hold.seq < release.seq)
    const event = events().find(e => e.type === 'kick' && e.kind === kind && e.team === side &&
      e.playerId === playerId && e.tick >= release.tick && e.tick - release.tick <= 45)
    assert.ok(event, 'missing ' + kind + ' from ' + playerId)
    assert.ok(peers[side].kickAcks.get(event.id) >= release.seq, 'unacknowledged ' + kind)
    return event
  }

  const prepared = (s, side) => s.restart?.kind === 'kickoff' && s.restart.team === side &&
    s.restart.takerId && s.restart.takerId === s.selected[side]
  await wait('first kickoff', s => prepared(s, 0))
  const [shot] = await gesture('shot', [0], 'shot', 54, [{ aim: right }, { move: { x: 0, z: 1 } }])
  const held = await wait('keeper catch', s => s.ball.heldBy && s.ball.heldBy === s.selected[1])
  const keeper = held.players.find(p => p.id === held.ball.heldBy)
  assert.equal(keeper?.position, 'GK')
  assert.equal(keeper.team, 1)
  evidence.shot = kick(evidence.controls.shot[0], 'shot')
  evidence.catch = events().find(e => e.type === 'save' && e.kind === 'catch' &&
    e.playerId === keeper.id && e.tick > evidence.shot.tick)
  assert.ok(evidence.catch, 'missing catch of first shot')
  assert.deepEqual(held.score, [0, 0])

  // Negative protocol check only. Never repeat an attempt with a new sequence.
  home.send('input', { command: shot })
  evidence.duplicate = { seq: shot.seq, tick: held.tick }
  await gesture('ownGoal', [1], 'pass', 12, [{}, { aim: right }])
  /** @type {State & {phase:'goal', lastTouch: Touch}} */
  const goal = await wait('own goal', s => s.phase === 'goal')
  evidence.throw = kick(evidence.controls.ownGoal[0], 'throw')
  assert.equal(evidence.throw.playerId, keeper.id)
  assert.ok(evidence.throw.tick > evidence.catch.tick)
  evidence.goal = events().find(e => e.type === 'goal')
  assert.equal(evidence.goal?.team, 0)
  assert.ok(!Object.hasOwn(evidence.goal, 'playerId'), 'own goal credited a scorer')
  // Match the keeper's throw to the last touch in both peers' shared goal frame.
  evidence.lastTouch = goal.lastTouch
  assert.equal(evidence.lastTouch?.playerId, keeper.id)
  assert.equal(evidence.lastTouch.team, keeper.team)
  assert.equal(evidence.lastTouch.kind, 'throw')
  assert.equal(evidence.lastTouch.tick, evidence.throw.tick)
  assert.deepEqual(goal.events.find(e => e.id === evidence.throw.id), evidence.throw)
  assert.deepEqual(goal.events.find(e => e.id === evidence.goal.id), evidence.goal)
  assert.ok(evidence.goal.tick > evidence.throw.tick)
  assert.deepEqual(goal.score, [1, 0])

  await wait('away kickoff', s => prepared(s, 1))
  evidence.restart = events().find(e => e.type === 'restart' && e.tick > evidence.goal.tick &&
    e.team === 1 && e.restart?.kind === 'kickoff')
  assert.equal(evidence.restart?.tick, evidence.goal.tick + 180)
  await gesture('restartPass', [1], 'pass', 6, [{}, { aim: left }])
  await wait('restart taken', s => s.phase === 'live' && !s.restart)
  evidence.pass = kick(evidence.controls.restartPass[0], 'pass')
  assert.ok(evidence.pass.tick > evidence.restart.tick)

  // Both drivers press once on a common observed tick. The two ordered
  // queues can deliver those presses on different simulation ticks.
  await wait('closing down', s => s.tick >= evidence.pass.tick + 42 &&
    peers.every(p => p.state.tick === s.tick), chase)
  await gesture('duel', [0, 1], 'tackle', 5, chase)
  const [a, b] = evidence.controls.duel
  assert.equal(a.press.tick, b.press.tick)
  const final = await wait('tackle outcomes', s => s.tick >= a.press.tick + 48 &&
    peers.every((p, i) => p.ack >= evidence.controls.duel[i].release.seq))
  evidence.tackles = evidence.controls.duel.map(({ playerId, side, press }) =>
    events().find(e => e.type === 'tackle' && e.playerId === playerId && e.team === side &&
      e.tick >= press.tick && e.tick - press.tick <= 45))
  assert.ok(evidence.tackles.every(Boolean), 'missing authoritative tackle outcome')
  for (const e of [evidence.shot, evidence.catch, evidence.throw, evidence.goal,
    evidence.restart, evidence.pass, ...evidence.tackles]) {
    assert.deepEqual(away.events.get(e.id), e, 'event divergence at ' + e.tick)
  }
  assert.deepEqual(final.score, [1, 0])
  assert.deepEqual(final.stats.map(t => t.goals), [1, 0])
  for (const peer of peers) {
    const all = [...peer.events.values()]
    assert.equal(all.filter(e => e.type === 'goal').length, 1)
    assert.equal(all.filter(e => e.type === 'kick' && e.kind === 'shot' &&
      e.playerId === evidence.shot.playerId).length, 1, 'replayed shot')
  }
  evidence.score = final.score
  evidence.stats = final.stats
  assert.deepEqual(home.errors, ['STALE_SEQ'])
  assert.deepEqual(away.errors, [])
  evidence.stage = 'complete'
}
