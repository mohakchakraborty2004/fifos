import * as THREE from 'three'
import {createCamera} from '../camera/index.mjs'
import {createAthlete} from '../athlete/index.mjs'
import {createMotion} from '../motion/index.mjs'
import {clubs} from '../roster/index.mjs'
import * as identity from '../identity/index.mjs'
import {between,check,launch,place,radius,same,xy,xyz} from './support.mjs'
import {replayRates} from './flight.mjs'
import {matchFactory} from './match.mjs'

/** One shared B09 fabric surface. The original single-mesh baseline predates it. */
export function createViews({kitMotion=false}={}) {
  const surface = identity.kitSurface?.(THREE)
  const camera = new THREE.PerspectiveCamera(20,16/9,.2,300)
  const broadcast = createCamera(THREE,camera)
  const close = new THREE.PerspectiveCamera()
  const teams = ['CBA','VGR'].map(id => clubs.find(c => c.id === id))
  const kits = identity.chooseKits(...teams)

  function model(p) {
    const club = teams[p.team]
    const player = club.players.find(q => q.id === p.id)
    const kit = kits[(p.team ? 'away' : 'home')+(p.position==='GK' ? 'Keeper' : '')]
    const athlete = createAthlete(THREE,{player,club,kit,surface})
    const {root,joints} = athlete
    if (kitMotion) check(typeof athlete.updateKit==='function' && typeof athlete.resetKit==='function',
      'B10 cloth hooks',p.id)
    const controller = createMotion(THREE,athlete)
    const levels = root.isLOD ? root.levels.map(l => l.object) : root.children.filter(c => c.isSkinnedMesh)
    same(root.isLOD ? 2 : 1,levels.length)
    for (const mesh of levels) {
      check(mesh.isSkinnedMesh && mesh.skeleton === levels[0].skeleton,'one B10 skeleton',mesh.name)
      if (surface) check(mesh.material[1].normalMap === surface.normalMap,'shared kit normal map',mesh.name)
    }
    function select(view,index) {
      if (root.isLOD) {
        root.update(view)
        same(index,root.getCurrentLevel())
      }
      same([levels[index].name],levels.filter(mesh => mesh.visible).map(mesh => mesh.name))
    }
    // Alternate which camera sees the pose first. Measure only visible meshes
    // and leave the last selected level active for the next motion update.
    function draw(s,dt,sample=()=>{},options) {
      controller.update(p,s,dt,options)
      if (kitMotion) athlete.updateKit(p,s,dt,options)
      root.updateMatrixWorld(true)
      if (!root.isLOD) return sample(levels[0],0)
      close.position.copy(root.position)
      close.position.z += 5
      close.updateMatrixWorld()
      const pose = Object.values(joints).map(j => j.matrixWorld.clone())
      for (const i of s.tick%2 ? [0,1] : [1,0]) {
        select(i ? camera : close,i)
        root.updateMatrixWorld(true)
        check(Object.values(joints).every((j,k) => pose[k].equals(j.matrixWorld)),
          'unchanged world pose on camera switch',{id:p.id,tick:s.tick,level:i})
        sample(levels[i],i)
      }
    }
    return {root,joints,levels,height:player.height,draw,resetKit:athlete.resetKit,
      dispose() {controller.dispose(); athlete.dispose()}}
  }
  return {model,camera,update:(s,dt) => broadcast.update(s,dt,0),
    dispose() {broadcast.dispose(); surface?.dispose()}}
}

/** Direct Three.js skinning, including fingers and knees. Distances in metres. */
export function measureSurface(mesh,ball,height,foot,contactPoint) {
  const v = new THREE.Vector3()
  let floor = Infinity, distance = Infinity, nearest = Infinity, pointGap = Infinity
  const bind = mesh.geometry.attributes.position
  for (let i=0;i<mesh.geometry.attributes.position.count;i++) {
    mesh.getVertexPosition(i,v).applyMatrix4(mesh.matrixWorld)
    floor = Math.min(floor,v.y)
    if (ball) nearest = Math.min(nearest,v.distanceTo(ball))
    if (ball && bind.getY(i)<=.06*height && (bind.getX(i)>0)===(foot==='L')) {
      distance = Math.min(distance,v.distanceTo(ball))
      if (contactPoint) pointGap = Math.min(pointGap,v.distanceTo(contactPoint))
    }
  }
  return ball ? {name:mesh.name,floor,distance,nearest,pointGap:contactPoint ? pointGap : undefined} : floor
}

