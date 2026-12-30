import {createSync,encodeSnapshot} from '../sync/index.mjs'
import {check} from './support.mjs'

/** One log of authoritative frames. Sample the production client at each
 * display time after all due input and packet deliveries, including repeats. */
export function playback(frames,{fps=60,odd=false,wire=false,paired=false,seat=1},draw) {
  let now = 0, prior, next = 0, packet = 0, drawn = 0
  const queue = []
  const sync = wire ? createSync({seat,send(){},now:()=>now}) : null
  try {
    for (let half=0;half<=2*(frames.length-1);half++) {
      const t = half/2
      now = t*1000/60
      if (wire && Number.isInteger(t)) {
        const {s,c} = frames[t]
        if (seat===0 && c) check(sync.input(c),'accepted predicted input',t)
        if (t%3===0) {
          queue.push({due:t+(paired && t ? t%6 ? 4.5 : 1.5 : 0),
            msg:encodeSnapshot(s,prior,t,1.8e12+now)})
          prior = s
        }
      }
      while (packet<queue.length && queue[packet].due<=t) {
        const {msg} = queue[packet++]
        check(sync.receive(msg),'accepted packet',msg.tick??msg.state.tick)
      }
      if (t!==next) continue
      next += !t && odd && fps===30 ? 1 : 60/fps
      const timing = {}
      const s = wire ? sync.sample(now,timing) : frames[Math.floor(t)].s
      const ballTick = wire ? timing.ballTick : s.tick
      draw(s,{t,ballTick,playerTicks:timing.playerTicks,dt:!t || (t===1 && fps===30 && odd)?1/60:1/fps})
      drawn++
    }
  } finally { sync?.dispose() }
  return drawn
}

export const localRates = [{fps:30},{fps:30,odd:true},{fps:60},{fps:120}]
