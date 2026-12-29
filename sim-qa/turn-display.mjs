import {Vector3} from 'three'
import {radius,check} from './support.mjs'
import {createViews} from './skins.mjs'
import {bootGeometry} from './boot-contacts.mjs'
import {soleProbe,stances,distribution} from './stance.mjs'
import {playReversal,playLane,playTurn,playPad} from './turn-inputs.mjs'
import {playback,localRates} from './cadence.mjs'

const degrees = 180/Math.PI
const wrap = a=>Math.atan2(Math.sin(a),Math.cos(a))
const yaw = p=>Math.atan2(p.facing.x,p.facing.z)

function support([left,right],fps) {
  let run, longest=null, peak=0
  for (const [i,l] of left.entries()) {
    const h = Math.min(l.minMm,right[i].minMm)
    peak = Math.max(peak,h)
    if (h<=20) { run=null; continue }
    run ??= {from:l.tick,samples:0}
    run.to = l.tick
    run.samples++
    run.ms = 1000*run.samples/fps
    if (!longest || run.samples>longest.samples) longest = run
  }
  const plants = [left,right].map(f=>stances(f))
  const loaded = plants.flatMap((p,i)=>p.windows.filter(w=>w.type==='loaded')
    .map(w=>({...w,foot:i?'R':'L'})))
  return {longest,peak,loadedSamples:plants.map(p=>p.loadedSamples),
    driftMm:distribution(loaded.map(w=>w.vertexMm)),worst:loaded.sort((a,b)=>b.vertexMm-a.vertexMm)[0]}
}

/** Keep a fresh animation history per cadence. Use only observed pose cursors
 * for C06. Authority at the displayed time is sampled solely for comparison. */
export async function inspectTurn(options={},rates=localRates) {
  const {mode='lane',jockey=false} = options
  const run = {reversal:playReversal,lane:playLane,practice:playTurn,pad:playPad}[mode]
  const cut = mode==='reversal'?91:mode==='practice'?options.cut??199:
    mode==='pad'||jockey?201:(options.approach??100)+1
  const frames = []
  await run(options,(s,c)=>frames.push({s:structuredClone(s),c}))
  if (jockey) frames.shift() // C06 first draws after movePlayer at tick 80.
  const id = frames.find(f=>f.s.tick===cut-1).s.selected[0]
  const authority = frames.map(({s})=>s.players.find(q=>q.id===id))
  const views = createViews({kitMotion:true})
  try {
    return rates.map(rate=>{
      const p = structuredClone(authority[0])
      const model = views.model(p)
      const probes = model.levels.map(mesh=>['left','right'].map(side=>{
        const boot = bootGeometry(mesh,side)
        const read = soleProbe(mesh,boot)
        return {samples:[],sample(tick) {boot.draw();this.samples.push({tick,...read()})}}
      }))
      let previous,switched=false
      const rows = [], switches = []
      const forward = new Vector3()
      try {
        playback(frames,rate,(s,{t,ballTick,playerTicks,dt})=>{
          const shown = s.players.find(q=>q.id===id)
          if (s.tick>=cut && (s.selected[0]!==id || s.phase!=='live')) switched=true
          if (!shown || switched) return
          for (const key of Object.keys(p)) if (!(key in shown)) delete p[key]
          Object.assign(p,shown)
          const cursor = playerTicks?.[id]
          const touch = s.lastTouch, f = ballTick-s.tick+1
          const opts = rate.replay ? {replay:true} : {}
          if (jockey) opts.tickFraction = 1
          if (Number.isFinite(cursor)) opts.poseTick = cursor
          if (touch?.playerId===id && touch.tick===s.tick && Number.isFinite(touch.t) &&
              touch.t>=0 && touch.t<=f && f<=1) opts.tickFraction=f
          views.update(s,dt)
          const clock = frames[0].s.tick+t
          model.draw(s,dt,(_,level)=>{
            if (clock>=cut-1) for (const probe of probes[level]) probe.sample(clock)
          },opts)
          forward.set(0,0,1).applyQuaternion(model.root.quaternion)
          const root = Math.atan2(forward.x,forward.z)
          const reference = rate.wire ? cursor??(rate.seat===0?Math.floor(t):ballTick) : s.tick
          const index = reference-frames[0].s.tick
          const a = authority[Math.floor(index)], b = authority[Math.ceil(index)]
          const expected = a && b ? yaw(a)+wrap(yaw(b)-yaw(a))*(index%1) : null
          const row = {clock,tick:s.tick,cursor,reference,root,selected:s.selected[0]===id,
            delta:previous?Math.abs(wrap(root-previous.root))*degrees:0,
            headingError:expected===null?null:Math.abs(wrap(yaw(p)-expected))*degrees,
            rootError:expected===null?null:Math.abs(wrap(root-expected))*degrees}
          if (previous && row.selected!==previous.selected) {
            switches.push({clock,selected:row.selected,from:previous.cursor,to:cursor,
              stepDeg:row.delta,errorDeg:row.rootError})
          }
          if (clock>=cut) rows.push(row)
          previous = row
        })
      } finally { model.dispose() }
      const turn = rows.filter(r=>r.clock<cut+45)
      const full = rows.filter(r=>r.clock<cut+80)
      return {...rate,id,cut,switches,fullPeakDeg:Math.max(...full.map(r=>r.delta)),draws:turn.length,rotated:turn.filter(r=>r.delta>1e-5).length,
        peakDeg:Math.max(...turn.map(r=>r.delta)),
        headingError:Math.max(...turn.map(r=>r.headingError??0)),
        rootError:Math.max(...turn.map(r=>r.rootError??0)),
        held:turn.filter((r,i)=>i && r.cursor!=null && r.cursor===turn[i-1].cursor).length,
        heldJumps:turn.filter((r,i)=>i && r.cursor!=null && r.cursor===turn[i-1].cursor && r.delta>1e-5).length,
        levels:probes.map(pair=>support(pair.map(f=>f.samples),rate.fps)),rows}
    })
  } finally { views.dispose() }
}

