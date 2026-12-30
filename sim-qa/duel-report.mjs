import {parseArgs} from 'node:util'
import {inspectDuel} from './index.mjs'
import {distribution} from './stance.mjs'

const {values,positionals} = parseArgs({allowPositionals:true,options:{
  phase:{type:'string',default:'even'},
  'check-slip':{type:'boolean'},json:{type:'boolean'},geometry:{type:'boolean'},hz:{type:'string'},seed:{type:'string'}
}})
const rates = values.hz ? [Number(values.hz)] : [30,60,120]
const routes = positionals.length ? positionals : ['inside','loss','outside','fall']
if (values.phase!=='even' && !rates.includes(30)) throw new Error('--phase applies to 30 Hz live draws')
const results = []
for (const route of routes) {
  const report = await inspectDuel(Number(values.seed??42),route,{rates,geometry:values.geometry,phase:values.phase})
  results.push(report)
  if (!values.json) print(report)
}
if (values.json) console.log(JSON.stringify(results))

// One observation per stance, never pool multiple draw rates or meshes.
const groups = new Map()
for (const {tracks} of results) for (const track of tracks) {
  const key = [track.mode,track.hz,track.phase].filter(Boolean).join(' ')
  if (!groups.has(key)) groups.set(key,[])
  groups.get(key).push(track)
}
for (const [label,tracks] of groups) {
  for (const level of ['close','broadcast']) {
    const windows = tracks.flatMap(t=>Object.values(t.players).flatMap(p=>
      ['L','R'].flatMap(s=>p[level]?.[s].windows??[])))
    const loaded = windows.filter(w=>w.type==='loaded')
    const slip = distribution(loaded.map(w=>w.slipMm))
    const count = ws=>ws.reduce((n,w)=>n+w.samples,0)
    if (!values.json) console.log(label,level,'loaded/flat samples',count(loaded),count(windows),
      'pooled stance slip mm',slip,'vertex mm',distribution(loaded.map(w=>w.vertexMm)))
    if (values['check-slip'] && (!slip.count || slip.p95>20)) {
      console.error(label,level,'expected measured p95 <=20 mm, actual',slip)
      process.exitCode = 1
    }
  }
}

function print({scenario:s,tracks}) {
  const fmt = n=>n==null ? 'n/a' : n.toFixed(2)
  console.log(s.route,'seed',s.seed,'phases',s.phases.map(p=>p.tick+' '+p.phase).join(', '))
  console.log(s.events.filter(e=>e.tick<=250).map(e=>[e.tick,e.playerId,e.outcome??e.kind??e.type].join(' ')).join(', '))
  for (const t of tracks) {
    console.log(t.mode,t.hz,'Hz',t.phase??'',t.frames.length,'distinct draws in 90–204')
    for (const [id,p] of Object.entries(t.players)) {
      if (!p.samples) continue
      const {ankleMm:a,hipVerticalMm:h,angleRad:r} = p.peaks
      const step = q=>q.from+'→'+q.tick
      console.log(id,'peak ankle mm',a.ankle,fmt(a.ankleMm),step(a),
        'vertical hip mm',fmt(h.hipVerticalMm),step(h),'joint rad',r.rotated,fmt(r.angleRad),step(r))
      const slot = id===s.attacker ? 0 : 1
      for (const impact of s.impacts.filter(i=>i.playerId===id)) {
        const sample = t.frames.find(f=>f.tick>=impact.tick)?.players[slot]
        if (sample?.impact===impact.kind) console.log(id,impact.kind,'onset joint step',sample.jointStep)
      }
      console.log(id,'hip Y m, pelvis yaw, chest twist, lean forward and sideways deg',
        ...[p.hipsY,p.hipsYaw,p.twist,p.forwardLean,p.sideLean].map(pair=>pair.map(fmt).join('..')))
      for (const level of ['close','broadcast']) {
        const {L,R,slip,contacts,overlaps,air} = p[level]
        const windows = [L,R].flatMap((f,i)=>f.windows.map(w=>({...w,foot:i?'R':'L'})))
          .filter(w=>w.type==='loaded')
        const largest = field=>windows.reduce((a,b)=>!a || b[field]>a[field] ? b : a,null)
        const worst = largest('slipMm'), vertex = largest('vertexMm'), jump = largest('stepMm')
        const peak = overlaps.slice().sort((a,b)=>b.mm-a.mm)[0]
        console.log(' ',level,'stances L/R',L.slip.count,R.slip.count,'slip p95/max mm',fmt(slip.p95),fmt(slip.max),
          worst ? worst.foot+worst.start+'–'+worst.end : '', 'air >20mm',air.map(x=>x.start+'–'+x.end).join(','),
          'peak endpoint overlap mm@tick',peak ? fmt(peak.mm)+'@'+peak.tick : 'none')
        console.log('  loaded/flat L R',...[L,R].map(f=>f.loadedSamples+'/'+f.flatSamples),
          'worst vertex mm',vertex ? [fmt(vertex.vertexMm),vertex.foot,vertex.patch].join(' ') : 'n/a',
          'largest loaded step mm',jump?.stepMm>0 ? [fmt(jump.stepMm),jump.foot,jump.stepFrom+'→'+jump.stepTo].join(' ') : '0')
        console.log('  impact/end gap mm',contacts.map(c=>c.tick+(c.named?'':'~')+c.foot+' '+fmt(c.impactGapMm)+'/'+fmt(c.endGapMm)).join(', ')||'none sampled')
      }
    }
    if (t.crossings) for (const level of ['close','broadcast']) {
      const hits = t.crossings.filter(x=>x.level===level)
      const peak = hits.filter(x=>x.deepest).sort((a,b)=>b.deepest.depthMm-a.deepest.depthMm)[0]
      console.log(level,'crossings',hits.map(x=>x.tick).join(',')||'none','peak interior mm@tick',
        peak ? [fmt(peak.deepest.depthMm)+'@'+peak.tick,peak.deepest.slider,peak.deepest.opponent].join(' ') : 'none')
    }
  }
}
