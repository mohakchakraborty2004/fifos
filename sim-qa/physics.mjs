import {replayRates} from './flight.mjs'
import {between, check, dt, goalLine, launch, place, radius, same, xy, xyz} from './support.mjs'

const speed = ({x,y,z}) => Math.hypot(x,y,z)

/** Use unassisted free flight. An interception invalidates these measurements. */
function freeTick(m) {
  m.tick()
  const s = m.s
  same({phase:'live', lastTouch:null, heldBy:null, score:[0,0]},
    {phase:s.phase, lastTouch:s.lastTouch, heldBy:s.ball.heldBy ?? null, score:s.score})
  return s.ball
}

function travel(make) {
  const m = make()
  launch(m.s, xyz(-10,radius), xyz(12))
  let previous = -10
  for (let i = 0; i < 60; ++i) {
    const {pos,vel} = freeTick(m)
    between('step (m)', pos.x - previous, -1e-6, 12 * dt + 1e-5)
    between('horizontal speed (m/s)', Math.hypot(vel.x,vel.z), 0, 12.001)
    previous = pos.x
  }
  const metres = previous + 10
  between('ground pass at 1 s (m)', metres, 5, 11.999)
  return {metres}
}

function bounce(make) {
  const m = make()
  launch(m.s, xyz(0,2 + radius))
  let impact, peak = 0
  for (let i = 1; i <= 90; ++i) {
    const {pos,vel} = freeTick(m)
    between('height (m)', pos.y, radius - 0.001, 2 + radius)
    if (!impact && vel.y > 0) {
      impact = i
      between('impact (s)', i * dt, 0.60, 0.72)
      between('height at bounce (m)', pos.y, radius - 0.001, radius + 0.11)
    }
    if (impact) {
      peak = Math.max(peak, pos.y - radius)
      if (vel.y <= 0) break
    }
  }
  between('first rebound above rest (m)', peak, 0.01, 1.999)
  return {impact, peak}
}

function rest(make) {
  const m = make()
  launch(m.s, xyz(0,radius))
  let drift = 0, fastest = 0
  for (let i = 0; i < 180; ++i) {
    const {pos,vel} = freeTick(m)
    drift = Math.max(drift, Math.hypot(pos.x, pos.y - radius, pos.z))
    fastest = Math.max(fastest, speed(vel))
  }
  between('rest drift (m)', drift, 0, 1e-4)
  between('rest speed (m/s)', fastest, 0, 1e-3)
  return {drift, fastest}
}

function curves(make) {
  const [positive,negative,straight] = [45,-45,0].map(spin => {
    const [result] = replayRates(make,42,m => {
      launch(m.s, xyz(-10,4), xyz(24), xyz(0,spin))
      return {advance:() => freeTick(m),result:() => ({z:m.s.ball.pos.z})}
    })
    return result.z
  })
  // +Y angular velocity crossed with +X forward velocity bends toward -Z.
  between('straight (m)', Math.abs(straight), 0, 0.001)
  between('positive spin (m)', positive, -10, -0.02)
  between('negative spin (m)', negative, 0.02, 10)
  between('mirror error (m)', Math.abs(positive + negative), 0, 0.01)
  return {positive, negative, straight}
}

function rebound(make, bar) {
  const m = make()
  const {posts,crossbars} = m.pitch.colliders
  const {a} = (bar ? crossbars : posts).find(c => c.a.x > 0 && (bar || c.a.z > 0))
  launch(m.s, xyz(a.x - 0.25,bar ? a.y : 1,bar ? 0 : a.z), xyz(33))
  const {pos,vel} = freeTick(m)
  const hits = m.s.events.filter(e => e.type === 'post')
  same({hits:1, reversed:true}, {hits:hits.length, reversed:pos.x < goalLine && vel.x < 0})
  between('rebound speed (m/s)', speed(vel), 0.01, 33.01)
  return {pos,vel}
}

/** Capture one simulation sample per tick, independent of render cadence. */
function replay(make, fps) {
  const m = make()
  const runner = place(m.runner,-8,6)
  launch(m.s, xyz(-10,2), xyz(12,1), xyz(0,25))
  const frames = []
  // Integer time accumulator, measured in 1/(fps * 60) seconds.
  let credit = 0
  for (let render = 0; render < 2 * fps; ++render) {
    credit += 60
    while (credit >= fps) {
      const move = xy(frames.length < 60 ? 1 : -1)
      m.tick({move,sprint:true})
      same(runner.id,m.s.selected[0])
      const {tick,ball,phase,score,lastTouch} = m.s
      frames.push(structuredClone({tick,ball,phase,score,lastTouch,
        pos:runner.pos, vel:runner.vel, stride:runner.stride}))
      credit -= fps
    }
  }
  same(120, frames.length)
  return frames
}

function cadence(make) {
  const reference = replay(make, 60)
  for (const fps of [30,120]) {
    const actual = replay(make, fps)
    reference.forEach((frame,i) => same({fps,frame}, {fps,frame:actual[i]}))
  }
  check(reference[59].pos.x - reference[0].pos.x > 1, 'forward motion from input',
    [reference[0].pos,reference[59].pos])
  return {fps:[30,60,120], ticks:reference.length}
}

function turn(make) {
  const frames = replay(make, 60)
  let slip = 0
  for (let i = 1; i < frames.length; ++i) {
    const a = frames[i-1], b = frames[i]
    const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z
    // Root displacement against trapezoidal velocity integration. No mesh here.
    slip = Math.max(slip, Math.hypot(dx - (a.vel.x+b.vel.x)*dt/2, dz - (a.vel.z+b.vel.z)*dt/2))
  }
  const reverse = frames.findIndex((f,i) => i >= 60 && f.vel.x < 0)
  between('speed before reversal (m/s)', frames[59].vel.x, 3, 11)
  between('ticks until reversal', reverse - 59, 2, 60)
  between('max root motion error (m/tick)', slip, 0, 0.02)
  return {slip,reverseTick:frames[reverse].tick,frames}
}

function firstTime(make) {
  const m = make()
  const p = m.runner
  launch(m.s, xyz(p.pos.x + 0.85,radius,p.pos.z), xyz(-5))
  const frames = []
  for (let i = 0; i < 30; ++i) {
    m.tick(i === 0 ? {action:'shot',edge:'release',held:0.35} : {})
    const {tick,ball,lastTouch} = m.s
    frames.push(structuredClone({tick,pos:p.pos,vel:p.vel,stride:p.stride,ball,lastTouch}))
    if (lastTouch) {
      const distance = Math.hypot(lastTouch.pos.x-p.pos.x,lastTouch.pos.z-p.pos.z)
      same({playerId:p.id, tick, shot:true}, {playerId:lastTouch.playerId, tick:lastTouch.tick,
        shot:ball.vel.x > 5 && m.s.events.some(e => e.type === 'kick' && e.playerId === p.id && e.tick === tick)})
      between('first contact reach (m)', distance, 0, 1.3)
      return {distance,frames}
    }
    check(ball.vel.x < 0, 'incoming until touch', frames.at(-1))
  }
  check(false, 'first-time shot within 30 ticks', frames.at(-1))
}

export const physics = {
  travel, bounce, rest, curves,
  post:make => rebound(make,false),
  crossbar:make => rebound(make,true),
  cadence, turn, 'first-time':firstTime
}
