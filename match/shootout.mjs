// Exclusions persist. Preserve the goalkeeper and use the outfield order supplied
// by the team, then the goalkeeper. Recheck availability between kicks.
function equalise(s) {
  const { eligible, excluded } = s.shootout
  const active = s.players.filter(p => !p.red && !s.personnel[p.team].injuries.some(
    /** @param {{playerId: string, clearedTick: number|null}} i */
    i => i.playerId === p.id && i.clearedTick == null
  )).map(p => p.id)
  for (const team of [0, 1]) {
    eligible[team] = eligible[team].filter(id => active.includes(id))
  }
  const size = Math.min(eligible[0].length, eligible[1].length)
  for (const team of [0, 1]) {
    while (eligible[team].length > size) {
      // The keeper is last if present.
      const ids = eligible[team]
      const last = s.players.find(p => p.id === ids.at(-1))
      const index = last.position === 'GK' && ids.length > 1 ? -2 : -1
      excluded[team].push(...ids.splice(index, 1))
    }
  }
}

function schedule(s, ctx) {
  const { team, eligible, used } = s.shootout
  const ids = eligible[team]
  if (ids.every(id => used[team].includes(id))) used[team] = []
  const takerId = ids.find(id => !used[team].includes(id)) ?? null
  s.shootout.takerId = takerId
  s.phase = 'shootout'
  s.possession = null
  s.restart = { kind: 'penalty', team, pos: { x: 41.5, z: 0 }, takerId }
  ctx.emit('restart', { team, playerId: takerId, pos: { ...s.restart.pos },
    reason: 'shootout', restart: structuredClone(s.restart) })
}

export function startShootout(s, ctx) {
  const eligible = [0, 1].map(team => s.players.filter(p => p.team === team && !p.red)
    .sort((a, b) => Number(a.position === 'GK') - Number(b.position === 'GK')).map(p => p.id))
  s.shootout = {
    team: s.competition.shootoutKick, eligible, excluded: [[], []], used: [[], []],
    score: [0, 0], taken: [0, 0], takerId: null, attempt: 1, kicks: []
  }
  for (const p of s.players) p.yellow = 0
  equalise(s)
  schedule(s, ctx)
}

function decided({ score: [a, b], taken: [x, y] }) {
  if (x >= 5 && y >= 5) return x === y && a !== b
  return a > b + (5 - y) || b > a + (5 - x)
}

/** C12 clears restart on contact. The phase stays shootout throughout. */
export function stepShootout(s, decision, ctx) {
  const so = s.shootout
  const { team, attempt, takerId } = so
  equalise(s)
  if (s.restart) {
    if (!so.eligible[team].includes(takerId)) schedule(s, ctx)
    return false
  }
  if (decision?.type === 'restart' && decision.restart?.kind === 'penalty') {
    schedule(s, ctx)
    return false
  }
  if (!takerId || !decision?.shootout || decision.attempt !== attempt ||
      decision.team !== team || !['goal', 'miss'].includes(decision.type)) return false

  const result = { attempt, tick: s.tick, team, playerId: takerId,
    pos: { ...(decision.pos ?? s.ball.pos) }, decision: decision.type, reason: decision.reason }
  so.kicks.push(result)
  so.used[team].push(takerId)
  so.taken[team]++
  if (decision.type === 'goal') so.score[team]++
  ctx.emit('whistle', { ...result, shootout: true, score: [...so.score] })
  if (decided(so)) return true
  so.attempt++
  so.team = 1 - team
  schedule(s, ctx)
  return false
}
