import {parseArgs} from 'node:util'
import {inspectLocomotion,locomotionRoutes} from './index.mjs'

const {values,positionals}=parseArgs({allowPositionals:true,options:{
  kit:{type:'boolean'},hz:{type:'string'},phase:{type:'string',default:'both'},seed:{type:'string',default:'42'},
  player:{type:'string',multiple:true},json:{type:'boolean'},frames:{type:'boolean'},impacts:{type:'boolean'}
}})
const routes=positionals.length?positionals:Object.keys(locomotionRoutes)
const options={kitMotion:values.kit,rates:values.hz?[Number(values.hz)]:[30,60,120],phase:values.phase,
  ids:values.player,frames:values.frames,measureImpacts:values.impacts}
const seed=Number(values.seed)
if(!Number.isInteger(seed)||seed<0||seed>0xffffffff)throw new RangeError('Expected uint32 seed')
if(options.phase!=='both'&&!options.rates.includes(30))throw Error('--phase applies to 30 Hz')
const fmt=v=>v==null?'n/a':Array.isArray(v)?v.map(fmt).join('/'):v.toFixed(2)
function print({scenario,tracks,impacts}){
  console.log(scenario.route,'seed',scenario.seed,'selection',
    scenario.selection.map(x=>x.tick+' '+x.id).join(', '))
  for(const {hit,broadcast,close} of impacts??[]){
    const key=hit.foot??(broadcast.L.pointMm<broadcast.R.pointMm?'L':'R')
    console.log(' impact',hit.tick,hit.playerId,hit.kind,hit.foot??'inferred '+key,
      'broadcast/close gap mm',fmt([broadcast[key].gapMm,close[key].gapMm]),
      'point mm',fmt([broadcast[key].pointMm,close[key].pointMm]))
  }
  for(const {hz,mode,phase,players,pairs} of tracks){
    console.log(mode,hz,'Hz',phase??'')
    for(const [id,p] of Object.entries(players)){
      const s=p.all
      console.log(id,s.samples,'samples, L/R duty',fmt(s.duty),'hip/shoulder r',fmt(s.hipShoulderR),
        'max angular step (rad)',fmt(s.jumps.angleRad.angleRad),'tick',s.jumps.angleRad.tick)
      for(const level of ['broadcast','close']){
        const b=p[level],w=b.common.worst,air=b.air.reduce((a,g)=>!a||a.samples<g.samples?g:a,null)
        console.log(' ',level,'L/R loaded',b.at5.L.loadedSamples,b.at5.R.loadedSamples,
          'stance p95/max mm',...['L','R'].map(k=>fmt([b.at5[k].drift.p95,b.at5[k].drift.max])),
          'low step mm',fmt(w?.lowMm),w?.side??'',w?.tick??'','air',air?[air.start,air.end].join('–'):'none')
        const overlap=b.overlaps.reduce((a,g)=>!a||a.gapMm>g.gapMm?g:a,null)
        if(overlap)console.log('  worst endpoint mm',fmt(overlap.gapMm),overlap.side,overlap.tick)
      }
      if(id===scenario.actor)for(const [name,r] of Object.entries(p.segments)){
        console.log(' ',name,r.start,r.end,'speed',fmt(r.speed),'entries',r.entries,'steps/min',fmt(r.stepsPerMinute),'ankle passes/min',fmt(r.anklePasses.stepsPerMinute),
          'hips Y mm',fmt(r.hipYmm),'twist deg',fmt(r.twistDeg),'L/R knee deg',fmt(r.kneeL),fmt(r.kneeR))
      }
    }
    for(const p of pairs)if(p.peak)console.log(' off ball',p.a,p.b,
      'peak leg r',fmt(p.peak.legs),'arm r',fmt(p.peak.arms),p.peak.start,p.peak.end)
  }
}

// Stream one route per line so full vertex traces need not coexist in memory.
for(const route of routes){
  const report=await inspectLocomotion(seed,route,options)
  if(values.json||values.frames)console.log(JSON.stringify(report))
  else print(report)
}
