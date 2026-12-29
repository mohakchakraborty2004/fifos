import {between,check,same} from './support.mjs'
import {replayContacts} from './contacts.mjs'
import {matchFactory} from './match.mjs'
import {createViews,measureSurface} from './skins.mjs'
import * as THREE from 'three'

// The presentation scene removes dismissed models immediately. Keep inspecting
// the fouled player throughout stoppage and restart, including the get-up.
function instrument(model,p,fps) {
  const {root,joints,levels,height} = model
  const boots = levels.map(mesh => {
    const bind = mesh.geometry.attributes.position
    const indices = []
    for (let i=0;i<bind.count;i++) if (bind.getY(i)<=.06*height) indices.push(i)
    check(indices.length>0,'boot vertices in B10 bind pose',mesh.name)
    return indices
  })
  const skins = levels.map(mesh => ({name:mesh.name,minBoot:Infinity,endBoot:[],samples:0}))
  const v = new THREE.Vector3()
  const thigh = new THREE.Quaternion()
  const angles = new THREE.Euler()
  const at = name => new THREE.Vector3().setFromMatrixPosition(joints[name].matrixWorld)
  const stats = {id:p.id,skins,minHip:Infinity,lowSeconds:0,
    hipTick:null,endHip:0,knee:0,elbow:0,ankle:0,frames:0,repeatDrift:0}
  const last = new Map()
  let previousTick
  const angle = q => 2*Math.acos(Math.min(1,Math.abs(q.w)))

  function draw(s) {
    if (p.red) return
    const label = p.id+' '+fps+'fps tick '+s.tick
    const hit = p.impact
    const age = s.tick-hit?.tick
    const down = (hit?.kind === 'slide' || hit?.kind === 'fall') && age >= 0 && age < hit.durationTicks
    const floors = []
    model.draw(s,1/fps,(mesh,i) => {
      const skin = skins[i]
      const feet = [Infinity,Infinity]
      for (const k of boots[i]) {
        mesh.getVertexPosition(k,v).applyMatrix4(mesh.matrixWorld)
        const foot = Number(mesh.geometry.attributes.position.getX(k)<0)
        feet[foot] = Math.min(feet[foot],v.y)
      }
      skin.minBoot = Math.min(skin.minBoot,...feet)
      skin.endBoot = feet
      skin.samples++
      if (down && age>0) {
        const y = measureSurface(mesh)
        floors[i] = y
        if (!skin.floor) skin.floor = {min:y,max:y,tick:s.tick}
        if (y<skin.floor.min) {
          skin.floor.min = y
          skin.floor.tick = s.tick
        }
        skin.floor.max = Math.max(skin.floor.max,y)
      }
    })
    if (floors.length) {
      const lower = Math.min(...floors)
      if (!stats.worstGround || Math.abs(lower)>Math.abs(stats.worstGround.lower)) {
        stats.worstGround = {tick:s.tick,lower,floors}
      }
      if (fps===60 && age===Math.floor(.46*hit.durationTicks)) {
        stats.ground = {tick:s.tick,age,floors,hips:at('hips').y,head:at('head').y}
      }
    }
    between(label+' root',Math.hypot(root.position.x-p.pos.x,root.position.y,root.position.z-p.pos.z),0,1e-6)
    for (const [name,joint] of Object.entries(joints)) {
      between(label+' '+name,joint.quaternion.length(),1-1e-6,1+1e-6)
      const point = at(name)
      if (previousTick === s.tick) {
        stats.repeatDrift = Math.max(stats.repeatDrift,point.distanceTo(last.get(name)))
      }
      last.set(name,point)
    }
    for (const side of ['left','right']) {
      const knee = at(side+'Leg')
      const upper = knee.clone().sub(at(side+'UpLeg'))
      const lower = at(side+'Foot').sub(knee)
      between(label+' thigh',upper.length()/height,.24-1e-6,.24+1e-6)
      between(label+' shin',lower.length()/height,.235-1e-6,.235+1e-6)
      stats.knee = Math.max(stats.knee,upper.angleTo(lower))
      stats.elbow = Math.max(stats.elbow,angle(joints[side+'ForeArm'].quaternion))
      stats.ankle = Math.max(stats.ankle,angle(joints[side+'Foot'].quaternion))
      const hinge = joints[side+'Leg'].rotation
      between(label+' knee direction',hinge.x,-1e-6,2.60)
      between(label+' knee off axis',Math.hypot(hinge.y,hinge.z),0,1e-6)
      if (!down) {
        thigh.multiplyQuaternions(joints.hips.quaternion,joints[side+'UpLeg'].quaternion)
        angles.setFromQuaternion(thigh,'YZX')
        between(label+' thigh pitch',angles.x,-2.180001,.860001)
        between(label+' thigh yaw',Math.abs(angles.y),0,.850001)
        between(label+' thigh roll',Math.abs(angles.z),0,.950001)
        if (fps === 60) {
          between(label+' foot y',at(side+'Foot').y,.045*height-1e-5,height)
          between(label+' toe y',at(side+'Toe').y,Number.EPSILON,height)
        }
      }
    }
    previousTick = s.tick
    stats.ballDistance = Math.hypot(s.ball.pos.x-p.pos.x,s.ball.pos.z-p.pos.z)
    stats.endSpeed = Math.hypot(p.vel.x,p.vel.z)
    stats.endHip = at('hips').y/height
    if (stats.endHip < .32) stats.lowSeconds += 1/fps
    if (stats.endHip < stats.minHip) {
      stats.minHip = stats.endHip
      stats.hipTick = s.tick
    }
    stats.frames++
  }
  return {draw,stats,dispose:model.dispose}
}

