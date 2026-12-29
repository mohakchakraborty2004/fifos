import test from 'node:test'
import assert from 'node:assert/strict'

const url = process.env.FIFOS_QA_URL
if (url) assert.ok(['127.0.0.1','localhost','[::1]'].includes(new URL(url).hostname))
const options = {skip:!url && 'Requires the loopback FIFOS_QA_URL',timeout:30000}
const button = (page,name) => page.getByRole('button',{name,exact:true})
const code = page => page.locator('[data-room-code]').innerText()
const saved = page => page.evaluate(() => JSON.parse(sessionStorage.getItem('fifos.recovery.v1')))

async function launch(t) {
  const { chromium } = await import('playwright')
  const browser = await chromium.launch({executablePath:process.env.FIFOS_QA_CHROMIUM,args:['--disable-webgl']})
  t.after(() => browser.close())
  return browser
}

async function create(page) {
  await button(page,'Create Room').click()
  await page.getByLabel('Nickname').fill('Nora')
  await button(page,'Create Room').click()
  return code(page)
}

test('overlapping reload retries the same credential until the first socket closes',options,async t => {
  const browser = await launch(t)
  const context = await browser.newContext()
  const original = await context.newPage()
  await original.goto(url)
  const room = await create(original)
  const first = await saved(original)
  // A new tab inherits a copy of sessionStorage while its opener is alive.
  const [next] = await Promise.all([original.waitForEvent('popup'),original.evaluate(() => { window.open('/') })])
  await next.getByRole('alert').waitFor({timeout:5000})
  assert.ok((await saved(next))?.token === first.token)
  await original.close()
  assert.equal(await code(next),room)
  const restored = await saved(next)
  assert.equal(restored.seat,first.seat)
  assert.equal(restored.until,null)
  assert.ok(restored.token && restored.token !== first.token)
  const rejection = await next.evaluate(token => new Promise(resolve => {
    const ws = new WebSocket('/ws')
    ws.onopen = () => ws.send(JSON.stringify({v:1,type:'resume',token}))
    ws.onmessage = ({data}) => {
      ws.close()
      resolve(JSON.parse(data).code)
    }
  }),first.token)
  assert.equal(rejection,'INVALID_TOKEN')
})

test('expiry between failed dials restarts unseated lobby connectivity without a reload',options,async t => {
  const browser = await launch(t)
  const page = await browser.newPage()
  const now = Date.now()
  await page.clock.install({time:new Date(now)})
  // Reject dials at the real server's unmounted path during the outage.
  await page.addInitScript(() => {
    window.dials = []
    window.WebSocket = class extends WebSocket {
      constructor(url) {
        super(window.offline ? new URL('/offline',url) : url)
        window.dials.push(this)
      }
    }
  })
  await page.goto(url)
  const first = await create(page)
  await page.clock.pauseAt(new Date(now+10000))
  await page.evaluate(() => new Promise(resolve => {
    window.offline = true
    window.dials[0].addEventListener('close',() => resolve())
    window.dials[0].close()
  }))
  // Defer the retry until just before expiry. Its next backoff outlasts grace.
  await page.clock.fastForward(44900)
  await page.evaluate(() => {
    const dial = window.dials[1]
    if (dial.readyState !== WebSocket.CLOSED) return new Promise(resolve => dial.addEventListener('close',() => resolve()))
  })
  assert.ok((await saved(page))?.until)
  await page.clock.fastForward(100)
  assert.equal(await saved(page),null)
  await page.evaluate(() => { window.offline = false })
  await page.clock.resume()
  await page.waitForFunction(() => window.dials.at(-1).readyState === WebSocket.OPEN,null,{timeout:5000})
  assert.notEqual(await create(page),first)
  assert.equal((await saved(page)).until,null)
})

test('survivor reload keeps a sealed room out of the invite flow and can start fresh',options,async t => {
  const browser = await launch(t)
  const home = await browser.newPage()
  const guest = await browser.newPage()
  await Promise.all([home.goto(url),guest.goto(url)])
  const first = await create(home)
  async function join(room) {
    await button(guest,'Join Room').click()
    await guest.getByLabel('Room code').fill(room)
    await guest.getByLabel('Nickname').fill('Leo')
    await button(guest,'Join Room').click()
  }
  await join(first)
  await button(guest,'Leave').click()
  await button(guest,'Confirm leave').click()
  await button(home,'Change Teams').waitFor()
  await home.reload()
  assert.equal(await code(home),first)
  await button(home,'Change Teams').waitFor({timeout:5000})
  assert.equal(await button(home,'Copy Invite Link').count(),0)
  assert.equal(await button(home,'Copy Code').count(),0)
  await join(first)
  await guest.getByRole('alert').filter({hasText:'Room unavailable or expired'}).waitFor()
  await button(home,'Change Teams').click()
  await button(home,'Copy Code').waitFor()
  const fresh = await code(home)
  assert.notEqual(fresh,first)
  await guest.getByLabel('Room code').fill(fresh)
  await button(guest,'Join Room').click()
  assert.equal(await code(guest),fresh)
  await button(home,'Ready').waitFor()
})
