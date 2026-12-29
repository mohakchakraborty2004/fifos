import * as THREE from 'three'
import {stepBall,predictFlight} from '../ball/index.mjs'
import {createBallVisual} from '../ball/visual.mjs'
import {createPractice} from '../integration/practice.mjs'
import {playBounce,playPad} from './turn-inputs.mjs'
import {playback,localRates} from './cadence.mjs'
import {check,dt,radius,xyz,launch} from './support.mjs'

const drops = {
  drop:[xyz(0,2.11)], backspin:[xyz(0,.21),xyz(17,-4),xyz(0,0,40)],
  skim:[xyz(0,.125),xyz(22,-.7),xyz(0,0,-15)]
}
const error = (a,b)=>Math.max(...['pos','vel','spin'].flatMap(k=>
  ['x','y','z'].map(axis=>Math.abs(a[k][axis]-b[k][axis]))))
const horizontal = v=>Math.hypot(v.x,v.z)
const grounded = b=>b.pos.y<=radius+1e-8 && Math.abs(b.vel.y)<1e-8
const rolling = b=>grounded(b) && Math.hypot(b.vel.x+radius*b.spin.z,b.vel.z-radius*b.spin.x)<1e-6

function advance(s) {
  const ctx = {dt,tick:s.tick,contacts:[],touches:[],evidence:[],prevBall:{...s.ball.pos},emit(){}}
  stepBall(s,ctx)
  return ctx.path
}

/** Preserve the integrated challenge. Free path ends before player contact.
 * Recompute substeps only when B02 reproduces the authoritative tick exactly. */
export function reboundTrace({seed=42,route='drop',weather='dry'}={}) {
  const frames = []
  const save = (s,c)=>frames.push({s:structuredClone(s),c})
  const isolated = Object.hasOwn(drops,route)
  if (isolated) {
    const s = createPractice({seed,settings:{weather}}).getState()
    launch(s,...structuredClone(drops[route]))
    s.lastTouch = null
    save(s,null)
    for (let i=0;i<180;i++) {
      s.tick++
      advance(s)
      save(s,null)
    }
  } else {
    const run = route==='long'?playPad:playBounce
    run({seed,weather,route,loft:true},save)
  }
  const start = isolated?0:45
  const touches = frames.slice(start+1).filter(({s})=>s.lastTouch?.tick===s.tick)
    .map(({s})=>({tick:s.tick,kind:s.lastTouch.kind,id:s.lastTouch.playerId,team:s.possession,
      t:s.lastTouch.t,vy:s.ball.vel.y}))
  const initial = frames[start].s.ball
  const hits = [], path = [{tick:start,h:initial.pos.y-radius}]
  let settled=null,rollTick=null,forecastError=0,end=start
  for (let i=start+1;i<frames.length;i++) {
    const {s} = frames[i], before = frames[i-1].s.ball
    if (s.lastTouch?.tick===i || s.phase!=='live') break
    const copy = {...s,ball:structuredClone(before)}
    const samples = advance(copy)
    if (error(s.ball,copy.ball)>1e-9) break
    end = i
    if (i<=start+3) forecastError = Math.max(forecastError,error(predictFlight(initial,(i-start)*dt,weather),s.ball))
    for (const {pos,t} of samples.slice(1)) {
      const tick = i-1+t, h = pos.y-radius
      if (h<=1e-8 && path.at(-1).h>1e-8) {
        hits.push({tick,x:pos.x,z:pos.z,incidence:Math.atan2(-before.vel.y,horizontal(before.vel))*180/Math.PI,
          horizontal:[horizontal(before.vel),horizontal(s.ball.vel)],vy:[before.vel.y,s.ball.vel.y],
          spinBefore:before.spin,spinAfter:s.ball.spin})
      }
      path.push({tick,h})
    }
    if (grounded(s.ball)) settled ??= hits.at(-1)?.tick??i
    else settled = null
    if (rolling(s.ball)) rollTick ??= i
    else rollTick = null
  }
  for (const [i,hit] of hits.entries()) {
    const segment = path.filter(v=>v.tick>=hit.tick && v.tick<(hits[i+1]?.tick??Infinity))
    const peak = segment.reduce((a,b)=>a.h>b.h?a:b)
    hit.peak = peak.h
    hit.peakTick = peak.tick
    hit.truncated = peak.h>0 && peak===segment.at(-1)
  }
  const summary = {seed,weather,route,isolated,start,end,forecastError,hits,touches,
    settledSeconds:settled===null?null:(settled-start)*dt,rollTick,
    launchKind:frames[start].s.lastTouch?.kind,launchSpin:initial.spin}
  return {frames,path,summary}
}

/** Visible mesh centres at actual draw samples. Gap signs are relative to turf.
 * Fractional truth is a fresh B02 forecast within one verified free interval. */
export function reboundDisplay(trace,rates=[...localRates,...[30,60,120].map(fps=>({fps,wire:true}))]) {
  const {frames,summary:{start,end,hits,weather}} = trace
  return rates.map(rate=>{
    const mesh = createBallVisual(THREE,{quality:'low'})
    const rows = []
    const last = new THREE.Quaternion()
    const at = tick=>{
      const base = Math.floor(tick)
      return predictFlight(frames[base].s.ball,(tick-base)/60,weather)
    }
    try {
      playback(frames,rate,(s,{ballTick,dt})=>{
        mesh.update(s,dt,{ballTick})
        if (!(ballTick>=start && ballTick<=end)) return
        const truth = at(ballTick)
        const from = rows.at(-1)?.tick
        // Integrate observed angular velocity between displays by midpoint
        // quadrature, splitting at every known turf impulse. Compare deltas
        // rather than penalising a different starting panel orientation.
        let rotationErrorDeg = 0
        if (from!=null && ballTick>=from) {
          const cuts = hits.map(h=>h.tick).filter(t=>t>from && t<ballTick)
          let t = from
          for (const end of [...cuts,ballTick]) while (t<end) {
            const next = Math.min(t+.25,end)
            const axis = new THREE.Vector3().copy(at((t+next)/2).spin)
            const angle = axis.length()*(next-t)/60
            if (angle) last.premultiply(new THREE.Quaternion().setFromAxisAngle(axis.normalize(),angle))
            t = next
          }
          rotationErrorDeg = last.angleTo(mesh.root.quaternion)*180/Math.PI
        }
        last.copy(mesh.root.quaternion)
        rows.push({tick:ballTick,h:mesh.root.position.y-radius,rotationErrorDeg,
          errorMm:(mesh.root.position.y-truth.pos.y)*1000,
          spinError:Math.hypot(...['x','y','z'].map(k=>s.ball.spin[k]-truth.spin[k]))})
      })
    } finally { mesh.dispose() }
    const impacts = hits.map((hit,i)=>{
      const near = rows.filter(r=>Math.abs(r.tick-hit.tick)<=2)
      const flight = rows.filter(r=>r.tick>=hit.tick && r.tick<(hits[i+1]?.tick??Infinity))
      return {min:near.length?Math.min(...near.map(r=>r.h)):null,
        apex:flight.length?Math.max(...flight.map(r=>r.h)):null}
    })
    check(rows.length,'visible free flight',rate)
    return {...rate,impacts,samples:rows.length,maxHeightErrorMm:Math.max(...rows.map(r=>Math.abs(r.errorMm))),
      maxSpinStepDeg:Math.max(...rows.map(r=>r.rotationErrorDeg)),
      maxSpinFieldError:Math.max(...rows.map(r=>r.spinError))}
  })
}
