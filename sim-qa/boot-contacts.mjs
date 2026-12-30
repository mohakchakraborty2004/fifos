import {Triangle,Vector3} from 'three'
import {createPractice} from '../integration/practice.mjs'
import {playOpening} from './opening.mjs'
import {createViews,measureSurface} from './skins.mjs'
import {check,dt,radius} from './support.mjs'

// B10 binds the boot to Foot and Toe, laces to Foot alone, and socks to
// Foot and Leg. Keep sole, toe box and laces. Exclude the calf and ankle cuff.
export function bootGeometry(mesh,side) {
  const {skinIndex} = mesh.geometry.attributes
  const indices = mesh.geometry.index.array
  const names = mesh.skeleton.bones.map(b=>b.name)
  const vertices = [], local = new Map(), faces = []
  for (let i=0;i<skinIndex.count;i++) {
    if (names[skinIndex.getX(i)]!==side+'Foot') continue
    const second = names[skinIndex.getY(i)]
    if (second!==side+'Toe' && second!==side+'Foot') continue
    local.set(i,vertices.length)
    vertices.push(i)
  }
  for (let i=0;i<indices.length;i+=3) {
    if (!local.has(indices[i])) continue
    const face = [0,1,2].map(k=>local.get(indices[i+k]))
    if (face.every(Number.isInteger)) faces.push(face)
  }
  check(faces.length>0,'indexed B10 boot surface',{mesh:mesh.name,side})
  const buffers = [0,1].map(()=>vertices.map(()=>new Vector3()))
  let previous, current
  function draw() {
    previous = current
    current = previous===buffers[0] ? buffers[1] : buffers[0]
    for (let i=0;i<vertices.length;i++) {
      mesh.getVertexPosition(vertices[i],current[i]).applyMatrix4(mesh.matrixWorld)
    }
  }

  const tri = new Triangle(), nearest = new Vector3()
  function distance(points,point) {
    let squared = Infinity
    for (const [a,b,c] of faces) {
      tri.set(points[a],points[b],points[c])
      squared = Math.min(squared,tri.closestPointToPoint(point,nearest).distanceToSquared(point))
    }
    return Math.sqrt(squared)
  }

  function measure(hit,priorBall,endBall) {
    // The animation presents the confirmed touch on its numbered tick.
    // No sub-tick pose is transmitted. Interpolate corresponding vertices
    // separately for a timing estimate, leaving the measured pose intact.
    const estimate = previous.map((p,i)=>p.clone().lerp(current[i],hit.t))
    return {
      gapMm:1000*(distance(current,hit.pos)-radius),
      estimatedGapMm:1000*(distance(estimate,hit.pos)-radius),
      pointDistanceMm:hit.contactPoint ? 1000*distance(current,hit.contactPoint) : null,
      priorBallGapMm:1000*(distance(previous,priorBall)-radius),
      endBallGapMm:1000*(distance(current,endBall)-radius)
    }
  }
  function clearanceMm() {
    let y = Infinity
    for (const point of current) y = Math.min(y,point.y)
    return 1000*y
  }
  return {draw,measure,clearanceMm,vertices,points:()=>current,distanceTo:point=>distance(current,point)}
}

function observePlayer(views,player) {
  const model = views.model(player)
  const boots = model.levels.map(mesh=>({
    L:bootGeometry(mesh,'left'), R:bootGeometry(mesh,'right')
  }))
  function draw(s) {
    model.draw(s,dt,(_,i)=>{
      boots[i].L.draw()
      boots[i].R.draw()
    })
  }
  function measure(hit,priorBall,endBall) {
    const [close,broadcast] = boots.map(pair=>{
      const L = pair.L.measure(hit,priorBall,endBall)
      const R = pair.R.measure(hit,priorBall,endBall)
      // Select the nearest boot only for contacts without an anatomical label.
      return {foot:hit.foot ?? (L.gapMm<=R.gapMm ? 'L' : 'R'),L,R}
    })
    return {close,broadcast}
  }
  function clearance() {
    const [close,broadcast] = boots.map(pair=>({L:pair.L.clearanceMm(),R:pair.R.clearanceMm()}))
    return {close,broadcast}
  }
  return {draw,measure,clearance,dispose:model.dispose}
}

// Count consecutive 60 Hz samples, including both endpoints. Keep ties so
// the motion owner can inspect repeated missed steps on alternating strides.
function intervals(frames,qualifies) {
  const ranges = []
  for (const frame of frames) {
    if (!qualifies(frame)) continue
    const last = ranges.at(-1)
    if (last && last.end+1===frame.tick) last.end = frame.tick
    else ranges.push({start:frame.tick,end:frame.tick})
  }
  return ranges.map(({start,end})=>{
    const ticks = end-start+1
    return {start,end,ticks,seconds:ticks*dt}
  })
}

const airMm = 20, supportMm = 1

function summarizeCarry(frames) {
  check(frames.length===171 && frames.every((f,i)=>f.tick===135+i),
    'continuous Orlen carry from 135 through 305',frames.map(f=>f.tick))
  function summarize(level) {
    const lower = f=>Math.min(f[level].L,f[level].R)
    const airborne = intervals(frames,f=>lower(f)>airMm)
    const longestTicks = Math.max(0,...airborne.map(r=>r.ticks))
    const peak = frames.reduce((a,b)=>lower(a)>=lower(b) ? a : b)
    function foot(side) {
      const support = intervals(frames,f=>f[level][side]<=supportMm)
      return {support,supportTicks:support.reduce((sum,r)=>sum+r.ticks,0),
        minMm:Math.min(...frames.map(f=>f[level][side]))}
    }
    return {airborne,longestTicks,longestSeconds:longestTicks*dt,
      peakMm:lower(peak),peakTick:peak.tick,L:foot('L'),R:foot('R')}
  }
  return {playerId:'CBA-orl',airMm,supportMm,frames,
    close:summarize('close'),broadcast:summarize('broadcast')}
}

