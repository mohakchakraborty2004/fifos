import { pitch } from '../pitch/index.mjs'
import { effectiveKeeper } from '../contracts/keeper.mjs'
import { flightReader, intercept, diveSpan, reachHeight, GLOVE, SPACING } from './forecast.mjs'

/**
 * @typedef {{team:0|1,playerId:string,targetId?:string|null}} Delivery
 * @typedef {import('../contracts/index.mjs').State & {lastRestart?:{dive?:number}|null,
 *   discipline?:{delivery?:Delivery|null,released?:string|null}}} State
 * @typedef {import('../contracts/index.mjs').Context & {keeperRelease?:import('../contracts/index.mjs').Command}} Context
 * @typedef {import('../contracts/index.mjs').Player & {keeper?:ReturnType<typeof ready>,nextDribbleTick?:number}} Keeper
 */

const {halfLength:LINE, postZ:POST, ballRadius:BALL, ballMass:MASS} = pitch
const {depth:BOX, halfWidth:HALF_BOX} = pitch.penaltyArea
const clamp = (n, lo, hi) => Math.max(lo, Math.min(n, hi))
const length = v => Math.hypot(v.x, v.y, v.z)
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
const unit = (x, z) => {
  const scale = Math.hypot(x, z) || 1
  return {x:x / scale, z:z / scale}
}
const inside = (b, sign) => {
  const depth = LINE + sign * b.x
  return depth >= 0 && depth <= BOX && Math.abs(b.z) <= HALF_BOX
}
const playing = s => ['live', 'extra', 'shootout'].includes(s.phase)
const handling = p => p.attributes.handling / 100
const saves = ['catch', 'parry', 'punch', 'tip']

// Both teams shoot towards +X. B12 owns the kicking order and retakes.
function defendingEnd(s, p) {
  if (s.phase !== 'shootout') return s.attack[p.team]
  return s.shootout?.team === 1-p.team ? -1 : 0
}

// All memory, including the last glove offset from the feet, survives a snapshot.
function ready(p, sign, attempt) {
  return {
    sign, attempt, feet:{...p.pos}, hand:{x:sign * 0.42,y:1.04,z:0}, mode:'set',
    delay:0, tracking:false, recovery:0, dive:0, side:0, penaltySide:0, held:0, touched:-1,
    target:null, committed:null, expected:null, height:1.88
  }
}

function lane(s, p) {
  const b = s.ball.pos
  const dx = b.x - p.pos.x, dz = b.z - p.pos.z
  const d2 = dx * dx + dz * dz
  let screened = false, covered = false
  for (const q of s.players) {
    if (q === p || q.red || d2 < 1) continue
    const t = ((q.pos.x - p.pos.x) * dx + (q.pos.z - p.pos.z) * dz) / d2
    if (t <= 0 || t >= 1) continue
    const gap = Math.hypot(q.pos.x - p.pos.x - t * dx, q.pos.z - p.pos.z - t * dz)
    if (gap < 0.45 && b.y * t + 1.6 * (1 - t) < 1.9) screened = true
    if (gap < 2 && q.team === p.team) covered = true
  }
  return {screened, covered}
}

function position(b, sign, covered, rush) {
  const range = Math.max(0.1, LINE + sign * b.x)
  // The angle bisector divides the goal in the ratio of distances to each post.
  const left = Math.hypot(range, b.z + POST), right = Math.hypot(range, b.z - POST)
  const base = POST * (left - right) / (left + right)
  const step = covered ? 0.1 : 0.17
  const depth = rush ? clamp(range, 0.4, BOX - 1)
    : clamp(step * range + 0.6, 0.45, Math.max(0.45, Math.min(7, range * 0.55)))
  const z = base + (b.z - base) * Math.min(1, depth / range)
  return {x:sign * (depth - LINE), z:clamp(z, -POST + 0.32, POST - 0.32)}
}

