import {Vector3} from 'three'
import {createViews} from './skins.mjs'
import {launchDive,replayRates} from './flight.mjs'
import {matchFactory} from './match.mjs'
import {check,launch,place,radius,xy,xyz} from './support.mjs'

// Include every positive influence on either hand or its descendants, including
// mixed wrist weights. Track the same vertex across frames, even on a LOD switch.
function gloveVertices(mesh) {
  const {skinIndex,skinWeight} = mesh.geometry.attributes
  const hand = mesh.skeleton.bones.map(bone => {
    for (let b=bone;b;b=b.parent) if (/^(left|right)Hand$/.test(b.name)) return true
    return false
  })
  const vertices = []
  for (let i=0;i<skinIndex.count;i++) {
    for (let k=0;k<skinIndex.itemSize;k++) {
      if (skinWeight.getComponent(i,k)>0 && hand[skinIndex.getComponent(i,k)]) {
        vertices.push({i,previous:new Vector3()})
        break
      }
    }
  }
  check(vertices.length>0,'weighted glove vertices',mesh.name)
  return vertices
}

// Seed 42 at the end of tick 120 in the original +50° / −56° opening.
// Start after the strike, preserving the flight even when pass tuning changes.
// No keeper intentions, touches or collision results are supplied.
function lowParry({s,teams}) {
  s.tick = 120
  const p = place(teams[1].find(p=>p.position==='GK'),48.1259465,2.6158818)
  p.vel = xy(.3782963,2.1618109)
  p.facing = xy(-.74238226,.66997656)
  p.stride = .6613581
  launch(s,xyz(31.36867366,.16910605,17.71453985),
    xyz(18.24797789,4.09932572,-15.52949624),xyz(7.80051869,-52.52083084,9.07851187))
  return p
}

/** Signed nearest surface separation and largest vertex step around a save.
 * The non-save control uses the time of closest approach instead. */
export async function inspectGloves(seed,z) {
  const make = await matchFactory(seed)
  const views = createViews()
  try {
    const low = z==='low'
    return replayRates(make,low ? 66 : 36,(m,fps) => {
      const p = low ? lowParry(m) : launchDive(m,z)
      const model = views.model(p)
      const vertices = model.levels.map(gloveVertices)
      const frames = []
      const v = new Vector3()
      let last = -1,save,dive
      return {
        advance() {
          m.tick()
          if (!dive && p.keeper?.mode==='dive') dive = m.s.tick
          if (m.s.lastTouch?.save && !save) save = structuredClone(m.s.lastTouch)
        },
        draw() {
          const s = m.s
          const elapsed = s.tick-last
          const dt = 1/fps
          views.update(s,dt)
          const surfaces = []
          model.draw(s,dt,(mesh,index) => {
            const ball = save?.tick===s.tick ? save.pos : s.ball.pos
            let gap = Infinity,step = 0
            for (const {i,previous} of vertices[index]) {
              mesh.getVertexPosition(i,v).applyMatrix4(mesh.matrixWorld)
              gap = Math.min(gap,v.distanceTo(ball)-radius)
              if (last>=0) step = Math.max(step,v.distanceTo(previous))
              previous.copy(v)
            }
            if (!elapsed) check(step<1e-6,'same-tick glove pose',{tick:s.tick,step})
            surfaces[index] = {gap,step:step/(elapsed||1)}
          })
          if (elapsed) frames.push({tick:s.tick,surfaces})
          last = s.tick
        },
        result() {
          const levels = model.levels.map((mesh,i) => {
            const nearest = frames.reduce((a,b) => a.surfaces[i].gap<b.surfaces[i].gap ? a : b)
            const tick = save?.tick ?? nearest.tick
            const around = frames.filter(f => Math.abs(f.tick-tick)<=4)
            const at = around.find(f => f.tick===tick)
            return {name:mesh.name,count:vertices[i].length,tick,gap:at?.surfaces[i].gap,
              closest:nearest.surfaces[i].gap,peakStep:Math.max(...around.map(f=>f.surfaces[i].step))}
          })
          return {dive,save:save?.tick,kind:save?.kind,t:save?.t,pos:save?.pos,score:m.s.score,levels}
        },
        dispose:model.dispose
      }
    },true)
  } finally {
    views.dispose()
  }
}
