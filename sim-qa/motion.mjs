import {between,check,same} from './support.mjs'
import {replayContacts} from './contacts.mjs'
import {matchFactory} from './match.mjs'

// The presentation scene removes dismissed models immediately. Keep inspecting
// the fouled player throughout stoppage and restart, including the get-up.
function instrument(THREE,athlete,controller,p,height,fps) {
  const {root,joints} = athlete
  const mesh = root.getObjectByProperty('isSkinnedMesh',true)
  const bind = mesh.geometry.attributes.position
  const boot = []
  for (let i=0; i<bind.count; ++i) if (bind.getY(i) <= .06*height) boot.push(i)
  check(boot.length>0,'boot vertices in B10 bind pose',boot.length)
  const v = new THREE.Vector3()
  const thigh = new THREE.Quaternion()
  const angles = new THREE.Euler()
  const at = name => new THREE.Vector3().setFromMatrixPosition(joints[name].matrixWorld)
  const stats = {id:p.id,minBoot:Infinity,bootTick:null,endBoot:[],minHip:Infinity,lowSeconds:0,
    hipTick:null,endHip:0,knee:0,elbow:0,ankle:0,frames:0,repeatDrift:0}
  const last = new Map()
  let previousTick
  const angle = q => 2*Math.acos(Math.min(1,Math.abs(q.w)))

  function draw(s) {
    if (p.red) return
    controller.update(p,s,1/fps)
    root.updateMatrixWorld(true)
    const label = p.id+' '+fps+'fps tick '+s.tick
    between(label+' root',Math.hypot(root.position.x-p.pos.x,root.position.y,root.position.z-p.pos.z),0,1e-6)
    for (const [name,joint] of Object.entries(joints)) {
      between(label+' '+name,joint.quaternion.length(),1-1e-6,1+1e-6)
      const point = at(name)
      if (previousTick === s.tick) {
        stats.repeatDrift = Math.max(stats.repeatDrift,point.distanceTo(last.get(name)))
      }
      last.set(name,point)
    }
    const hit = p.impact
    const age = s.tick-hit?.tick
    const down = (hit?.kind === 'slide' || hit?.kind === 'fall') && age >= 0 && age < hit.durationTicks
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
    // Skin in mesh space, then include the athlete root. Ankle clearance alone
    // misses toe penetration on a pitched boot.
    const feet = [Infinity,Infinity]
    for (const i of boot) {
      mesh.getVertexPosition(i,v).applyMatrix4(mesh.matrixWorld)
      const index = Number(bind.getX(i)<0)
      feet[index] = Math.min(feet[index],v.y)
    }
    const low = Math.min(...feet)
    if (low < stats.minBoot) {
      stats.minBoot = low
      stats.bootTick = s.tick
    }
    // Report C06's controlled-fixture checkpoint separately for match contacts.
    if (down && fps === 60 && age === Math.round(.46*hit.durationTicks)) {
      let floor = Infinity
      for (let i=0;i<bind.count;i++) {
        mesh.getVertexPosition(i,v).applyMatrix4(mesh.matrixWorld)
        floor = Math.min(floor,v.y)
      }
      stats.ground = {tick:s.tick,age,floor,hips:at('hips').y,head:at('head').y}
    }
    previousTick = s.tick
    stats.endBoot = feet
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
  return {draw,stats,dispose() {controller.dispose(); athlete.dispose()}}
}

/** Replay real two-seat inputs and inspect both skinned B10 meshes in C06.
 * @param {string} id
 * @param {number} seed
 */
export async function inspectContact(id,seed) {
  const THREE = await import('three')
  const {createAthlete} = await import('../athlete/index.mjs')
  const {createMotion} = await import('../motion/index.mjs')
  const {clubs} = await import('../roster/index.mjs')
  const make = await matchFactory(seed)
  const {frames,renders} = replayContacts(make,id,(players,fps) => {
    const models = players.map(p => {
      const club = clubs.find(c => c.id === (p.team ? 'VGR' : 'CBA'))
      const player = club.players.find(q => q.id === p.id)
      const athlete = createAthlete(THREE,{player,club,kit:p.team ? club.away : club.home})
      return instrument(THREE,athlete,createMotion(THREE,athlete),p,player.height,fps)
    })
    return {
      draw(s) { for (const model of models) model.draw(s) },
      result() { return {fps,actors:models.map(m => m.stats)} },
      dispose() { for (const model of models) model.dispose() }
    }
  })
  return {frames,renders}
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
      between(label+'boot y at tick '+a.bootTick,a.minBoot,-.02,.02)
      between(label+'final speed',a.endSpeed,0,.01)
      between(label+'support boot',Math.min(...a.endBoot),-.02,.02)
      // C06 can lift the receiving foot by 44 mm for a nearby ball.
      between(label+'other boot',Math.max(...a.endBoot),-.02,a.ballDistance<1.55 ? .044 : .02)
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
