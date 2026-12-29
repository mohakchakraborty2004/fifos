import * as physics from '../ball/index.mjs'
import { pitch } from '../pitch/index.mjs'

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
const { halfLength, ballRadius, postX, postRadius, goalWidth } = pitch

// One private, incremental projection per tick, shared if both keepers need it.
// No player contacts or live event sink. Use the full solver near frame axes,
// at ground impacts and on builds predating the free-flight helper.
export function flightReader(s, dt) {
  const {pos,vel,spin} = s.ball
  const speed = Math.hypot(vel.x,vel.z)
  let path
  return p => {
    const x = pos.x-p.pos.x, z = pos.z-p.pos.z
    const distance = Math.hypot(x,z)
    if (s.ball.heldBy || distance > speed*HORIZON+6) return null
    if (distance > 2 && (speed < 0.5 || x*vel.x+z*vel.z >= 0)) return null
    if (distance <= 2 && speed < 0.5 && Math.abs(vel.y) < 0.5) return [{...pos,t:0}]
    if (path) return path

    path = [{...pos,t:0}]
    const sim = {settings:s.settings,ball:{pos:{...pos},vel:{...vel},spin:{...spin}}}
    const ctx = {dt,contacts:[],path:[],emit() {}}
    const ticks = Math.floor(HORIZON/dt)
    for (let i=0; i<ticks; i++) {
      const b = sim.ball
      const frame = Math.abs(b.pos.x)+Math.abs(b.vel.x)*dt >= postX-postRadius-ballRadius
      const bounce = b.vel.y < 0 && b.pos.y+b.vel.y*dt <= ballRadius+pitch.gravity*dt*dt
      if (physics.predictFlight && !frame && !bounce) {
        sim.ball = physics.predictFlight(b,dt,s.settings.weather)
        path.push({...sim.ball.pos,t:(i+1)*dt})
      } else {
        physics.stepBall(sim,ctx)
        for (let j=1; j<ctx.path.length; j++) {
          const {pos:point,t} = ctx.path[j]
          path.push({...point,t:(i+t)*dt})
          if (Math.abs(point.x) >= halfLength+ballRadius || Math.abs(point.z) >= pitch.halfWidth+ballRadius) return path
        }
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
  const extension = Math.min(2.05,Math.abs(g.hand.z)+7.5*time)
  const high = Math.min(reachHeight(height,stretch,0.42),g.hand.y+6*time)
  const low = Math.max(GLOVE,g.hand.y-6*time)
  return Math.max(depth-run,stretch-extension-SPACING,point.y-high,low-point.y)-GLOVE-ballRadius
}

// Interpolate the ball where it passes the ready hands. If that point is
// beyond reach (e.g. a lob), search adjacent samples for a route back under it.
export function intercept(path,p,g,height,delay) {
  if (!path) return null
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
  if (Math.hypot(best.x-plane,best.z-p.pos.z)>6) return null
  const drop = best.y > reachHeight(height,0,0.42)
  let miss = margin(best,p,g,height,delay)
  // Check either side of closest approach. A wide shot can cross the
  // glove plane before it reaches its minimum distance from the keeper.
  for (let offset=1; miss>0 && offset<path.length; offset++) {
    const earlier = path[index-offset]
    if (earlier && best.t-earlier.t < 0.18) {
      const next = margin(earlier,p,g,height,delay)
      if (next < miss) {
        best = earlier
        miss = next
      }
    }
    const point = path[index+offset]
    if (!point) continue
    if ((point.x+g.sign*halfLength)*g.sign < 0) break
    const next = margin(point,p,g,height,delay)
    if (next < miss) {
      best = point
      miss = next
    }
  }
  const end = path.at(-1)
  const wide = Math.abs(end.x) >= halfLength && Math.abs(end.z) > goalWidth/2+ballRadius
  return {...best,reachable:miss<=0,drop,wide}
}
