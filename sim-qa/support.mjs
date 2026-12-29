/** @typedef {import('../contracts/index.mjs').State} State */
/** @typedef {import('../contracts/index.mjs').Player} Player */

export const dt = 1 / 60
export const radius = 0.11
export const goalLine = 52.5
export const touchLine = 34
export const xy = (x = 0, z = 0) => ({x, z})
export const xyz = (x = 0, y = 0, z = 0) => ({x, y, z})

/** Keep the observed outcome on the error for headless and browser callers. */
export function check(ok, expected, actual) {
  if (!ok) {
    throw Object.assign(new Error(`expected ${JSON.stringify(expected)}, actual ${JSON.stringify(actual)}`),
      {expected, actual})
  }
}

export function same(expected, actual) {
  check(JSON.stringify(expected) === JSON.stringify(actual), expected, actual)
}

export function between(label, value, min, max) {
  check(Number.isFinite(value) && min <= value && value <= max,
    {[label]: [min, max]}, {[label]: value})
}

/** @param {Player} p */
export function place(p, x, z) {
  p.pos = xy(x,z)
  p.home = xy(x,z)
  p.vel = xy()
  p.facing = xy(p.team ? -1 : 1)
  return p
}

/** @param {State} s */
export function launch(s, pos, vel = xyz(), spin = xyz()) {
  Object.assign(s.ball, {pos, vel, spin, heldBy:null})
}

/** @returns {import('../contracts/index.mjs').Command} */
export function command(s, team, changes = {}) {
  const tick = s.tick + 1
  return {matchId:s.matchId, seq:tick, tick, move:xy(), aim:xy(s.attack[team]),
    action:'none', edge:'hold', held:0, sprint:false, shield:false, assist:0, ...changes}
}

/** Compare legal consequences separately from free-form reason strings. */
export function outcome(s, decision) {
  const restart = decision?.restart ?? s.restart
  const type = decision?.type ?? (restart ? 'restart' : 'play')
  return {
    type,
    team:type === 'play' ? null : decision?.team ?? restart?.team ?? null,
    score:[...s.score],
    restart:restart ? {kind:restart.kind, team:restart.team,
      pos:xy(restart.pos.x, restart.pos.z)} : null
  }
}

export const live = {type:'play', team:null, score:[0,0], restart:null}
export const restart = (kind, team, pos) =>
  ({type:'restart', team, score:[0,0], restart:{kind, team, pos}})
export const goal = {type:'goal', team:0, score:[1,0], restart:{kind:'kickoff', team:1, pos:xy()}}