function readPlay(s, p, g, dt, path) {
  const {vel:v} = s.ball
  const {screened, covered} = lane(s, p)
  const expected = g.expected
  // The forecast already includes turf bounces. An unmodelled impulse
  // (especially another player's touch) costs a fresh reaction.
  const changed = expected && Math.hypot(v.x-expected.x,v.y-expected.y,v.z-expected.z) > 2
  g.expected = path?.nextVelocity ?? null
  g.recovery = Math.max(0, g.recovery - dt)
  const touch = s.lastTouch
  if (touch?.playerId === p.id && saves.includes(touch.kind) && touch.tick > g.touched) {
    g.touched = touch.tick
    g.recovery = g.dive ? 0.38 : 0.14
    g.dive = 0
  }
  // C12 confirms a penalty after this planner runs. Take its world-Z
  // choice once, even if selection has moved to an outfielder by now.
  const kick = s.lastRestart
  if (!s.restart && kick?.kind === 'penalty' && kick.team !== p.team &&
      kick.tick === s.tick-1 && kick.dive) {
    g.penaltySide = Math.sign(kick.dive)
  }
  const reaction = 0.25 - 0.12*handling(p) + 0.1*(1-p.balance) + (screened ? 0.12 : 0)
  const delay = !g.tracking || changed ? reaction : g.delay
  const target = g.recovery ? null : intercept(path,p,g,g.height,Math.max(delay,p.recovery))
  g.target = target && {x:target.x,y:target.y,z:target.z,t:target.t}
  const threat = !!target
  if (threat && (!g.tracking || changed)) {
    const wrongFoot = (target.z - p.pos.z) * p.vel.z < -0.5
    const plant = Math.abs(Math.sin(2 * Math.PI * p.stride)) * Math.min(1, Math.hypot(p.vel.x,p.vel.z) / 3)
    g.delay = reaction + 0.05 * plant + (wrongFoot ? 0.15 : 0)
  }
  g.tracking = threat
  g.delay = Math.max(0, g.delay - dt)
  if (g.dive > 0) {
    g.dive = Math.max(0, g.dive - dt)
    if (!g.dive) g.recovery = 0.42
  }
  const active = threat && !g.delay && !g.recovery && p.recovery <= 0
  if (!g.dive) {
    g.committed = null
    // A rebound is a new read. Never replay a choice from lastRestart.
    if (g.penaltySide && (!threat || changed || g.recovery)) {
      g.penaltySide = 0
      g.side = 0
    }
  }
  const lateral = target ? target.z-p.pos.z : 0
  // Allow for the push-off, current hand position and travel to full stretch.
  const travel = target ? Math.hypot(lateral-g.hand.z,target.y-g.hand.y) : 0
  const lead = clamp(0.14+travel/7.5,0.23,0.36)
  // A rebound can already be past its closest approach. Keep the current
  // glove sweep, but only launch a new dive for a future intercept.
  const autoDive = target && !target.wide && target.t < lead && Math.abs(lateral) > 0.85 && target.y < 2.8
  if (active && !g.dive && target.t > 0 && (g.penaltySide || autoDive)) {
    g.side = g.penaltySide || Math.sign(lateral)
    // The flight prediction remains truthful even on a wrong guess. Aim
    // the gloves down the chosen side, with the same finite reach either way.
    const z = lateral*g.side > 0 ? target.z : p.pos.z+g.side*diveSpan(g.height,target.y,0.42)
    g.committed = {z,y:target.y}
    g.dive = 0.48
  }
  g.mode = g.recovery ? 'recover' : g.dive ? 'dive' : active ? 'reach' : 'set'
  return {target, covered, active}
}

const SHORT_SPEED = 13, SHORT_RISE = 4

// Only test pressure already at the hand. The launch uses world velocity
// from the actual ball centre. Feet have moved one tick ahead of that centre.
// C05 still plans every contact and B02 decides if and when it occurs.
/** @param {State} s @param {Context} ctx @param {Keeper} p
 * @param {import('../contracts/index.mjs').V2} aim @param {boolean} [backup] */
