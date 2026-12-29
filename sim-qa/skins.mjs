import * as THREE from 'three'
import {createCamera} from '../camera/index.mjs'
import {createAthlete} from '../athlete/index.mjs'
import {createMotion} from '../motion/index.mjs'
import {clubs} from '../roster/index.mjs'
import * as identity from '../identity/index.mjs'
import {between,check,launch,place,radius,same,xy,xyz} from './support.mjs'
import {matchFactory} from './match.mjs'

/** One shared B09 fabric surface. The original single-mesh baseline predates it. */
export function createViews() {
  const surface = identity.kitSurface?.(THREE)
  const camera = new THREE.PerspectiveCamera(20,16/9,.2,300)
  const broadcast = createCamera(THREE,camera)
  const close = new THREE.PerspectiveCamera()
  const teams = ['CBA','VGR'].map(id => clubs.find(c => c.id === id))
  const kits = identity.chooseKits(...teams)

  function model(p) {
    const club = teams[p.team]
    const player = club.players.find(q => q.id === p.id)
    const kit = p.team ? kits.away : kits.home
    const athlete = createAthlete(THREE,{player,club,kit,surface})
    const {root,joints} = athlete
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
    function draw(s,dt,sample) {
      controller.update(p,s,dt)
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
    return {root,joints,levels,height:player.height,draw,
      dispose() {controller.dispose(); athlete.dispose()}}
  }
  return {model,update:(s,dt) => broadcast.update(s,dt,0),
    dispose() {broadcast.dispose(); surface?.dispose()}}
}

/** Direct Three.js skinning, including fingers and knees. Distances in metres. */
export function measureSurface(mesh,ball) {
  const v = new THREE.Vector3()
  let floor = Infinity, distance = Infinity
  for (let i=0;i<mesh.geometry.attributes.position.count;i++) {
    mesh.getVertexPosition(i,v).applyMatrix4(mesh.matrixWorld)
    floor = Math.min(floor,v.y)
    if (ball) distance = Math.min(distance,v.distanceTo(ball))
  }
  return ball ? {name:mesh.name,floor,distance} : floor
}

/** Two mirrored passes at rest and two after a 20-tick approach. */
export async function inspectPass(seed,moving,z) {
  const make = await matchFactory(seed)
  const {s,runner:p,tick} = make()
  place(p,0,0)
  const move = xy(moving ? .36 : 0)
  launch(s,xyz(moving ? 3.468 : .58,radius,z),xyz(moving ? -8 : 0))
  const views = createViews()
  const model = views.model(p)
  const point = name => model.joints[name].getWorldPosition(new THREE.Vector3())
  const support = z>0 ? 'leftFoot' : 'rightFoot'
  function draw(sample=()=>{}) {
    views.update(s,1/60)
    model.draw(s,1/60,sample)
  }
  try {
    draw()
    if (moving) for (let i=0;i<20;i++) { tick({move}); draw() }
    same(null,s.lastTouch)
    const before = point(support)
    tick({action:'pass',edge:'release',held:.4,move})
    const hit = s.lastTouch
    same([s.tick,p.id,'pass'],[hit?.tick,hit?.playerId,hit?.kind])
    between('pass forward offset',hit.pos.x-p.pos.x,moving ? .60 : .57,moving ? .62 : .59)
    if (moving) between('approach speed',p.vel.x,1.8,2.2)
    const ball = new THREE.Vector3().copy(hit.pos)
    const surfaces = []
    draw((mesh,i) => { surfaces[i] = measureSurface(mesh,ball) })
    const toe = point(z>0 ? 'rightToe' : 'leftToe').distanceTo(ball)
    const anchor = point(support)
    let drift = moving ? 0 : anchor.distanceTo(before)
    for (let i=0;i<(moving ? 5 : 7);i++) {
      tick({move})
      draw()
      drift = Math.max(drift,point(support).distanceTo(anchor))
    }
    return {tick:hit.tick,player:p.id,toe,drift,surfaces}
  } finally {
    model.dispose()
    views.dispose()
  }
}
