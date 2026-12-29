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
    if (message.type() === 'error') errors.push(message.text())
  })
  t.after(() => assert.deepEqual(errors,[]))
  return page
}

test('explicit 3D quality observes both seats and replay seeks without changing match data', options, async t => {
  const page = await open(t)
  // Use the real server import map without running a second renderer or client.
  await page.route(url+'/', async route => {
    const response = await route.fetch()
    await route.fulfill({response,body:(await response.text()).replace(/<script type="module".*?<\/script>/,'')})
  })
  await page.goto(url)
  const frames = await page.evaluate(async () => {
    const {createScene} = await import('/integration/scene.mjs')
    const {createPractice} = await import('/integration/practice.mjs')
    await import('three/addons/postprocessing/EffectComposer.js')
    const game = createPractice()
    const first = structuredClone(game.getState())
    for (let tick=0;tick<6;tick++) game.step(null)
    const last = game.getState()
    const frames = []
    for (const quality of ['high','low']) {
      const canvas = document.createElement('canvas')
      document.body.append(canvas)
      let models
      const view = createScene(canvas,{quality,onFrame(frame) {
        models = frame.models
        frames.push({quality,width:frame.renderer.domElement.width,players:models.size,
          pos:frame.ball.position.toArray(),mesh:frame.ball.isMesh,eye:frame.camera.position.z,
          inScene:frame.scene.getObjectById(frame.ball.id) === frame.ball})
      }})
      for (const [state,seat] of [[first,0],[last,1],[first,1]]) {
        const original = JSON.stringify(state)
        view.draw(state,1/60,seat)
        if (JSON.stringify(state) !== original) throw new Error('Renderer mutated state')
        const {x,y,z} = state.ball.pos
        if (frames.at(-1).pos.some((v,i)=>Math.abs(v-[x,y,z][i])>1e-6)) throw new Error('Ball displaced')
      }
      view.dispose()
      if (models.size !== 0) throw new Error('Retained retired athletes')
      canvas.remove()
    }
    return frames
  })
  assert.equal(frames.length,6)
  assert.ok(frames.every(f=>f.mesh && f.inScene && f.players===22 && f.eye>0))
  assert.equal(frames[0].width,1024)
  assert.deepEqual(frames[0].pos,frames[2].pos)
  assert.notDeepEqual(frames[0].pos,frames[1].pos)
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
  const clock = await page.locator('#clock').innerText()
  for (const value of ['overhead','high','low','auto']) {
    await quality.selectOption(value)
    const stadium = await page.locator('#field').evaluate(canvas=>!!canvas.getContext('webgl2'))
    assert.equal(stadium,value!=='overhead')
    assert.equal(await page.locator('#players > *').count(),22)
    assert.equal(await page.locator('#clock').innerText(),clock)
  }
  await click('Done')
  await page.locator('#field:focus').waitFor()
  await page.keyboard.press('KeyD',{delay:300})
  await page.waitForFunction(old=>document.querySelector('#hud > div').shadowRoot.querySelector('#clock').innerText!==old,clock)
})
