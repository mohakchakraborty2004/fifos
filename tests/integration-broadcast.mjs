/**
 * Local QA only. Run from a checkout with npm ci and the baseline in Git.
 *   node tests/integration-broadcast.mjs [candidateCommit]
 * FIFOS_BROADCAST_CONTROL changes the before renderer only, never the states.
 * Temporary full-frame PNGs and a manifest stay outside the working tree.
 */
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {once} from 'node:events'
import {mkdir,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {chromium} from 'playwright'

const baseline = '4cb51169734c9bd5c5c79dc9c2a150b2600a916b'
const root = fileURLToPath(new URL('../',import.meta.url))
const viewport = {width:1920,height:1080}
const cameraOptions = {height:25,zoom:1,speed:1,reducedMotion:false,replayAngle:'broadcast'}
const sha = data => createHash('sha256').update(data).digest('hex')
const git = (...args) => execFileSync('git',args,{cwd:root,maxBuffer:64*1024*1024})

async function checkout(folder,commit) {
  await mkdir(folder)
  const archive = git('archive','--format=tar',commit)
  execFileSync('tar',['-xf','-','-C',folder],{input:archive})
  await symlink(join(root,'node_modules'),join(folder,'node_modules'),'dir')
  return name => import(pathToFileURL(join(folder,name)))
}

// Generate once from the pin. Neither version re-runs the other version's
// inputs against changed AI, camera-relative controls or contact physics.
export async function broadcastCases(load) {
  const {createPractice} = await load('integration/practice.mjs')
  const {createInput} = await load('input/index.mjs')
  const {playPracticeSlide,playCurvedShot} = await load('sim-qa/opening.mjs')
  const scenes = []
  function window(name,first,marks) {
    const rows = []
    scenes.push({name,rows})
    return (_,s) => {
      if (s.tick < first || s.tick > marks.at(-1) || (s.tick-first)%3) return
      assert.equal(s.phase,'live')
      assert.equal(s.seed,42)
      assert.equal(s.players.filter(p=>!p.red).length,22)
      rows.push({state:structuredClone(s),capture:marks.includes(s.tick)})
    }
  }
  const ordinary = window('midfield',312,[336,360])
  const match = createPractice({mode:'offline',seed:42})
  const s = match.getState()
  const target = new EventTarget()
  const input = createInput({target})
  const keys = [['KeyA',192,215],['KeyJ',192,215],['KeyD',235,430],['KeyW',275,335]]
  try {
    for (let tick=1;tick<=360;tick++) {
      for (const [code,start,end] of keys) {
        if (tick===start || tick===end) {
          target.dispatchEvent(Object.assign(new Event(tick===start?'keydown':'keyup'),{code}))
        }
      }
      const attacking = (s.restart?.team ?? s.possession ?? s.lastTouch?.team)===0
      const c = input.sample({tick,matchId:s.matchId,attacking,dt:1/60})
      ordinary(c,match.step(c))
    }
  } finally { input.dispose() }
  assert.ok(s.events.some(e=>e.type==='kick' && e.tick===215))
  await playPracticeSlide(42,window('slide',73,[97,115]))
  await playCurvedShot(42,window('save',159,[183,198]),15)
  const at = (index,tick)=>scenes[index].rows.find(r=>r.state.tick===tick).state
  assert.equal(at(1,97).lastTouch.kind,'slide')
  assert.equal(at(1,97).lastTouch.tick,97)
  assert.ok(at(1,115).players.some(p=>p.impact?.kind==='slide'))
  assert.equal(at(2,183).lastTouch.kind,'parry')
  assert.equal(at(2,183).lastTouch.tick,183)
  for (const {rows} of scenes) assert.equal(rows.filter(r=>r.capture).length,2)
  return scenes
}

async function observe(page,url,rows,folder,name) {
  const errors = []
  page.on('pageerror',error=>errors.push(error.message))
  page.on('console',m=>{
    if (m.type()==='error' || m.text().includes('film unavailable')) errors.push(m.text())
  })
  // Keep the real import map, canvas, HUD and controls. No lobby, socket,
  // prediction, adaptive resolution, replay, custom lens or extra lights.
  await page.route(url,async route=>{
    const response = await route.fetch()
    const body = (await response.text()).replace(/<script type="module".*?<\/script>/,'')
    await route.fulfill({response,body})
  })
  await page.goto(url)
  const draw = await page.evaluateHandle(async options=>{
    const {createScene} = await import('/integration/scene.mjs')
    const {createHUD} = await import('/hud/index.mjs')
    const {clubs} = await import('/roster/index.mjs')
    const root = document.querySelector('#hud')
    const hud = createHUD({root,clubs,seat:0})
    document.querySelector('#tools').hidden = false
    document.querySelector('#vote').hidden = true
    document.querySelector('#skip').hidden = true
    let frame
    const view = createScene(document.querySelector('#field'),{quality:'high',
      onFrame({renderer,camera,models,ball}) {
        const {width,height} = renderer.domElement
        const visible = {}
        for (const [id,{athlete}] of models) {
          const pixel = joint=>joint.getWorldPosition(camera.position.clone()).project(camera)
          const feet = pixel(athlete.root)
          const head = pixel(athlete.joints.head)
          if (Math.max(Math.abs(feet.x),Math.abs(feet.y),Math.abs(head.x),Math.abs(head.y))<1) {
            visible[id] = Math.round((head.y-feet.y)*height*5)/10
          }
        }
        frame = {width,height,models:models.size,headToRootPx:visible,fov:camera.fov,eye:camera.position.toArray(),
          ball:ball.position.toArray(),quaternion:camera.quaternion.toArray()}
      }})
    view.configure(options)
    return state=>{
      const before = JSON.stringify(state)
      view.draw(state,1/20,0,false)
      hud.update(state,{seat:0,power:0,project:view.project,replayActive:false})
      if (before!==JSON.stringify(state)) throw Error('A renderer mutated its input')
      return {...frame,quality:view.quality,clock:root.firstElementChild.shadowRoot.querySelector('#clock').textContent}
    }
  },cameraOptions)
  const frames = []
  for (const {state,capture} of rows) {
    const data = await draw.evaluate((render,s)=>render(s),state)
    assert.equal(data.quality,'high')
    assert.deepEqual([data.width,data.height,data.models],[1920,1080,22])
    if (!capture) continue
    const file = name+'-'+state.tick+'.png'
    const png = await page.screenshot({path:join(folder,file),animations:'disabled'})
    assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[1920,1080])
    frames.push({file,tick:state.tick,seconds:state.clock,stateHash:sha(JSON.stringify(state)),
      pngHash:sha(png),...data})
  }
  assert.deepEqual(errors,[])
  return frames
}

