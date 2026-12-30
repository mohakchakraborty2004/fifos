import {check, goal, goalLine, launch, live, outcome, radius, same, touchLine, xyz} from './support.mjs'

/** Geometry on the outside edge. Tangency keeps the ball in play. */
function tangent(make, pos) {
  const m = make()
  launch(m.s, pos)
  m.tick()
  same(live, outcome(m.s))
  same('live', m.s.phase)
  return outcome(m.s)
}

/** Strike at 33 m/s through the plane in one step and follow through confirmation. */
function fastGoal(make) {
  const m = make()
  launch(m.s, xyz(goalLine - 0.25,1), xyz(33))
  m.tick()
  const goals = new Map()
  for (let i = 0; i < 180; ++i) {
    const events = m.s.events.filter(e => e.type === 'goal')
    check(events.length <= 1, 'one goal event', events)
    for (const e of events) goals.set(e.id,e)
    same([1,0], m.s.score)
    if (m.s.restart && i >= 10) break
    m.tick()
  }
  same(1, goals.size)
  const [event] = goals.values()
  const result = outcome(m.s,event)
  same(goal,result)
  return result
}

/** A legal full crossing inside one tick can be lost when looking at endpoints alone. */
function rebound(make) {
  const m = make()
  const path = [52.48,52.64,52.49].map((x,i) => ({t:i/2,pos:xyz(x,1)}))
  launch(m.s, path.at(-1).pos, xyz(-18))
  const ctx = m.context()
  ctx.prevBall = {...path[0].pos}
  ctx.path = path
  const decision = m.adjudicate(ctx)
  const result = outcome(m.s,decision)
  same(goal,result)
  return result
}

function outsideNet(make) {
  const m = make()
  launch(m.s, xyz(goalLine + 0.75,1,4.0), xyz(0,0,-33))
  const ctx = m.context()
  m.stepBall(m.s,ctx)
  const net = m.s.events.find(e => e.type === 'net')
  check(net && net.pos?.x > goalLine && Math.abs(net.pos.z - m.pitch.postZ) < 0.15,
    'outside side-net impact in world coordinates', m.s.events)
  const decision = m.adjudicate(ctx)
  check(decision?.type !== 'goal', 'no goal', decision)
  same([0,0],m.s.score)
  return {net,decision}
}

export const lines = {
  'goal-line':make => tangent(make,xyz(goalLine + radius,1)),
  'touch-line':make => tangent(make,xyz(5,1,touchLine + radius)),
  'fast-goal':fastGoal,
  'cross-and-return':rebound,
  'outside-net':outsideNet
}