function crowded(s, ctx, p, aim, backup = false) {
  const b = s.ball.pos
  for (const q of s.players) {
    if (q.red || q === p || (!backup && q.team === p.team)) continue
    const x = q.pos.x - q.vel.x*ctx.dt - b.x
    const z = q.pos.z - q.vel.z*ctx.dt - b.z
    if (x*x + z*z > 1) continue
    const vx = SHORT_SPEED*aim.x - q.vel.x
    const vz = SHORT_SPEED*aim.z - q.vel.z
    const club = ctx.clubs.find(c => c.id === s.clubs[q.team])
    const h = club?.players.find(m => m.id === q.id)?.height ?? 1.8
    let overlap = false, entering = true
    for (const [y,r] of [[0.55*h-b.y,0.25],[0.75*h-b.y,0.24]]) {
      if (x*x+y*y+z*z > (r+BALL)**2) continue
      overlap = true
      const closing = x*vx + z*vz + y*SHORT_RISE
      if (backup && closing >= -0.01) return true
      if (closing <= 0.1) entering = false
    }
    // Require unambiguous approach for the original. If the ball is already
    // touching a torso, the alternative must separate in three dimensions.
    if (!backup && overlap && entering) return true
    // Also leave room for nearby players outside the initial contact.
    if (backup && !overlap && x*vx + z*vz > 0 &&
        Math.abs(x*vz-z*vx) < 0.4*Math.hypot(vx,vz)) return true
  }
  return false
}

/** @param {State} s @param {Keeper} p @param {number} sign
 * @param {{ctx:Context,original:import('../contracts/index.mjs').V2}} [retry] */
function outlet(s, p, sign, retry) {
  const original = retry?.original
  let best = 0, aim = original ?? {x:sign,z:0}
  for (const q of s.players) {
    if (q.red || q.team !== p.team || q === p) continue
    const dx = q.pos.x - p.pos.x, dz = q.pos.z - p.pos.z
    const range = Math.hypot(dx,dz)
    if (dx * sign < 3 || range > 32) continue
    let space = 8
    for (const rival of s.players) {
      if (!rival.red && rival.team !== p.team) space = Math.min(space, distance(q.pos,rival.pos))
    }
    const score = space - Math.abs(16 - range) * 0.2
    if (score > best) {
      const direction = unit(dx,dz)
      if (retry && crowded(s,retry.ctx,p,direction,true)) continue
      best = score
      aim = direction
    }
  }
  return aim
}

/**
 * Run before movement. Preserve inputs except during a committed penalty dive.
 * @param {State} s
 * @param {Context} ctx
 */
