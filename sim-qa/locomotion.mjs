import * as THREE from 'three'
import {createReplay} from '../replay/index.mjs'
import {createPitchside} from '../camera/pitchside.mjs'
import {createViews} from './skins.mjs'
import {bootGeometry} from './boot-contacts.mjs'
import {soleProbe} from './stance.mjs'
import {jointSteps} from './joint-steps.mjs'
import {summarizeGait,synchrony} from './gait.mjs'
import {playLocomotion} from './locomotion-inputs.mjs'
import {check,radius} from './support.mjs'

const degrees=180/Math.PI
const runners=['CBA-ban','CBA-rim','VGR-ven']
const levels=['close','broadcast']
const wrap = a => Math.atan2(Math.sin(a),Math.cos(a))*degrees
const yaw = bone => Math.atan2(bone.matrixWorld.elements[8],bone.matrixWorld.elements[10])

// Label the seat's command interval, even for an AI actor. Windows stay
// contiguous across labels. The actor's own speed, selection and contact
// state are measured separately.
function interval(route,t) {
  switch(route){
    case 'idle': return 'idle'
    case 'jockey': return t<39?'idle':t<60?'turn':t<116?'backpedal':'shuffle'
    case 'pass': return t<33?'approach':t<=38?'receivePass':'follow'
    case 'cutback': return t<46?'through':t<112?'chase':t<=305?'carry':t<376?'return':t<415?'finish':'goal'
    default:
      if(t<46)return 'through'
      if(t<111)return 'chase'
      if(route!=='stride')return t<165?'jog':'cut'
      return t<171?'jog':t<206?'sprint':'brake'
  }
}

function pose(model,p,step,tick){
  const j=model.joints
  const get=k=>j[k].getWorldPosition(new THREE.Vector3())
  const heading=yaw(model.root)
  const local=(a,b)=>a.sub(b).applyAxisAngle(model.root.up,-heading)
  const pelvis=get('hips'),head=get('head')
  const trunk=local(get('chest'),pelvis)
  const hip=local(pelvis.clone(),model.root.position)
  const socket=k=>{
    const span=local(get('left'+k),get('right'+k))
    return Math.atan2(-span.z,span.x)
  }
  const hips=socket('UpLeg'), shoulders=socket('Shoulder')
  const row={speed:Math.hypot(p.vel.x,p.vel.z),position:{...p.pos},velocity:{...p.vel},
    headingDeg:wrap(heading),facingDeg:wrap(Math.atan2(p.facing.x,p.facing.z)),
    hipYmm:pelvis.y*1000,headYmm:head.y*1000,hipSideMm:hip.x*1000,
    headDeg:wrap(yaw(j.head)-heading),leanDeg:Math.atan2(trunk.x,trunk.y)*degrees,
    hipsDeg:wrap(hips),shouldersDeg:wrap(shoulders),twistDeg:wrap(shoulders-hips),
    leadMm:local(get('leftFoot'),get('rightFoot')).z*1000,step:step(j,tick)}
  for(const name of ['left','right']){
    const side=name==='left'?'L':'R'
    const arm=local(get(name+'ForeArm'),get(name+'Arm'))
    row['arm'+side]=Math.atan2(arm.z,-arm.y)*degrees
    row['elbow'+side]=2*Math.acos(Math.min(1,Math.abs(j[name+'ForeArm'].quaternion.w)))*degrees
    row['knee'+side]=j[name+'Leg'].rotation.x*degrees
    row['offset'+side]=local(pelvis.clone(),get(name+'Foot')).x*1000
  }
  return row
}

function playerAt(p,s) {
  const player=s.players.find(q=>q.id===p.id)
  check(player && !player.red,'active locomotion actor',{id:p.id,tick:s.tick})
  for(const k in p)if(!(k in player))delete p[k]
  Object.assign(p,player)
  const hit=s.lastTouch
  return hit?.playerId===p.id && hit.tick===s.tick ? hit : undefined
}

function timed(hit){
  return hit && Number.isFinite(hit.t) && hit.t>=0 && hit.t<=1
}

// Each sub-tick observation gets its own 60 Hz rig. Rebuild the same
// preceding endpoints up to the hit, then stop. Never advance gameplay,
// redraw a live rig at another time, or substitute a nearby boot.
function impacts(states,ids,kitMotion) {
  const results=[]
  const views=createViews({kitMotion})
  try{
    for(const frame of states.slice(1)){
      const hit=frame.lastTouch
      if(!timed(hit)||hit.tick!==frame.tick||!ids.includes(hit.playerId)||!hit.contactPoint)continue
      const p={...states[1].players.find(q=>q.id===hit.playerId)}
      const model=views.model(p)
      try{
        const result={hit}
        for(let i=1;i<=frame.tick;i++){
          const s=states[i],touch=playerAt(p,s)
          const options=timed(touch)?{tickFraction:i===frame.tick?hit.t:1}:undefined
          views.update(s,1/60)
          model.draw(s,1/60,(mesh,level)=>{
            if(i!==frame.tick)return
            const metrics={}
            for(const name of ['left','right']){
              const b=bootGeometry(mesh,name)
              b.draw()
              metrics[name==='left'?'L':'R']={gapMm:1000*(b.distanceTo(hit.pos)-radius),
                pointMm:1000*b.distanceTo(hit.contactPoint)}
            }
            result[levels[level]]=metrics
          },options)
        }
        results.push(result)
      }finally{model.dispose()}
    }
  }finally{views.dispose()}
  return results
}

