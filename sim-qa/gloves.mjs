import {Vector3} from 'three'
import {playCurvedShot} from './opening.mjs'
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

function gloveProbe(views,s,p,fps) {
  const model = views.model(p)
  const vertices = model.levels.map(gloveVertices)
  const frames = []
  const v = new Vector3()
  let last = -1,save,dive
  return {
    advance() {
      if (!dive && p.keeper?.mode==='dive') dive = s.tick
      if (s.lastTouch?.save && !save) save = structuredClone(s.lastTouch)
    },
    draw() {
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
        const peak = around.reduce((a,b) => a.surfaces[i].step>b.surfaces[i].step ? a : b)
        return {name:mesh.name,count:vertices[i].length,tick,gap:at?.surfaces[i].gap,
          closest:nearest.surfaces[i].gap,peakStep:peak.surfaces[i].step,peakTick:peak.tick}
      })
      return {dive,save:save?.tick,kind:save?.kind,t:save?.t,pos:save?.pos,score:s.score,levels}
    },
    dispose:model.dispose
  }
}

// Record the real broadcast-camera inputs, including four ticks of recoil.
// Replay commands through fresh practice sessions and check every state
// against the live run before drawing the corresponding keeper pose.
async function curveReplay(seed,kitMotion) {
  const {createPractice} = await import('../integration/practice.mjs')
  const commands = [], states = []
  const views = createViews({kitMotion})
  let probe,live
  try {
    const trace = await playCurvedShot(seed,(command,s) => {
      commands.push(structuredClone(command))
      states.push(JSON.stringify(s))
      probe ??= gloveProbe(views,s,s.players.find(p=>p.id==='VGR-ave'),60)
      probe.advance()
      probe.draw()
    },4)
    check(trace.save?.tick===183 && states.length===187,'practice parry with follow-through',trace)
    live = {fps:60,live:true,...probe.result()}
  } finally {
    probe?.dispose()
    views.dispose()
  }
  function make() {
    const drill = createPractice({seed})
    const s = drill.getState()
    return {s,tick() {
      const i = s.tick
      drill.step(structuredClone(commands[i]))
      check(JSON.stringify(s)===states[i],'live practice state on replay',{seed,tick:s.tick})
    }}
  }
  return {make,ticks:commands.length,live}
}

/** Signed nearest surface separation and largest vertex step around a save.
 * The non-save control uses the time of closest approach instead. */
export async function inspectGloves(seed,z,{kitMotion=false}={}) {
  const curve = z==='curve'
  const run = curve ? await curveReplay(seed,kitMotion) : null
  const make = run?.make ?? await matchFactory(seed)
  const views = createViews({kitMotion})
  try {
    const low = z==='low'
    const reports = replayRates(make,run?.ticks ?? (low ? 66 : 36),(m,fps) => {
      const p = curve ? m.s.players.find(p=>p.id==='VGR-ave') : low ? lowParry(m) : launchDive(m,z)
      const probe = gloveProbe(views,m.s,p,fps)
      return {...probe, advance() {
        m.tick()
        probe.advance()
      }}
    },true)
    if (curve) reports.unshift(run.live)
    return reports
  } finally {
    views.dispose()
  }
}