/** Replay real two-seat inputs and inspect both skinned B10 meshes in C06.
 * @param {string} id
 * @param {number} seed
 */
export async function inspectContact(id,seed) {
  const make = await matchFactory(seed)
  const views = createViews()
  try {
    return replayContacts(make,id,(players,fps) => {
      const models = players.map(p => instrument(views.model(p),p,fps))
      return {
        draw(s) {
          views.update(s,1/fps)
          for (const model of models) model.draw(s)
        },
        result() { return {fps,actors:models.map(m => m.stats)} },
        dispose() { for (const model of models) model.dispose() }
      }
    })
  } finally {
    views.dispose()
  }
}

export function verifyMotion(id,renders) {
  same([30,60,120],renders.map(r => r.fps))
  for (const {fps,actors} of renders) {
    for (const [i,a] of actors.entries()) {
      if (id === 'contact-danger' && i === 1) continue
      const label = a.id+' '+fps+'fps '
      same(1+2.5*fps,a.frames)
      between(label+'knee radians',a.knee,0,2.60)
      between(label+'elbow radians',a.elbow,0,2.45)
      between(label+'final speed',a.endSpeed,0,.01)
      for (const skin of a.skins) {
        same(a.frames,skin.samples)
        between(label+skin.name+' boot y',skin.minBoot,-.02,.02)
        between(label+skin.name+' support boot',Math.min(...skin.endBoot),-.02,.02)
        // The receiving foot can lift while waiting on a nearby ball.
        between(label+skin.name+' other boot',Math.max(...skin.endBoot),-.02,a.ballDistance<1.55 ? .044 : .02)
        if (skin.floor) between(label+skin.name+' floor at tick '+skin.floor.tick,skin.floor.min,-1e-6,Infinity)
      }
      if (a.worstGround) between(label+'lower surface at tick '+a.worstGround.tick,a.worstGround.lower,-1e-6,.001)
      between(label+'same tick joint drift',a.repeatDrift,0,1e-5)
      between(label+'recovered pelvis / height',a.endHip,.42,.55)
      if ((id === 'contact-danger' && i === 0) || (id === 'contact-miss' && i === 1)) {
        between(label+'grounded pelvis / height at tick '+a.hipTick,a.minHip,0,.32)
        between(label+'seconds low',a.lowSeconds,.08,2)
        between(label+'rise / height',a.endHip-a.minHip,.12,.55)
      }
    }
  }
  for (const i of [0,1]) {
    const lows = renders.map(r => r.actors[i].minHip)
    between('pelvis minima spread / height',Math.max(...lows)-Math.min(...lows),0,.05)
  }
}
