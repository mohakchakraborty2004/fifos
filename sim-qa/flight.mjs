import {between,check,goal,launch,live,outcome,place,radius,same,xyz} from './support.mjs'

const length = v => Math.hypot(v.x,v.y,v.z)
const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)

/** Replay from fresh XIs. Compare every tick even on frames that span two ticks. */
export function replayRates(make,ticks,setup,oddContact=false) {
  const states = [], reports = []
  for (const fps of [30,60,120]) {
    const m = make()
    const run = setup(m,fps)
    const start = m.s.tick
    try {
      // Shift 30 Hz by one tick to capture an odd-numbered release exactly.
      const offset = fps===30 && oddContact ? 1 : 0
      for (let frame=0;m.s.tick<start+ticks;frame++) {
        const target = start+Math.min(ticks,Math.floor(frame*60/fps)-offset)
        while (m.s.tick<target) {
          run.advance()
          const {tick} = m.s
          const encoded = JSON.stringify(m.s)
          if (fps===30) states[tick] = encoded
          else check(states[tick]===encoded,'identical 60 Hz simulation',{fps,tick})
        }
        run.draw?.()
      }
      reports.push({fps,...run.result()})
    } finally {
      run.dispose?.()
    }
  }
  return reports
}

export function weightedKicks(make) {
  return ['pass','placed','power'].map(action => {
    const speeds = [], metres = []
    for (const held of [.1,.4,.7]) {
      const [report] = replayRates(make,30,({s,runner,tick}) => {
        place(runner,0,0)
        launch(s,xyz(.58,radius,.13))
        let speed
        return {
          advance() {
            tick(s.tick ? {} : {action,held,edge:'release'})
            if (s.tick===1) speed = length(s.ball.vel)
            same([runner.id,action,1],[s.lastTouch?.playerId,s.lastTouch?.kind,s.lastTouch?.tick])
          },
          result() {
            same(1,s.events.filter(e => e.type==='kick').length)
            return {speed,travel:s.ball.pos.x-.58}
          }
        }
      })
      speeds.push(report.speed)
      metres.push(report.travel)
    }
    for (const series of [speeds,metres]) {
      check(series.every((v,i) => v>0 && (!i || v>series[i-1])),action+' rises with charge',series)
    }
    return {action,speeds,metres}
  })
}

/** Only B02 can confirm a kick. Supply a known net impulse at the very
 * end of a tick so drag cannot be mistaken for an extra mass factor. */
export function impulse(make) {
  const results = []
  for (const push of [4.3,12.9,30]) for (const boot of [0,12]) {
    const m = make()
    const {s,runner} = m
    launch(s,xyz(0,2))
    const spin = xyz(0,-20,4)
    const contact = {id:'one',kind:'shot',playerId:runner.id,team:0,t:1,
      pos:xyz(0,2),radius:.1,vel:xyz(boot),impulse:xyz(push),spin}
    for (let i=0;i<2;i++) {
      const ctx = m.context()
      ctx.contacts.push(structuredClone(contact))
      m.stepBall(s,ctx)
      same(1-i,ctx.touches.length)
      if (!i) {
        const expected = Math.min(push,25.8)/.43
        between('net impulse / mass',s.ball.vel.x,expected-1e-6,expected+1e-6)
        same(spin,s.ball.spin)
        results.push({push,boot,vx:s.ball.vel.x})
      }
    }
    same(1,s.events.filter(e => e.type==='kick').length)
  }
  return {results}
}

export async function prediction(make) {
  const {predictFlight} = await import('../ball/index.mjs')
  check(typeof predictFlight==='function','B02 predictFlight export',typeof predictFlight)
  let maxError = 0
  for (const weather of ['dry','wet']) for (const spin of [-45,0,45]) {
    const m = make({weather})
    launch(m.s,xyz(-14,2),xyz(19,1),xyz(0,spin,8))
    const start = structuredClone(m.s.ball)
    const expected = structuredClone(start)
    for (let tick=1;tick<=90;tick++) {
      m.tick()
      same(null,m.s.lastTouch)
      if (![15,45,90].includes(tick)) continue
      const predicted = predictFlight(start,tick/60,m.s.settings.weather)
      same(expected,start)
      for (const k of ['pos','vel','spin']) {
        check(predicted[k]!==start[k],'detached '+k,predicted[k])
        const error = distance(predicted[k],m.s.ball[k])
        between(weather+' '+k+' tick '+tick,error,0,1e-6)
        maxError = Math.max(maxError,error)
      }
    }
  }
  return {maxError}
}

export function launchDive({s,teams},z) {
  const keeper = place(teams[1].find(p=>p.position==='GK'),51,0)
  s.selected[1] = keeper.id
  launch(s,xyz(40,1,z),xyz(27,2))
  return keeper
}

/** C08 hand is relative to the feet, in world axes. Compare the surface of
 * either 125 mm glove with the ball at the reported fraction of this tick. */
export function palmPosition(p) {
  const h = p.keeper.hand
  return xyz(p.pos.x+h.x,h.y,p.pos.z+h.z)
}

export function clearance(prior,hand,hit) {
  const palm = xyz()
  for (const axis of ['x','y','z']) palm[axis]=prior[axis]+hit.t*(hand[axis]-prior[axis])
  const nearest = Math.min(...[-.11,.11].map(dz => distance(hit.pos,{...palm,z:palm.z+dz})))
  return nearest-(radius+.125)
}

export function diveRange(make) {
  return [-3.25,-1.5,1.5,3.25].map(z => {
    const [report] = replayRates(make,36,({s,teams,tick}) => {
      const keeper = launchDive({s,teams},z)
      const reachable = Math.abs(z)<2
      let dive,save,prior,gloveGap
      return {
        advance() {
          tick()
          const k = keeper.keeper
          if (!dive && k.mode==='dive') dive = s.tick
          const hand = palmPosition(keeper)
          const hit = s.lastTouch
          if (hit?.tick===s.tick && hit.save) {
            same([keeper.id,'parry'],[hit.playerId,hit.kind])
            check(prior && dive && dive<s.tick,'dive before save',{dive,hit})
            gloveGap = clearance(prior,hand,hit)
            between('glove clearance at swept contact',gloveGap,-.01,.01)
            check(s.ball.vel.x<0 && z*s.ball.vel.z>0,'parry away from goal and centre',s.ball.vel)
            save = s.tick
          }
          prior = hand
        },
        result() {
          const goals = s.events.filter(e=>e.type==='goal')
          check(dive>0,'dive toward the shot',{z,dive})
          same([reachable?1:0,reachable?0:1],[s.events.filter(e=>e.type==='save').length,goals.length])
          if (reachable) same(25,save)
          same(reachable?live:goal,outcome(s,goals[0]))
          if (!reachable) same(null,s.lastTouch)
          return {z,dive,save,gloveGap,goal:goals[0]?.tick}
        }
      }
    })
    return report
  })
}
