import { effectiveKeeper } from '../contracts/keeper.mjs'
import { pitch } from '../pitch/index.mjs'
import { available, clamp, distance } from './placement.mjs'

const strikes = new Set(['pass','driven','through','loft','cross','cutback','oneTwo',
  'shot','placed','power','chip','volley','header'])
const lofts = new Set(['loft','cross','chip'])
const shots = new Set(['shot','placed','power','chip','volley','header'])
const power = held => clamp(held/0.85,0,1)

/** A fallback direction for a neutral stick, shared by AI and human commands. */
function direction(r,cmd,sign) {
  let {x,z} = cmd.aim
  if (!Math.hypot(x,z)) {
    x = sign
    if (r.kind === 'kickoff') x = -sign
    if (r.kind === 'corner') x = -sign*0.3
    if (r.kind === 'throw' || r.kind === 'corner') z = -Math.sign(r.pos.z)
  }
  if (r.kind === 'throw') z = -Math.sign(r.pos.z)*Math.max(Math.abs(z),0.25)
  if (r.kind === 'penalty') {
    // Use the full stick width for near-post aiming with room to miss wide.
    x = sign
    z = clamp(z,-1,1)*0.38
  }
  const length = Math.hypot(x,z)
  return {x:x/length,z:z/length}
}

/**
 * Resolve the current keeper again before movement. A receiver can take
 * over in goal while a run is pending, including across a restore.
 * @param {import('./index.mjs').State} s
 * @param {import('./index.mjs').PendingRestart} r
 * @returns {(p: import('../contracts/index.mjs').Player) => boolean}
 */
function receiverFilter(s,r) {
  const keeperId = effectiveKeeper(s,r.team)?.id
  return p => p.team === r.team && p.id !== r.takerId && p.position !== 'GK' &&
    p.id !== keeperId && available(s,p)
}

function startRun(s,r,aim) {
  const eligible = receiverFilter(s,r)
  let best = Infinity
  for (const p of s.players) {
    if (!eligible(p)) continue
    const d = distance(p.pos,r.pos) || 1
    const alignment = ((p.pos.x-r.pos.x)*aim.x+(p.pos.z-r.pos.z)*aim.z)/d
    const cost = d-20*alignment
    if (cost < best) {
      best = cost
      r.run = {playerId:p.id,aim,until:s.tick+90}
      s.nextSelected[r.team] = p.id
    }
  }
}

/** Before movement, supply a run to an uncommanded receiver. */
export function receiverRun(s,r,ctx) {
  if (!r.run) return
  const {playerId,aim,until} = r.run
  const eligible = receiverFilter(s,r)
  if (s.tick >= until || !s.players.some(p => p.id === playerId && eligible(p))) {
    delete r.run
    return
  }
  if (!ctx.commands[playerId]) {
    ctx.commands[playerId] = { tick:s.tick,seq:s.tick,matchId:s.matchId,move:{...aim},
      aim:{...aim},action:'none',edge:'hold',held:0,sprint:true,shield:false,assist:0 }
  }
}

/** Lateral steps only before contact. The keeper planner owns dives and saves. */
export function keeperInput(s,r,ctx) {
  const cmd = ctx.commands[r.keeperId] ?? ctx.commands[s.selected[1-r.team]]
  s.selected[1-r.team] = r.keeperId
  if (!cmd || cmd.tick !== s.tick || cmd.matchId !== s.matchId) return
  // B04 samples direction again on hold and release, often after key-up.
  // Keep the first nonzero commitment on this penalty until explicit cancel.
  if (!r.dive && (cmd.action === 'rush' || cmd.action === 'tackle')) {
    r.dive = Math.sign(cmd.aim.z || cmd.move.z)
  } else if (cmd.action === 'cancel') delete r.dive
  // Zero keeps the save automatic and still allows manual steps along the line.
  const lateral = r.dive ? r.dive*6 : clamp(cmd.move.z,-1,1)*4
  r.keeperZ = clamp(r.keeperZ+lateral*ctx.dt,-3.55,3.55)
}

