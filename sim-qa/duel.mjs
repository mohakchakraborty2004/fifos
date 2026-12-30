import {jointSteps} from './joint-steps.mjs'
import {createReplay} from '../replay/index.mjs'
import {createPitchside} from '../camera/pitchside.mjs'
import * as THREE from 'three'
import {playDuel} from './duel-inputs.mjs'
import {createViews} from './skins.mjs'
import {bootGeometry} from './boot-contacts.mjs'
import {measure,skin} from './slide.mjs'
import {distribution,soleProbe,stances} from './stance.mjs'
import {check,radius,same} from './support.mjs'

const sides = ['L','R'], levels = ['close','broadcast']
const deg = 180/Math.PI
const yaw = bone => Math.atan2(bone.matrixWorld.elements[8],bone.matrixWorld.elements[10])
const angle = radians => Math.atan2(Math.sin(radians),Math.cos(radians))*deg
const range = values => [Math.min(...values),Math.max(...values)]

function trunk(model,p) {
  const {hips,chest} = model.joints
  const pelvis = hips.getWorldPosition(new THREE.Vector3())
  const axis = chest.getWorldPosition(new THREE.Vector3()).sub(pelvis)
  const heading = yaw(model.root)
  axis.applyAxisAngle(new THREE.Vector3(0,1,0),-heading)
  return {hipsY:pelvis.y,hipsYaw:angle(yaw(hips)-heading),twist:angle(yaw(chest)-yaw(hips)),
    forwardLean:deg*Math.atan2(axis.z,axis.y),sideLean:deg*Math.atan2(axis.x,axis.y),
    heading:angle(heading),speed:Math.hypot(p.vel.x,p.vel.z),recovery:p.recovery,
    impact:p.impact?.kind,pos:{...p.pos},velocity:{...p.vel}}
}

function bootProbe(mesh,side) {
  const boot = bootGeometry(mesh,side)
  const read = soleProbe(mesh,boot)
  return (ball,hit) => {
    boot.draw()
    const gap = pos => 1000*(boot.distanceTo(pos)-radius)
    return {...read(),endGapMm:gap(ball),impactGapMm:hit && gap(hit.pos),
      pointMm:hit?.contactPoint && 1000*boot.distanceTo(hit.contactPoint)}
  }
}

function track(views,player) {
  // A replay sample is a fresh object. Don't give the rig a stale live player.
  const actor = {...player}
  const model = views.model(actor)
  const probes = model.levels.map(mesh=>[bootProbe(mesh,'left'),bootProbe(mesh,'right')])
  const measureStep = jointSteps()
  let previous, pose
  function draw(state,elapsed,replay,observe,meshes,hidden) {
    const p = state.players.find(q=>q.id===actor.id)
    if (!p || p.red) return null
    for (const k in actor) if (!(k in p)) delete actor[k]
    Object.assign(actor,p)
    const tick = state.tick
    const hit = state.events.find(e=>e.tick===tick && e.playerId===p.id && e.type==='kick')
    const row = {tick,hit}
    model.draw(state,elapsed,(mesh,i)=>{
      if (!observe || previous===tick) return
      row[levels[i]] = {L:probes[i][0](state.ball.pos,hit),R:probes[i][1](state.ball.pos,hit)}
      if (meshes) meshes[i].push(skin(mesh))
    },replay?{replay:true}:undefined)
    const matrices = [model.root,...Object.values(model.joints)].flatMap(j=>j.matrixWorld.toArray())
    if (previous===tick) same(pose,matrices)
    if (!hidden && previous!==tick) row.jointStep = measureStep(model.joints,tick)
    previous = tick
    pose = matrices
    return observe ? Object.assign(row,trunk(model,p)) : undefined
  }
  return {draw,dispose:model.dispose}
}

function summarize(rows) {
  const report = {samples:rows.length}
  if (!rows.length) return report
  // Compare displayed samples. A step at 30 Hz spans two simulation ticks.
  report.peaks = {}
  for (const field of ['ankleMm','hipMm','hipVerticalMm','angleRad']) {
    for (const {jointStep:step} of rows) {
      if (step[field]>(report.peaks[field]?.[field]??-1)) report.peaks[field]=step
    }
  }
  for (const k of ['hipsY','hipsYaw','twist','forwardLean','sideLean']) report[k]=range(rows.map(r=>r[k]))
  for (const level of levels) {
    const feet = {}
    const contacts = [], overlaps = [], air = []
    let run
    for (const side of sides) feet[side]=stances(rows.map(r=>({tick:r.tick,down:['fall','slide'].includes(r.impact),...r[level][side]})))
    for (const {tick,hit,[level]:pair,impact} of rows) {
      const floor = Math.min(pair.L.minMm,pair.R.minMm)
      if (floor>20) {
        if (!run) air.push(run={start:tick,samples:0,peakMm:0,impact})
        run.samples++
        run.end = tick
        run.peakMm = Math.max(run.peakMm,floor)
      } else run = undefined
      if (hit) {
        const foot = hit.foot ?? (pair.L.impactGapMm<=pair.R.impactGapMm?'L':'R')
        const {impactGapMm,pointMm,endGapMm} = pair[foot]
        contacts.push({tick,t:hit.t,kind:hit.kind,foot,named:!!hit.foot,impactGapMm,pointMm,endGapMm})
      }
      for (const side of sides) if (pair[side].endGapMm<0)
        overlaps.push({tick,side,mm:-pair[side].endGapMm,confirmed:!!hit})
    }
    const slip = distribution(sides.flatMap(s=>feet[s].windows.filter(w=>w.type==='loaded').map(w=>w.slipMm)))
    report[level]={...feet,slip,contacts,overlaps,air}
  }
  return report
}

