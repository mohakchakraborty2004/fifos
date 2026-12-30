import { pitch, restartPosition } from '../pitch/index.mjs'
import { effectiveKeeper } from '../contracts/keeper.mjs'

/** @typedef {import('../contracts/index.mjs').V2} V2 */
/** @typedef {import('../contracts/index.mjs').Player} Player */
/** @typedef {import('./index.mjs').PendingRestart} Restart */

export const clamp = (n, low, high) => Math.max(low, Math.min(n, high))
export const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
export function available(s,p) {
  if (p.red) return false
  if (s.phase === 'shootout') return s.shootout.eligible?.[p.team].includes(p.id) ?? true
  return !s.personnel?.[p.team].injuries.some(i => i.playerId === p.id && i.clearedTick == null)
}
const side = z => z < 0 ? -1 : 1
const inBox = (pos, end) => pos.x * end >= pitch.penaltyArea.frontX &&
  Math.abs(pos.z) <= pitch.penaltyArea.halfWidth
/** @param {Restart} r */
export const isAreaDrop = r => r.kind === 'drop' && inBox(r.pos,side(r.pos.x))
const inside = ({x,z}) => ({ x: clamp(x,-52.5,52.5), z: clamp(z,-34,34) })

/** Canonical ball mark. The attack sign is always that of the restarting team. */
export function mark(kind, pos, sign) {
  const { x, z } = inside(pos)
  if (kind === 'indirect' && x*sign > pitch.goalArea.frontX && Math.abs(z) <= pitch.goalArea.halfWidth) {
    return { x: pitch.goalArea.frontX*sign, z }
  }
  if (kind === 'corner' || kind === 'penalty') return restartPosition(kind,{x:sign,z})
  if (kind === 'goalKick') return restartPosition(kind,{x:-sign,z})
  return restartPosition(kind,{x,z})
}

/** Move a point to the required distance. Near a boundary use the open field. */
function separate(point, centre, radius, sign) {
  const d = distance(point, centre)
  if (d >= radius) return point
  const dx = d ? (point.x-centre.x)/d : sign
  const dz = d ? (point.z-centre.z)/d : 0
  const q = inside({x:centre.x + dx*(radius+0.03), z:centre.z + dz*(radius+0.03)})
  if (distance(q,centre) >= radius) return q
  return { x: centre.x - side(centre.x)*(radius+0.03), z: centre.z }
}

function place(p, pos, look) {
  // A hard placement stands the player up before movement and any quick kick.
  if (p.impact) {
    if (p.impact.kind === 'fall' || p.impact.kind === 'slide') p.recovery = 0
    delete p.impact
  }
  p.pos = pos
  p.vel = {x:0,z:0}
  const length = distance(pos,look)
  if (length) p.facing = {x:(look.x-pos.x)/length,z:(look.z-pos.z)/length}
}

/** @param {Player[]} players @param {Restart} r @param {Player} [dropKeeper] */
function choose(players, r, dropKeeper) {
  if (dropKeeper) return dropKeeper
  const requested = players.find(p => p.id === r.takerId)
  if (requested) return requested
  const keeper = players.find(p => p.position === 'GK')
  if (r.kind === 'goalKick' && keeper) return keeper
  /** @param {Player} p */
  const rank = p => r.kind === 'penalty'
    ? -(p.attributes.shooting + p.attributes.composure)
    : distance(p.pos,r.pos) + (p.position === 'GK' ? 100 : 0)
  return players.sort((a,b) => rank(a)-rank(b) || (a.id < b.id ? -1 : 1))[0]
}

// Three closest outfield defenders form the wall for a free kick in range.
// Close to goal they may stand on the line between the posts (Law 13).
/** @param {Restart} r @param {Player[]} opponents @param {number} sign @param {string} [keeperId] */
function wallFor(r, opponents, sign, keeperId) {
  const goal = {x:52.5*sign,z:0}
  const d = distance(r.pos,goal)
  if (d > 34) return []
  const dx = (goal.x-r.pos.x)/d, dz = -r.pos.z/d
  return opponents.filter(p => p.id !== keeperId && p.position !== 'GK')
    .sort((a,b) => distance(a.pos,r.pos)-distance(b.pos,r.pos))
    .slice(0,3).map((p,i) => {
      const offset = (i-1)*0.82
      const pos = d <= 9.6 ? {x:goal.x,z:offset} :
        { x:r.pos.x+9.25*dx-dz*offset, z:r.pos.z+9.25*dz+dx*offset }
      return {id:p.id,pos}
    })
}