// Group consecutive rendered samples. The pitchside cadence has a one-tick
// transition at 108→109. Keep simulation spans and 30 FPS screen time separate.
function replayRuns(frames,qualifies) {
  const groups = []
  let current
  for (const frame of frames) {
    if (!qualifies(frame)) {
      current = undefined
      continue
    }
    if (!current) {
      current = []
      groups.push(current)
    }
    current.push(frame)
  }
  return groups.map(group=>{
    const start = group[0].tick, end = group.at(-1).tick, samples = group.length
    return {start,end,samples,elapsedSeconds:(end-start)*dt,displaySeconds:samples/30}
  })
}

function replaySummary(frames,level) {
  const airborne = replayRuns(frames,f=>f[level].minYmm>airMm)
  for (const run of airborne) {
    const samples = frames.filter(f=>f.tick>=run.start && f.tick<=run.end)
    const peak = samples.reduce((a,b)=>a[level].minYmm>=b[level].minYmm ? a : b)
    run.peakMm = peak[level].minYmm
    run.peakTick = peak.tick
  }
  function foot(side) {
    const support = replayRuns(frames,f=>f[level][side]<=supportMm)
    return {support,supportSamples:support.reduce((sum,r)=>sum+r.samples,0)}
  }
  return {airborne,L:foot('L'),R:foot('R')}
}

// Use a second solver and camera so the sparse live warmup and the replay
// state never affect the continuous contact measurements.
function pitchsideProbe(player) {
  const views = createViews()
  const model = views.model(player)
  const boots = model.levels.map(mesh=>[bootGeometry(mesh,'left'),bootGeometry(mesh,'right')])
  const frames = []
  let previous = -1
  function draw(s) {
    const tick = s.tick
    const warmup = tick<=88 && tick%11===0
    const even = tick>=92 && tick<=108 && tick%2===0
    const odd = tick>=109 && tick<=265 && tick%2===1
    if (!warmup && !even && !odd) return
    const deltaTicks = tick-previous
    previous = tick
    const elapsed = deltaTicks*dt
    views.update(s,elapsed)
    const levels = []
    model.draw(s,elapsed,(mesh,i)=>{
      if (warmup) return
      const [left,right] = boots[i]
      left.draw()
      right.draw()
      levels[i] = {L:left.clearanceMm(),R:right.clearanceMm(),minYmm:1000*measureSurface(mesh)}
    },warmup ? undefined : {replay:true})
    if (!warmup) frames.push({tick,deltaTicks,close:levels[0],broadcast:levels[1]})
  }
  function result() {
    check(frames.length===88 && frames.every((f,i)=>f.tick===(i<9 ? 92+2*i : 109+2*(i-9))),
      'Pitchside replay samples 92 through 265',frames.map(f=>f.tick))
    return {playerId:player.id,fps:30,airMm,supportMm,frames,
      close:replaySummary(frames,'close'),broadcast:replaySummary(frames,'broadcast')}
  }
  function dispose() {
    model.dispose()
    views.dispose()
  }
  return {draw,result,dispose}
}

/** Continuous, normal-input practice. Warm both detail levels from tick one
 * and keep the motion history through the opposing tackle and recovery. */
export async function scanBootContacts(seed,{carry=false}={}) {
  const drill = createPractice({seed})
  const views = createViews()
  const actors = new Map(), contacts = [], frames = []
  let pitchside, priorBall = {...drill.getState().ball.pos}
  try {
    for (const p of drill.getState().players) actors.set(p.id,observePlayer(views,p))
    if (carry) {
      pitchside = pitchsideProbe(drill.getState().players.find(p=>p.id==='CBA-orl'))
      pitchside.draw(drill.getState())
    }
    const trace = await playOpening(drill,'cutback',(_,s)=>{
      pitchside?.draw(s)
      views.update(s,dt)
      for (const actor of actors.values()) actor.draw(s)
      if (carry && s.tick>=135 && s.tick<=305) {
        frames.push({tick:s.tick,...actors.get('CBA-orl').clearance()})
      }
      // The event stream retains earlier touches on a multi-contact tick.
      for (const hit of s.events) {
        if (hit.tick!==s.tick || hit.type!=='kick' || hit.deliberate!==true ||
          !['dribble','cutback'].includes(hit.kind)) continue
        check(hit.pos && hit.t>=0 && hit.t<=1,'timed B02 contact',hit)
        const actor = actors.get(hit.playerId)
        contacts.push({
          hit:structuredClone(hit),seconds:(hit.tick-1+hit.t)*dt,
          ...actor.measure(hit,priorBall,s.ball.pos)
        })
      }
      priorBall = {...s.ball.pos}
    })
    check(contacts.some(c=>c.hit.kind==='dribble') && contacts.some(c=>c.hit.kind==='cutback'),
      'confirmed dribble and cutback',trace)
    const report = {seed,contacts,score:trace.score,goalTick:drill.getState().events.find(e=>e.type==='goal')?.tick}
    if (carry) {
      report.carry = summarizeCarry(frames)
      report.pitchside = pitchside.result()
    }
    return report
  } finally {
    pitchside?.dispose()
    for (const actor of actors.values()) actor.dispose()
    views.dispose()
  }
}
