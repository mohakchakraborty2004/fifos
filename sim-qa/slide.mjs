import {jointSteps} from './joint-steps.mjs'
import {Box3,Ray,Triangle,Vector3} from 'three'
import {playPracticeSlide} from './opening.mjs'
import {createViews} from './skins.mjs'
import {check,dt} from './support.mjs'

// Bone labels describe the strongest bind influence. All intersection tests
// use the deformed triangles in world space, including clothing and boots.
export function skin(mesh) {
  const {position,skinWeight,skinIndex} = mesh.geometry.attributes
  const indices = mesh.geometry.index.array
  const points = Array.from({length:position.count},(_,i) => {
    const point = mesh.getVertexPosition(i,new Vector3()).applyMatrix4(mesh.matrixWorld)
    let slot = 0
    for (let k=1;k<skinWeight.itemSize;k++) {
      if (skinWeight.getComponent(i,k)>skinWeight.getComponent(i,slot)) slot = k
    }
    point.bone = mesh.skeleton.bones[skinIndex.getComponent(i,slot)].name
    return point
  })
  const faces = []
  for (let i=0;i<indices.length;i+=3) {
    const a = points[indices[i]], b = points[indices[i+1]], c = points[indices[i+2]]
    const bone = b.bone===c.bone ? b.bone : a.bone
    faces.push({tri:new Triangle(a,b,c),box:new Box3().setFromPoints([a,b,c]),bone})
  }
  return {points,indices,faces,box:new Box3().setFromPoints(points)}
}

const axes = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]].map(a=>new Vector3(...a))

export function measure(slider,opponent) {
  const ray = new Ray(), hit = new Vector3(), tmp = new Vector3()
  function pierces(a,b,tri) {
    ray.origin.copy(a)
    ray.direction.subVectors(b,a)
    if (!ray.intersectTriangle(tri.a,tri.b,tri.c,false,hit)) return false
    const t = tmp.subVectors(hit,a).dot(ray.direction)/ray.direction.lengthSq()
    // Exclude endpoint-only touches and coplanar contact.
    return t>1e-8 && t<1-1e-8
  }
  function crosses({a,b,c},tri) {
    return pierces(a,b,tri) || pierces(b,c,tri) || pierces(c,a,tri)
  }

  // With layered and sometimes open garment surfaces, only count a vertex
  // as interior if the nearest hit in all six directions faces outward.
  function exits(point,axis,faces) {
    ray.origin.copy(point)
    ray.direction.copy(axis)
    let nearest = Infinity, outward = false
    for (const {tri,box:{min,max}} of faces) {
      if ((!axis.x && (point.x<min.x || point.x>max.x)) ||
          (!axis.y && (point.y<min.y || point.y>max.y)) ||
          (!axis.z && (point.z<min.z || point.z>max.z))) continue
      if (!ray.intersectTriangle(tri.a,tri.b,tri.c,false,hit)) continue
      const d = hit.distanceToSquared(point)
      if (d>=nearest) continue
      nearest = d
      outward = tri.getNormal(tmp).dot(axis)>0
    }
    return outward
  }

  // Sample both directions. A face crossing can have no interior vertices.
  let deepest = null
  function scan(source,target,fromSlider) {
    for (const point of source.points) {
      if (!target.box.containsPoint(point) || !axes.every(axis=>exits(point,axis,target.faces))) continue
      let nearest = Infinity, other
      for (const {box,tri,bone} of target.faces) {
        if (box.clampPoint(point,tmp).distanceToSquared(point)>=nearest) continue
        const d = tri.closestPointToPoint(point,tmp).distanceToSquared(point)
        if (d<nearest) {
          nearest = d
          other = bone
        }
      }
      const depthMm = Math.sqrt(nearest)*1000
      if (!deepest || depthMm>deepest.depthMm) {
        deepest = {depthMm,fromSlider,point:point.toArray(),
          slider:fromSlider ? point.bone : other,opponent:fromSlider ? other : point.bone}
      }
    }
  }

  const overlap = slider.box.clone().intersect(opponent.box)
  const pairs = {}
  let intersections = 0
  if (!overlap.isEmpty()) {
    const candidates = opponent.faces.filter(f=>f.box.intersectsBox(overlap))
    for (const a of slider.faces) {
      if (!a.box.intersectsBox(overlap)) continue
      for (const b of candidates) {
        if (!a.box.intersectsBox(b.box)) continue
        if (!crosses(a.tri,b.tri) && !crosses(b.tri,a.tri)) continue
        const key = a.bone+'/'+b.bone
        pairs[key] = (pairs[key] ?? 0)+1
        intersections++
      }
    }
    scan(slider,opponent,true)
    scan(opponent,slider,false)
  }
  return {intersections,pairs,deepest}
}

