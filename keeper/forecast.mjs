import { predictFlight, stepBall } from '../ball/index.mjs'
import { pitch } from '../pitch/index.mjs'

const { halfLength, ballRadius, postX, postRadius, goalWidth } = pitch
const HORIZON = 1.35
export const GLOVE = 0.125
export const SPACING = 0.11
// B10 feet to hand including glove is approximately 1.18 heights. Allow
// vertical takeoff under a high ball, tapering to zero on a lateral dive.
export function reachHeight(height,z,x) {
  const jump = 0.38*Math.max(0,1-Math.abs(z))
  const span = 1.18*height+jump
  const limit = Math.sqrt(Math.max(0,span*span-x*x-(Math.abs(z)+SPACING)**2))
  return Math.min(height+0.66-0.22*z*z,limit)
}

// Aim along the height of a wide shot. Spend the remaining span on lateral
// extension so a high miss does not drive the hands down to turf level.
export function diveSpan(height,y,x) {
  const elevation = Math.min(height*0.88, Math.max(GLOVE,y))
  return Math.min(2.05,Math.sqrt((1.18*height)**2-elevation**2-x*x)-SPACING)
}

// One private, incremental projection per tick, shared if both keepers need it.
// No player contacts or live event sink. Use the full solver only when
// the swept ball can meet the frame. Resolve the last metres at 240 Hz.
export function flightReader(s, dt) {
  const {pos,vel,spin} = s.ball
  const speed = Math.hypot(vel.x,vel.z)
  let path
  return p => {
    const x = pos.x-p.pos.x, z = pos.z-p.pos.z
    const distance = Math.hypot(x,z)
    if (s.ball.heldBy || distance > speed*HORIZON+6) return null
    if (distance > 2 && (speed < 0.5 || x*vel.x+z*vel.z >= 0)) return null
    if (distance <= 2 && speed < 0.5 && Math.abs(vel.y) < 0.5) return {points:[{...pos,t:0}]}
    if (path) return path

    const points = [{...pos,t:0}]
    path = {points}
    const sim = {settings:s.settings,ball:{pos:{...pos},vel:{...vel},spin:{...spin}}}
    const ctx = {dt,contacts:[],path:[],emit() {}}
    const ticks = Math.floor(HORIZON/dt)
    for (let i=0; i<ticks; i++) {
      const b = sim.ball
      const frame = Math.abs(b.pos.x)+Math.abs(b.vel.x)*dt >= postX-postRadius-ballRadius
      if (frame) {
        stepBall(sim,ctx)
        for (let j=1; j<ctx.path.length; j++) {
          const {pos:point,t} = ctx.path[j]
          points.push({...point,t:(i+t)*dt})
          if (Math.abs(point.x) >= halfLength+ballRadius || Math.abs(point.z) >= pitch.halfWidth+ballRadius) return path
        }
      } else {
        const steps = Math.hypot(b.pos.x-p.pos.x,b.pos.z-p.pos.z) < 6 ? 4 : 1
        for (let j=1; j<=steps; j++) {
          sim.ball = predictFlight(sim.ball,dt/steps,s.settings.weather)
          points.push({...sim.ball.pos,t:(i+j/steps)*dt})
        }
        // A fractional turf impact restarts B02's integrator within the
        // tick. Preserve the authoritative tick boundary after the bounce.
        if (steps>1 && b.vel.y<0 && sim.ball.vel.y>=0) {
          sim.ball = predictFlight(b,dt,s.settings.weather)
          points[points.length-1] = {...sim.ball.pos,t:(i+1)*dt}
        }
        if (Math.abs(sim.ball.pos.z) >= pitch.halfWidth+ballRadius) break
      }
      if (i===0) path.nextVelocity = {...sim.ball.vel}
      if (sim.ball.vel.x===0 && sim.ball.vel.y===0 && sim.ball.vel.z===0) break
    }
    return path
  }
}

// Estimate how much lateral ground remains after a planted step, then apply
// the same height/extension tradeoff as the real gloves. B03 still moves the
// feet, and even an estimated reachable point requires a B02 collision.
function margin(point,p,g,height,delay) {
  const time = Math.max(0,point.t-delay)
  const accel = (5+3*(p.attributes.acceleration-1)/98)*(0.55+0.45*p.balance)
  const run = Math.min(0.5*accel*time*time, 3*time)
  const drift = Math.min(point.t,0.22)
  const depth = Math.abs(point.x-p.pos.x-g.sign*0.42-p.vel.x*drift)
  const lateral = Math.abs(point.z-p.pos.z-p.vel.z*drift)
  const stretch = Math.max(0,lateral-Math.sqrt(Math.max(0,run*run-depth*depth)))
  const extension = Math.min(diveSpan(height,point.y,0.42),Math.abs(g.hand.z)+7.5*time)
  const high = Math.min(reachHeight(height,Math.min(stretch,extension),0.42),g.hand.y+6*time)
  const low = Math.max(GLOVE,g.hand.y-6*time)
  return Math.max(depth-run,stretch-extension-SPACING,point.y-high,low-point.y)-GLOVE-ballRadius
}

// Interpolate the ball where it passes the ready hands. If that point is
// beyond reach (e.g. a lob), search adjacent samples for a route back under it.
export function intercept(projection,p,g,height,delay) {
  if (!projection) return null
  const path = projection.points
  const plane = p.pos.x+g.sign*0.42
  let best = path[0], gap = Infinity, index = 0
  for (let i=1; i<path.length; i++) {
    const a = path[i-1], b = path[i]
    const dx = b.x-a.x, dz = b.z-a.z
    const u = Math.max(0,Math.min(1,((plane-a.x)*dx+(p.pos.z-a.z)*dz)/(dx*dx+dz*dz || 1)))
    const x = a.x+dx*u, z = a.z+dz*u
    const d = (x-plane)**2+(z-p.pos.z)**2
    if (d >= gap) continue
    gap = d
    index = i
    best = {x,y:a.y+(b.y-a.y)*u,z,t:a.t+(b.t-a.t)*u}
  }
  // An early penalty choice may leave the opposite corner more than 6 m
  // away. Keep observing the flight without extending physical reach.
  if (!g.penaltySide && Math.hypot(best.x-plane,best.z-p.pos.z)>6) return null
  const drop = best.y > reachHeight(height,0,0.42)
  let miss = margin(best,p,g,height,delay)
  // Check either side of closest approach. A wide shot can cross the
  // glove plane before it reaches its minimum distance from the keeper.
  const earliest = best.t-0.18
  for (let offset=1; miss>0 && offset<path.length; offset++) {
    const earlier = path[index-offset]
    if (earlier && earlier.t >= earliest) {
      const next = margin(earlier,p,g,height,delay)
      if (next < miss) {
        best = earlier
        miss = next
      }
    }
    const point = path[index+offset]
    if (!point) {
      if (!earlier || earlier.t < earliest) break
      continue
    }
    if ((point.x+g.sign*halfLength)*g.sign < 0) break
    const next = margin(point,p,g,height,delay)
    if (next < miss) {
      best = point
      miss = next
    }
  }
  const end = path.at(-1)
  const wide = Math.abs(end.x) >= halfLength && (Math.abs(end.z) > goalWidth/2+ballRadius || end.y > pitch.goalHeight+ballRadius)
  return {...best,reachable:miss<=0,drop,wide}
}
