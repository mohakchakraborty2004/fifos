import {distribution,stances} from './stance.mjs'

const sides=['L','R']
const range = a => [Math.min(...a),Math.max(...a)]
const wrap = d => (d%360 + 540)%360 - 180
const flat = (f,mm) => Math.max(f.heel.minMm,f.fore.minMm)<=mm
const delta = (a,b) => Math.hypot(a.x-b.x,a.z-b.z)*1000

// Pearson correlation of measured excursions. A stationary signal has no
// definable phase, so report null rather than interpreting it as lockstep.
function correlation(x,y) {
  const mean = a => a.reduce((s,v)=>s+v,0)/a.length
  const mx=mean(x), my=mean(y)
  let xx=0,yy=0,xy=0
  for(let i=0;i<x.length;i++){
    const u=x[i]-mx,v=y[i]-my
    xx+=u*u
    yy+=v*v
    xy+=u*v
  }
  return x.length<3 || Math.min(xx,yy)<1e-10 ? null : xy/Math.sqrt(xx*yy)
}

function peak(rows,key) {
  let best=null
  for(const r of rows) if(Number.isFinite(r[key]) && (!best || r[key]>best[key])) best=r
  return best
}

// Track every transition before splitting commands or classifying pivots.
// The same skin vertex must be low at both draws to count as common.
// This includes toe-off, turns, release and contact with a sliding opponent.
function movement(a,b,from,to,side) {
  let lowMm=null,vertexMm=0,common=0,patch
  for(const key of ['heel','fore']) for(const [i,p] of a[key].vertices.entries()){
    const q=b[key].vertices[i], d=delta(p,q)
    vertexMm=Math.max(vertexMm,d)
    if(Math.max(p.y,q.y)<=.005){
      common++
      if(lowMm===null || d>lowMm){lowMm=d;patch=key}
    }
  }
  return {from:from.tick,tick:to.tick,side,before:from.mode,after:to.mode,
    priorAction:from.action??from.hit?.kind,action:to.action??to.hit?.kind,
    impactChanged:from.impact!==to.impact,phaseChanged:from.phase!==to.phase,
    selectionChanged:from.selected!==to.selected,lowMm,common,patch,vertexMm,flat:flat(a,5)&&flat(b,5),
    yawDeg:wrap((b.yaw-a.yaw)*180/Math.PI),startMm:a.minMm,endMm:b.minMm}
}

function support(rows,level,side,mm) {
  const samples=rows.map(r=>({tick:r.tick,...r[level][side]}))
  const {windows,loadedSamples,flatSamples,vertices}=stances(samples,mm)
  const loaded=windows.filter(w=>w.type==='loaded')
  const grounded=samples.filter(s=>s.minMm<=mm).length
  return {grounded,duty:grounded/rows.length,flatSamples,loadedSamples,
    drift:vertices,worst:peak(loaded,'vertexMm'),spanMs:distribution(loaded.map(w=>(w.end-w.start)*1000/60))}
}

function ground(rows,level) {
  const steps=[],air=[],plants=[],contacts=[],overlaps=[]
  let flight
  for(const [i,row] of rows.entries()){
    const pair=row[level], prev=rows[i-1]
    if(prev) for(const side of sides){
      steps.push(movement(prev[level][side],pair[side],prev,row,side))
      if(prev[level][side].minMm>5 && pair[side].minMm<=5) plants.push({tick:row.tick,side})
    }
    const floor=Math.min(pair.L.minMm,pair.R.minMm)
    if(floor>20){
      if(!flight) air.push(flight={start:row.tick,peakMm:0,samples:0})
      flight.end=row.tick
      flight.samples++
      flight.peakMm=Math.max(flight.peakMm,floor)
    }else flight=null
    for(const side of sides) if(pair[side].gapMm<0)
      overlaps.push({tick:row.tick,side,gapMm:pair[side].gapMm,confirmed:!!row.hit})
    if(row.hit) contacts.push({tick:row.tick,kind:row.hit.kind,foot:row.hit.foot,
      L:pair.L.gapMm,R:pair.R.gapMm})
  }
  const both=steps.filter(s=>s.flat)
  const common=steps.filter(s=>s.common)
  const transition=steps.filter(s=>s.before!==s.after || s.action!==s.priorAction ||
    s.selectionChanged || s.impactChanged || s.phaseChanged)
  const stats=a=>({mm:distribution(a.map(s=>s.lowMm)),worst:peak(a,'lowMm')})
  return {
    at5:Object.fromEntries(sides.map(side=>[side,support(rows,level,side,5)])),
    at6:Object.fromEntries(sides.map(side=>[side,support(rows,level,side,6)])),
    common:stats(common),flat:stats(both),worstStep:peak(steps,'vertexMm'),
    boundary:stats(transition.filter(s=>s.common)),transitions:transition,
    air,plants,contacts,overlaps,clearanceMm:range(rows.flatMap(r=>sides.map(side=>r[level][side].minMm)))
  }
}