/** One true-impact history per observed hit. All prior poses use the same
 * endpoint options as the displayed trace. Count one hit per tick even if
 * the cadence displays the state twice. A skipped tick has no rendered hit.
 * onFrame observes every local draw in range, including loose balls, repeated
 * states and stoppages. It never observes the isolated impact histories. */
export function inspectTurnContacts(options={},rate={fps:60},onFrame) {
  const {mode='lane',id='CBA-orl',from=0,to=Infinity} = options
  const frames = [], hits = []
  const run = {lane:playLane,practice:playTurn,pad:playPad}[mode]
  run(options,(s,_,touches)=>{
    frames.push({s:structuredClone(s)})
    if (s.tick<from || s.tick>to) return
    const relevant = h=>h?.tick===s.tick && h.playerId===id && h.kind==='dribble'
    const accepted = (touches??s.events.filter(e=>e.type==='kick')).filter(relevant)
    const h = s.lastTouch
    if (!accepted.length && !relevant(h)) return
    check(accepted.length===1 && relevant(h) && accepted[0].t===h.t && accepted[0].foot===h.foot,
      'one confirmed dribble visible in lastTouch',{tick:s.tick,accepted,lastTouch:h})
    hits.push(structuredClone(h))
  })
  const views = createViews({kitMotion:true})
  const schedule = []
  playback(frames,rate,(s,{dt,t})=>schedule.push({s,dt,t}))
  function scan(target) {
    const p = {}, samples = new Map()
    let model,boots
    try {
      for (const {s,dt,t} of schedule) {
        const q = s.players.find(q=>q.id===id)
        if (!q || q.red) break
        for (const key of Object.keys(p)) if (!(key in q)) delete p[key]
        Object.assign(p,q)
        if (!model) {
          model = views.model(p)
          boots = model.levels.map(mesh=>[bootGeometry(mesh,'left'),bootGeometry(mesh,'right')])
        }
        const h = s.lastTouch
        const local = h?.playerId===id && h.tick===s.tick && Number.isFinite(h.t) && h.t>=0 && h.t<=1
        const opts = local ? {tickFraction:target?.tick===s.tick ? h.t : 1} : undefined
        const report = !target && onFrame && s.tick>=from && s.tick<=to
        const sample = target ? s.tick===target.tick : report || hits.some(hit=>Math.abs(hit.tick-s.tick)<=2)
        views.update(s,dt)
        const levels = []
        model.draw(s,dt,(_,level)=>{
          if (!sample) return
          levels[level] = boots[level].map(b=>{
            b.draw()
            return 1000*(b.distanceTo(target?.pos??s.ball.pos)-radius)
          })
        },opts)
        if (report) {
          const toe = side=>model.joints[side+'Toe'].getWorldPosition(new Vector3()).toArray()
          onFrame({t,tick:s.tick,id,phase:s.phase,selected:s.selected[p.team],possession:s.possession,
            root:p.pos,ball:s.ball.pos,foot:local?h.foot:undefined,toes:[toe('left'),toe('right')],
            gapMm:levels,floorMm:boots.map(pair=>pair.map(b=>b.clearanceMm()))})
        }
        if (sample && !samples.has(s.tick)) samples.set(s.tick,levels)
        if (target && sample) break
      }
      return samples
    } finally { model?.dispose() }
  }
  try {
    const visible = scan()
    return hits.map(h=>{
      const endpoint = visible.get(h.tick)
      const impact = endpoint && scan(h).get(h.tick)
      const adjacent = [...visible].filter(([tick])=>tick!==h.tick && Math.abs(tick-h.tick)<=2)
      return {id,tick:h.tick,t:h.t,foot:h.foot,drawn:!!endpoint,impact,endpoint,adjacent}
    })
  } finally { views.dispose() }
}
