import {matchFactory} from './match.mjs'
import {between,check,launch,live,outcome,place,radius,restart,same,xy,xyz} from './support.mjs'

// Initial conditions only. The defender faces -X from (10,5), the forward +X.
// Each row describes a different approach to a stationary loose ball.
const cases = {
  'contact-clean':     {action:'tackle', runner:[7,5],      ball:[9.35,5], speed:0},
  'contact-miss':      {action:'slide',  runner:[6,5],      ball:[8,7],    speed:6},
  'contact-glance':    {action:'tackle', runner:[9.1,5.32], ball:[9.4,5],  speed:4},
  'contact-danger':    {action:'slide',  runner:[8.6,5],    ball:[8.86,5], speed:8},
  'contact-shoulder':  {action:'shoulder',runner:[9.65,5.46],ball:[9.1,5.8],speed:4},
  'contact-contest':   {action:'tackle', runner:[8.7,5],    ball:[9.35,5], speed:0}
}

const speed = v => Math.hypot(v.x,v.z)
const duration = 150

function input(action,tick) {
  // Re-press while recovering. A second impulse would be illegal.
  if (tick > 8) return
  const start = tick < 4 ? 1 : 4
  const edge = tick === start ? 'press' : tick === 3 || tick === 8 ? 'release' : 'hold'
  return {action,edge,held:(tick-start)/60}
}

/** Run the same 60 Hz commands under three frame schedules, with optional read-only observers. */
export function replayContacts(make,id,observer) {
  const spec = cases[id]
  if (!Object.hasOwn(cases,id)) throw new RangeError("Unknown contact case "+id)
  const states = [], frames = [], renders = []
  for (const fps of [30,60,120]) {
    const {s,runner,marker,tick} = make()
    place(runner,...spec.runner)
    place(marker,10,5).vel = xy(-spec.speed)
    launch(s,xyz(spec.ball[0],radius,spec.ball[1]))
    const actors = [runner,marker]
    const view = observer?.(actors,fps)
    try {
      for (let frame=0; frame<=duration*fps/60; frame++) {
        const target = Math.floor(frame*60/fps)
        while (s.tick < target) {
          const c = input(spec.action,s.tick+1)
          tick(id === 'contact-contest' ? c : undefined,c)
          const encoded = JSON.stringify(s)
          if (fps === 30) {
            states[s.tick] = encoded
            frames.push(structuredClone({tick:s.tick,actors,phase:s.phase,decision:outcome(s),
              placedTaker:s.restart?.preparedTick === s.tick ? s.restart.takerId : null,
              events:s.events.filter(e => e.tick === s.tick),ball:s.ball,lastTouch:s.lastTouch}))
          } else {
            check(encoded === states[s.tick],{sameStateAs30:true},{fps,tick:s.tick})
          }
        }
        if (view) {
          const before = JSON.stringify(s)
          view.draw(s)
          check(JSON.stringify(s) === before,'motion leaves match unchanged',{fps,tick:s.tick})
        }
      }
      if (view) renders.push(view.result())
    } finally {
      view?.dispose()
    }
  }
  return {frames,renders}
}