// Cadence uses alternating entries, never count a double landing as two
// steps. Keep the unfiltered observations separately in ground().plants.
function cadence(plants){
  const alternating=[]
  for(const [i,p] of plants.entries()){
    if(p.tick===plants[i-1]?.tick || p.tick===plants[i+1]?.tick)continue
    if(alternating.at(-1)?.side!==p.side) alternating.push(p)
  }
  const n=alternating.length
  const stepSpan=n<2 ? 0 : alternating[n-1].tick-alternating[0].tick
  return {entries:n,stepSpan,stepsPerMinute:n>=3 ? 3600*(n-1)/stepSpan:null}
}

function segment(rows,plants) {
  const start=rows[0].tick,end=rows.at(-1).tick
  const axis=k=>rows.map(r=>r[k])
  const ranges=Object.fromEntries(['speed','hipYmm','headYmm','hipSideMm','leanDeg','hipsDeg',
    'shouldersDeg','twistDeg','headDeg','armL','armR','kneeL','kneeR','elbowL','elbowR'].map(k=>[k,range(axis(k))]))
  // One crossing is a change of leading ankle. Ignore zero differences.
  // This is a separate cadence estimate for comparison with turf contacts.
  const passes=[]
  let sign=0
  for(const r of rows){
    if(!r.leadMm)continue
    const next=Math.sign(r.leadMm)
    if(sign && next!==sign) passes.push({tick:r.tick,side:next>0?'L':'R'})
    sign=next
  }
  const feet=rows.map(r=>r.broadcast)
  // Lateral pelvis offset relative to the single supporting ankle, +left.
  const overFoot={}
  for(const s of sides){
    const support=rows.filter(r=>r.broadcast[s].minMm<=5 && r.broadcast[s==='L'?'R':'L'].minMm>5)
    overFoot[s]={samples:support.length,mm:support.length?range(support.map(r=>r['offset'+s])):null}
  }
  return {start,end,samples:rows.length,...ranges,overFoot,
    duty:sides.map(s=>feet.filter(f=>f[s].minMm<=5).length/feet.length),
    ...cadence(plants.filter(p=>p.tick>=start && p.tick<=end)),
    anklePasses:cadence(passes),
    hipShoulderR:correlation(axis('hipsDeg'),axis('shouldersDeg')),
    jumps:Object.fromEntries(['angleRad','ankleMm','hipVerticalMm'].map(k=>[k,peak(axis('step'),k)]))}
}

export function summarizeGait(rows) {
  const broadcast=ground(rows,'broadcast'),close=ground(rows,'close')
  const groups=Map.groupBy(rows,r=>r.mode)
  return {broadcast,close,all:segment(rows,broadcast.plants),
    segments:Object.fromEntries(Array.from(groups,([k,list])=>[k,segment(list,broadcast.plants)]))}
}

// Pair simultaneous poses only. A 60-tick rolling window exposes temporary
// synchronization even when the players later diverge. No stride metadata.
export function synchrony(players) {
  const pairs=[]
  for(const [i,[a,x]]of players.entries())for(const [b,y] of players.slice(i+1)){
    const eligible=x.map((r,j)=>r.offBall && y[j].offBall && Math.min(r.speed,y[j].speed)>1)
    const indices=eligible.flatMap((ok,i)=>ok?[i]:[])
    const measure=ix=>({samples:ix.length,start:x[ix[0]]?.tick,end:x[ix.at(-1)]?.tick,
      legs:correlation(ix.map(i=>x[i].leadMm),ix.map(i=>y[i].leadMm)),
      arms:correlation(ix.map(i=>x[i].armL-x[i].armR),ix.map(i=>y[i].armL-y[i].armR))})
    let peak=null,first=0
    for(const i of indices){
      if(!eligible[i-1])first=i
      while(x[i].tick-x[first].tick>=60)first++
      if(!i || x[i].tick-x[first].tick+(x[i].tick-x[i-1].tick)<60)continue
      const w=measure(Array.from({length:i-first+1},(_,j)=>first+j))
      if(w.legs!=null && (!peak || w.legs>peak.legs))peak=w
    }
    pairs.push({a,b,...measure(indices),peak})
  }
  return pairs
}
