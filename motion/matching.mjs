import { clamp, smooth } from './legs.mjs'

const { sin, cos, PI, hypot } = Math
const bins = 48
const square = x => x*x
const wrap = f => f - Math.floor(f)

// Locally authored movement space in the +Z bind frame. Profiles describe
// lateral/forward velocity, longitudinal acceleration, turn rate, toe
// clearance, trailing heel recovery, outward arc and torso pitch.
const profiles = [
  ['idle',       0, 0,   0, 0, .03, .00, .00, 0],
  ['start',      0, 1.6, 7, 0, .14, .10, .02, .13],
  ['walk',       0, 1.6, 0, 0, .09, .04, .01, .02],
  ['run',        0, 4.8, 0, 0, .32, .19, .02, .10],
  ['sprint',     0, 8.6, 0, 0, .47, .31, .02, .21],
  ['brake',      0, 5, -10, 0, .20, .04, .04, -.11],
  ['brake',      0, 1.6,-8, 0, .09, .01, .03, -.09],
  ['backpedal',  0,-2.5, 0, 0, .12,-.05, .02, .06]
]
for (const d of [-1,1]) {
  profiles.push(['lateral', 2.8*d, 0, 0, 0, .13, .02, .05, .06],
    ['turn', 0, 0, 0, 8*d, .10, .02, .04, .03],
    ['turn', 0, 4, 0, 2.6*d, .26, .17, .03, .10],
    ['cut', -3*d, 3, -7, 5*d, .21, .03, .07, -.06])
}

// Predict at 160 and 360 ms, shortening the arc at zero speed on a stop.
function path(out,x,z,accel,turn) {
  const speed = hypot(x,z)
  for (let k = 0; k < 2; k++) {
    const t = k ? .36 : .16
    const time = accel < 0 ? Math.min(t, -speed/accel) : t
    const scale = time * (1 + .5*time*accel / Math.max(.5,speed))
    const angle = turn * time * .5
    out[3*k] = (x*cos(angle) + z*sin(angle)) * scale
    out[3*k+1] = (z*cos(angle) - x*sin(angle)) * scale
    out[3*k+2] = turn*t
  }
  return out
}

// Generate paired ankle poses, local velocities and arm swing once per
// module. Feet are in metres for a nominal .85 m leg. Store swing channels
// separately for retiming to each player's actual stance and bone lengths.
function generate([name,x,z,accel,turn,lift,tuck,arc,pitch]) {
  const speed = hypot(x,z)
  const hz = Math.max(.75,speed/(1.2+.34*speed),Math.abs(turn)*.29)
  const duty = clamp((.665 - .355*smooth(Math.abs(x)/Math.max(1,speed))) * hz / Math.max(.1,speed),.1,.55)
  const trajectory = path([],x,z,accel,turn)
  const frames = Array.from({length:bins},(_,i) => {
    const phase = i / bins
    const pose = [], swing = []
    let plants = 0
    for (let k = 0; k < 2; k++) {
      const sign = 1 - 2*k
      const t = wrap(phase + .5*k)
      const u = clamp((t-duty)/(1-duty),0,1)
      if (t <= duty) plants |= 1 << k
      const h = sin(PI*u)**2
      const travel = (t <= duty ? duty*.5-t : duty*(smooth(u)-.5))/hz
      const outside = arc*h * (1 + sign * turn * .07)
      const heel = tuck*h*(1-u)
      pose.push(sign*(.12 + outside) + x*travel, .85*lift*h, z*travel - .85*heel)
      swing.push(outside,lift*h,heel,h*(.12+2.55*lift)*(1-u))
    }
    const pump = cos(2*PI*(phase+.115)) * (.28+.56*smooth(speed/8)) * clamp(z/2,-1,1)
    return {pose,plants,swing,pump,phase}
  })
  frames.forEach((f,i) => {
    const before = frames[(i+bins-1)%bins], after = frames[(i+1)%bins]
    f.velocity = f.pose.map((_,k) => (after.pose[k]-before.pose[k]) * hz*bins*.5)
  })
  return {name,x,z,accel,turn,pitch,trajectory,duty,frames}
}
const library = profiles.map(generate)

