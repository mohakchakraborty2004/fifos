import {Vector3} from 'three'
import {bootGeometry} from './boot-contacts.mjs'
import {playPassTransfer} from './locomotion-inputs.mjs'
import {createViews} from './skins.mjs'
import {soleProbe} from './stance.mjs'
import {jointSteps} from './joint-steps.mjs'
import {check,radius} from './support.mjs'

const sides=['L','R'],levels=['close','broadcast']
const names=['left','right']

// Each impact rig stops at the tangent. The continuous endpoint rig sees
// the same prefix and then follows the ball through the next six ticks.
function history(states,hit,hz,odd,kitMotion,impact){
  const views=createViews({kitMotion})
  const player=s=>s.players.find(p=>p.id===hit.playerId && !p.red)
  const p={...player(states[1])}
  const model=views.model(p),frames=[],step=jointSteps()
  const probes=model.levels.map(mesh=>names.map(name=>{
    const boot=bootGeometry(mesh,name),read=soleProbe(mesh,boot)
    return (centre,point)=>{
      boot.draw()
      const {heel,fore,minMm}=read()
      return {gapMm:1000*(boot.distanceTo(centre)-radius),floorMm:minMm,
        heelMm:heel.minMm,foreMm:fore.minMm,pointMm:point&&1000*boot.distanceTo(point)}
    }
  }))
  const last=[]
  let previous
  try{
    for(let i=hz===120?2:1;;i++){
      const tick=Math.floor(i*60/hz)-Number(odd)
      const s=states[tick]
      if(!s)break
      const current=player(s)
      check(current,'active pass taker',{tick,id:p.id})
      for(const k in p)if(!(k in current))delete p[k]
      Object.assign(p,current)
      const touch=s.lastTouch
      const timed=touch?.playerId===p.id && touch.tick===tick &&
        Number.isFinite(touch.t) && touch.t>=0 && touch.t<=1
      const at=impact && tick===hit.tick
      const observe=tick!==previous && (impact?at:tick>=hit.tick-4)
      const row={tick,from:previous}
      views.update(s,1/hz)
      model.draw(s,1/hz,(_,level)=>{
        if(!observe)return
        const pair={}
        for(const [j,key] of sides.entries())
          pair[key]=probes[level][j](at?hit.pos:s.ball.pos,at?hit.contactPoint:undefined)
        row[levels[level]]=pair
      },timed?{tickFraction:at?hit.t:1}:undefined)
      if(tick===previous)continue
      const {angleRad,rotated}=step(model.joints,tick)
      row.angleRad=angleRad
      row.rotated=rotated
      row.ankleMm={}
      for(const [j,name] of names.entries()){
        const ankle=model.joints[name+'Foot'].getWorldPosition(new Vector3())
        if(last[j])row.ankleMm[sides[j]]=1000*ankle.distanceTo(last[j])
        last[j]=ankle
      }
      if(observe)frames.push(row)
      previous=tick
      if(at)break
    }
    return frames
  }finally{model.dispose();views.dispose()}
}

/** Geometry at B02 time and at the actual visible ticks. A skipped
 * release has no draw in that phase, so its impact remains null. */
export async function scanPassTransfer(seed,release,{rates=[30,60,120],kitMotion=false,aim}={}){
  const states=[]
  const run=await playPassTransfer(seed,release,(_,s)=>{states[s.tick]=structuredClone(s)},aim)
  const {hit}=run
  check(hit && sides.includes(hit.foot) && hit.contactPoint && Number.isFinite(hit.t) &&
    hit.t>=0 && hit.t<=1,'timed foot pass on release',run)
  const tracks=[]
  for(const hz of rates){
    check([30,60,120].includes(hz),'supported draw rate',hz)
    for(const odd of hz===30?[false,true]:[false]){
      const frames=history(states,hit,hz,odd,kitMotion,false)
      const drawn=frames.some(r=>r.tick===release)
      const impact=drawn?history(states,hit,hz,odd,kitMotion,true)[0]:null
      tracks.push({hz,phase:hz===30?(odd?'odd':'even'):undefined,frames,impact})
    }
  }
  return {...run,kitMotion,tracks}
}
