import {Box3,Ray,Vector3} from 'three'
import {createViews} from './skins.mjs'
import {playDuel} from './duel-inputs.mjs'
import {playPracticeSlide} from './opening.mjs'
import {playLocomotion} from './locomotion-inputs.mjs'
import {createReplay} from '../replay/index.mjs'
import {measure,skin} from './slide.mjs'
import {check} from './support.mjs'

const levels=['close','broadcast']
function actor(views,id){
  let player,model
  function draw(s,dt,sample,replay=false){
    const p=s.players.find(q=>q.id===id)
    if(!model){
      player={...p}
      model=views.model(player)
    }
    for(const key in player)if(!(key in p))delete player[key]
    Object.assign(player,p)
    const touch=s.lastTouch,options={replay}
    if(touch?.playerId===id && touch.tick===s.tick &&
      Number.isFinite(touch.t) && touch.t>=0 && touch.t<=1)options.tickFraction=1
    model.draw(s,dt,sample,options)
  }
  return {draw,reset:()=>model.resetKit(),dispose:()=>model?.dispose()}
}

// Compare the same indexed face pairs with and without secondary motion.
// Ignore shared indices and welded UV edges. These are geometric candidates,
// including intentional layering of the waistband, shirt and sleeve trims.
function selfPairs({faces,indices},changed){
  const ray=new Ray(),hit=new Vector3()
  function pierce(a,b,t){
    ray.origin.copy(a)
    ray.direction.subVectors(b,a)
    if(!ray.intersectTriangle(t.a,t.b,t.c,false,hit))return false
    const u=hit.sub(a).dot(ray.direction)/ray.direction.lengthSq()
    return u>1e-7 && u<1-1e-7
  }
  const crosses=({a,b,c},t)=>pierce(a,b,t)||pierce(b,c,t)||pierce(c,a,t)
  const shared=(p,t)=>Math.min(p.distanceToSquared(t.a),p.distanceToSquared(t.b),p.distanceToSquared(t.c))<1e-12
  const sorted=faces.map(({box},i)=>({i,box,moved:changed[indices[3*i]]||
    changed[indices[3*i+1]]||changed[indices[3*i+2]]})).sort((a,b)=>a.box.min.y-b.box.min.y)
  const result=new Map()
  for(let i=0;i<sorted.length;i++){
    const a=sorted[i],t=faces[a.i].tri
    for(let j=i+1;j<sorted.length;j++){
      const b=sorted[j]
      if(b.box.min.y>a.box.max.y)break
      if(!(a.moved||b.moved)||!a.box.intersectsBox(b.box))continue
      const u=faces[b.i].tri
      if(shared(t.a,u)||shared(t.b,u)||shared(t.c,u))continue
      if(!crosses(t,u)&&!crosses(u,t))continue
      result.set(Math.min(a.i,b.i)+'/'+Math.max(a.i,b.i),[faces[a.i].bone,faces[b.i].bone].sort().join('/'))
    }
  }
  return result
}

// Full hand-to-thigh counts include intersections already present on the
// unmodified rig. The patches are open, so a missing depth is inconclusive.
function hands(mesh){
  const hits={}
  function patch(bone){
    const faces=mesh.faces.filter(f=>f.bone===bone)
    const points=mesh.points.filter(p=>p.bone===bone)
    const box=new Box3()
    for(const f of faces)box.union(f.box)
    return {faces,points,box}
  }
  for(const side of ['left','right']){
    const hand=patch(side+'Hand'),thigh=patch(side+'UpLeg')
    if(!hand.box.intersectsBox(thigh.box))continue
    const result=measure(hand,thigh)
    if(result.intersections)hits[side]=result
  }
  return hits
}

function compare(base,cloth){
  const changed=[]
  let peakMm=0,floorMm=Infinity,count=0
  for(let i=0;i<cloth.points.length;i++){
    const p=cloth.points[i],delta=p.distanceTo(base.points[i])*1000
    check(Number.isFinite(delta),'finite world geometry',i)
    if(delta<1e-4)continue
    count++
    changed[i]=true
    peakMm=Math.max(peakMm,delta)
    floorMm=Math.min(floorMm,p.y*1000)
  }
  const before=selfPairs(base,changed),after=selfPairs(cloth,changed)
  const added={},removed={}
  for(const [key,pair] of after)if(!before.has(key))added[pair]=(added[pair]??0)+1
  for(const [key,pair] of before)if(!after.has(key))removed[pair]=(removed[pair]??0)+1
  return {count,peakMm,floorMm:count?floorMm:null,before:before.size,after:after.size,added,removed,
    hands:{control:hands(base),kit:hands(cloth)}}
}

