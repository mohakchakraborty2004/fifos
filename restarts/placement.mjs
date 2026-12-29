import { pitch, restartPosition } from '../pitch/index.mjs'
import { effectiveKeeper } from '../contracts/keeper.mjs'

/** @typedef {import('../contracts/index.mjs').V2} V2 */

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

function choose(players, r, keeperDrop) {
  const keeper = players.find(p => p.position === 'GK')
  if (keeperDrop && keeper) return keeper
  const requested = players.find(p => p.id === r.takerId)
  if (requested) return requested
  if (r.kind === 'goalKick' && keeper) return keeper
  const rank = p => r.kind === 'penalty'
    ? -(p.attributes.shooting + p.attributes.composure)
    : distance(p.pos,r.pos) + (p.position === 'GK' ? 100 : 0)
  return players.sort((a,b) => rank(a)-rank(b) || (a.id < b.id ? -1 : 1))[0]
}

// Three closest outfield defenders form the wall for a free kick in range.
// Close to goal they may stand on the line between the posts (Law 13).
function wallFor(r, opponents, sign) {
  const goal = {x:52.5*sign,z:0}
  const d = distance(r.pos,goal)
  if (d > 34) return []
  const dx = (goal.x-r.pos.x)/d, dz = -r.pos.z/d
  return opponents.filter(p => p.position !== 'GK')
    .sort((a,b) => distance(a.pos,r.pos)-distance(b.pos,r.pos))
    .slice(0,3).map((p,i) => {
      const offset = (i-1)*0.82
      const pos = d <= 9.6 ? {x:goal.x,z:offset} :
        { x:r.pos.x+9.25*dx-dz*offset, z:r.pos.z+9.25*dz+dx*offset }
      return {id:p.id,pos}
    })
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
  const keeperDrop = r.kind === 'drop' && inBox(r.pos,side(r.pos.x))
  if (keeperDrop) r.team = s.attack.indexOf(-side(r.pos.x))
  const own = eligible.filter(p => p.team === r.team)
  const opponents = eligible.filter(p => p.team !== r.team)
  const taker = choose(own,r,keeperDrop)
  if (!taker) return false
  r.takerId = taker.id
  if (r.kind === 'direct' || r.kind === 'indirect') r.wall = wallFor(r,opponents,sign)
  return true
}

/** Project both before input and after movement so even a sprint cannot encroach. */
export function arrange(s,r,sign,players=s.players) {
  const {pos,kind,team} = r
  const free = kind === 'direct' || kind === 'indirect'
  const flag = {x:52.5*sign,z:side(pos.z)*34}
  const waitingKeeper = s.phase === 'shootout' ? effectiveKeeper(s,team)?.id : undefined
  let seat = 0
  for (const p of players) {
    if (!available(s,p)) continue
    const opponent = p.team !== team
    if (p.id === r.takerId) {
      let spot = {x:pos.x-sign*0.52,z:pos.z}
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
    } else if (r.wall?.length >= 3 && r.wall.some(w => distance(q,w.pos)<1)) {
      q = {x:r.wall[1].pos.x-sign*2,z:r.wall[1].pos.z}
    }
    if (distance(q,p.pos)>0) place(p,q,pos)
  }
}
