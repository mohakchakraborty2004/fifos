import {parseArgs} from 'node:util'
import {inspectDuel} from './index.mjs'

const {values,positionals} = parseArgs({allowPositionals:true,options:{
  json:{type:'boolean'},geometry:{type:'boolean'},hz:{type:'string'},seed:{type:'string'}
}})
const rates = values.hz ? [Number(values.hz)] : [30,60,120]
const routes = positionals.length ? positionals : ['inside','loss','outside','fall']
const results = []
for (const route of routes) {
  const report = await inspectDuel(Number(values.seed??42),route,{rates,geometry:values.geometry})
  if (values.json) results.push(report)
  else print(report)
}
if (values.json) console.log(JSON.stringify(results))

function print({scenario:s,tracks}) {
  const fmt = n=>n==null ? 'n/a' : n.toFixed(2)
  console.log(s.route,'seed',s.seed,'phases',s.phases.map(p=>p.tick+' '+p.phase).join(', '))
  console.log(s.events.filter(e=>e.tick<=250).map(e=>[e.tick,e.playerId,e.outcome??e.kind??e.type].join(' ')).join(', '))
  for (const t of tracks) {
    console.log(t.mode,t.hz,'Hz',t.frames.length,'distinct draws in 90–204')
    for (const [id,p] of Object.entries(t.players)) {
      if (!p.samples) continue
      console.log(id,'hip Y m, pelvis yaw, chest twist, lean forward and sideways deg',
        ...[p.hipsY,p.hipsYaw,p.twist,p.forwardLean,p.sideLean].map(pair=>pair.map(fmt).join('..')))
      for (const level of ['close','broadcast']) {
        const {L,R,slip,contacts,overlaps,air} = p[level]
        const worst = [L,R].flatMap((f,i)=>f.windows.map(w=>({...w,foot:i?'R':'L'})))
          .filter(w=>w.type==='loaded').sort((a,b)=>b.slipMm-a.slipMm)[0]
        const peak = overlaps.slice().sort((a,b)=>b.mm-a.mm)[0]
        console.log(' ',level,'stances L/R',L.slip.count,R.slip.count,'slip p95/max mm',fmt(slip.p95),fmt(slip.max),
          worst ? worst.foot+worst.start+'–'+worst.end : '', 'air >20mm',air.map(x=>x.start+'–'+x.end).join(','),
          'peak endpoint overlap mm@tick',peak ? fmt(peak.mm)+'@'+peak.tick : 'none')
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