/** Keep a legal stance, or move an out-of-position keeper back into goal.
 * @param {Player} keeper @param {Restart} r @param {number} sign
 * @param {Player} [standIn] Former keeper still on the field after a substitution.
 */
function guardGoal(keeper,r,sign,standIn) {
  const line = pitch.halfLength*sign
  const free = keeper.team !== r.team && (r.kind === 'direct' || r.kind === 'indirect')
  /** @param {V2} pos */
  const clear = pos => pos.x*sign>=pitch.goalArea.frontX && pos.x*sign<=pitch.halfLength &&
    Math.abs(pos.z)<=pitch.goalWidth/2 && (!free || pos.x===line || distance(pos,r.pos)>=9.15) &&
    !r.wall?.some(w=>distance(pos,w.pos)<1)
  if (clear(keeper.pos)) return
  if (standIn && clear(standIn.pos)) {
    const spot = standIn.pos
    place(standIn,keeper.pos,r.pos)
    place(keeper,spot,r.pos)
    return
  }
  const centre = {x:line-1.5*sign,z:0}
  // At close range the wall can occupy the middle of the goal line.
  const far = {x:line,z:-side(r.pos.z)*2}
  const spot = clear(centre) ? centre : clear(far) ? far : {x:line,z:-far.z}
  place(keeper,spot,r.pos)
}

/**
 * Repair only vacated wall slots. A substitute inherits the outgoing player's
 * spot, so a returning keeper can trade places with a surviving stand-in.
 * @param {import('./index.mjs').State} s
 * @param {string} [previousKeeperId] Defending keeper before the substitution.
 * @returns {boolean} Whether the keeper changed or a wall slot needed repair.
 */
export function refreshFreeKickWall(s,previousKeeperId) {
  const r = s.restart
  if (s.phase !== 'restart' || !r || (r.kind !== 'direct' && r.kind !== 'indirect') ||
      r.preparedTick == null || r.released) return false
  return refreshDefenders(s,r,previousKeeperId)
}

/**
 * @param {import('./index.mjs').State} s
 * @param {Restart} r
 * @param {string} [previousKeeperId]
 */
export function refreshDefenders(s,r,previousKeeperId) {
  const team = r.team === 0 ? 1 : 0
  const keeper = effectiveKeeper(s,team)
  const defenders = s.players.filter(p=>p.team===team && p.id!==keeper?.id &&
    p.position!=='GK' && available(s,p))
  const changed = previousKeeperId != null && previousKeeperId !== keeper?.id
  const standIn = defenders.find(p=>p.id===previousKeeperId)
  if (standIn) delete standIn.keeper
  if (keeper && changed) {
    guardGoal(keeper,r,-s.attack[team],standIn)
    // Substitution transfers the outgoing player's selection to the reserve.
    // Follow the outfield spot instead, before a same-tick restore can see it.
    for (const [pick,other] of [[s.selected,s.nextSelected],[s.nextSelected,s.selected]]) {
      if (pick[team] !== keeper.id) continue
      pick[team] = standIn && other[team] !== standIn.id ? standIn.id :
        defenders.find(p=>p.id!==other[team])?.id ?? ''
    }
  }
  const wall = r.wall ?? []
  let repaired = false
  for (let i=wall.length-1;i>=0;i--) {
    const slot = wall[i]
    if (defenders.some(p=>p.id===slot.id)) continue
    const replacement = defenders.filter(p=>!wall.some(w=>w.id===p.id))
      .sort((a,b)=>distance(a.pos,slot.pos)-distance(b.pos,slot.pos))[0]
    if (replacement) {
      slot.id = replacement.id
      if (replacement !== standIn || distance(replacement.pos,slot.pos)>0) {
        place(replacement,{...slot.pos},r.pos)
      }
    } else wall.splice(i,1)
    repaired = true
  }
  return changed || repaired
}

/**
 * Restore the taking team's goal without touching the opponents' wall or
 * penalty keeper. B12 removes takerId when that player leaves the field.
 * @param {import('./index.mjs').State} s
 * @param {Restart} r
 * @param {string} [previousKeeperId]
 */