/** Phase-indexed nearest-neighbour search. Tracking state is per athlete.
 * The current query reads the last IK targets in their own root frame. */
export function createMatcher() {
  const query = new Float64Array(6), previous = query.slice(), velocity = query.slice(), future = query.slice()
  const channels = new Float64Array(10), result = channels.slice(), rate = channels.slice()
  const offset = channels.slice(), derivative = channels.slice()
  const output = {name:'idle', left:result.subarray(0,4), right:result.subarray(4,8), pump:0, pitch:0}
  let active, lastPhase, lastX, lastZ, lastYaw

  function match(root,legs,phase,duty,x,z,accel,turn,dt,reset) {
    if (!dt && !reset) return output
    if (reset) active = null
    if (active) {
      const s = sin(lastYaw), c = cos(lastYaw)
      for (let k = 0; k < 2; k++) {
        const leg = legs[k], dx = leg.target.x-lastX, dz = leg.target.z-lastZ
        query[3*k] = dx*c - dz*s
        query[3*k+1] = (leg.target.y-leg.sole)*.85/leg.reach
        query[3*k+2] = dx*s + dz*c
      }
      for (let j = 0; j < 6; j++) velocity[j] = clamp((query[j]-previous[j])/dt,-9,9)
      previous.set(query)
    } else previous.fill(0)
    lastX = root.position.x
    lastZ = root.position.z
    lastYaw = root.rotation.y
    path(future,x,z,accel,turn)
    const plants = Number(phase <= duty) + 2*Number(wrap(phase+.5) <= duty)
    const bin = Math.round(phase*bins)
    let best = Infinity, chosen, sample
    for (const clip of library) {
      let cost = .32*(square(x-clip.x)+square(z-clip.z)) + .05*square(accel-clip.accel)
      for (let j = 0; j < 6; j++) cost += square(future[j]-clip.trajectory[j])
      if (clip !== active) cost += .32
      if (cost > best) continue
      for (let i = bin-2; i <= bin+2; i++) {
        const f = clip.frames[(i+bins)%bins]
        let score = cost + .12*square(i-phase*bins) + (plants === f.plants ? 0 : .3)
        if (active) {
          score += 12*square(wrap(f.phase-lastPhase+.5)-.5)
          for (let j = 0; j < 6; j++) {
            score += 1.5*square(f.pose[j]-query[j]) + .008*square(f.velocity[j]-velocity[j])
          }
        }
        if (score < best) {
          best = score
          chosen = clip
          sample = f
        }
      }
    }
    lastPhase = sample.phase
    // Time-warp the selected swing into B03's actual toe-off interval.
    // Motion selection cannot advance the authoritative root or cadence.
    for (let k = 0; k < 2; k++) {
      const t = wrap(phase+k*.5)
      const u = clamp((t-duty)/(1-duty),0,1)
      const index = wrap(chosen.duty + (1-chosen.duty)*u - k*.5)*bins
      const i = Math.floor(index)
      const a = chosen.frames[i].swing, b = chosen.frames[(i+1)%bins].swing
      for (let j = k*4; j < k*4+4; j++) channels[j] = a[j] + (b[j]-a[j])*(index-i)
    }
    channels[8] = sample.pump
    channels[9] = chosen.pitch
    // Inertialize changes of clip using a critically damped residual in
    // position and velocity. Do not feed contact warps back into the blend.
    const decay = Math.exp(-32*dt)
    for (let j = 0; j < channels.length; j++) {
      if (!active) {
        offset[j] = derivative[j] = rate[j] = 0
      } else if (active !== chosen) {
        offset[j] = result[j] - channels[j]
        derivative[j] = rate[j]
      }
      const b = derivative[j] + 32*offset[j]
      offset[j] = (offset[j] + b*dt)*decay
      derivative[j] = (derivative[j] - 32*b*dt)*decay
      const value = channels[j]+offset[j]
      if (active) rate[j] = clamp((value-result[j])/dt,-4,4)
      result[j] = value
    }
    active = chosen
    output.name = chosen.name
    output.pump = result[8]
    output.pitch = result[9]
    return output
  }
  return match
}