export function planKeepers(s, ctx) {
  const project = flightReader(s,ctx.dt)
  // Resolve once per team. A stand-in retains the outfielder's height and
  // handling, and loses the role as soon as a natural keeper enters.
  const ids = [effectiveKeeper(s,0)?.id,effectiveKeeper(s,1)?.id]
  for (const player of s.players) {
    if (player.id !== ids[player.team]) {
      delete player.keeper
      continue
    }
    const p = /** @type {Keeper} */ (player)
    const sign = defendingEnd(s,p)
    const shootout = s.phase === 'shootout'
    const attempt = shootout ? s.shootout?.attempt ?? 1 : 0
    if (!sign || !playing(s)) {
      delete p.keeper
      continue
    }
    // A shootout retake keeps the same attempt number.
    if (!p.keeper || p.keeper.sign !== sign || p.keeper.attempt !== attempt || s.restart?.kind === 'penalty') {
      p.keeper = ready(p,sign,attempt)
    }
    const g = p.keeper
    g.feet = {...p.pos}
    const held = s.ball.heldBy === p.id
    g.held = held ? g.held + ctx.dt : 0
    const club = ctx.clubs.find(c => c.id === s.clubs[p.team])
    g.height = club?.players.find(q => q.id === p.id)?.height ?? 1.88
    const last = s.lastTouch
    const call = ctx.commands[s.selected[p.team]]
    const rush = !shootout && call?.action === 'rush' && call.edge !== 'release' && !s.ball.heldBy
    const dribble = s.phase === 'live' && !s.restart && !s.ball.heldBy &&
      s.possession === p.team && last?.team === p.team && last.kind === 'dribble' &&
      last.deliberate && !last.save
    const onFoot = dribble && last.playerId === p.id
    const b = s.ball.pos, v = s.ball.vel
    const projection = onFoot ? null : project(p)
    // Let a teammate settle the ball instead of chasing their trap. Resume
    // normal positioning across the full stationary forecast range. Keep
    // tracking even a slow roll towards the goal mouth.
    const settled = projection && dribble && !rush && !g.dive && !g.penaltySide &&
      b.y <= BALL && length(v) < 0.35 && (sign*v.x >= 0 || Math.abs(b.z) > POST+BALL) &&
      // Check the outer limits of foot control too, in case the carrier has left.
      s.players.some(q => q.id === last.playerId && q.team === p.team && !q.red &&
        q.recovery <= 0 && distance(q.pos,b) <= 1.02 && distance(q.vel,v) <= 3.5)
    const {target, covered, active} = readPlay(s,p,g,ctx.dt,settled ? null : projection)
    if (g.penaltySide) {
      // Continue the line step through push-off. B03 retains control of
      // acceleration and travel, including when a connected seat is idle.
      // C12 may have stepped all the way to the post before the kick.
      // Leave room to brake at B03's base deceleration of 9 m/s².
      const speed = Math.abs(p.vel.z)
      const space = POST-pitch.postRadius-GLOVE-p.pos.z*g.penaltySide
      const step = space > speed*ctx.dt+speed*speed/18 ? g.penaltySide : 0
      ctx.commands[p.id] = {
        matchId:s.matchId, tick:s.tick, seq:s.tick, move:{x:0,z:step}, aim:{x:sign,z:0},
        action:'contain', edge:'hold', held:0, sprint:false, shield:false, assist:0
      }
      continue
    }
    if (ctx.commands[p.id] || s.restart?.takerId === p.id) continue
    // After a confirmed trap, plant through C03's stride delay instead of
    // carrying the ball back to the defensive set point. C04 still has to
    // reach the loose ball and B02 must confirm the strike.
    if (onFoot && !g.dive && !g.recovery && p.recovery <= 0) {
      const kick = s.tick >= (p.nextDribbleTick ?? last.tick + Math.ceil(0.18/ctx.dt))
      const pressed = kick && s.players.some(q => q.team !== p.team && !q.red && distance(q.pos,b) < 4)
      ctx.commands[p.id] = {
        matchId:s.matchId, tick:s.tick, seq:s.tick, move:{x:0,z:0},
        aim:kick ? outlet(s,p,sign) : unit(b.x-p.pos.x,b.z-p.pos.z),
        action:kick ? (pressed ? 'loft' : 'pass') : 'contain',
        edge:kick ? 'release' : 'hold', held:kick ? (pressed ? 0.65 : 0.5) : 0,
        sprint:false, shield:false, assist:1
      }
      continue
    }
    let dest = position(b, sign, covered, rush)
    if (rush) dest.z = clamp(b.z, -HALF_BOX + 1, HALF_BOX - 1)
    if (held || g.recovery || (g.tracking && !active && !rush)) dest = p.pos
    else if (shootout && !g.tracking) dest = {x:LINE, z:0}
    else if (g.dive) dest = {x:p.pos.x, z:p.pos.z+g.side}
    else if (active) {
      // Drop under a lob. Set the feet for a shot, shuffle across its line.
      const back = target.drop ? sign * (0.25 - LINE) : p.pos.x
      dest = {x:back, z:target.z}
      if (target.y < 0.55 && length(s.ball.vel) < 4 && inside(b,sign)) {
        dest.x = sign * Math.max(-LINE + 0.2, sign * target.x - 0.65)
      }
    }
    const dx = dest.x - p.pos.x, dz = dest.z - p.pos.z
    const gap = Math.hypot(dx,dz)
    const scale = gap < 0.09 ? 0 : 1 / Math.max(1.3, gap)
    let move = {x:dx*scale,z:dz*scale}
    let aim = held ? outlet(s,p,sign) : unit(b.x-p.pos.x,b.z-p.pos.z)
    if (settled && !g.recovery && p.recovery <= 0 && distance(p.pos,b) <= 1.25) {
      // A return step can dribble a teammate's ball while still braking.
      // Let the planted foot clear it before stepping back into position.
      const away = unit(p.pos.x-b.x,p.pos.z-b.z)
      const closing = -(p.vel.x*away.x + p.vel.z*away.z)
      const facing = p.facing.x*away.x + p.facing.z*away.z
      if (closing < 0.5 || facing > 0) aim = away
      if (closing > 0 || facing < 0.8 || dx*away.x + dz*away.z <= 0) move = {x:0,z:0}
    }
    const release = !shootout && held && g.held >= 1.4
    ctx.commands[p.id] = {
      matchId:s.matchId, tick:s.tick, seq:s.tick, move, aim,
      action:release ? 'pass' : rush ? 'rush' : gap < 3 ? 'contain' : 'none',
      edge:release ? 'release' : 'hold', held:g.held, sprint:gap > 3 || rush || !!g.dive,
      shield:false, assist:0
    }
    // Private to this tick. A replacement human command always takes precedence.
    if (release) ctx.keeperRelease = ctx.commands[p.id]
  }
}

