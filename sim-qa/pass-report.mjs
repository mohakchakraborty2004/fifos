import {parseArgs} from 'node:util'
import {inspectPassTransfer} from './index.mjs'

const {values,positionals}=parseArgs({allowPositionals:true,options:{
  kit:{type:'boolean'},json:{type:'boolean'},aim:{type:'string',default:'0.8,0.6'}
}})
const [x,z]=values.aim.split(',').map(Number)
const ticks=positionals.length?positionals.map(Number):[38,39,40,41,42,43,44]
const pair=(frame,side)=>['close','broadcast'].map(k=>frame[k][side].gapMm.toFixed(2)).join('/')
for(const tick of ticks){
  const report=await inspectPassTransfer(42,tick,{kitMotion:values.kit,aim:{x,z}})
  if(values.json){console.log(JSON.stringify(report));continue}
  const {hit}=report
  console.log('release',tick,'fraction',hit.t.toFixed(5),hit.playerId,hit.foot)
  for(const {hz,phase,impact,frames} of report.tracks){
    console.log(hz,phase??'Hz','impact mm close/broadcast L R',
      ...(impact?['L','R'].map(side=>pair(impact,side)):['skipped']))
    for(const f of frames)console.log(' ',f.from+'→'+f.tick,
      'ankle mm L R',...['L','R'].map(s=>f.ankleMm[s].toFixed(2)),
      'rad',f.angleRad.toFixed(3),f.rotated,
      'end mm L R',pair(f,'L'),pair(f,'R'))
  }
}
