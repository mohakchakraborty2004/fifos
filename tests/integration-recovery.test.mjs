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

async function inheritedPracticeTab(t) {
  const browser = await launch(t)
  const context = await browser.newContext()
  const original = await context.newPage()
  await original.clock.install()
  await original.goto(url)
  const room = await create(original)
  const [next] = await Promise.all([original.waitForEvent('popup'),original.evaluate(() => { window.open('/') })])
  await next.getByRole('alert').waitFor({timeout:5000})
  assert.ok((await saved(next))?.until)
  await button(next,'Practice').click()
  return {original,next,room}
}

for (const cause of ['old tab closes','grace expires']) {
  test('inherited retry cannot reclaim or clear the drill when '+cause,options,async t => {
    const {original,next,room} = await inheritedPracticeTab(t)
    await button(next,'Start Practice').click()
    await next.locator('#clock').waitFor()
    await original.getByLabel('Your club').selectOption('OSC')
    await original.locator('.team[style] b').filter({hasText:'OSC'}).waitFor()
    assert.equal(await code(original),room)
    await next.bringToFront()
    await button(next,'Menu').click()
    if (cause === 'old tab closes') {
      await original.close()
      await next.clock.fastForward(4000)
    } else {
      // Pause local simulation in the menu while the former deadline passes.
      await next.clock.fastForward(46000)
    }
    await button(next.locator('#pause'),'Back').click()
    assert.ok(await saved(next) === null)
    assert.equal(await next.locator('#players > *').count(),22)
    const time = await next.locator('#clock').innerText()
    await next.waitForFunction(old=>document.querySelector('#hud > div').shadowRoot.querySelector('#clock').innerText!==old,time)
    await button(next,'Menu').click()
    await button(next,'Leave match').click()
    await button(next,'Back').click()
    assert.notEqual(await create(next),room)
    if (!original.isClosed()) assert.equal(await code(original),room)
  })
}

test('a late real resume reply cannot replace local play',options,async t => {
  const {original,next} = await inheritedPracticeTab(t)
  // Hold callbacks already received on the old socket until local play starts.
  await next.evaluate(() => {
    const deferred = []
    // Capture the active socket without changing server messages.
    const send = WebSocket.prototype.send
    WebSocket.prototype.send = function(data) {
      if (JSON.parse(data).type === 'resume') {
        const receive = this.onmessage
        this.onmessage = event => {
          // A retry can reach the host before the opener closes. Blocking
          // ALREADY_CONNECTED here would also block the next real retry.
          const msg = JSON.parse(event.data)
          if (!deferred.length && msg.type !== 'welcome') {
            if (msg.code === 'ALREADY_CONNECTED') window.retryObserved = true
            return receive(event)
          }
          deferred.push(() => receive(event))
          if (msg.type === 'welcome') window.flushWelcome = () => deferred.forEach(fn => fn())
        }
        WebSocket.prototype.send = send
      }
      return send.call(this,data)
    }
  })
  await next.waitForFunction(() => window.retryObserved)
  await original.close()
  await next.waitForFunction(() => !!window.flushWelcome)
  await button(next,'Start Practice').click()
  await next.locator('#clock').waitFor()
  await next.evaluate(() => window.flushWelcome())
  assert.ok(await saved(next) === null)
  assert.ok(await button(next,'Reset').isVisible())
  assert.equal(await next.locator('#players > *').count(),22)
})

test('rejected tactics during live play leave the first legal edit available after reload',options,async t => {
  const browser = await launch(t)
  const [home,away] = await Promise.all([browser.newPage(),browser.newPage()])
  for (const page of [home,away]) {
    page.setDefaultTimeout(10000)
    await page.addInitScript(() => {
      window.WebSocket = class extends WebSocket {
        constructor(...args) {
          super(...args)
          window.connection = this
          this.addEventListener('message',({data}) => {
            const msg = JSON.parse(data)
            if (msg.type === 'welcome') {
              window.errorCode = undefined
              window.tacticsSeq = msg.room.seats[msg.seat].tacticsSeq
              if (msg.seat === 0 && msg.room.phase === 'lobby') {
                super.send(JSON.stringify({v:1,type:'settings',settings:{halfSeconds:4}}))
              }
            }
            if (msg.state) window.view = msg.state
            if (msg.patch && msg.matchId === window.view?.matchId) Object.assign(window.view,msg.patch)
            if (msg.type === 'error') window.errorCode = msg.code
          })
        }
      }
    })
  }
  await Promise.all([home.goto(url),away.goto(url)])
  const room = await create(home)
  await button(away,'Join Room').click()
  await away.getByLabel('Room code').fill(room.trim())
  await away.getByLabel('Nickname').fill('Leo')
  await button(away,'Join Room').click()
  await button(home,'Ready').click()
  await button(away,'Ready').click()
  await home.locator('#first').filter({hasText:'Kick-off'}).waitFor()
  await home.keyboard.press('KeyJ',{delay:200})
  await home.waitForFunction(()=>window.view?.phase==='live')
  // A change submitted just before play resumes can land in live play.
  const matchId = await home.evaluate(() => {
    const {matchId} = window.view
    window.connection.send(JSON.stringify({v:1,type:'tactics',matchId,seq:1,formation:'4-3-3',width:'wide'}))
    return matchId
  })
  await home.waitForFunction(()=>window.errorCode==='INVALID_TACTICS')
  await home.reload()
  await home.waitForFunction(id=>window.view?.matchId===id,matchId)
  assert.equal(await home.evaluate(()=>window.view.lineup[0].seq),-1)
  await home.waitForFunction(()=>window.view.phase==='halftime')
  await button(home,'Lineup').click()
  await home.locator('dialog[open] #width').selectOption('wide')
  await button(home,'Apply tactics').click()
  await home.waitForFunction(()=>window.errorCode || window.view.lineup[0].seq===1)
  assert.equal(await home.evaluate(()=>window.errorCode),undefined)
  assert.equal(await home.evaluate(()=>window.tacticsSeq),-1)
  await away.waitForFunction(()=>window.view?.lineup[0].seq===1)
  for (const page of [home,away]) assert.equal(await page.evaluate(()=>window.view.lineup[0].width),'wide')
})