export function refreshTakingTeam(s,r,previousKeeperId) {
  const team = r.team
  const own = s.players.filter(p=>p.team===team && available(s,p))
  const keeper = effectiveKeeper(s,team)
  const changed = previousKeeperId != null && previousKeeperId !== keeper?.id
  const current = own.find(p=>p.id===r.takerId)
  const keeperDrop = isAreaDrop(r)
  const replace = r.preparedTick != null && (!current || (keeperDrop && keeper != null && current !== keeper))
  if (!changed && !replace) return false

  const field = own.filter(p=>p!==keeper && p.position!=='GK')
  const standIn = field.find(p=>p.id===previousKeeperId)
  const keeperTakes = replace && (r.kind === 'goalKick' || keeperDrop)
  if (changed) {
    if (standIn) delete standIn.keeper
    // A valid stand-in taking a goal kick must stay at the ball.
    if (keeper && keeper !== current && !keeperTakes) {
      guardGoal(keeper,r,-s.attack[team],standIn === current ? undefined : standIn)
    }
  }
  if (replace) {
    delete r.charge
    const taker = choose(own,r,keeperDrop ? keeper : undefined)
    if (!taker) {
      delete r.takerId
      return true
    }
    // The incoming player may have inherited the taker's spot outside the
    // pitch or on the penalty mark. Project only the affected players.
    const incoming = s.selected[team]
    r.takerId = taker.id
    arrange(s,r,s.attack[team],own.filter(p=>p===taker || p===current || p===standIn || p.id===incoming))
    s.selected[team] = taker.id
  }
  if (r.run && !field.some(p=>p.id===r.run?.playerId && p.id!==r.takerId)) delete r.run
  for (const [pick,other] of [[s.selected,s.nextSelected],[s.nextSelected,s.selected]]) {
    if (pick===s.selected && pick[team]===r.takerId) continue
    if (pick[team]!==other[team] && field.some(p=>p.id===pick[team])) continue
    pick[team] = standIn && standIn.id!==other[team] ? standIn.id :
      field.find(p=>p.id!==other[team])?.id ?? ''
  }
  return true
}

/** A reserve may enter for an outfielder while the stand-in is still eligible. */
export function assignPenaltyKeeper(s,r) {
  const keeper = effectiveKeeper(s,r.team === 0 ? 1 : 0)
  if (!keeper) return false
  if (r.preparedTick == null || r.keeperId !== keeper.id) {
    r.keeperId = keeper.id
    r.keeperZ = 0
    delete r.dive
  }
  return true
}

/** Choose the taker and wall once per award, or again after a removal. */
export function assign(s,r,sign) {
  const eligible = s.players.filter(p => available(s,p))
  const keeperDrop = isAreaDrop(r)
  if (keeperDrop) r.team = s.attack.indexOf(-side(r.pos.x))
  const own = eligible.filter(p => p.team === r.team)
  const opponents = eligible.filter(p => p.team !== r.team)
  const taker = choose(own,r,keeperDrop ? effectiveKeeper(s,r.team) : undefined)
  if (!taker) return false
  r.takerId = taker.id
  if (r.kind === 'direct' || r.kind === 'indirect') {
    const keeper = effectiveKeeper(s,r.team === 0 ? 1 : 0)
    r.wall = wallFor(r,opponents,sign,keeper?.id)
  }
  return true
}

// C05 uses a 28 cm body radius once play resumes.
const body = 0.28
/** @param {V2} p */
const clearPost = p => Math.hypot(Math.abs(p.x)-pitch.postX,Math.abs(p.z)-pitch.postZ) >= body+pitch.postRadius

/** Keep the usual reach at the goal line by stepping sideways away from the post.
 * @param {V2} mark @param {number} sign
 */
function defensiveStance(mark,sign) {
  const behind = {x:mark.x-sign*0.52,z:mark.z}
  if (Math.abs(behind.x)<=pitch.halfLength && clearPost(behind)) return behind
  const away = Math.sign(mark.z)*Math.sign(Math.abs(mark.z)-pitch.postZ) || sign
  return {x:mark.x,z:mark.z+away*0.52}
}

/** Move only an obstructing teammate, keeping their depth and trying both
 * sides so a crowded mark never pushes the keeper through the goal line.
 * @param {Player} p @param {V2} point @param {V2} stance
 * @param {Restart} r @param {Player[]} players
 */
