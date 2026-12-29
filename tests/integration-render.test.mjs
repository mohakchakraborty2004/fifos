import test from 'node:test'
import assert from 'node:assert/strict'

const url = process.env.FIFOS_QA_URL
const options = {skip:!url && 'Requires the loopback FIFOS_QA_URL',timeout:60000}

async function open(t) {
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(new URL(url).hostname))
  const { chromium } = await import('playwright')
  const browser = await chromium.launch({executablePath:process.env.FIFOS_QA_CHROMIUM,
    args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']})
  t.after(() => browser.close())
  const page = await browser.newPage({viewport:{width:1024,height:576}})
  const errors = []
  page.on('pageerror',error => errors.push(error.message))
  page.on('console',message => {
    if (message.type() === 'error' || message.text().includes('film unavailable')) errors.push(message.text())
  })
  t.after(() => assert.deepEqual(errors,[]))
  return page
}

async function scenePage(t) {
  const page = await open(t)
  // Use the real server import map without running a second renderer or client.
  await page.route(url+'/', async route => {
    const response = await route.fetch()
    await route.fulfill({response,body:(await response.text()).replace(/<script type="module".*?<\/script>/,'')})
  })
  await page.goto(url)
  return page
}

test('explicit 3D quality observes both seats and replay seeks without changing match data', options, async t => {
  const page = await scenePage(t)
  const frames = await page.evaluate(async () => {
    const {createScene} = await import('/integration/scene.mjs')
    const {createPractice} = await import('/integration/practice.mjs')
    await import('three/addons/postprocessing/EffectComposer.js')
    const game = createPractice()
    const {create} = await import('/integration/simulation.mjs')
    const {clubs} = await import('/roster/index.mjs')
    for (let tick=0;tick<3;tick++) game.step(null)
    const first = structuredClone(game.getState())
    game.step(null)
    const rematch = create({clubs:first.clubs,matchId:'again',seed:42})
    const xi = [...clubs[0].xi]
    const retired = xi[9]
    xi[9] = clubs[0].players.find(p=>p.position==='FW' && !xi.includes(p.id)).id
    const lineup = {xi,formation:clubs[0].formation,width:'balanced'}
    const changed = create({clubs:first.clubs,matchId:'changed',seed:42,lineups:[lineup,null]})
    const last = game.getState()
    const sliding = createPractice()
    sliding.step({tick:1,seq:1,matchId:sliding.getState().matchId,move:{x:1,z:0},aim:{x:1,z:0},
      action:'slide',edge:'press',held:0,sprint:true,shield:false,assist:.5})
    for (let i=1;i<31;i++) sliding.step(null)
    const fallen = sliding.getState()
    const down = fallen.players.find(p=>p.impact?.kind==='slide')
    if (!down) throw new Error('Missing slide')
    const frames = []
    for (const quality of ['high','low']) {
      const canvas = document.createElement('canvas')
      document.body.append(canvas)
      let models, released = 0, draws = null
      const maps = new Set()
      const view = createScene(canvas,{quality,onFrame(frame) {
        models = frame.models
        const stamps = frame.scene.getObjectByName('Ground shadows')
        const blades = frame.scene.getObjectByName('Turf blades')
        const shadow = frame.scene.getObjectByName('Ball contact shadow')
        const patches = []
        frame.scene.traverse(m=>{if (m.name==='Turf blades') patches.push(m)})
        if (patches.length!==1 || !blades?.isInstancedMesh || !blades.visible ||
            !blades.material.visible || blades.material.opacity<=0) throw new Error('Missing or duplicated turf')
        const fade = blades.geometry.getAttribute('bladeFade')
        const low = quality==='low'
        const budget = low ? 7140 : 21420
        if (draws!==null && draws!==1) throw new Error('Expected one main-camera blade pass, got '+draws)
        draws = 0
        blades.onBeforeRender = (renderer,scene,camera) => { if (camera===frame.camera) draws++ }
        const offset = blades.geometry.getAttribute('bladeOffset')
        if (low && (offset?.itemSize!==2 || offset.count!==24 || !blades.material.defines.GROUPED_BLADES))
          throw new Error('Low requires eight world-space stems per clump')
        if (!(blades.count>150 && blades.count<=budget && blades.count<=blades.instanceMatrix.count &&
            blades.count<=blades.instanceColor.count && blades.count<=fade.count &&
            blades.geometry.index.count===(low ? 24 : 9))) throw new Error('Invalid broadcast blade budget')
        for (let i=0;i<blades.count;i++) {
          const opacity = fade.getX(i)
          if (!(opacity>0 && opacity<=1)) throw new Error('Invalid grass fade')
        }
        // The broadcast rig projects both lower legs as well as boots and torso.
        // Airborne feet and a grounded torso can suppress individual projections.
        const alpha = stamps.geometry.getAttribute('contactOpacity')
        if (stamps.count<=3*models.size || stamps.count>5*models.size ||
            stamps.count>alpha.count || stamps.count>stamps.instanceMatrix.count) {
          throw new Error('Unexpected broadcast shadow count '+stamps.count+' for '+models.size+' players')
        }
        for (let i=0;i<stamps.count;i++) {
          if (!(alpha.getX(i)>0 && alpha.getX(i)<=1)) throw new Error('Invalid contact opacity')
        }
        if (frame.ball.position.y<=.11 && !shadow.visible) throw new Error('Missing ball shadow')
        if (frame.ball.position.x===fallen.ball.pos.x && frame.ball.position.z===fallen.ball.pos.z) {
          const {hips,chest} = models.get(down.id).athlete.joints
          const a = hips.matrixWorld.elements, b = chest.matrixWorld.elements
          const x = (a[12]+b[12])/2, z = (a[14]+b[14])/2
          let gap = Infinity
          for (let i=0;i<stamps.count;i++) {
            const m = stamps.instanceMatrix.array
            gap = Math.min(gap,Math.hypot(m[16*i+12]-x,m[16*i+14]-z))
          }
          if (gap>.15) throw new Error('Lost grounded torso shadow at '+gap+'m')
        }
        if (quality==='high' && !frame.scene.environment) throw new Error('Missing HDR environment')
        if (frame.renderer.getRenderTarget()) throw new Error('Unexpected framebuffer at presentation')
        for (const [id,{athlete,texture}] of models) {
          if (athlete.root.userData.playerId !== id || athlete.root.parent !== frame.scene) {
            throw new Error('Unattached or unidentified player')
          }
          const levels = athlete.root.levels
          if (levels.length!==2 || !levels[1].object.visible || levels[0].object.visible) {
            throw new Error('Broadcast LOD not restored')
          }
          for (const {object} of levels) {
            const shirt = object.material.find(m=>m.map===texture)
            for (const map of [shirt.normalMap,shirt.roughnessMap]) {
              if (!maps.has(map)) map.addEventListener('dispose',()=>released++)
              maps.add(map)
            }
          }
        }
        if (maps.size!==2 || released) throw new Error('Shared fabric duplicated or disposed')

        frames.push({quality,width:frame.renderer.domElement.width,players:models.size,
          rotation:frame.ball.quaternion.toArray(),panels:!!frame.ball.material.normalMap,
          pos:frame.ball.position.toArray(),mesh:frame.ball.isMesh,eye:frame.camera.position.z,
          inScene:frame.scene.getObjectById(frame.ball.id) === frame.ball})
      }})
      for (const [state,seat] of [[first,0],[last,1],[first,1],[fallen,1]]) {
        const original = JSON.stringify(state)
        view.draw(state,1/60,seat)
        if (JSON.stringify(state) !== original) throw new Error('Renderer mutated state')
        const {x,y,z} = state.ball.pos
        if (frames.at(-1).pos.some((v,i)=>Math.abs(v-[x,y,z][i])>1e-6)) throw new Error('Ball displaced')
      }
      if (quality === 'low') {
        const original = new Map(models)
        let disposed = 0
        for (const {texture} of original.values()) texture.addEventListener('dispose',()=>disposed++)
        view.draw(rematch,1/60,0)
        for (const [id,model] of original) {
          if (models.get(id).texture !== model.texture) throw new Error('Rematch duplicated a shirt')
        }
        view.draw(changed,1/60,0)
        if (disposed!==1 || models.has(retired) || !models.has(xi[9])) throw new Error('Incorrect shirt retirement')
        if (new Set(Array.from(models.values(),m=>m.texture)).size!==22) throw new Error('Invalid shirt assignments')
      }
      view.dispose()
      if (released!==2) throw new Error('Shared fabric not retired exactly once')
      if (models.size !== 0) throw new Error('Retained retired athletes')
      canvas.remove()
    }
    return frames
  })
  assert.equal(frames.length,10)
  assert.ok(frames.every(f=>f.mesh && f.panels && f.inScene && f.players===22 && f.eye>0))
  assert.equal(frames[0].width,1024)
  assert.deepEqual(frames[0].pos,frames[2].pos)
  assert.notDeepEqual(frames[0].pos,frames[1].pos)
  for (const i of [0,4]) {
    assert.ok(frames[i+1].rotation[2]<0)
    assert.deepEqual(frames[i].rotation,frames[i+2].rotation)
  }
})

test('practice switches active views in Settings and continues with the same players',options,async t => {
  const page = await open(t)
  await page.goto(url)
  const click = name => page.getByRole('button',{name,exact:true}).click()
  await click('Practice')
  await click('Start Practice')
  await page.locator('#clock').waitFor()
  await click('Menu')
  await click('Settings')
  const quality = page.getByLabel('Graphics quality')
  const angle = page.getByLabel('Replay angle')
  const reduced = page.getByLabel('Reduced motion')
  assert.equal(await angle.inputValue(),'broadcast')
  await angle.selectOption('pitchside')
  await reduced.check()
  assert.equal(await angle.isDisabled(),true)
  assert.equal(await angle.inputValue(),'broadcast')
  await reduced.uncheck()
  assert.equal(await angle.inputValue(),'pitchside')
  const clock = await page.locator('#clock').innerText()
  for (const value of ['overhead','high','low','auto']) {
    await quality.selectOption(value)
    const stadium = await page.locator('#field').evaluate(canvas=>!!canvas.getContext('webgl2'))
    assert.equal(stadium,value!=='overhead')
    assert.equal(await angle.isDisabled(),!stadium)
    assert.equal(await angle.inputValue(),stadium?'pitchside':'broadcast')
    assert.equal(await page.locator('#players > *').count(),22)
    assert.equal(await page.locator('#clock').innerText(),clock)
  }
  await click('Done')
  await page.locator('#field:focus').waitFor()
  await page.keyboard.press('KeyD',{delay:300})
  await page.waitForFunction(old=>document.querySelector('#hud > div').shadowRoot.querySelector('#clock').innerText!==old,clock)
})

test('Pitchside follows an actual replay, preserves control direction and restores broadcast',options,async t=>{
  const {playOpeningGoal} = await import('../sim-qa/opening.mjs')
  const {createReplay} = await import('../replay/index.mjs')
  const replay = createReplay({seat:0,send:assert.fail})
  t.after(replay.dispose)
  const result = await playOpeningGoal(42,(_,s)=>{
    if (s.tick%3===0 || s.phase==='goal') replay.record(s)
  })
  assert.equal(result.goals.length,1)
  const start = replay.sample(0)
  const first = replay.sample(750)
  const later = replay.sample(1250)
  assert.ok(start.tick<first.tick && first.tick<later.tick)
  const page = await scenePage(t)
  const views = await page.evaluate(async ([first,later])=>{
    const {createScene} = await import('/integration/scene.mjs')
    const canvas = document.getElementById('field')
    const views = []
    const view = createScene(canvas,{quality:'high',onFrame({camera,scene,models,ball}){
      const blades = scene.getObjectByName('Turf blades')
      let nearBall = 0
      if (blades.visible) {
        const stems = blades.instanceMatrix.array
        for (let i=0;i<blades.count;i++) {
          const dx = stems[i*16+12]-ball.position.x
          const dz = stems[i*16+14]-ball.position.z
          if (dx*dx+dz*dz<1) nearBall++
        }
      }
      views.push({nearBall,
        eye:camera.position.toArray(),forward:view.forward(),
        near:[...models.values()].filter(m=>m.athlete.root.levels[0].object.visible).length,
        blades:blades.visible?blades.count:0
      })
    }})
    view.draw(first,0,0,true)
    view.configure({replayAngle:'pitchside'})
    view.draw(first,0,0,false)
    view.draw(first,0,0,true)
    view.draw(later,1/60,0,true)
    view.draw(first,1/60,0,true)
    view.configure({reducedMotion:true})
    view.draw(first,0,0,true)
    view.configure({reducedMotion:false})
    view.draw(first,0,0,true)
    view.draw(first,0,0,false)
    view.dispose()
    return views
  },[first,later])
  const [standard,live,close,moved,rewound,reduced,resumed,exit] = views
  for (const view of [standard,live,reduced,exit]) {
    assert.equal(view.eye[2],92)
    assert.equal(view.near,0)
    assert.ok(view.blades>0 && view.blades<=21420)
  }
  for (const view of [close,moved,rewound,resumed]) {
    assert.ok(view.eye[1]<2 && view.near>0 && view.blades>0)
  }
  assert.ok(close.nearBall>0)
  assert.deepEqual(close.forward,live.forward)
  assert.notDeepEqual(close.eye,moved.eye)
  assert.deepEqual(close.eye,rewound.eye)
  assert.deepEqual(close.eye,resumed.eye)
  assert.deepEqual(standard.eye,exit.eye)
  t.diagnostic(JSON.stringify(close))
})

test('kit updates follow each pose and weather follows only drawn frames',options,async t=>{
  const page = await scenePage(t)
  const result = await page.evaluate(async ()=>{
    const {createScene} = await import('/integration/scene.mjs')
    const {createPractice} = await import('/integration/practice.mjs')
    const game = createPractice({seed:42})
    const first = structuredClone(game.step(null))
    const next = structuredClone(game.step(null))
    next.settings.weather = 'rain'
    const original = JSON.stringify([first,next])
    let models, weather = []
    const view = createScene(document.querySelector('canvas'),{quality:'auto',onFrame(frame){
      models = frame.models
      weather.push(frame.scene.userData.weather)
    }})
    view.draw(first,1/60,0,false,first.tick)
    let pending, kits=0, resets=0
    for (const {motion,athlete} of models.values()) {
      const pose = motion.update.bind(motion)
      const update = athlete.updateKit.bind(athlete)
      const reset = athlete.resetKit.bind(athlete)
      motion.update = (...args)=>{
        if (pending) throw new Error('Second pose before cloth')
        pose(...args)
        pending = args
      }
      athlete.updateKit = (...args)=>{
        if (!pending || args.length!==4 || args.some((v,i)=>v!==pending[i])) throw new Error('Out of order kit')
        update(...args)
        pending = undefined
        kits++
      }
      athlete.resetKit = ()=>{
        reset()
        resets++
      }
    }
    const counters = []
    function check() { counters.push([kits,resets,weather.length]) }
    view.draw(next,1/60,0,false,next.tick)
    check()
    view.advanceReplay(first,1/60)
    check()
    view.draw(next,1/60,0,true)
    check()
    view.draw(next,1/60,0,true)
    check()
    view.draw(first,1/60,0,true)
    check()
    view.draw(next,1/60,0,true)
    check()
    view.draw(first,1/60,0,false,first.tick)
    check()
    view.resetHistory()
    check()
    view.dispose()
    return {counters,weather,unchanged:JSON.stringify([first,next])===original}
  })
  assert.equal(result.unchanged,true)
  assert.deepEqual(result.weather,['dry','rain','rain','rain','dry','rain','dry'])
  assert.deepEqual(result.counters,[[22,0,2],[44,0,2],[66,0,3],[88,0,4],[110,0,5],[132,0,6],[154,0,7],[154,22,7]])
})

test('software Low can bypass only the volume pass without leaking the render target',options,async t=>{
  const page = await scenePage(t)
  const result = await page.evaluate(async () => {
    const {createScene} = await import('/integration/scene.mjs')
    const {createPractice} = await import('/integration/practice.mjs')
    const state = createPractice().getState()
    const canvas = document.querySelector('canvas')
    const frames = []
    let rendered = 0, direct = false, stable
    const view = createScene(canvas,{onFrame({renderer,scene,camera,models}){
      if (renderer.getRenderTarget()) throw new Error('Pending render target')
      if (!frames.length) {
        const render = renderer.render.bind(renderer)
        renderer.render = (s,c) => {
          if (s===scene) {
            rendered++
            direct = renderer.getRenderTarget()===null
          }
          return render(s,c)
        }
      }
      frames.push({rendered,direct,players:models.size,grass:scene.getObjectByName('Turf blades').count,
        contacts:scene.getObjectByName('Ground shadows').visible,ball:scene.getObjectByName('Ball contact shadow').visible})
      rendered = 0
      if (frames.length===2) {
        // Compare the delivered color to an independent direct draw of the
        // same posed objects, with no simulation or animation advance.
        const checksum = ()=>canvas.toDataURL()
        const actual = checksum()
        renderer.render(scene,camera)
        stable = actual===checksum()
        rendered = 0
      }
    }})
    view.draw(state,1/60,0)
    view.draw(state,1/60,0,false,state.tick,true)
    view.draw(state,1/60,0,false,state.tick,true)
    view.draw(state,1/60,0,true,state.tick,true)
    view.draw(state,1/60,0)
    view.dispose()
    return {softwareLow:view.softwareLow,frames:frames.slice(1),stable}
  })
  assert.ok(result.softwareLow && result.stable)
  assert.deepEqual(result.frames.map(f=>f.direct),[true,true,false,false])
  assert.ok(result.frames.every(f=>f.rendered===1 && f.players===22 && f.contacts && f.ball && f.grass>0))
})