function scan(states,scenario,hz,replay,geometry,phase) {
  const views = createViews()
  const lens = views.camera.clone()
  const pitchside = createPitchside(THREE,lens)
  const ids = [scenario.attacker,scenario.defender]
  const actors = ids.map(id=>track(views,states[1].players.find(p=>p.id===id)))
  const frames = [], crossings = [], drawn = [], warmed = []
  let previous
  function draw(s,elapsed,hidden=false) {
    if (hidden) warmed.push(s.tick)
    else {
      drawn.push(s.tick)
      views.update(s,elapsed)
      if (replay) pitchside.update(s,elapsed)
    }
    const inspect = !hidden && s.tick!==previous && s.tick>=90 && s.tick<=204
    const separation = () => {
      const [a,b] = ids.map(id=>s.players.find(p=>p.id===id).pos)
      return Math.hypot(a.x-b.x,a.z-b.z)
    }
    const meshes = inspect && geometry && ids.every(id=>s.players.some(p=>p.id===id && !p.red)) && separation()<2 ? [[],[]] : null
    const rows = actors.map(a=>a.draw(s,elapsed,!!replay,inspect,meshes,hidden))
    if (inspect) {
      const camera = replay ? lens : views.camera
      frames.push({tick:s.tick,phase:s.phase,ball:{...s.ball.pos},lens:{fov:camera.fov,
        eye:camera.position.toArray(),quaternion:camera.quaternion.toArray()},players:rows})
      if (meshes) for (const i of [0,1]) {
        const result = measure(...meshes[i])
        if (result.intersections || result.deepest) crossings.push({tick:s.tick,level:levels[i],...result})
      }
    }
    if (!hidden) previous = s.tick
  }
  try {
    if (!replay) {
      // The local client sees the mutable practice state at the native tick.
      const offset = phase==='odd' ? 1 : 0
      for (let frame=hz===120?2:1;frame<=204*hz/60;frame++)
        draw(states[Math.floor(frame*60/hz)-offset],1/hz)
    } else {
      // Local confirm() records every third tick. C16 advances skipped
      // confirmed snapshots before drawing the returned frame on this RAF.
      const advance = (s,elapsed)=>draw(s,elapsed,true)
      const goal = scenario.events.find(e=>e.type==='goal')
      const start = 3*Math.ceil(goal.tick/3)
      let next = 3
      for (let frame=0;frame<3*hz;frame++) {
        const now = frame*1000/hz
        while (next<=start+Math.floor(frame*60/hz) && next<states.length) {
          replay.record(states[next])
          next += 3
        }
        const s = replay.sample(now,advance)
        if (!s) break
        draw(s,1/hz)
      }
    }
    check(frames.length>1,'measurable duel',drawn)
    return {hz,phase,mode:replay?'pitchside':'live',drawn,warmed,frames,
      players:Object.fromEntries(ids.map((id,i)=>[id,summarize(frames.map(f=>f.players[i]).filter(Boolean))])),
      crossings:geometry?crossings:null}
  } finally {
    for (const actor of actors) actor.dispose()
    views.dispose()
    replay?.dispose()
  }
}

/** Measure both B10 levels. Expensive player triangle scans are opt-in. */
export async function scanDuel(seed,route,{rates=[30,60,120],geometry=false,phase='even'}={}) {
  check(['even','odd','both'].includes(phase),'30 Hz live draw phase',phase)
  const states = []
  const scenario = await playDuel(seed,route,(_,s)=>{states[s.tick]=structuredClone(s)})
  const tracks = []
  for (const hz of rates) {
    check([30,60,120].includes(hz),'supported FPS',hz)
    // C16 has its own presentation clock. Only live 30 Hz has two offsets.
    const phases = hz!==30 ? [undefined] : phase==='both' ? ['even','odd'] : [phase]
    for (const offset of phases) tracks.push(scan(states,scenario,hz,null,geometry,offset))
    if (scenario.events.some(e=>e.type==='goal'))
      tracks.push(scan(states,scenario,hz,createReplay({seat:0,send:()=>{}}),geometry))
  }
  return {scenario,tracks}
}