/** Two mirrored passes at rest and two after a 20-tick approach. */
export async function inspectPass(seed,moving,z,dir=1) {
  const make = await matchFactory(seed)
  const views = createViews()
  const release = moving ? 21 : 1
  const lock = moving ? 5 : 7
  try {
    const rates = replayRates(make,release+lock+12,({s,runner,tick},fps) => {
      const p = z===0 ? s.players.find(q => q.id==='CBA-sar') : runner
      s.selected[0] = p.id
      s.attack = [dir,-dir]
      place(p,0,0).facing = xy(dir)
      const move = xy(moving ? .36*dir : 0)
      launch(s,xyz(dir*(moving ? 3.468 : .58),radius,z),xyz(moving ? -8*dir : 0))
      const model = views.model(p)
      const point = name => new THREE.Vector3().setFromMatrixPosition(model.joints[name].matrixWorld)
      let last,anchor,contact,drift=0,warp=0
      return {
        advance() {
          const kick = s.tick+1===release
          tick(kick ? {action:'pass',edge:'release',held:.4,move} : {move})
          if (s.tick<release) same(null,s.lastTouch)
        },
        draw() {
          views.update(s,1/fps)
          const hit = s.lastTouch
          const impact = s.tick===release && !contact
          const surfaces = []
          let foot,contactPoint
          if (impact) {
            same([s.tick,p.id,'pass'],[hit?.tick,hit?.playerId,hit?.kind])
            const offsetX = dir*(hit.pos.x-p.pos.x)
            if (z!==0 || !moving) between('pass forward offset',offsetX,moving ? .60 : .57,moving ? .62 : .59)
            else between('central pass forward offset',offsetX,.58,.67)
            if (moving) between('approach speed',dir*p.vel.x,1.8,2.2)
            const event = s.events.find(e => e.type==='kick' && e.tick===s.tick && e.playerId===p.id)
            check(event,'authoritative kick',s.events)
            same([hit.foot,hit.contactPoint],[event.foot,event.contactPoint])
            const expected = z*dir>0 ? 'R' : 'L'
            foot = hit.foot ?? expected
            if (z===0) same('L',hit.foot)
            same(expected,foot)
            contactPoint = hit.contactPoint
            if (contactPoint) {
              const offset = new THREE.Vector3().subVectors(contactPoint,hit.pos)
              between('surface radius',offset.length(),radius-1e-6,radius+1e-6)
              check(dir*offset.x<0,'contact on approach side of ball',{hit})
            }
          }
          model.draw(s,1/fps,(mesh,i) => {
            if (impact) surfaces[i] = measureSurface(mesh,hit.pos,model.height,foot,contactPoint)
          })
          const feet = {L:point('leftFoot'),R:point('rightFoot')}
          if (impact) {
            const toe = point(foot==='L'?'leftToe':'rightToe').distanceTo(hit.pos)
            const opposite = point(foot==='L'?'rightToe':'leftToe').distanceTo(hit.pos)
            contact = {tick:hit.tick,wireFoot:hit.foot,contactPoint,seconds:(hit.tick-1+hit.t)/60,player:p.id,foot,toe,opposite,surfaces}
            const support = foot==='L'?'R':'L'
            anchor = moving ? feet[support] : last.feet[support]
          }
          if (contact) {
            const {foot} = contact
            const elapsed = s.tick-last.tick
            const step = last.feet[foot].distanceTo(feet[foot])
            if (elapsed) warp = Math.max(warp,step/elapsed)
            else between('repeated draw displacement',step,0,1e-6)
            if (s.tick<=release+lock) drift = Math.max(drift,feet[foot==='L'?'R':'L'].distanceTo(anchor))
          }
          last = {tick:s.tick,feet}
        },
        result() {
          check(contact,'rendered contact',{fps,release})
          return {...contact,drift,warp}
        },
        dispose:model.dispose
      }
    },true)
    return {...rates[1],rates}
  } finally {
    views.dispose()
  }
}