// Limit the paired gloves both by extension from the feet and by travel per
// tick. An outstretched dive trades height for lateral reach.
function reach(p, g, ball, height, dt) {
  const h = g.hand
  const diving = g.mode === 'dive'
  let x = 0.42 * g.sign, y = 1.04, z = 0
  if (diving || g.mode === 'reach') {
    const target = diving ? g.committed : g.target
    const extent = diving ? diveSpan(height,target.y,x) : 0.82
    z = diving ? g.side * clamp((target.z - p.pos.z) * g.side, 0.8, extent)
      : clamp(target.z - p.pos.z, -extent, extent)
    const maxY = reachHeight(height,z,x)
    y = clamp(target.y, GLOVE, maxY)
    if (!diving && y < 0.55 && length(ball.vel) < 10) x = 0.72 * g.sign
  }
  const step = (diving ? 7.5 : 6) * (0.75 + 0.25*p.balance) * dt
  const scale = step / Math.max(step, Math.hypot(x-h.x, y-h.y, z-h.z))
  return {x:h.x + (x-h.x)*scale, y:h.y + (y-h.y)*scale, z:h.z + (z-h.z)*scale}
}

// First intersection of two moving spheres over the tick. B02 rechecks
// against the actual flight, including intervening touches, before any save.
function sweep(ball, start, vel, dt) {
  const x = ball.pos.x - start.x, y = ball.pos.y - start.y, z = ball.pos.z - start.z
  const dx = (ball.vel.x - vel.x)*dt, dy = (ball.vel.y - vel.y)*dt, dz = (ball.vel.z - vel.z)*dt
  const c = x*x + y*y + z*z - (BALL + GLOVE)**2
  if (c <= 0) return 0
  const a = dx*dx + dy*dy + dz*dz
  const b = x*dx + y*dy + z*dz
  const discriminant = b*b - a*c
  if (b >= 0 || discriminant < 0) return Infinity
  return c / (-b + Math.sqrt(discriminant))
}

function response(s, p, g, pos) {
  const {vel:v, spin} = s.ball
  const pace = length(v)
  const stretch = distance(pos,p.pos)
  const grip = 8 + 11 * handling(p) + 2 * p.balance - length(spin)*0.065
    - Math.max(0, stretch - 0.65)*5 - (s.settings.weather === 'dry' ? 0 : 2)
  const tip = pos.y > 2.1 && (pace > 10 || stretch > 1)
  const punch = pos.y > 1.55 && Math.abs(v.z) > Math.abs(v.x) && pace > 9
  const secure = g.mode !== 'set' && pace <= grip && stretch < 1.6
  const kind = tip ? 'tip' : punch ? 'punch' : secure ? 'catch' : 'parry'
  const side = Math.sign(pos.z) || Math.sign(v.z) || 1
  // A cushioning catch arrests the ball. A deflection sheds speed, retaining
  // a lateral component to keep rebounds live and away from the middle.
  const speed = kind === 'catch' ? 0 : punch ? 12 : Math.min(13, pace*0.42)
  const out = tip ? {x:g.sign*0.2, y:0.93, z:side*0.28}
    : punch ? {x:g.sign*0.84, y:0.38, z:side*0.38} : {x:g.sign*0.57,y:0.22,z:side*0.78}
  const impulse = {x:(out.x*speed-v.x)*MASS, y:(out.y*speed-v.y)*MASS, z:(out.z*speed-v.z)*MASS}
  return {kind, impulse}
}

