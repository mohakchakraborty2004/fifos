import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import {createAthlete} from '../athlete/index.mjs'
import {createMotion} from '../motion/index.mjs'
import {createBallVisual} from '../ball/visual.mjs'
import {createReplay} from '../replay/index.mjs'
import {encodeSnapshot,createSync} from '../sync/index.mjs'
import {clubs} from '../roster/index.mjs'
import {createPractice} from '../integration/practice.mjs'
import {step} from '../integration/simulation.mjs'
import {playOpeningGoal} from '../sim-qa/opening.mjs'
import {command,xy} from '../sim-qa/support.mjs'

async function recordMatch() {
  const commands = []
  await playOpeningGoal(42,c=>commands.push(c))
  const s = createPractice({seed:42}).getState()
  const frames = new Map()
  const client = createSync({seat:0,send:assert.fail})
  let previous
  while (s.tick<362) {
    const n = s.tick+1
    const away = n===135 || n===136 ? command(s,1,{
      move:xy(0,-1),aim:xy(0,-1),action:'slide',edge:n===135?'press':'release',
      sprint:true,held:(n-135)/60
    }) : null
    step(s,[commands[n-1]??null,away],[true,!!away])
    if (n%3 && previous?.phase===s.phase && n!==362) continue
    const msg = JSON.parse(JSON.stringify(encodeSnapshot(s,previous??null,-1,n*1000/60)))
    assert.ok(client.receive(msg))
    previous = msg.state ?? {...previous,...msg.patch,tick:n}
    frames.set(n,previous)
  }
  client.dispose()
  assert.equal(frames.get(181).phase,'goal')
  assert.ok(frames.get(189).events.some(e=>e.type==='net' && e.tick===187))
  assert.ok(frames.get(135).players.some(p=>p.impact?.kind==='slide'))
  return frames
}

function presenter(t) {
  const ball = createBallVisual(THREE,{quality:'low'})
  t.after(ball.dispose)
  const models = ['CBA-orl','VGR-ave'].map((id,seat)=>{
    const club = clubs[seat]
    const player = club.players.find(p=>p.id===id)
    const athlete = createAthlete(THREE,{player,club,kit:seat?club.keeper:club.home})
    const motion = createMotion(THREE,athlete)
    t.after(()=>{ motion.dispose(); athlete.dispose() })
    return {id,athlete,motion}
  })
  return (s,replay)=>{
    const options = replay?{replay:true}:undefined
    const pose = {}
    for (const {id,motion,athlete} of models) {
      motion.update(s.players.find(p=>p.id===id),s,1/20,options)
      athlete.root.updateMatrixWorld(true)
      for (const name of ['leftHand','rightHand','rightToe','leftToe']) {
        pose[id+' '+name]=athlete.joints[name].getWorldPosition(new THREE.Vector3())
      }
    }
    ball.update(s,1/20,options)
    return {pose,rotation:ball.root.quaternion.clone()}
  }
}

test('repeating 180 to 165 preserves confirmed poses and live ball rotation',async t=>{
  const frames = await recordMatch()
  const replay = createReplay({seat:0,send:assert.fail})
  t.after(replay.dispose)
  const draw = presenter(t)
  const baseline = presenter(t)
  const clip = []
  for (const [tick,s] of frames) {
    if (tick<=264) replay.record(s)
    if (tick>=33 && tick<=181) {
      draw(s,false)
      baseline(s,false)
    }
    if (tick>=33 && tick<=264) clip.push(tick)
  }
  assert.equal(replay.sample(0).tick,33)
  const seek = tick=> {
    const elapsed = tick-33
    const frame = replay.sample((elapsed-Math.min(elapsed,118)/2)*1000/60+.001)
    assert.deepEqual(frame,frames.get(tick))
    return frame
  }
  const poses = new Map()
  let gap = 0, angle = 0
  function compare(tick,actual) {
    const expected = poses.get(tick)
    for (const [key,point] of Object.entries(actual.pose)) {
      gap = Math.max(gap,point.distanceTo(expected.pose[key]))
    }
    angle = Math.max(angle,expected.rotation.angleTo(actual.rotation))
  }
  for (const tick of clip) {
    const frame = seek(tick)
    poses.set(tick,draw(frame,true))
    if (tick===180) {
      for (const revisit of [165,180,165,180]) {
        compare(revisit,draw(seek(revisit),true))
      }
    }
  }
  for (const [tick,s] of frames) {
    if (tick<357) continue
    // Both live streams resume after the same gap. Only draw saw the replay.
    poses.set(tick,baseline(s,false))
    compare(tick,draw(s,false))
  }
  t.diagnostic(JSON.stringify({gap,angle}))
  assert.ok(gap<1e-6,'revisited limb displacement '+gap+' m')
  assert.ok(angle<1e-6,'live ball rotation error '+angle+' rad')
})