// C07 fills every unassigned outfield slot. C08 intentionally skips keepers
// taking restarts. A neutral command still reserves the keeper for a human.
// A delay signal leaves the kick playable until executeRestart checks expiry.
function keeperFallback(s,r,sign,ctx) {
  if (s.tick-r.preparedTick < 60 || r.charge) return null
  const side = s.players.filter(p => p.team === r.team && !p.red)
  if (!side.some(p => p.id === r.takerId && p.position === 'GK')) return null
  const field = side.filter(p => p.position !== 'GK')
  if (!field.length || !field.every(p => ctx.commands[p.id])) return null
  const penalty = r.kind === 'penalty'
  return {action:penalty ? 'shot' : 'loft',power:0.65,curl:0,
    aim:direction(r,{aim:{x:sign,z:penalty ? 0.62 : -r.pos.z/35}},sign)}
}

/** A tap is a short release. Missing packets cannot commit a wind-up. */
export function intent(s,r,sign,ctx) {
  const cmd = ctx.commands[r.takerId]
  if (!cmd) return keeperFallback(s,r,sign,ctx)
  if (cmd.matchId !== s.matchId || cmd.tick !== s.tick) return null
  // A real first input can also have seq 0. Only an unvalidated neutral
  // with that sequence represents a sampling gap.
  if (!ctx.authoritativeHeld && cmd.action === 'none' && cmd.seq === 0) return null
  if (cmd.action === 'cancel' || cmd.action === 'none') {
    delete r.charge
    return null
  }
  // A penalty has no receiver run. Ignore Q before it can clear a shot
  // charge or publish the taker's aim through the runner's command.
  if (r.kind === 'penalty' && cmd.action === 'run') return null
  // A dropped release can leave a charge even when the next press is identical.
  if (cmd.edge === 'press') delete r.charge
  const aim = direction(r,cmd,sign)
  if (cmd.action === 'run' && cmd.edge === 'press') startRun(s,r,aim)
  if (!strikes.has(cmd.action)) return null
  // A ball set on the turf is struck with the foot. Physics and keeper
  // handling both use the contact kind produced from this charge.
  const aerial = cmd.action === 'header' || cmd.action === 'volley'
  const action = aerial && s.ball.pos.y <= pitch.ballRadius ? 'shot' : cmd.action
  // B04 reports elapsed time even on coalesced holds. A shorter sample
  // can be the first evidence of a new press after rejected edges.
  // A host-timed zero is a tap. Only offline untimed releases can borrow
  // a matching charge from an earlier sample.
  const held = !ctx.authoritativeHeld && cmd.edge === 'release' && cmd.held === 0 && r.charge?.action === action
    ? r.charge.held : cmd.held
  r.charge = {action,aim,held,power:power(held),
    curl:clamp(cmd.move.z*sign,-1,1)*(cmd.shield ? 55 : 28)}
  return cmd.edge === 'release' ? r.charge : null
}

/** Impulse in N s for a stationary 430 g ball. Physics writes the actual touch. */
export function contact(s,r,input) {
  const {action,aim,power:p,curl} = input
  const throwing = r.kind === 'throw'
  // Pass controls take a shot from the penalty mark. Keep the input action
  // for driven speed, loft and spin while reporting the strike to physics.
  const kind = r.kind === 'penalty' && !shots.has(action) ? 'shot' : action
  const shot = shots.has(kind)
  const loft = lofts.has(action)
  let speed = shot ? 17+16*p : 7+15*p
  let rise = shot ? 1+5*p : 0.15
  if (action === 'driven' || action === 'power') speed += 3
  if (loft) {
    speed = 11+14*p
    rise = 5+7*p
  }
  if (throwing) {
    speed = 6+10*p
    rise = 2.4+5*p
  }
  // Meet the ball on the striking side, with 3 mm overlap for contact tolerance.
  const gap = pitch.ballRadius + 0.1 - 0.003
  const pos = {x:s.ball.pos.x-aim.x*gap,y:s.ball.pos.y,z:s.ball.pos.z-aim.z*gap}
  const velocity = {x:speed*aim.x,y:rise,z:speed*aim.z}
  const mass = pitch.ballMass
  return {
    id:s.matchId+':restart:'+s.tick+':'+r.takerId, playerId:r.takerId, team:r.team,
    // Match C04's action vocabulary so its planner skips already committed strikes.
    kind:throwing ? 'throw' : kind,t:0,pos,radius:0.1,
    vel:{x:velocity.x*0.65,y:rise*0.65,z:velocity.z*0.65},
    impulse:{x:mass*velocity.x,y:mass*rise,z:mass*velocity.z},
    spin:{x:0,y:throwing ? 0 : curl,z:loft ? -12*aim.x : 0}
  }
}
