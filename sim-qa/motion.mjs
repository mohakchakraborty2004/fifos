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
  const at = name => new THREE.Vector3().setFromMatrixPosition(joints[name].matrixWorld)
  const stats = {id:p.id,minBoot:Infinity,bootTick:null,endBoot:[],minHip:Infinity,lowSeconds:0,
    hipTick:null,endHip:0,knee:0,elbow:0,ankle:0,frames:0}
  const angle = q => 2*Math.acos(Math.min(1,Math.abs(q.w)))

  function draw(s) {
    if (p.red) return
    controller.update(p,s,1/fps)
    root.updateMatrixWorld(true)
    const label = p.id+' '+fps+'fps tick '+s.tick
    between(label+' root',Math.hypot(root.position.x-p.pos.x,root.position.y,root.position.z-p.pos.z),0,1e-6)
    for (const [name,joint] of Object.entries(joints)) {
      between(label+' '+name,joint.quaternion.length(),1-1e-6,1+1e-6)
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
      between(label+' knee direction',joints[side+'Leg'].rotation.x,-1e-6,Math.PI)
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
    stats.endBoot = feet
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
      between(label+'knee radians',a.knee,0,2.65)
      between(label+'elbow radians',a.elbow,0,2.7)
      between(label+'boot y at tick '+a.bootTick,a.minBoot,-.02,.02)
      for (const y of a.endBoot) between(label+'boot at rest',y,-.02,.02)
      between(label+'ankle radians',a.ankle,0,Math.PI/2)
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
