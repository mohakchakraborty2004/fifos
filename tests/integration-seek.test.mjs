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

const url = process.env.FIFOS_QA_URL
async function openScene(t) {
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(new URL(url).hostname))
  const {chromium} = await import('playwright')
  const browser = await chromium.launch({executablePath:process.env.FIFOS_QA_CHROMIUM,
    args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']})
  t.after(()=>browser.close())
  const page = await browser.newPage({viewport:{width:640,height:360}})
  const errors = []
  page.on('pageerror',error=>errors.push(error.message))
  await page.route(url+'/',async route=>{
    const response = await route.fetch()
    await route.fulfill({response,body:(await response.text()).replace(/<script type="module".*?<\/script>/,'')})
  })
  await page.goto(url)
  return {page,errors}
}

test('a deferred replay advances all 22 poses and panel spin without hidden draws', {
  skip:!url && 'Requires the loopback FIFOS_QA_URL',timeout:60000
},async t=>{
  const {page,errors} = await openScene(t)
  const frames = await recordMatch()
  const result = await page.evaluate(async frames=>{
    const {createScene} = await import('/integration/scene.mjs')
    const {createReplay} = await import('/replay/index.mjs')
    const {Vector3} = await import('three')
    const original = JSON.stringify(frames)
    const time = tick=>(tick-33-Math.min(tick-33,118)/2)*1000/60+.001
    const make = ()=>{
      const replay = createReplay({seat:0,send(){throw Error('unexpected replay message')}})
      for (const s of frames) replay.record(s)
      return replay
    }
    function scene() {
      const canvas = document.createElement('canvas')
      let modelMap,root,draws=0
      const view = createScene(canvas,{quality:'low',onFrame({models,ball}){
        modelMap = models
        root = ball
        draws++
      }})
      function read() {
        const points = []
        for (const {athlete} of modelMap.values()) {
          for (const joint of Object.values(athlete.joints)) {
            points.push(joint.getWorldPosition(new Vector3()))
          }
        }
        return {points,q:root.quaternion.clone(),draws,count:modelMap.size}
      }
      return {view,read}
    }
    // Reference walk over every packet, including the phase transition.
    const ref = scene()
    for (const s of frames) {
      if (s.tick<33) continue
      if (s.tick<264) ref.view.advanceReplay(s,1/20)
      else ref.view.draw(s,1/20,0,true)
    }
    const expected = ref.read()
    ref.view.dispose()
    const {view,read} = scene()
    const advance = view.advanceReplay
    const replay = make()
    view.draw(replay.sample(0,advance),1/20,1,true)
    view.draw(replay.sample(time(204),advance),1/20,1,true)
    const target = replay.sample(time(264),advance)
    const beforeDraws = read().draws
    view.draw(target,1/20,1,true)
    const actual = read()
    const gap = Math.max(...actual.points.map((p,i)=>p.distanceTo(expected.points[i])))
    const angle = actual.q.angleTo(expected.q)
    replay.dispose()
    // A real second clip starts after a live frame. Include C16's detached
    // copies and the full 22-player motion path in the timed intervals.
    const samples = []
    for (let i=0;i<8;i++) {
      const clip = make()
      const start = clip.sample(0,advance)
      view.draw(start,1/20,1,false)
      advance(start,1/60)
      const cost = tick=>{
        const begin = performance.now()
        const frame = clip.sample(time(tick),advance)
        const took = performance.now()-begin
        advance(frame,1/20)
        return took
      }
      const fast = cost(153)
      cost(204)
      const tail = cost(264)
      samples.push({fast,tail})
      clip.dispose()
    }
    view.dispose()
    return {gap,angle,tick:target.tick,count:actual.count,beforeDraws,draws:actual.draws,
      unchanged:original===JSON.stringify(frames),samples}
  },[...frames.values()].filter(s=>s.tick<=264))
  t.diagnostic(JSON.stringify(result))
  assert.deepEqual(errors,[])
  assert.equal(result.unchanged,true)
  assert.equal(result.count,22)
  assert.equal(result.tick,264)
  assert.equal(result.beforeDraws,2)
  assert.equal(result.draws,3)
  assert.ok(result.gap<1e-6 && result.angle<1e-6)
})

test('only the current contact uses displayed ball time, including hidden replay advances',{
  skip:!url && 'Requires the loopback FIFOS_QA_URL',timeout:60000
},async t=>{
  const {playDuel} = await import('../sim-qa/duel-inputs.mjs')
  const frames = []
  await playDuel(42,'outside',(_,s)=>{
    if (s.tick===117 || s.tick===118) frames.push(structuredClone(s))
  })
  const {page,errors} = await openScene(t)
  await page.route('**/motion/index.mjs',route=>route.fulfill({contentType:'text/javascript',body:`
    import {createMotion as real} from '/motion/index.mjs?real'
    export function createMotion(...args) {
      const motion = real(...args)
      return {...motion,update(p,s,dt,options) {
        window.calls.push([p.id,options?.tickFraction])
        motion.update(p,s,dt,options)
      }}
    }`}))
  const samples = await page.evaluate(async ([s,next])=>{
    const {createScene} = await import('/integration/scene.mjs')
    let draws = 0
    const view = createScene(document.querySelector('canvas'),{quality:'low',onFrame(){draws++}})
    function sample(state,ballTick,replay=false,hidden=false) {
      window.calls = []
      if (hidden) view.advanceReplay(state,1/20)
      else view.draw(state,1/60,0,replay,ballTick)
      return [draws,window.calls.length,window.calls.filter(([,fraction])=>fraction!=null)]
    }
    const result = [sample(s,s.tick),sample(s,s.tick-.5),sample(s,s.tick-3),
      sample(s,undefined),sample(next,next.tick),sample(s,undefined,true,true),sample(s,undefined,true)]
    view.dispose()
    return result
  },frames)
  assert.deepEqual(errors,[])
  const hit = frames[0].lastTouch
  assert.ok(hit.tick===117 && hit.t<.5)
  const end = [[hit.playerId,1]]
  assert.deepEqual(samples,[[1,22,end],[2,22,[[hit.playerId,.5]]],[3,22,[]],
    [4,22,[]],[5,22,[]],[5,22,end],[6,22,end]])
})

test('replay shows the bounce between confirmed frames without changing player poses or the live ball',{
  skip:!url && 'Requires the loopback FIFOS_QA_URL',timeout:60000
},async t=>{
  const {page,errors}=await openScene(t)
  const frames=await recordMatch()
  const result=await page.evaluate(async frames=>{
    const {createScene}=await import('/integration/scene.mjs')
    const {createReplay}=await import('/replay/index.mjs')
    const {predictFlight}=await import('/ball/index.mjs')
    const {Vector3}=await import('three')
    const replay=createReplay({seat:0,send(m){if(m.type!=='skip')throw Error('unexpected message')},predictFlight})
    for(const frame of frames) replay.record(frame)
    const timing={}
    let draw
    const view=createScene(document.createElement('canvas'),{quality:'low',onFrame({scene,models,ball}){
      const shadow=scene.getObjectByName('Ball contact shadow')
      const key=scene.getObjectByName('Harbour key').position
      const lift=Math.max(0,ball.position.y-.11)
      const error=Math.hypot(...['x','z'].map(k=>shadow.position[k]-ball.position[k]+key[k]/key.y*lift))
      const points=[]
      for(const {athlete} of models.values())for(const bone of Object.values(athlete.joints))
        points.push(...bone.getWorldPosition(new Vector3()).toArray())
      draw={points,error,pos:ball.position.toArray(),quaternion:ball.quaternion.toArray()}
    }})
    const live=frames.at(-1)
    view.draw(live,1/60,0,false,live.tick)
    const original=draw
    const advance=view.advanceReplay
    const time=t=>(t-33-Math.min(t-33,118)/2)*1000/60
    function show(t){
      const s=replay.sample(time(t),advance,timing)
      const confirmed=JSON.stringify(s)
      view.draw(s,1/60,0,true,timing.ballTick,false,undefined,timing.ballView)
      if(JSON.stringify(s)!==confirmed)throw Error('modified confirmed frame')
      const reference=predictFlight(s.ball,(t-s.tick)/60,s.settings.weather)
      return {...draw,tick:s.tick,when:timing.ballTick,detached:!!timing.ballView,
        gap:Math.hypot(...['x','y','z'].map((k,i)=>draw.pos[i]-reference.pos[k]))}
    }
    show(33)
    const a=show(171),middle=show(172.5),repeat=show(172.5),b=show(174),seek=show(172.5),back=show(171),again=show(174)
    const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
    replay.skip()
    const exited=replay.sample(time(175),advance,timing)
    view.draw(live,1/60,0,false,live.tick)
    const answer={ticks:[a,middle,b].map(x=>[x.tick,x.when,x.detached]),poses:same(a.points,middle.points),
      repeat:same(middle,repeat),seek:same(middle,seek)&&same(a,back)&&same(b,again),
      spun:!same(middle.quaternion,a.quaternion),gap:middle.gap,shadow:middle.error,
      clean:exited===null&&!timing.ballView&&timing.ballTick===undefined,
      live:same(draw.pos,original.pos)&&same(draw.quaternion,original.quaternion)}
    replay.dispose()
    view.dispose()
    return answer
  },[...frames.values()].filter(s=>s.tick<=264))
  assert.deepEqual(errors,[])
  t.diagnostic(JSON.stringify(result))
  assert.deepEqual(result.ticks,[[171,171,false],[171,172.5,true],[174,174,false]])
  assert.ok(result.poses && result.repeat && result.seek && result.spun && result.clean && result.live)
  assert.ok(result.gap<1e-8 && result.shadow<1e-8)
})