function distribute(s, ctx, p, g) {
  const cmd = ctx.commands[p.id]
  const requested = cmd?.edge === 'release' && ['pass','through','driven','loft','cross','shot'].includes(cmd.action)
  if (!requested && g.held < 5) return
  let aim = requested && Math.hypot(cmd.aim.x,cmd.aim.z) > 0.1
    ? unit(cmd.aim.x,cmd.aim.z) : outlet(s,p,g.sign)
  const long = requested && ['loft','cross','shot','driven'].includes(cmd.action)
  const speed = long ? 18 : SHORT_SPEED
  // At timeout, only a fully neutral command leaves the choice to the keeper.
  // A carried move or an unfinished wind-up still keeps the original path.
  const idle = cmd?.action === 'none' && cmd.edge === 'hold' && !cmd.held &&
    !cmd.sprint && !cmd.shield && !cmd.move.x && !cmd.move.z && !cmd.aim.x && !cmd.aim.z
  const automatic = requested && cmd === ctx.keeperRelease
  if (!long && (automatic || idle) && s.phase === 'live' && !s.restart &&
      crowded(s,ctx,p,aim)) aim = outlet(s,p,g.sign,{ctx,original:aim})
  const {pos,vel:v} = s.ball
  s.ball.heldBy = null
  g.recovery = 0.4
  ctx.contacts.push({
    playerId:p.id, team:p.team, id:`${p.id}:throw:${s.tick}`, kind:'throw',
    deliberate:true, save:false, t:0, pos:{...pos}, radius:GLOVE, vel:{x:aim.x*speed,y:0,z:aim.z*speed},
    impulse:{x:(aim.x*speed-v.x)*MASS,y:((long ? 7 : SHORT_RISE)-v.y)*MASS,z:(aim.z*speed-v.z)*MASS},
    spin:{x:0,y:0,z:0}
  })
}

/**
 * Run after movement, before stepBall. Only ball physics may confirm a save,
 * attach a catch, advance the ball or record a touch.
 * @param {State} s
 * @param {Context} ctx
 */
export function keeperContacts(s, ctx) {
  if (!playing(s)) return
  for (const player of s.players) {
    const p = /** @type {Keeper} */ (player)
    // A cached pose alone never authorizes handling or distribution.
    if (!p.keeper || p.keeper.sign !== defendingEnd(s,p) || effectiveKeeper(s,p.team)?.id !== p.id) continue
    const g = p.keeper
    if (s.ball.heldBy) {
      if (s.ball.heldBy === p.id) {
        if (s.phase !== 'shootout') distribute(s,ctx,p,g)
        return
      }
      continue
    }
    const old = g.hand
    g.hand = reach(p,g,s.ball,g.height,ctx.dt)
    if (g.recovery || p.recovery > 0) continue
    const last = s.lastTouch
    // Keep feet available for a teammate's deliberate kick or throw-in.
    if (last?.team === p.team && last.deliberate && !last.save && last.kind !== 'header') continue
    // An incidental keeper touch replaces lastTouch without lifting C10's
    // restriction. Only confirmed play can clear the delivery or release.
    if (s.phase === 'live') {
      const from = s.discipline?.delivery
      if (s.discipline?.released === p.id || (from?.team === p.team && from.playerId !== p.id &&
          (!from.targetId || from.targetId === p.id))) continue
    }
    const start = {x:g.feet.x + old.x, y:old.y, z:g.feet.z + old.z}
    const vel = {
      x:(p.pos.x + g.hand.x - start.x) / ctx.dt, y:(g.hand.y - old.y) / ctx.dt,
      z:(p.pos.z + g.hand.z - start.z) / ctx.dt
    }
    // A single ball cannot trigger two impulses from the paired hands.
    let first = Infinity, side = 0
    // If both palms meet at the same instant, prefer the leading hand.
    const lead = (Math.sign(g.hand.z) || 1)*SPACING
    for (const offset of [lead, -lead]) {
      const t = sweep(s.ball,{...start,z:start.z + offset},vel,ctx.dt)
      if (t < first - 1e-9) {
        first = t
        side = offset
      }
    }
    if (first > 1) continue
    const time = first * ctx.dt
    const b = s.ball.pos, v = s.ball.vel
    if (!inside({x:b.x + v.x*time, z:b.z + v.z*time}, g.sign)) continue
    const pos = {x:start.x + vel.x*time, y:start.y + vel.y*time, z:start.z + side + vel.z*time}
    const {kind, impulse} = response(s,p,g,pos)
    const contact = {
      playerId:p.id, team:p.team, id:`${p.id}:glove:${s.tick}`, kind, t:first,
      pos, radius:GLOVE, vel, impulse, spin:{x:0,y:0,z:0}, save:true, deliberate:false
    }
    ctx.contacts.push(contact)
  }
}
