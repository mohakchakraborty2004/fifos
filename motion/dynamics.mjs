import { clamp, smooth } from './legs.mjs'

const { sin, cos, exp } = Math

/** Horizontal small-angle pendulum in pitch axes. The pivot velocity step
 * supplies -dv/L angular velocity. Solve the damped free response exactly
 * between samples, keeping independent inertia for the trunk and arms. */
function pendulum(length, damping, frequency) {
  let x = 0, z = 0, vx = 0, vz = 0
  return function advance(dt, dvx, dvz, reset, out) {
    if (reset) x = z = vx = vz = 0
    const e = exp(-damping * dt)
    const a = e * cos(frequency * dt)
    const b = e * sin(frequency * dt) / frequency
    const k = frequency ** 2 + damping ** 2
    vx -= dvx / length
    vz -= dvz / length
    const nx = (a + damping * b) * x + b * vx
    const nz = (a + damping * b) * z + b * vz
    vx = (a - damping * b) * vx - k * b * x
    vz = (a - damping * b) * vz - k * b * z
    out.x = x = nx
    out.z = z = nz
  }
}

/**
 * @typedef {{tick:number,dx:number,dz:number,strength:number,
 * kind:'pressure'|'stumble'|'fall'|'slide',durationTicks:number}} Impact
 */
export function createDynamics() {
  const arms = pendulum(.52, 5, 7)
  const trunk = pendulum(.42, 8, 10)
  const hand = {}, body = {}
  let vx = 0, vz = 0
  const pose = { pitch:0, roll:0, swing:0, spread:0, brace:0, sink:0,
    progress:0, down:0, rise:0, side:0, fore:0, slide:false }

  return function sample(p, tick, yaw, dt, reset) {
    const hit = p.impact
    const age = hit ? tick - hit.tick : -1
    const active = age >= 0 && age < hit.durationTicks
    // C05 already includes the challenge in velocity. Exclude that step
    // here and apply its dated impulse below, including after a replay seek.
    const delta = reset || !dt || (active && age < dt * 60) ? 0 : 1
    const dx = (p.vel.x - vx) * delta, dz = (p.vel.z - vz) * delta
    vx = p.vel.x
    vz = p.vel.z
    arms(dt, dx, dz, reset, hand)
    trunk(dt, dx, dz, reset, body)
    const c = cos(yaw), s = sin(yaw)
    let side = 0, fore = 0, push = 0, arm = 0, tilt = 0
    pose.down = pose.rise = pose.brace = pose.sink = 0
    pose.slide = false
    if (active) {
      const t = age / 60
      const u = age / hit.durationTicks
      const strength = clamp(hit.strength, 0, 1)
      const fade = 1 - smooth((u - .55) / .45)
      side = hit.dx * c - hit.dz * s
      fore = hit.dx * s + hit.dz * c
      const pressure = hit.kind === 'pressure'
      push = strength * smooth(Math.min(t * 9, u * 6)) * fade
      pose.brace = push * (pressure ? .5 : 1)
      pose.sink = push * (pressure ? .04 : .095)
      const impulse = strength * fade * (pressure ? .55 : 1)
      // Green's function of the same damped oscillators after a single push.
      arm = impulse * exp(-5*t) * sin(7*t) * 1.08
      tilt = impulse * exp(-8*t) * sin(10*t) * .63 + push * .16
      pose.slide = hit.kind === 'slide'
      if (pose.slide || hit.kind === 'fall') {
        pose.progress = u
        pose.down = smooth(u / (pose.slide ? .248 : .39)) * (1 - smooth((u - .52) / .48))
        pose.rise = smooth((u - .48) / .22) * (1 - smooth((u - .7) / .3))
      }
    }
    pose.side = side
    pose.fore = fore
    pose.pitch = clamp(body.x*s + body.z*c + tilt*fore, -.38, .38)
    pose.roll = clamp(-body.x*c + body.z*s - tilt*side, -.43, .43)
    pose.swing = clamp(-hand.x*s - hand.z*c + arm*fore, -.55, .55)
    pose.spread = clamp(hand.x*c - hand.z*s - arm*side, -.48, .48)
    return pose
  }
}
