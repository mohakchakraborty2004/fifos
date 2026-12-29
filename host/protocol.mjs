const actions = new Set([
  'none', 'pass', 'driven', 'through', 'loft', 'cross', 'cutback', 'oneTwo',
  'shot', 'placed', 'power', 'chip', 'volley', 'header', 'tackle', 'slide',
  'shoulder', 'contain', 'rush', 'switch', 'run', 'cancel'
])

const fields = {
  create: ['nickname'], join: ['code', 'nickname'], resume: ['token'], resumed: ['resumeId'],
  choose: ['clubId'], settings: ['settings'], ready: ['ready'],
  loaded: ['matchId'], input: ['command'], ping: ['time'],
  swap: [], pause: [], rematch: [], changeTeams: [], leave: [], forfeit: [], skip: []
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const only = (value, names) => object(value) && Object.keys(value).every(key => names.includes(key))
const between = (n, low, high) => Number.isFinite(n) && low <= n && n <= high

/** Only deliberate protocol errors are safe to echo. */
export class Rejection extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

export function check(ok, code = 'INVALID_MESSAGE', message = 'Check the message fields.') {
  if (!ok) throw new Rejection(code, message)
}

/** Parse v1 text frames. Tactics have a variable payload validated against the seat later. */
export function parse(data, binary) {
  check(!binary && data.length <= 8192)
  const msg = JSON.parse(data.toString())
  check(object(msg) && msg.v === 1, 'INCOMPATIBLE_VERSION', 'Reload the v1 client.')
  check(typeof msg.type === 'string')
  if (msg.type !== 'tactics') {
    check(Object.hasOwn(fields, msg.type) && only(msg, ['v', 'type', ...fields[msg.type]]))
  }
  return msg
}

export function settingsPatch(patch, shortHalves) {
  check(only(patch, ['halfSeconds', 'knockout', 'weather', 'stadium']))
  if ('halfSeconds' in patch) {
    check(Number.isInteger(patch.halfSeconds) && between(patch.halfSeconds, shortHalves ? 1 : 60, 3600))
  }
  if ('knockout' in patch) check(typeof patch.knockout === 'boolean')
  if ('stadium' in patch) check(patch.stadium === 'Harbour')
  if ('weather' in patch) {
    check(typeof patch.weather === 'string' && /^[\p{L}\d][\p{L}\d .'-]{0,47}$/u.test(patch.weather))
  }
  return patch
}

function vector(v) {
  return only(v, ['x', 'z']) && between(v.x, -1, 1) && between(v.z, -1, 1)
}

/** Validate the entire command, including nested objects, before putting it on a seat's queue. */
export function validateInput(c, state, lastSeq, lastTick) {
  check(object(c) && c.matchId === state.matchId, 'STALE_MATCH', 'Use the current match ID.')
  check(Number.isSafeInteger(c.seq) && c.seq > lastSeq, 'STALE_SEQ', 'Send a newer input.')
  check(Number.isSafeInteger(c.tick) && c.tick >= lastTick && Math.abs(state.tick - c.tick) <= 120,
    'STALE_TICK', 'Sync to the latest snapshot.')
  check(only(c, ['tick', 'seq', 'matchId', 'move', 'aim', 'action', 'edge', 'held', 'sprint', 'shield', 'assist'])
    && vector(c.move) && vector(c.aim) && actions.has(c.action)
    && ['press', 'release', 'hold'].includes(c.edge) && between(c.held, 0, 60)
    && typeof c.sprint === 'boolean' && typeof c.shield === 'boolean' && between(c.assist, 0, 1),
  'INVALID_INPUT', 'Send only a v1 command for your own controls.')
}

/** Check transport shape and seat ownership. The simulation enforces stoppage rules. */
export function tactics(msg, matchId, lastSeq, club, state, seat) {
  check(msg.matchId === matchId, 'STALE_MATCH', 'Use the current match ID.')
  check(Number.isSafeInteger(msg.seq) && msg.seq > lastSeq, 'STALE_SEQ', 'Send a newer tactics update.')
  const base = ['v', 'type', 'matchId', 'seq']
  const own = id => club.players.find(p => p.id === id)
  if (state && 'outId' in msg) {
    check(only(msg, [...base, 'outId', 'inId']) && msg.outId !== msg.inId &&
      state.players.some(p => p.team === seat && p.id === msg.outId) && own(msg.inId),
    'INVALID_SUB', 'Choose players from your own club.')
    return
  }
  check(only(msg, [...base, 'formation', 'width', ...(!state ? ['xi'] : [])]) &&
    typeof msg.formation === 'string' && /^\d(-\d){1,4}$/.test(msg.formation) &&
    msg.formation.split('-').reduce((n, d) => n + Number(d), 0) === 10 && ['narrow', 'compact', 'balanced', 'wide'].includes(msg.width))
  if (state) return
  const { xi, formation, width } = msg
  check(Array.isArray(xi) && xi.length === 11 && new Set(xi).size === 11 &&
    xi.every((id, i) => own(id) && (own(id).position === 'GK') === (i === 0)),
  'INVALID_LINEUP', 'Select eleven different players with one goalkeeper first.')
  return { xi, formation, width }
}

// Elapsed milliseconds only. Wall clock corrections must never refill or
// freeze an input budget, even if a player reconnects during the correction.
export const elapsedMs = () => performance.now()

/** Token bucket with limited headroom for packet bunching. */
export function limiter(rate, burst, clock = elapsedMs) {
  let credit = burst
  let then = clock()
  return () => {
    const now = Math.max(then, clock())
    credit = Math.min(burst, credit + (now - then) * rate / 1000)
    then = now
    check(credit >= 1, 'RATE_LIMITED', 'Slow down and retry.')
    credit--
  }
}