test('offline switches survive substitutions, Menu and Lineup and reset with the match',options,async t => {
  const browser = await launch(t)
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  // Drive the real A02 loop by exact ticks. Observe commands at the local
  // match boundary, with short halves to reach a legal substitution window.
  await page.route('**/runtime/index.mjs',route=>route.fulfill({contentType:'text/javascript',body:`
    import {createLoop as clock} from './index.mjs?real'
    export function createLoop(options) {
      const loop=clock(options)
      window.advance=ticks=>loop.advance(ticks/60)
      return {...loop,start(){}}
    }`}))
  await page.route('**/integration/practice.mjs',route=>route.fulfill({contentType:'text/javascript',body:`
    import {createPractice as practice} from './practice.mjs?real'
    export function createPractice(options) {
      const game = practice({...options,settings:{...options.settings,halfSeconds:2}})
      const {step,reset} = game
      return {...game,reset() {
        window.commands=[]
        window.state=reset()
        return window.state
      },step(c) {
        const before=window.state.selected[0]
        const s=step(c)
        window.commands.push({tick:s.tick,seq:c.seq,action:c.action,edge:c.edge,before,after:s.selected[0]})
        return s
      }}
    }`}))
  await page.goto(url)
  const advance = ticks => page.evaluate(n=>window.advance(n),ticks)
  const start = async () => {
    await button(page,'Practice').click()
    await page.getByLabel('Practice mode').selectOption('offline')
    await button(page,'Start Practice').click()
    await page.locator('#field:focus').waitFor()
  }
  await start()
  await advance(190)
  await page.keyboard.press('KeyJ')
  await advance(135)
  assert.equal(await page.evaluate(()=>window.state.phase),'halftime')
  await button(page,'Lineup').click()
  await page.locator('[data-id="CBA-dem"]').click()
  await page.locator('[data-id="CBA-fel"]').click()
  const substitutionTick = await page.evaluate(()=>window.state.tick)
  await button(page,'Substitute').click()
  const dialog = page.locator('dialog[open]')
  assert.equal(await dialog.locator('#counts').textContent(),'1/5 substitutions · 0/3 windows used')
  assert.ok(await dialog.locator('.pitch [data-id="CBA-fel"]').isVisible())
  assert.equal(await dialog.locator('.pitch [data-id="CBA-dem"], .bench [data-id="CBA-fel"]').count(),0)
  assert.ok(await button(page,'Substitute').isDisabled())
  assert.equal(await page.evaluate(()=>window.state.tick),substitutionTick)
  await page.keyboard.press('Escape')
  await page.locator('#field:focus').waitFor()
  assert.equal(await page.evaluate(()=>window.state.personnel[0].used),1)
  await advance(320)
  assert.equal(await page.evaluate(()=>window.state.phase),'live')
  for (const panel of [null,'Menu','Lineup','Menu','Lineup']) {
    if (panel) {
      await button(page,panel).click()
      await page.keyboard.press('Escape')
      await page.locator('#field:focus').waitFor()
    }
    await page.keyboard.press('KeyQ')
    await advance(1)
    const c = await page.evaluate(()=>window.commands.at(-1))
    t.diagnostic(JSON.stringify(c))
    assert.equal(c.action,'switch')
    assert.equal(c.edge,'press')
    assert.notEqual(c.before,c.after)
    await advance(3)
  }
  assert.ok(await page.evaluate(()=>window.commands.every((c,i)=>c.seq===i+1)))
  await button(page,'Reset').click()
  await advance(1)
  assert.equal(await page.evaluate(()=>window.commands[0].seq),1)
  await button(page,'Menu').click()
  await button(page,'Leave match').click()
  await button(page,'Back').click()
  await start()
  await advance(1)
  assert.equal(await page.evaluate(()=>window.commands[0].seq),1)
})