function observer(views,initial,route){
  const p={...initial}
  const model=views.model(p), step=jointSteps()
  const probes=model.levels.map(mesh=>['left','right'].map(name=>{
    const boot=bootGeometry(mesh,name),sample=soleProbe(mesh,boot)
    return ball=>{
      boot.draw()
      const f=sample()
      f.gapMm=1000*(boot.distanceTo(ball)-radius)
      return f
    }
  }))
  const rows=[]
  let last
  function update(s,dt,replay,hidden,repeat){
    const hit=playerAt(p,s)
    const options=replay?{replay:true}:{}
    if(timed(hit))options.tickFraction=1
    const action=s.events.find(e=>e.tick===s.tick && e.playerId===p.id &&
      ['kick','touch','tackle','save'].includes(e.type))
    const row={tick:s.tick,hit,mode:interval(route,s.tick),impact:p.impact?.kind,
      action:action?.kind??action?.type,phase:s.phase,
      selected:s.selected.includes(p.id),offBall:!s.selected.includes(p.id)&&!hit&&
        Math.hypot(p.pos.x-s.ball.pos.x,p.pos.z-s.ball.pos.z)>1}
    model.draw(s,dt,(_,level)=>{
      if(hidden || repeat)return
      const [L,R]=probes[level].map(read=>read(s.ball.pos))
      row[levels[level]]={L,R}
    },options)
    if(hidden)return
    const matrices=Object.values(model.joints).flatMap(j=>j.matrixWorld.toArray())
    if(repeat){
      check(last.every((v,i)=>v===matrices[i]),'same pose at repeated tick',{tick:s.tick,id:p.id})
      return
    }
    last=matrices
    rows.push(Object.assign(row,pose(model,p,step,s.tick)))
  }
  return {id:p.id,rows,update,dispose:model.dispose}
}

function scan(states,scenario,ids,hz,phase,replay,frames,kitMotion) {
  const views=createViews({kitMotion}),lens=views.camera.clone(),pitchside=createPitchside(THREE,lens)
  const actors=ids.map(id=>observer(views,states[1].players.find(p=>p.id===id),scenario.route))
  const drawn=[],warmed=[],cameras=[]
  function draw(s,dt,hidden=false){
    const repeat=!hidden && drawn.at(-1)===s.tick
    if(hidden)warmed.push(s.tick)
    else {
      drawn.push(s.tick)
      views.update(s,dt)
      if(replay)pitchside.update(s,dt)
      const camera=replay?lens:views.camera
      if(frames)cameras.push({tick:s.tick,fov:camera.fov,eye:camera.position.toArray(),
        quaternion:camera.quaternion.toArray()})
    }
    for(const a of actors)a.update(s,dt,!!replay,hidden,repeat)
  }
  try{
    if(replay){
      const advance=(state,dt)=>draw(state,dt,true)
      const start=3*Math.ceil(scenario.events.find(e=>e.type==='goal').tick/3)
      let next=3
      for(let i=0;i<3*hz;i++){
        while(next<=start+Math.floor(i*60/hz) && next<states.length){
          replay.record(states[next])
          next+=3
        }
        const state=replay.sample(i*1000/hz,advance)
        if(!state)break
        draw(state,1/hz)
      }
    }else{
      for(let i=hz===120?2:1;i<=scenario.end*hz/60;i++)
        draw(states[Math.floor(i*60/hz)-(phase==='odd'?1:0)],1/hz)
    }
    const players={}
    for(const {id,rows} of actors){
      players[id]=summarizeGait(rows)
      if(frames)players[id].rows=rows
    }
    const pairs=synchrony(actors.map(a=>[a.id,a.rows]))
    return {hz,phase,mode:replay?'pitchside':'live',drawn,warmed,players,pairs,
      cameras:frames?cameras:undefined}
  }finally{
    for(const a of actors)a.dispose()
    views.dispose()
    replay?.dispose()
  }
}

/** Fixed 60 Hz log, then independent draw histories. No extra physics steps. */
export async function scanLocomotion(seed,route,{rates=[30,60,120],phase='both',frames=false,ids,measureImpacts=false,kitMotion=false}={}){
  const states=[],commands=[]
  const scenario=await playLocomotion(seed,route,(c,s)=>{
    states[s.tick]=structuredClone(s)
    if(frames)commands.push(structuredClone(c))
  })
  const group=['stride','cutback'].includes(route)
  const actors=ids??(group?['CBA-orl','CBA-sar',...runners]:[scenario.actor])
  check(actors.length && actors.every(id=>states[1].players.some(p=>p.id===id)),'known actors',actors)
  check(['odd','even','both'].includes(phase),'30 Hz phase',phase)
  const tracks=[]
  for(const hz of rates){
    check([30,60,120].includes(hz),'draw rate',hz)
    for(const offset of hz!==30?[undefined]:phase==='both'?['even','odd']:[phase])
      tracks.push(scan(states,scenario,actors,hz,offset,null,frames,kitMotion))
    if(scenario.events.some(e=>e.type==='goal'))
      tracks.push(scan(states,scenario,actors,hz,undefined,createReplay({seat:0,send(){}}),frames,kitMotion))
  }
  return {scenario,tracks,kitMotion,commands:frames?commands:undefined,
    impacts:measureImpacts?impacts(states,actors,kitMotion):undefined}
}
