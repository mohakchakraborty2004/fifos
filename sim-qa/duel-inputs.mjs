import {command,xy} from './support.mjs'

// Field axes. Keep every input independent of the animation and match outcome.
const routes = {
  inside: {dir:-1,cut:136,angle:1.8,release:145,aim:-.63,defender:'VGR-ven'},
  outside: {dir:1,cut:128,angle:2.4,release:157,aim:-.64,defender:'VGR-hal'},
  fall: {cut:98,defender:'VGR-ven'},
  loss: {dir:-1,cut:124,angle:1.8,release:157,aim:-.63,defender:'VGR-ven'}
}
// Shift only the change of direction and its sprint. The pass, shot charge,
// release, assist, seed and all ticks outside the affected range stay fixed.
for (const name of ['loss','outside']) {
  routes[name+'-late'] = {...routes[name],cut:routes[name].cut+2}
}

function controls(s,{dir,cut,angle,release,aim}) {
  const t = s.tick+1
  if (!release && t>=cut) {
    const charge = t<120
    return command(s,0,{move:charge?xy(Math.cos(-2.8),Math.sin(-2.8)):xy(),sprint:charge})
  }
  const through = t>=3 && t<=45
  const strike = t>=release-42 && t<=release
  const end = through ? 45 : release
  const radians = through ? Math.PI/3 : aim
  let move = xy()
  if (t>=19 && t<=45) move = xy(.25,.4)
  if (t>=109 && t<cut) move = xy(.6,.8*dir)
  if (t>=cut && t<cut+20) move = xy(Math.cos(angle),-dir*Math.sin(angle))
  if (t>=cut+20 && t<=180) move = xy(1)
  return command(s,0,{move,assist:.5,sprint:t>=cut && t<=cut+8,
    aim:through || strike ? xy(Math.cos(radians),Math.sin(radians)) : xy(),
    ...(through || strike ? {action:through?'through':'shot',
      edge:t===end ? 'release' : t===end-42 ? 'press' : 'hold',
      held:Math.min(42,t-end+43)/60} : {})})
}

/** One-seat practice, all 22 players. Observe the mutable state synchronously.
 * @param {number} seed
 * @param {'inside'|'outside'|'loss'|'fall'|'loss-late'|'outside-late'} route
 * @param {(command:object,state:object)=>void} [record]
 */
export async function playDuel(seed=42,route='inside',record) {
  if (!Object.hasOwn(routes,route)) throw new RangeError('Unknown duel route '+route)
  const {createPractice} = await import('../integration/practice.mjs')
  const drill = createPractice({seed})
  const s = drill.getState()
  const plan = routes[route]
  const defender = s.players.find(p=>p.id===plan.defender)
  const attacker = s.players.find(p=>p.id==='CBA-orl')
  const keeper = s.players.find(p=>p.id==='VGR-ave')
  const events = []
  const phases = [], impacts = []
  let closest, recovery, recovered, dive
  // Include enough post-goal ticks to feed the actual C16 replay.
  while (s.tick<330) {
    const input = controls(s,plan)
    drill.step(input)
    record?.(input,s)
    const t = s.tick
    for (const e of s.events) if (e.tick===t) events.push(structuredClone(e))
    if (s.phase!==phases.at(-1)?.phase) phases.push({tick:t,phase:s.phase})
    for (const p of [attacker,defender]) {
      if (p.impact?.tick===t) impacts.push({playerId:p.id,...p.impact})
    }
    if (t>=109 && t<=186) {
      const distance = Math.hypot(attacker.pos.x-defender.pos.x,attacker.pos.z-defender.pos.z)
      if (!closest || distance<closest.distance) closest = {tick:t,distance}
      if (defender.recovery>0) recovery ??= t
      else if (recovery) recovered ??= t
    }
    if (keeper.keeper?.mode==='dive') dive ??= t
  }
  return {seed,route,attacker:attacker.id,defender:defender.id,cut:plan.cut,release:plan.release,
    closest,recovery,recovered,dive,phases,impacts,events,score:[...s.score]}
}