/** Opt-in full triangle comparisons. Same confirmed endpoint histories on both rigs. */
export async function inspectKit(seed=42,route='slide',{hz=60,odd=false}={}){
  check(hz===60||hz===30,'30 or 60 Hz',hz)
  check(!odd || hz===30,'odd phase only at 30 Hz',hz)
  const slide=route==='slide'
  const states=[]
  const record=(_,s)=>{states[s.tick]=structuredClone(s)}
  const duel=slide?await playPracticeSlide(seed,record):await playDuel(seed,route,record)
  const ids=slide?['CBA-sar','VGR-obu']:[duel.attacker,duel.defender]
  const rigs=[false,true].map(kitMotion=>{
    const views=createViews({kitMotion})
    return {views,actors:ids.map(id=>actor(views,id))}
  })
  const frames=[]
  try{
    for(let t=odd?1:60/hz;t<=(slide?154:167);t+=60/hz){
      const s=states[t],observe=t>=(slide?92:105)
      const [base,cloth]=rigs.map(({views,actors})=>{
        views.update(s,1/hz)
        const meshes=[[],[]]
        for(const a of actors)a.draw(s,1/hz,(mesh,i)=>{
          if(observe)meshes[i].push(skin(mesh))
        })
        return meshes
      })
      if(!observe)continue
      for(const [i,level] of levels.entries()){
        const players={}
        for(const [j,id] of ids.entries())players[id]=compare(base[i][j],cloth[i][j])
        frames.push({tick:t,level,players,control:measure(...base[i]),kit:measure(...cloth[i])})
      }
    }
    return {seed,route,hz,odd,ids,frames}
  }finally{
    for(const {actors,views} of rigs){
      for(const a of actors)a.dispose()
      views.dispose()
    }
  }
}

// Retain every skinned XYZ and the actual normal buffer for both LODs.
// Comparing a root pose or a spring state alone misses stale mesh updates.
function snapshot(mesh){
  const n=mesh.geometry.attributes.position.count
  const out=new Float64Array(6*n),p=new Vector3()
  for(let i=0;i<n;++i)mesh.getVertexPosition(i,p).applyMatrix4(mesh.matrixWorld).toArray(out,3*i)
  out.set(mesh.geometry.attributes.normal.array,n*3)
  return out
}

/** Compare continuous C16 draws with a new scene, reverse seeks, repeats
 * and a reset with a fresh hidden-history callback on the same models. */
export async function inspectKitSeeks(seed=42){
  const replay=createReplay({seat:0,send(){}})
  const ids=['CBA-sar','VGR-ven']
  const samples=new Map(),results=[]
  const times=[0,400,933,1000,1150,1600,2000,2400]
  let reference=true
  function rig(){
    const views=createViews({kitMotion:true})
    const actors=ids.map(id=>actor(views,id))
    function draw(s,dt,visible){
      views.update(s,dt)
      const meshes={}
      for(const [i,a] of actors.entries())a.draw(s,dt,(mesh,j)=>{
        if(visible)meshes[ids[i]+'/'+levels[j]]=snapshot(mesh)
      },true)
      return meshes
    }
    function run(order,label){
      let hidden=0
      const advance=(s,dt)=>{hidden++;draw(s,dt,false)}
      for(const ms of order){
        const s=replay.sample(ms,advance)
        check(s,'C16 sample at '+ms,s)
        const keep=!reference||times.includes(ms)
        const meshes=draw(s,1/60,keep)
        if(!keep)continue
        if(reference){
          samples.set(s.tick,meshes)
          continue
        }
        const original=samples.get(s.tick)
        check(original,'continuous sample at '+s.tick,ms)
        for(const [key,values] of Object.entries(meshes)){
          const before=original[key]
          check(before.length===values.length,'same geometry',key)
          for(let i=0;i<values.length;i++)if(!Number.isFinite(values[i])||before[i]!==values[i])
            check(false,'identical skinned positions and normals',
              {label,key,tick:s.tick,i,expected:before[i],actual:values[i]})
        }
        results.push({label,ms,tick:s.tick,hidden})
        hidden=0
      }
    }
    return {run,reset(){for(const a of actors)a.reset()},
      dispose(){for(const a of actors)a.dispose();views.dispose()}}
  }
  try{
    await playLocomotion(seed,'cutback',(_,s)=>{if(s.tick%3===0)replay.record(s)})
    const continuous=rig()
    try{
      const clock=Array.from({length:145},(_,i)=>i*1000/60)
      continuous.run([...new Set([...clock,...times])].sort((a,b)=>a-b),'continuous')
    }finally{continuous.dispose()}
    reference=false
    const seek=rig()
    try{
      seek.run([2000,400,400,1150,0,2400,1000,933,1600],'seek')
      seek.reset()
      seek.run([1600,...times],'reset')
    }finally{seek.dispose()}
    return {seed,ids,snapshots:samples.size,results}
  }finally{replay.dispose()}
}