function clearStance(p,point,stance,r,players) {
  const gap = 2*body
  const ballGap = body+pitch.ballRadius
  if (distance(point,stance)>=gap && distance(point,r.pos)>=ballGap && clearPost(point)) return point
  // Project occupied circles onto the teammate's line of constant x.
  /** @type {{z:number,half:number}[]} */
  const blocked = []
  /** @param {V2} centre @param {number} radius */
  function avoid(centre,radius) {
    const dx = point.x-centre.x
    if (Math.abs(dx)<radius) blocked.push({z:centre.z,half:Math.sqrt(radius*radius-dx*dx)})
  }
  avoid(stance,gap)
  avoid(r.pos,ballGap)
  for (const z of [-pitch.postZ,pitch.postZ]) avoid({x:side(point.x)*pitch.postX,z},body+pitch.postRadius)
  for (const other of players) {
    if (other!==p && other.team===r.team && !other.red && other.id!==r.takerId) avoid(other.pos,gap)
  }
  const end = side(stance.x)
  const [a,b] = [end,-end].map(dir=>{
    let z = point.z
    // Each step clears at least one obstacle permanently in this direction.
    let hit
    while ((hit = blocked.find(b=>Math.abs(z-b.z)<b.half))) z = hit.z+dir*(hit.half+0.001)
    return z
  })
  return {x:point.x,z:Math.abs(point.z-a)<=Math.abs(point.z-b) ? a : b}
}

/** Project both before input and after movement so even a sprint cannot encroach. */
export function arrange(s,r,sign,players=s.players) {
  const {pos,kind,team} = r
  const free = kind === 'direct' || kind === 'indirect'
  const stance = free && inBox(pos,-sign) ? defensiveStance(pos,sign) : null
  const defendingKeeper = free && r.wall?.length ? effectiveKeeper(s,team === 0 ? 1 : 0) : undefined
  const flag = {x:52.5*sign,z:side(pos.z)*34}
  const waitingKeeper = s.phase === 'shootout' ? effectiveKeeper(s,team)?.id : undefined
  const keeperDrop = isAreaDrop(r)
  let seat = 0
  for (const p of players) {
    // An injured stand-in can still block the ball. Keep everyone on the
    // pitch except the new nominee four metres away until the drop lands.
    if (keeperDrop ? p.red : !available(s,p)) continue
    const opponent = p.team !== team
    if (p.id === r.takerId) {
      let spot = stance ?? {x:pos.x-sign*0.52,z:pos.z}
      if (kind === 'throw') spot = {x:pos.x,z:pos.z+side(pos.z)*0.3}
      if (kind === 'corner') spot = {x:pos.x+0.15*sign,z:flag.z+0.18*side(pos.z)}
      if (kind === 'drop') spot = {x:pos.x-side(pos.x)*0.7,z:pos.z}
      place(p,spot,pos)
      continue
    }
    if (p.id === r.keeperId) {
      place(p,{x:52.5*sign,z:r.keeperZ},pos)
      continue
    }
    if (s.phase === 'shootout') {
      const angle = 2*Math.PI*seat/22
      if (p.id === waitingKeeper) place(p,{x:52.5*sign,z:20.16},pos)
      else {
        place(p,{x:7*Math.cos(angle),z:7*Math.sin(angle)},pos)
        seat++
      }
      continue
    }
    if (p.id === defendingKeeper?.id) {
      guardGoal(p,r,sign)
      continue
    }
    const wall = r.wall?.find(w => w.id === p.id)
    if (wall) {
      place(p,{...wall.pos},pos)
      continue
    }
    let q = inside(p.pos)
    if (kind === 'kickoff') q.x = -s.attack[p.team]*Math.max(0.35,-s.attack[p.team]*q.x)
    if (kind === 'penalty') {
      q.x = sign*Math.min(35.8,sign*q.x)
      if (distance(q,pos) < 9.15) q.x = 32.2*sign
    } else if (kind === 'drop') {
      q = separate(q,pos,4,-s.attack[p.team])
    } else if (opponent) {
      if (kind === 'throw') q = separate(q,pos,2,sign)
      if (kind === 'corner') q = separate(q,flag,10.15,-sign)
      if (free || kind === 'kickoff') {
        const onLine = free && q.x === 52.5*sign && Math.abs(q.z) <= 3.66
        if (!onLine) q = separate(q,pos,9.15,sign)
      }
      if ((kind === 'goalKick' || (free && inBox(pos,-sign))) && inBox(q,-sign)) {
        q.x = -35.8*sign
        if (free && distance(q,pos)<9.15) q.x = pos.x+sign*9.2
      }
    } else if (stance) {
      q = clearStance(p,q,stance,r,s.players)
    } else if (r.wall?.length >= 3 && r.wall.some(w => distance(q,w.pos)<1)) {
      q = {x:r.wall[1].pos.x-sign*2,z:r.wall[1].pos.z}
    }
    if (distance(q,p.pos)>0) place(p,q,pos)
  }
}