async function capture(browser,folder,load,scenes) {
  await mkdir(folder)
  const {start} = await load('server.mjs')
  const {server,close} = start({port:0,testMode:true})
  const frames = []
  try {
    await once(server,'listening')
    const url = 'http://127.0.0.1:'+server.address().port+'/'
    for (const {name,rows} of scenes) {
      const page = await browser.newPage({viewport,deviceScaleFactor:1})
      try { frames.push(...await observe(page,url,rows,folder,name)) }
      finally { await page.close() }
    }
  } finally { close() }
  return frames
}

async function run(candidate) {
  const revision = ref=>git('rev-parse','--verify','--end-of-options',ref+'^{commit}').toString().trim()
  const after = candidate && revision(candidate)
  const control = revision(process.env.FIFOS_BROADCAST_CONTROL || baseline)
  const output = await mkdtemp(join(tmpdir(),'fifos-compare-'))
  const temp = await mkdtemp(join(tmpdir(),'fifos-sources-'))
  console.log(output)
  try {
    const load = await checkout(join(temp,'before'),baseline)
    const scenes = await broadcastCases(load)
    const before = control===baseline ? load : await checkout(join(temp,'control'),control)
    const browser = await chromium.launch({executablePath:process.env.FIFOS_QA_CHROMIUM,
      args:['--enable-unsafe-swiftshader']})
    try {
      const manifest = {baseline,control,after,seed:42,viewport,cameraOptions,quality:'high',seat:0,
        browser:browser.version(),timelineHash:sha(JSON.stringify(scenes))}
      manifest.before = await capture(browser,join(output,'before'),before,scenes)
      if (after) {
        const next = await checkout(join(temp,'after'),after)
        manifest.candidate = await capture(browser,join(output,'after'),next,scenes)
        const identity = ({file,stateHash,seconds,clock,quality,width,height,models})=>
          ({file,stateHash,seconds,clock,quality,width,height,models})
        assert.deepEqual(manifest.candidate.map(identity),manifest.before.map(identity))
      }
      await writeFile(join(output,'manifest.json'),JSON.stringify(manifest,null,2))
    } finally { await browser.close() }
  } finally { await rm(temp,{recursive:true,force:true}) }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) await run(process.argv[2])