// Front-facing triangles covering pixel centres in the default 1080p view.
// A shared pixel can occur even when the players are physically separate.
function silhouette({points,indices},camera) {
  const screen = points.map(p => {
    const q = p.clone().project(camera)
    return {x:(q.x+1)*960,y:(1-q.y)*540}
  })
  const pixels = new Set()
  for (let i=0;i<indices.length;i+=3) {
    const a = screen[indices[i]], b = screen[indices[i+1]], c = screen[indices[i+2]]
    const det = (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x)
    if (det>=0) continue
    const x0 = Math.max(0,Math.ceil(Math.min(a.x,b.x,c.x)-.5))
    const x1 = Math.min(1919,Math.floor(Math.max(a.x,b.x,c.x)-.5))
    const y0 = Math.max(0,Math.ceil(Math.min(a.y,b.y,c.y)-.5))
    const y1 = Math.min(1079,Math.floor(Math.max(a.y,b.y,c.y)-.5))
    for (let y=y0;y<=y1;y++) for (let x=x0;x<=x1;x++) {
      const u = ((x+.5-a.x)*(c.y-a.y)-(y+.5-a.y)*(c.x-a.x))/det
      const v = ((b.x-a.x)*(y+.5-a.y)-(b.y-a.y)*(x+.5-a.x))/det
      if (u>=0 && v>=0 && u+v<=1) pixels.add(x+1920*y)
    }
  }
  return pixels
}

/** Replay from tick one so motion history and the broadcast camera are warm.
 * Observe the complete slide and recovery without feeding poses into play. */
export async function scanSlide(seed) {
  const views = createViews()
  const ids = ['CBA-sar','VGR-obu']
  const models = [], frames = []
  const measureStep = jointSteps()
  let onset, recovered
  try {
    await playPracticeSlide(seed,(_,s) => {
      const players = ids.map(id=>s.players.find(p=>p.id===id))
      const [slider] = players
      if (!models.length) for (const p of players) models.push(views.model(p))
      if (slider.impact?.kind==='slide') onset ??= s.tick
      if (onset && !slider.impact && !slider.recovery) recovered ??= s.tick
      if (recovered && s.tick>recovered) return
      views.update(s,dt)
      const levels = [[],[]]
      for (const model of models) model.draw(s,dt,(mesh,i) => {
        if (onset) levels[i].push(skin(mesh))
      })
      const jointStep = measureStep(models[0].joints,s.tick)
      if (!onset) return
      const [close,broadcast] = levels
      const [a,b] = broadcast.map(mesh=>silhouette(mesh,views.camera))
      let sharedPixels = 0
      for (const pixel of a) if (b.has(pixel)) sharedPixels++
      const hipsY = models[0].joints.hips.getWorldPosition(new Vector3()).y
      frames.push({tick:s.tick,jointStep,hipsY,recovery:slider.recovery,sharedPixels,
        broadcast:measure(...broadcast),close:measure(...close)})
    })
    check(onset && recovered,'completed practice slide',{seed,onset,recovered})
    return {seed,slider:ids[0],opponent:ids[1],onset,recovered,frames}
  } finally {
    for (const model of models) model.dispose()
    views.dispose()
  }
}
