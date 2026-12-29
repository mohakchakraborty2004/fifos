import {parseArgs} from 'node:util'
import {inspectKit,inspectKitSeeks} from './kit.mjs'

const {values,positionals}=parseArgs({allowPositionals:true,options:{
  hz:{type:'string',default:'60'},odd:{type:'boolean'},seed:{type:'string',default:'42'}
}})
const seed=Number(values.seed)
if(!Number.isInteger(seed)||seed<0||seed>0xffffffff)throw new RangeError('Expected uint32 seed')
// Expensive triangle scans require explicit route names.
for(const route of positionals.length?positionals:['seeks']){
  const result=route==='seeks'?await inspectKitSeeks(seed):
    await inspectKit(seed,route,{hz:Number(values.hz),odd:values.odd})
  console.log(JSON.stringify(result))
}