function assess(make,id) {
  const {frames} = replayContacts(make,id)
  const {action,speed:incoming} = cases[id]
  const [first] = frames
  const [runner,marker] = first.actors
  const all = frames.flatMap(f => f.events)
  const attempts = all.filter(e => e.type === 'tackle')
  const danger = id === 'contact-danger', miss = id === 'contact-miss'
  const shoulder = id === 'contact-shoulder', both = id === 'contact-contest'
  const glance = id === 'contact-glance'
  const initiators = both ? [runner,marker] : [marker]
  same(initiators.map(p => p.id).sort(),attempts.map(e => e.playerId).sort())
  for (const e of attempts) same([1,action],[e.tick,e.kind])
  const touches = attempts.filter(e => e.deliberate)
  if (miss || shoulder) {
    same([miss ? 'miss' : 'shoulder',0,null],[attempts[0].outcome,touches.length,first.lastTouch])
    same(xyz(),first.ball.vel)
  } else {
    same(initiators.length,touches.length)
    same(touches.at(-1).playerId,first.lastTouch?.playerId)
    // Equal and opposite tackles should mostly cancel. A lone boot sends it downfield.
    if (both) between('residual ball speed',speed(first.ball.vel),0,3)
    else between('ball away from boot',-first.ball.vel.x,1,11)
  }
  // Check for a second launch even if the solver failed to emit an event.
  for (let i=1;i<frames.length;++i) {
    const f = frames[i]
    if (f.phase !== 'live' || f.lastTouch?.tick > 1) break
    between('unassisted ball speed at tick '+f.tick,speed(f.ball.vel),0,speed(frames[i-1].ball.vel)+.001)
  }
  const expected = danger ? restart('direct',0,xy(8.765,5)) : live
  same(expected,first.decision)
  same(expected,frames.at(-1).decision)
  same(danger ? [[marker.id,'red']] : [],all.filter(e => e.type === 'card').map(e => [e.playerId,e.color]))
  same(danger,marker.red)
  same(danger ? 1 : 0,all.filter(e => e.type === 'whistle').length)
  if (danger) between('foul recovery',runner.recovery,.01,2)
  if (danger || glance || shoulder) between('balance after contact',runner.balance,0,.99999)
  else if (!both) same(1,runner.balance)
  if (incoming) {
    between('continued -X travel',-marker.vel.x,.01,incoming+.01)
    between('combined speed squared',speed(marker.vel)**2+speed(runner.vel)**2,0,incoming**2+.01)
  }
  if (shoulder) {
    between('runner pushed laterally',runner.vel.z,.01,incoming)
    between('marker counterforce',-marker.vel.z,.01,incoming)
  }
  for (const p of initiators) between('recovery on attempt',p.recovery,.05,2)
  const recovered = []
  for (const [i,p] of first.actors.entries()) {
    if (p.red) continue
    const history = frames.map(f => f.actors[i])
    for (const [n,q] of history.entries()) {
      between('balance',q.balance,0,1)
      between('recovery',q.recovery,0,n ? history[n-1].recovery+1e-8 : 2)
      if (miss && i && n) {
        between('coasting speed',speed(q.vel),0,speed(history[n-1].vel)+1e-6)
      }
    }
    same(0,history.at(-1).recovery)
    between('balance regained',history.at(-1).balance,.75,1)
    if (p.recovery) recovered.push([p.id,history.findIndex(q => !q.recovery)+1])
  }
  return {fps:[30,60,120],ticks:frames.length,touches:touches.length,decision:first.decision,
    ballVX:first.ball.vel.x,runnerVelocity:runner.vel,markerVelocity:marker.vel,recovered,
    impacts:first.actors.map(p => p.impact ?? null)}
}

export const contacts = Object.fromEntries(Object.keys(cases).map(id => [id,make => assess(make,id)]))

/** Impact identity is the initiating tick per player, independent of render time. */
export async function verifyImpacts(id,seed) {
  const {frames} = replayContacts(await matchFactory(seed),id)
  const [runner,marker] = frames[0].actors
  const expected = {
    'contact-miss':[[marker,'slide']],
    'contact-danger':[[runner,'fall'],[marker,'slide']],
    'contact-shoulder':[[runner,'pressure']],
    'contact-glance':[[runner,'stumble']]
  }
  if (!expected[id]) {
    // A clean boot contact alone must never floor the other participant.
    for (const q of [runner,marker]) check(q.impact?.kind !== 'fall','no fall',q.impact)
    return
  }
  for (const [p,kind] of expected[id]) {
    const hit = p.impact
    same({id:p.id,tick:1,kind},{id:p.id,tick:hit?.tick,kind:hit?.kind})
    between('push direction length',Math.hypot(hit.dx,hit.dz),.999,1.001)
    between('strength',hit.strength,0,1)
    check(Number.isInteger(hit.durationTicks) && hit.durationTicks>0,'duration in ticks',hit)
    if (kind === 'pressure') between('pressure toward +Z',hit.dz,.01,1)
    else between('push toward -X',-hit.dx,.01,1)
    if (kind === 'stumble' || kind === 'fall') {
      between('velocity along push',p.vel.x*hit.dx+p.vel.z*hit.dz,.01,cases[id].speed)
    }
    const placement = kind === 'fall' ? frames.find(f => f.placedTaker === p.id) : null
    if (kind === 'fall') {
      same(32,placement?.tick)
      const before = frames[placement.tick-2].actors[0]
      const after = placement.actors[0]
      same([xy(8.6,5),hit,true],[before.pos,before.impact,before.recovery>0])
      same([xy(placement.decision.restart.pos.x-.52,5),null,0],
        [after.pos,after.impact ?? null,after.recovery])
    }
    for (const f of frames) {
      const q = f.actors.find(a => a.id === p.id)
      const active = f.tick < (placement?.tick ?? Infinity) && f.tick-hit.tick < hit.durationTicks
      same({tick:f.tick,id:p.id,impact:active ? hit : null},
        {tick:f.tick,id:p.id,impact:q.impact ?? null})
    }
  }
}
