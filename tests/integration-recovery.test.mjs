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

async function join(page,first) {
  await button(page,'Join Room').click()
  await page.getByLabel('Room code').fill(first)
  await page.getByLabel('Nickname').fill('Leo')
  await button(page,'Join Room').click()
  await button(page,'Ready').waitFor()
}

test('a different loopback page cannot open the game socket',options,async t=>{
  const {start}=await import('../server.mjs')
  const host=start({port:0,testMode:true})
  t.after(host.close)
  await new Promise(resolve=>host.server.once('listening',resolve))
  const origin='http://127.0.0.1:'+host.server.address().port
  const browser=await launch(t)
  const page=await browser.newPage()
  // Keep the address and browser constant. Only the page port changes.
  for (const [site,expected] of [[url,false],[origin,true]]) {
    await page.goto(new URL('/contracts/index.mjs',site).href)
    const result=await page.evaluate(endpoint=>new Promise(resolve=>{
      const ws=new WebSocket(endpoint)
      ws.onopen=()=>{ ws.close();resolve(true) }
      ws.onerror=()=>resolve(false)
    }),origin.replace('http:','ws:')+'/ws')
    assert.equal(result,expected)
  }
})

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
  await next.waitForFunction(()=>JSON.parse(sessionStorage.getItem('fifos.recovery.v1'))?.until===null)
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

test('a late resume welcome and its queued room cannot reclaim an expired tab',options,async t=>{
  const browser = await launch(t)
  const page = await browser.newPage()
  const now = Date.now()
  await page.clock.install({time:new Date(now)})
  await page.addInitScript(()=>{
    window.dials = []
    window.held = []
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args)
        window.dials.push(this)
        this.addEventListener('message',e=>{
          if (this!==window.dials[1]) return
          const msg = JSON.parse(e.data)
          if (msg.type==='pong') return
          window.held.push({type:msg.type,deliver:()=>this.onmessage(e)})
          e.stopImmediatePropagation()
        })
      }
    }
  })
  await page.goto(url)
  const first = await create(page)
  await page.clock.pauseAt(new Date(now+10000))
  await page.evaluate(()=>new Promise(resolve=>{
    window.dials[0].addEventListener('close',()=>resolve())
    window.dials[0].close()
  }))
  // Open the retry just before expiry, inside its own heartbeat interval.
  await page.clock.fastForward(44900)
  await page.waitForFunction(()=>window.held.some(m=>m.type==='lobby'))
  assert.ok(await page.evaluate(()=>window.held[0].type==='welcome' && window.dials[1].readyState===1))
  await page.clock.fastForward(100)
  await page.clock.resume()
  await page.evaluate(()=>window.held.forEach(m=>m.deliver()))
  assert.equal(await saved(page),null)
  await button(page,'Create Room').waitFor({timeout:3000})
  await page.waitForFunction(()=>window.dials[1].readyState===3 && window.dials[2]?.readyState===1)
  assert.notEqual(await create(page),first)
  await button(page,'Cancel room').click()
  await button(page,'Confirm leave').click()
  await button(page,'Create Room').waitFor()
  assert.equal(await saved(page),null)
})

async function conflict(token) {
  const {WebSocket} = await import('ws')
  return new Promise((resolve,reject)=>{
    const ws = new WebSocket(new URL('/ws',url))
    ws.onerror = reject
    ws.onopen = ()=>ws.send(JSON.stringify({v:1,type:'resume',token}))
    ws.onmessage = ({data})=>{ws.close(); resolve(JSON.parse(data).code)}
  })
}

test('lost swap and rematch welcomes restore the right owner and retire both old credentials',{
  ...options,timeout:45000
},async t=>{
  const browser = await launch(t)
  const [creator,guest] = await Promise.all([browser.newPage(),browser.newPage()])
  const pages = [creator,guest]
  for (const page of pages) {
    page.setDefaultTimeout(10000)
    await page.addInitScript(()=>{
      window.receipts = []
      window.errors = []
      window.WebSocket = class extends WebSocket {
        constructor(...args) {
          super(...args)
          window.socket = this
          this.addEventListener('message',e=>{
            if (this.retired) return e.stopImmediatePropagation()
            const msg = JSON.parse(e.data)
            if (msg.type==='welcome' && window.dropWelcome) {
              window.dropWelcome = false
              this.retired = true
              this.close()
              return e.stopImmediatePropagation()
            }
            if (msg.type==='welcome') this.pending = msg
            if (msg.type==='resumed') window.receipts.push(msg.resumeId===this.sent)
            // The final in-flight input can arrive just after the whistle.
            if (msg.type==='error' && !(msg.code==='NOT_PLAYING' && window.view?.phase==='fulltime'))
              window.errors.push(msg.code)
            if (msg.room) window.room = msg.room
            if (msg.state) window.view = msg.state
            if (msg.patch) Object.assign(window.view,msg.patch)
          })
        }
        send(data) {
          const msg = JSON.parse(data)
          if (msg.type==='resumed') {
            const saved = JSON.parse(sessionStorage.getItem('fifos.recovery.v1'))
            if (saved?.seat===this.pending.seat && saved.token===this.pending.token &&
                msg.resumeId===this.pending.resumeId) this.sent = msg.resumeId
          }
          super.send(data)
        }
      }
    })
  }
  await Promise.all(pages.map(page=>page.goto(url)))
  const room = await create(creator)
  await button(guest,'Join Room').click()
  await guest.getByLabel('Room code').fill(room)
  await guest.getByLabel('Nickname').fill('Leo')
  await button(guest,'Join Room').click()
  await creator.waitForFunction(()=>window.room?.paired)
  const before = await Promise.all(pages.map(saved))
  async function checkRotation(n,previous) {
    for (const [i,page] of pages.entries()) {
      await page.waitForFunction(n=>window.receipts.length===n || window.errors.length,n)
      assert.deepEqual(await page.evaluate(()=>window.errors),[])
      assert.ok(await page.evaluate(()=>window.receipts.every(Boolean)))
      const current = await saved(page)
      assert.ok(current.token!==previous[i].token)
      assert.equal(current.seat,1-i)
      assert.equal(current.until,null)
      assert.deepEqual(await page.evaluate(seat=>[window.room.code,window.room.hostSeat,
        window.room.seats[seat].nickname],current.seat),[room,1,i?'Leo':'Nora'])
      assert.equal(await conflict(previous[i].token),'INVALID_TOKEN')
    }
  }
  await creator.evaluate(()=>{window.dropWelcome=true})
  await button(creator,'Swap sides').click()
  await button(guest,'Accept swap').click()
  await checkRotation(1,before)
  const swapped = await Promise.all(pages.map(saved))
  // Use the short loopback halves, then take both kickoffs from the keyboard.
  await creator.evaluate(()=>window.socket.send(JSON.stringify({v:1,type:'settings',settings:{halfSeconds:1}})))
  await guest.waitForFunction(()=>window.room.settings.halfSeconds===1)
  await button(creator,'Ready').click()
  await button(guest,'Ready').click()
  for (const [index,page] of [guest,creator].entries()) {
    await page.waitForFunction(period=>window.view?.phase==='kickoff' &&
      window.view.period===period,index+1)
    await page.locator('#field:focus').waitFor()
    await page.keyboard.press('KeyJ',{delay:120})
  }
  await button(creator,'Rematch').waitFor()
  const match = await creator.evaluate(()=>window.view.matchId)
  await guest.evaluate(()=>{window.dropWelcome=true})
  await button(creator,'Rematch').click()
  await button(guest,'Rematch').click()
  await checkRotation(2,swapped)
  for (const page of pages) await page.waitForFunction(match=>window.view.matchId!==match,match)
  assert.equal(await creator.evaluate(()=>window.view.matchId),await guest.evaluate(()=>window.view.matchId))
})

for (const [loss,title] of [
  ['receipt','reload keeps the original deadline and credential after outbound receipts are lost'],
  ['allEchoes','losing every receipt echo does not evict a healthy resumed seat'],
  ['firstEcho','a lost first receipt echo is retried and a later disconnect gets fresh grace']
]) test(title,options,async t=>{
  const browser = await launch(t)
  const page = await browser.newPage()
  const now = Date.now()
  await page.clock.install({time:new Date(now)})
  await page.addInitScript(loss=>{
    window.dials = []
    window.echoes = 0
    window.lost = 0
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args)
        window.dials.push(this)
        this.addEventListener('message',e=>{
          if (JSON.parse(e.data).type==='resumed') {
            window.echoes++
            if (loss==='allEchoes' || (loss==='firstEcho' && window.echoes===1)) e.stopImmediatePropagation()
          }
        })
      }
      send(data) {
        const msg = JSON.parse(data)
        if (msg.type==='resumed' && loss==='receipt' && this===window.dials[1]) {
          window.lost++
          return
        }
        if (msg.type==='resume') {
          const saved = JSON.parse(sessionStorage.getItem('fifos.recovery.v1'))
          window.retry = {until:saved.until,stored:msg.token===saved.token}
        }
        super.send(data)
      }
    }
  },loss)
  await page.goto(url)
  const first = await create(page)
  const original = await saved(page)
  await page.clock.pauseAt(new Date(now+10000))
  await page.evaluate(()=>new Promise(resolve=>{
    window.dials[0].addEventListener('close',()=>resolve())
    window.dials[0].close()
  }))
  await page.clock.fastForward(250)
  await page.waitForFunction(()=>window.echoes===1 || window.lost===1)
  const pending = await saved(page)
  assert.ok(pending.until)
  // The host limits duplicate echoes on its own monotonic clock.
  await new Promise(resolve=>setTimeout(resolve,300))
  await page.clock.fastForward(2000)
  if (loss==='receipt') {
    assert.ok(await page.evaluate(()=>window.lost>1))
    assert.equal((await saved(page)).until,pending.until)
    await page.clock.resume()
    await page.reload()
    await page.waitForFunction(()=>window.echoes===1)
    assert.deepEqual(await page.evaluate(()=>window.retry),{until:pending.until,stored:true})
    assert.equal(await code(page),first)
    assert.equal((await saved(page)).until,null)
    assert.equal(await conflict(original.token),'INVALID_TOKEN')
    assert.equal(await conflict(pending.token),'INVALID_TOKEN')
    return
  }
  if (loss==='firstEcho') {
    await page.waitForFunction(()=>window.echoes>=2,null,{timeout:3000})
    assert.equal((await saved(page)).until,null)
  }
  await page.clock.fastForward(pending.until+750-await page.evaluate(()=>Date.now()))
  await page.clock.resume()
  assert.equal(await code(page),first)
  assert.ok((await saved(page)).token!==original.token)
  assert.equal(await conflict(original.token),'INVALID_TOKEN')
  assert.ok(await page.evaluate(()=>window.dials.length===2 && window.dials[1].readyState===1))
  if (loss==='firstEcho') {
    const now = await page.evaluate(()=>Date.now())
    assert.ok(now>pending.until)
    await page.evaluate(()=>new Promise(resolve=>{
      window.dials[1].addEventListener('close',()=>resolve())
      window.dials[1].close()
    }))
    assert.ok((await saved(page))?.until>=now+45000)
    await page.waitForFunction(()=>window.dials.length===3 && window.echoes>=3)
    const recovered = await saved(page)
    assert.equal(recovered.until,null)
    assert.ok(recovered.token!==pending.token)
    assert.equal(await code(page),first)
    assert.equal(await conflict(pending.token),'INVALID_TOKEN')
  }
  await button(page,'Cancel room').click()
  await button(page,'Confirm leave').click()
  await button(page,'Create Room').waitFor()
  assert.equal(await saved(page),null)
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

async function localGame(t,halfSeconds=2) {
  const browser = await launch(t)
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  // Drive the real A02 loop by exact ticks. Observe commands at the local
  // match boundary. Shorten offline halves for a substitution window.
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
      const game = practice(options.mode==='offline' ? {...options,settings:{...options.settings,halfSeconds:${halfSeconds}}} : options)
      const {step,reset} = game
      return {...game,reset() {
        window.commands=[]
        window.state=reset()
        return window.state
      },step(c) {
        const before=window.state.selected[0]
        const s=step(c)
        window.afterStep?.(s)
        window.commands.push({tick:s.tick,seq:c.seq,action:c.action,edge:c.edge,before,after:s.selected[0]})
        return s
      }}
    }`}))
  await page.goto(url)
  const advance = ticks => page.evaluate(n=>window.advance(n),ticks)
  return {page,advance}
}

test('keeper throw feedback follows one local sample per step, independently of power',options,/** @param {object} t */ async t=>{
  const {page,advance}=await localGame(t)
  await page.route('**/input/index.mjs',route=>route.fulfill({contentType:'text/javascript',body:`
    import {createInput as create} from './index.mjs?real'
    export function createInput() {
      const input=create()
      window.polls=0
      return {...input,sample(frame){window.polls++;return input.sample(frame)}}
    }`}))
  await page.route('**/hud/index.mjs',route=>route.fulfill({contentType:'text/javascript',body:`
    import {createHUD as create} from './index.mjs?real'
    export function createHUD(args) {
      const hud=create(args)
      return {...hud,update(s,options){
        window.feedback={active:options.throwActive,power:options.power,replay:options.replayActive}
        hud.update(s,options)
      }}
    }`}))
  await page.route('**/replay/index.mjs',route=>route.fulfill({contentType:'text/javascript',body:`
    export * from './index.mjs?real'
    import {createReplay as create} from './index.mjs?real'
    export function createReplay(args) {
      const replay=create(args)
      return {...replay,sample:(...args)=>window.showReplay ? window.state : replay.sample(...args)}
    }`}))
  await page.reload()
  await button(page,'Practice').click()
  await button(page,'Start Practice').click()
  const read=()=>page.evaluate('window.feedback')
  const cue=page.locator('#throwCue')
  const power=page.getByRole('meter',{name:'Power'})
  async function catchBall() {
    await button(page,'Reset').click()
    await page.locator('#field:focus').waitFor()
    await page.evaluate(()=>{
      const s=/** @type {typeof window & {state:import('../contracts/index.mjs').State}} */ (window).state
      const k=s.players.find(p=>p.team===0 && p.position==='GK')
      if (!k) throw Error('missing keeper')
      s.selected[0]=s.ball.heldBy=k.id
      s.possession=0
      s.ball.pos={x:k.pos.x+.35,y:1.1,z:k.pos.z}
      s.ball.vel={x:0,y:0,z:0}
      s.lastTouch={kind:'catch',playerId:k.id,team:0,tick:0,t:0,pos:{...s.ball.pos},save:true,deliberate:false}
    })
  }
  for (const [action,key,modifier] of [
    ['pass','KeyJ'],['through','KeyI'],['driven','KeyJ','KeyR'],['loft','KeyI','KeyE'],
    ['cross','KeyL'],['shot','KeyK'],['chip','KeyK','KeyE'],['oneTwo','KeyJ','KeyE']
  ]) {
    await catchBall()
    const active=action!=='chip' && action!=='oneTwo'
    if (modifier) await page.keyboard.down(modifier)
    await page.keyboard.down(key)
    await advance(1)
    assert.deepEqual(await read(),{active,power:0,replay:false},action)
    const hint=active ? 'Aim · Release to throw' : 'Aim · Pass to throw'
    assert.equal(await cue.textContent(),hint)
    assert.ok((await cue.ariaSnapshot()).toUpperCase().includes(hint.toUpperCase()))
    assert.equal(await power.count(),0)
    await advance(1)
    assert.equal((await read()).active,active,action)
    if (action==='chip') assert.ok((await read()).power>0)
    await page.keyboard.up(key)
    if (modifier) await page.keyboard.up(modifier)
    await advance(1)
    assert.equal((await read()).active,false)
    assert.equal(await cue.isVisible(),!active)
    assert.equal(await power.count(),active ? 1 : 0)
    assert.deepEqual(await page.evaluate('[polls,commands.map(c=>[c.action,c.edge]),state.lastTouch.kind==="throw"]'),
      [3,['press','hold','release'].map(edge=>[action,edge]),active])
  }
  await catchBall()
  await page.keyboard.down('KeyJ')
  await advance(1)
  await page.evaluate('window.showReplay=true')
  await advance(0)
  assert.deepEqual(await read(),{active:false,power:0,replay:true})
  assert.equal(await cue.isVisible(),false)
  assert.equal(await power.count(),0)
  await page.evaluate('window.showReplay=false')
  await advance(0)
  assert.equal((await read()).active,false)
  assert.equal(await page.evaluate('polls'),1)
  await advance(1)
  assert.equal((await read()).active,true)
  await page.keyboard.press('Space')
  await advance(1)
  assert.equal((await read()).active,false)
  assert.equal(await cue.textContent(),'Aim · Pass to throw')
  await page.keyboard.up('KeyJ')

  // A new holder confirmed after the sample cannot inherit its indication.
  await page.keyboard.down('KeyK')
  await advance(1)
  assert.equal((await read()).active,true)
  await page.evaluate(()=>{
    /** @typedef {import('../contracts/index.mjs').State} Frame */
    const game=/** @type {typeof window & {afterStep?:(s:Frame)=>void}} */ (window)
    game.afterStep=s=>{
      s.selected[0]=s.ball.heldBy='CBA-dem'
      delete game.afterStep
    }
  })
  await advance(1)
  assert.equal((await read()).active,false)
  await page.keyboard.up('KeyK')
  await catchBall()
  await page.keyboard.down('KeyI')
  await advance(1)
  assert.equal((await read()).active,true)
  await button(page,'Reset').click()
  assert.equal((await read()).active,false)
  await page.keyboard.up('KeyI')
})

test('local replay omits private keeper pushes without changing confirmed play',options,/** @param {object} t */ async t=>{
  const {page}=await localGame(t)
  await page.route('**/replay/index.mjs',route=>route.fulfill({contentType:'text/javascript',body:`
    export * from './index.mjs?real'
    import {createReplay as create} from './index.mjs?real'
    export function createReplay(options) {
      window.reel=create(options)
      // Drive the replay clock explicitly after the loop records all frames.
      return {...window.reel,sample:()=>null}
    }`}))
  await page.reload()
  await button(page,'Practice').click()
  await button(page,'Start Practice').click()
  await page.locator('#field:focus').waitFor()
  const result=await page.evaluate(()=>{
    /**
     * @typedef {import('../contracts/index.mjs').State} Frame
     * @typedef {Frame & {discipline:{shove?:{tick:number,ids:string[]}}}} LocalFrame
     * @typedef {{state:LocalFrame,afterStep:(s:LocalFrame)=>void,advance:(ticks:number)=>void,
     *   reel:ReturnType<typeof import('../replay/index.mjs').createReplay>}} Harness
     */
    const game=/** @type {typeof window & Harness} */ (window)
    const expected=/** @type {Frame[]} */ ([])
    const authority=/** @type {string[]} */ ([])
    // Supply private history only on two of the actual confirmation ticks.
    game.afterStep=s=>{
      if (s.tick%3) return
      const discipline=s.discipline
      if (s.tick===6 || s.tick===9) discipline.shove={tick:s.tick,ids:[s.selected[1]]}
      else delete discipline.shove
      if (s.tick===15) s.phase='goal'
      const frame=structuredClone(s)
      delete frame.discipline.shove
      expected.push(frame)
      authority.push(JSON.stringify(s))
    }
    const intact=[]
    for (let i=0;i<5;i++) {
      game.advance(3)
      intact.push(JSON.stringify(game.state)===authority[i])
    }
    // A forward seek reconstructs the skipped frames before displaying the goal.
    const hidden=/** @type {Frame[]} */ ([])
    /** @param {number} ms */
    const sample=ms=>game.reel.sample(ms,advance)
    /** @param {Frame} frame */
    function advance(frame) { hidden.push(frame) }
    const first=sample(0)
    const goal=sample(251)
    const seek=[101,151,51,101,201].map(sample)
    /** @param {unknown} a @param {unknown} b */
    const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
    return {intact,first:first?.tick,goal:goal?.tick,
      hidden:equal(hidden,expected.slice(0,4)),
      seek:equal(seek,[1,2,0,1,3].map(i=>expected[i]))}
  })
  assert.deepEqual(result,{intact:[true,true,true,true,true],first:0,goal:15,hidden:true,seek:true})
})

test('Q in live possession changes an off-ball run with the same seed and aim',options,async t=>{
  const {page,advance} = await localGame(t)
  await button(page,'Practice').click()
  await button(page,'Start Practice').click()
  await page.locator('#field:focus').waitFor()
  async function play(call) {
    await advance(32)
    assert.deepEqual(await page.evaluate(()=>[window.state.seed,window.state.phase,window.state.possession,window.state.selected[0]]),
      [42,'live',0,'CBA-sar'])
    if (call) await page.keyboard.press('KeyQ')
    await advance(90)
    return page.evaluate(()=>({
      edges:window.commands.filter(c=>c.action==='run').map(c=>c.edge),
      players:window.state.players.filter(p=>p.team===0 && p.position!=='GK' && p.id!=='CBA-sar').map(p=>p.pos)
    }))
  }
  const neutral = await play(false)
  await button(page,'Reset').click()
  const run = await play(true)
  assert.deepEqual(neutral.edges,[])
  assert.deepEqual(run.edges,['press','release'])
  const distance = Math.max(...run.players.map(({x,z},i)=>Math.hypot(x-neutral.players[i].x,z-neutral.players[i].z)))
  t.diagnostic('Max teammate displacement from control after 90 ticks '+distance.toFixed(3)+' m')
  assert.ok(distance>.5)
})

test('E + J sends the passer forward after the receiver takes over in the drill',options,async t=>{
  const {page,advance}=await localGame(t)
  await button(page,'Practice').click()
  await button(page,'Start Practice').click()
  await page.locator('#field:focus').waitFor()
  async function play(giveAndGo) {
    await advance(30)
    if (giveAndGo) await page.keyboard.down('KeyE')
    await page.keyboard.down('KeyJ')
    await advance(2)
    await page.keyboard.up('KeyJ')
    if (giveAndGo) await page.keyboard.up('KeyE')
    await advance(1)
    const kick=await page.evaluate(()=>window.state.lastTouch)
    assert.equal(kick.tick,33)
    assert.equal(kick.playerId,'CBA-sar')
    assert.equal(kick.kind,giveAndGo?'oneTwo':'pass')
    await advance(90)
    const run=await page.evaluate(()=>{
      const s=window.state
      return {selected:s.selected[0],receiver:s.lastTouch.playerId,
        x:s.players.find(p=>p.id==='CBA-sar').pos.x}
    })
    assert.equal(run.selected,'CBA-osk')
    assert.equal(run.receiver,run.selected)
    return run.x
  }
  const pass=await play(false)
  await button(page,'Reset').click()
  const run=await play(true)
  t.diagnostic('Passer x at tick 123, J '+pass.toFixed(2)+' m, E + J '+run.toFixed(2)+' m')
  assert.ok(run>18 && run>pass+2)
})

test('open Lineup pauses the drill across Tab and prevented cancel',options,async t=>{
  const {page,advance}=await localGame(t)
  await button(page,'Practice').click()
  await button(page,'Start Practice').click()
  await advance(9)
  await button(page,'Lineup').click()
  const dialog=page.locator('dialog[open]')
  await dialog.locator('.bench button').last().focus()
  await page.keyboard.press('Tab')
  await advance(60)
  assert.equal(await page.evaluate(()=>window.state.tick),9)
  await dialog.evaluate(el=>el.addEventListener('cancel',e=>e.preventDefault(),{once:true}))
  await page.keyboard.press('Escape')
  await page.keyboard.press('KeyJ')
  await advance(60)
  assert.ok(await dialog.isVisible())
  assert.equal(await page.evaluate(()=>window.state.tick),9)
  await button(page,'Close team management').click()
  await page.locator('#field:focus').waitFor()
  await advance(1)
  assert.deepEqual(await page.evaluate(()=>[window.state.tick,window.commands.at(-1).action]),[10,'none'])
})

test('offline switches survive substitutions, Menu and Lineup and reset with the match',options,async t => {
  const {page,advance} = await localGame(t)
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
  // The disabled button loses focus, but the modal must still pause the loop.
  await page.waitForFunction(()=>document.activeElement===document.body,null,{timeout:2000})
  assert.ok(await page.evaluate(()=>document.activeElement===document.body))
  await advance(60)
  assert.ok(await dialog.isVisible())
  assert.equal(await page.evaluate(()=>window.state.tick),substitutionTick)
  await dialog.locator('#width').selectOption('wide')
  await button(page,'Apply tactics').click()
  assert.ok(await button(page,'Apply tactics').isDisabled())
  await advance(60)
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

async function heartbeatPair(t,phase,endpoint=url) {
  const browser = await launch(t)
  const [home,away] = await Promise.all([browser.newPage(),browser.newPage()])
  for (const page of [home,away]) {
    page.setDefaultTimeout(7000)
    if (endpoint!==url) await page.route('**/integration/overview.mjs',route=>route.fulfill({
      contentType:'text/javascript',body:`
        import {createOverview as real} from './overview.mjs?real'
        export function createOverview(canvas) {
          const view = real(canvas)
          return {...view,draw(s,...args) {
            view.draw(s,...args)
            window.drawn = s.tick
          }}
        }`}))
    await page.addInitScript(() => {
      window.dials = []
      window.WebSocket = class extends WebSocket {
        constructor(...args) {
          super(...args)
          window.dials.push(this)
          // Simulate a black hole without changing readyState or invoking
          // application callbacks. Even the eventual close event is lost.
          this.addEventListener('close',e => {
            if (this.silent) e.stopImmediatePropagation()
          })
          this.addEventListener('message',e => {
            if (this.silent || this.dropIncoming) return e.stopImmediatePropagation()
            const msg = JSON.parse(e.data)
            const rotation = window.rotation
            if (rotation && msg.type==='welcome') {
              if (rotation.lost>0) {
                rotation.lost--
                rotation.late = ()=>this.onmessage(e)
                this.dropIncoming = true
                this.close()
                return e.stopImmediatePropagation()
              }
              this.expected = msg
            }
            if (window.holdProbe && (window.held || (msg.type==='pong' && msg.time===window.probeTime))) {
              e.stopImmediatePropagation()
              ;(window.held??=[]).push(()=>this.onmessage(e))
              return
            }
            if (msg.type==='pong' && msg.time===window.probeTime) {
              window.probed = true
              if (window.delayOnce) {
                window.delayOnce = false
                const end = performance.now()+2400
                while (performance.now()<end) {}
              }
            }
            if (msg.ack!=null && window.probed) window.pendingProbe = false
            if (msg.type==='error') (window.errors ??= []).push(msg.code)
            if (msg.type==='disconnect') window.repeatDisconnect=()=>this.onmessage(e)
            if (msg.room) window.room = msg.room
            if (msg.state) window.state = msg.state
            if (msg.patch) Object.assign(window.state,msg.patch)
            if (msg.ack != null) window.ack = msg.ack
          })
        }
        send(data) {
          const msg = JSON.parse(data)
          if (this.silent) {
            if (msg.type === 'ping') window.lostPing = msg.time
            return
          }
          const rotation = window.rotation
          if (rotation && msg.type==='resume') {
            const {until} = JSON.parse(sessionStorage.getItem('fifos.recovery.v1'))
            rotation.attempts.push({token:msg.token,until})
            return super.send(data)
          }
          if (rotation && msg.type==='resumed') {
            const {token} = JSON.parse(sessionStorage.getItem('fifos.recovery.v1'))
            const valid = token===this.expected?.token && msg.resumeId && msg.resumeId===this.expected?.resumeId
            if (rotation.failReceipt) {
              rotation.failReceipt = false
              rotation.persisted = !!valid
              rotation.failed = true
              throw new Error('Failed to send receipt')
            }
            rotation.confirmed = !!valid
          }
          if (msg.type === 'resume') {
            window.restoreSeat = () => super.send(data)
            return
          }
          if (msg.type==='ping' && !Number.isInteger(msg.time)) {
            // Preserve socket ordering. A ping flushes earlier buffered bytes.
            if (window.batch) for (const sample of window.batch.splice(0)) super.send(sample)
            window.probes = (window.probes ?? 0)+1
            window.probeTime = msg.time
            window.probed = false
            window.pendingProbe = true
          }
          if (msg.command) {
            if (window.commands && msg.command.action!=='none') window.commands.push(msg.command)
            if (window.pendingProbe) window.leaked = true
            window.lastSent = msg.command.seq
            if (window.batch) {
              window.batch.push(data)
              if (window.batch.length===3) for (const sample of window.batch.splice(0)) super.send(sample)
              return
            }
          }
          super.send(data)
        }
        close(...args) {
          if (this.silent) window.retired = {state:this.readyState,at:performance.now()}
          return super.close(...args)
        }
      }
    })
  }
  // Clicking Ready in a short viewport scrolls the lobby before kickoff.
  if (phase==='live' && endpoint===url) await away.setViewportSize({width:480,height:270})
  await Promise.all([home.goto(endpoint),away.goto(endpoint)])
  const first = await create(home)
  await join(away,first)
  await away.waitForFunction(()=>window.room?.paired)
  if (phase !== 'lobby') {
    await button(home,'Ready').click()
    await button(away,'Ready').click()
    await home.locator('#first').filter({hasText:'Kick-off'}).waitFor()
    await home.keyboard.press('KeyJ',{delay:200})
    await away.waitForFunction(()=>window.state?.phase==='live')
    if (phase === 'paused') {
      for (const page of [home,away]) {
        await page.evaluate(()=>window.dials[0].send(JSON.stringify({v:1,type:'pause'})))
      }
      await away.waitForFunction(()=>window.room.phase==='paused')
    }
  }
  return {home,away}
}

test('open Lineup gates only the local seat in an online match',options,async t=>{
  const {home,away}=await heartbeatPair(t,'live')
  await button(home,'Lineup').click()
  await home.locator('dialog[open] .bench button').last().focus()
  await home.keyboard.press('Tab')
  const seq=await home.evaluate(()=>window.lastSent)
  const other=await away.evaluate(()=>window.lastSent)
  await home.keyboard.press('KeyJ')
  await away.waitForFunction(n=>window.lastSent>n+6,other)
  assert.equal(await home.evaluate(()=>window.lastSent),seq)
  await home.keyboard.press('Escape')
  await home.locator('#field:focus').waitFor()
  await home.waitForFunction(n=>window.ack>n,seq)
})

test('a stale roster keeps Reload through the other seat’s load acknowledgement',options,async t=>{
  const browser = await launch(t)
  const [home,away] = await Promise.all([browser.newPage(),browser.newPage()])
  // Inspect the load before and after the compatible seat acknowledges it.
  await home.addInitScript(()=>{
    window.WebSocket=class extends WebSocket {
      send(data) {
        if (JSON.parse(data).type==='loaded') window.acknowledge=()=>super.send(data)
        else super.send(data)
      }
    }
  })
  // Only the guest has an old cached module. Reload fetches the real version.
  await away.route('**/roster/index.mjs',route=>route.fulfill({contentType:'text/javascript',body:`
    export * from './index.mjs?real'
    export const rosterVersion = 'stale'
  `}),{times:1})
  await Promise.all([home.goto(url),away.goto(url)])
  await join(away,await create(home))
  await button(home,'Ready').click()
  await button(away,'Ready').click()
  await home.waitForFunction(()=>window.acknowledge!==undefined)
  await button(away,'Reload').waitFor({timeout:5000})
  assert.equal(await away.locator('.player').getByText('Loading',{exact:true}).count(),2)
  await home.evaluate(()=>window.acknowledge())
  await away.locator('.player').getByText('Loaded',{exact:true}).waitFor({timeout:5000})
  assert.equal(await away.locator('.player').getByText('Loading',{exact:true}).count(),1)
  assert.ok(await button(away,'Reload').isVisible())
  assert.match(await away.getByRole('alert').innerText(),/incompatible/i)
  assert.equal(await button(home,'Reload').count(),0)
  const {token,seat}=await saved(away)
  await Promise.all([away.waitForEvent('load'),button(away,'Reload').click()])
  await Promise.all([home,away].map(page=>page.locator('#first').filter({hasText:'Kick-off'}).waitFor()))
  const restored=await saved(away)
  assert.equal(restored.seat,seat)
  assert.notEqual(restored.token,token)
  assert.equal(await button(away,'Reload').count(),0)
})

for (const skew of [-60000,60000]) test('first join inherits the creator’s remaining grace under clock skew '+skew,options,async t=>{
  const browser=await launch(t)
  const [creator,guest]=await Promise.all([browser.newPage(),browser.newPage()])
  const {start}=await import('../server.mjs')
  // Only the loopback host jumps ahead. The browser counts down in real time.
  t.mock.timers.enable({apis:['Date'],now:Date.now()})
  const host=start({port:0,testMode:true})
  t.after(host.close)
  await new Promise(resolve=>host.server.once('listening',resolve))
  const origin='http://127.0.0.1:'+host.server.address().port
  await creator.addInitScript(()=>{
    window.WebSocket=class extends WebSocket {
      constructor(...args){ super(...args); window.socket=this }
      send(data){
        if (JSON.parse(data).type==='resume') window.restore=()=>super.send(data)
        else super.send(data)
      }
    }
  })
  await Promise.all([creator.goto(origin),guest.goto(origin)])
  const first=await create(creator)
  await creator.evaluate(()=>window.socket.close())
  await creator.waitForFunction(()=>!!window.restore)
  t.mock.timers.tick(40000)
  await guest.evaluate(epoch=>{
    const now=Date.now, offset=epoch-now()
    Date.now=()=>now()+offset
  },Date.now()+skew)
  await button(guest,'Join Room').click()
  await guest.getByLabel('Room code').fill(first)
  await guest.getByLabel('Nickname').fill('Leo')
  await button(guest,'Join Room').click()
  const heading=guest.locator('#lobby h1')
  await heading.filter({hasText:'Opponent disconnected'}).waitFor()
  await guest.locator('#lobby h1 [data-count]').filter({hasText:/^5s$/}).waitFor({timeout:1500})
  if (skew<0) {
    await creator.evaluate(()=>window.restore())
    await button(guest,'Ready').waitFor()
    assert.equal(await code(creator),first)
    assert.equal(await heading.locator('[data-count]').textContent(),'')
  } else {
    t.mock.timers.tick(5000)
    await heading.filter({hasText:'Opponent left'}).waitFor()
    await button(guest,'Change Teams').waitFor()
  }
})

for (const skew of [-60000,60000]) test('waiting lobby separates local and server grace under clock skew '+skew,options,async t=>{
  const {home,away}=await heartbeatPair(t,'lobby')
  await home.evaluate(ms=>{
    const now=Date.now
    Date.now=()=>now()+ms
  },skew)
  await away.close()
  await home.waitForFunction(()=>window.room.seats[1]?.connected===false)
  const heading=home.locator('#lobby h1')
  const countdown=heading.locator('[data-count]')
  async function seconds(label) {
    assert.match(await heading.textContent(),label)
    return parseInt(await countdown.textContent(),10)
  }
  const initial=await seconds(/Opponent disconnected/)
  assert.ok(initial>=43 && initial<=45)
  await home.waitForFunction(n=>parseInt(document.querySelector('#lobby h1 [data-count]').textContent,10)<n,initial)
  const remaining=await seconds(/Opponent disconnected/)
  await home.evaluate(()=>window.repeatDisconnect())
  assert.ok(await seconds(/Opponent disconnected/)<=remaining)
  // Lose our own connection while the other seat is still reserved. The
  // retry deadline is already local and cannot use the opponent's offset.
  await home.evaluate(()=>window.dials[0].close())
  await home.waitForFunction(()=>!!window.restoreSeat)
  const local=await seconds(/Reconnecting/)
  assert.ok(local>=43 && local<=45)
  await home.evaluate(()=>window.restoreSeat())
  await home.waitForFunction(()=>window.room.seats[0]?.connected && !JSON.parse(sessionStorage.getItem('fifos.recovery.v1')).until)
  const restored=await seconds(/Opponent disconnected/)
  assert.ok(restored>0 && restored<=remaining)
})

test('a restoring seat waits for a verified frame before offering controls',options,async t=>{
  const {home,away}=await heartbeatPair(t,'live')
  const waiting=away.locator('#notice')
  const field=away.locator('#field:focus')
  await field.waitFor()
  for (const repeat of [false,true]) {
    const last=await away.evaluate(()=>{
      window.holdProbe=true
      window.restoreSeat=null
      window.commands=[]
      window.dials.at(-1).close()
      return window.lastSent
    })
    await away.waitForFunction(()=>!!window.restoreSeat)
    const retry=away.locator('#lobby h1').filter({hasText:'Reconnecting'})
    await retry.waitFor()
    const seconds=async()=>parseInt(await retry.locator('[data-count]').innerText(),10)
    // Let the countdown fall below a fresh grace period before resuming.
    if (!repeat) await away.waitForFunction(()=>parseInt(document.querySelector('#lobby h1 [data-count]').textContent,10)<45)
    const initial=await seconds()
    // Hold the ordered stream immediately after the real welcome, including
    // the initial snapshot. Leave must remain usable while gameplay waits.
    await away.evaluate(repeat=>{
      const socket=window.dials.at(-1), receive=socket.onmessage
      const pending=[]
      socket.onmessage=event=>{
        if (JSON.parse(event.data).type!=='welcome') return receive(event)
        // The second retry also crosses a browser clock adjustment.
        const now=Date.now
        if (repeat) Date.now=()=>now()+60000
        try { receive(event) } finally { Date.now=now }
        socket.onmessage=packet=>pending.push(packet)
        window.releaseSnapshot=()=>{
          socket.onmessage=receive
          window.releaseSnapshot=null
          for (const packet of pending) receive(packet)
        }
      }
      window.restoreSeat()
    },repeat)
    await away.waitForFunction(()=>!!window.releaseSnapshot && window.held?.length>=2)
    assert.ok(await retry.isVisible())
    assert.ok(await seconds()<=initial)
    assert.equal(await away.locator('[data-connection]').textContent(),'Reconnecting…')
    assert.ok(await button(away,'Leave').isVisible())
    assert.ok(await button(away,'Request pause').isHidden())
    assert.equal(await field.count(),0)
    assert.ok(await away.locator('#tools').isHidden())
    await away.keyboard.press('KeyJ',{delay:16})
    await away.evaluate(()=>window.releaseSnapshot())
    assert.equal(await waiting.textContent(),'Reconnecting…')
    assert.ok(await waiting.isVisible())
    assert.equal(await field.count(),0)
    assert.ok(await away.locator('#tools').isHidden())
    await away.keyboard.press('KeyJ',{delay:16})
    // The matching pong alone does not establish a fresh match frame.
    await away.evaluate(()=>window.held.shift()())
    assert.equal(await waiting.textContent(),'Reconnecting…')
    assert.equal(await away.evaluate(()=>window.lastSent),last)
    if (repeat) {
      // A settings dialog already open on return retains keyboard focus.
      await away.evaluate(()=>document.querySelector('#settings').showModal())
    }
    await away.evaluate(()=>{
      window.holdProbe=false
      const pending=window.held
      window.held=null
      for (const deliver of pending) deliver()
    })
    assert.equal(await waiting.textContent(),'')
    if (repeat) {
      assert.equal(await field.count(),0)
      assert.ok(await away.locator('#settings[open]').isVisible())
      await away.keyboard.press('Escape')
    }
    await field.waitFor()
    assert.ok(await away.locator('#tools').isVisible())
    await away.waitForFunction(n=>window.ack>n,last)
    assert.deepEqual(await away.evaluate(()=>window.commands),[])
    await away.keyboard.press('KeyJ',{delay:65})
    await away.waitForFunction(()=>window.commands.some(c=>c.edge==='release' && c.seq<=window.ack))
    assert.deepEqual(await away.evaluate(()=>window.commands.filter(c=>c.edge!=='hold').map(c=>c.edge)),['press','release'])
    assert.ok(await button(home,'Lineup').isVisible())
  }
})

test('lost welcomes and a failed receipt recover one live seat within its original grace',options,async t=>{
  const {home,away} = await heartbeatPair(t,'live')
  const original = await saved(away)
  const {matchId,seq} = await away.evaluate(()=>{
    window.rotation = {attempts:[],lost:2,failReceipt:true}
    window.dials[0].close()
    return {matchId:window.state.matchId,seq:window.lastSent}
  })
  await away.waitForFunction(()=>window.rotation.confirmed || window.errors)
  const trace = await away.evaluate(()=>{
    const {attempts,failed,confirmed,persisted} = window.rotation
    return {attempts,failed,confirmed,persisted,errors:window.errors}
  })
  assert.deepEqual(trace.errors,undefined)
  assert.equal(trace.attempts.length,4)
  assert.ok(trace.attempts.every(a=>a.until && a.until===trace.attempts[0].until))
  assert.ok(trace.attempts.slice(0,3).every(a=>a.token===original.token))
  assert.ok(trace.failed && trace.persisted && trace.confirmed)
  assert.ok(trace.attempts[3].token!==original.token)
  await away.waitForFunction(seq=>window.ack>seq,seq)
  const restored = await saved(away)
  assert.equal(restored.until,null)
  assert.ok(restored.token && restored.token!==trace.attempts[3].token)
  assert.equal(await away.evaluate(()=>window.state.matchId),matchId)
  // A stale event delivered by a retired transport cannot rebind the seat.
  await away.evaluate(()=>window.rotation.late())
  assert.ok((await saved(away)).token===restored.token)
  await home.waitForFunction(()=>window.room.seats[1].connected)

  assert.equal(await conflict(original.token),'INVALID_TOKEN')
  assert.equal(await conflict(trace.attempts[3].token),'INVALID_TOKEN')
  assert.equal(await conflict(restored.token),'ALREADY_CONNECTED')
  const floor = await away.evaluate(()=>{
    window.rotation.confirmed=false
    window.dials.at(-1).close()
    return window.lastSent
  })
  await away.waitForFunction(seq=>window.rotation.confirmed && window.ack>seq,floor)
  assert.equal(await away.evaluate(()=>window.state.matchId),matchId)
  assert.equal(await conflict(restored.token),'INVALID_TOKEN')
})

test('both browsers resume drawing and acknowledged input after a backward server clock step',options,async t=>{
  const {start} = await import('../server.mjs')
  const host = start({port:0,testMode:true})
  t.after(host.close)
  await new Promise(resolve=>host.server.once('listening',resolve))
  const {home,away} = await heartbeatPair(t,'live','http://127.0.0.1:'+host.server.address().port)
  const pages = [home,away]
  for (const page of pages) await page.waitForFunction(()=>window.drawn>180 && window.ack>0)
  // One seat keeps its usual cadence, the other delivers three samples together.
  // Stall the batched client at the first pong. Frames queued behind it
  // are already too old, so that client must verify freshness again.
  await away.evaluate(()=>{window.batch=[]; window.delayOnce=true})
  const before = await Promise.all(pages.map(page=>page.evaluate(()=>{
    window.probed = false
    window.probes = 0
    return {sent:window.lastSent,drawn:window.drawn}
  })))
  // Only this test process hosts the room. Chromium clocks continue normally.
  const realNow = Date.now
  t.mock.method(Date,'now',()=>realNow()-3000)
  for (const page of pages) await page.waitForFunction(()=>window.probed)
  await Promise.all(pages.map(async (page,i)=>{
    const {sent,drawn} = before[i]
    await page.waitForFunction(({sent,drawn})=>window.lastSent>sent+30 &&
      window.ack>sent+30 && window.drawn>drawn+180,{sent,drawn})
    const after = await page.evaluate(()=>({sent:window.lastSent,ack:window.ack,
      drawn:window.drawn,dials:window.dials.length,probes:window.probes,errors:window.errors??[],leaked:!!window.leaked}))
    t.diagnostic(JSON.stringify({seat:i,before:before[i],after:{...after,errors:after.errors.length}}))
    assert.equal(after.dials,1)
    assert.ok(after.probes>=i+1)
    assert.equal(after.leaked,false)
    assert.deepEqual(after.errors,[])
  }))
})

for (const phase of ['live','paused','lobby']) {
  test('silent OPEN browser socket recovers without close in '+phase,{...options,timeout:38000},async t=>{
    const {home,away} = await heartbeatPair(t,phase)
    const original = await saved(away)
    const {start,matchId,code} = await away.evaluate(()=>{
      window.dials[0].silent = true
      return {start:performance.now(),matchId:window.room.matchId,code:window.room.code}
    })
    if (phase==='live') {
      await away.waitForFunction(()=>window.lostPing!=null && !Number.isInteger(window.lostPing))
      await button(away,'Lineup').click()
      await away.getByRole('dialog').waitFor()
    }
    await away.waitForFunction(()=>window.restoreSeat!==undefined,null,{timeout:18500})
    const {retired,lostPing,count} = await away.evaluate(()=>({
      retired:window.retired,lostPing:window.lostPing,count:window.dials.length
    }))
    assert.equal(retired.state,1)
    assert.equal(count,2)
    assert.ok(retired.at-start<16500)
    assert.equal(Number.isInteger(lostPing),phase!=='live')
    const pending = await saved(away)
    assert.ok(pending.until && pending.token===original.token)
    await home.waitForFunction(()=>!window.room.seats[1].connected)
    const lastSent = await away.evaluate(()=>window.lastSent)
    for (const [width,height] of [[480,270],[1280,720]]) {
      await away.setViewportSize({width,height})
      await away.locator('#lobby').getByText(/Reconnecting/).first().waitFor()
      const timer = await away.locator('#lobby h1 [data-count]').boundingBox()
      assert.ok(await away.locator('#lobby [data-recovering]').evaluate(el =>
        getComputedStyle(el).backgroundColor.startsWith('rgb(') && el.contains(document.elementFromPoint(10,10))))
      assert.equal(await away.locator('#tools :focus').count(),0)
      t.diagnostic(JSON.stringify({width,timer}))
      assert.ok(timer && timer.y>=0 && timer.y+timer.height<=height)
      assert.equal(await away.locator('#tools').isVisible(),false)
      assert.equal(await away.getByRole('dialog').count(),0)
      assert.equal(await away.locator('#lobby').getByText('Connected',{exact:true}).count(),0)
      assert.equal(await away.locator('#lobby .player').getByText('Unknown',{exact:true}).count(),1)
      if (phase==='live' && width===480) {
        const clip = {x:0,y:0,width:400,height:62}
        const before = await away.screenshot({clip})
        const after = await away.screenshot({clip,style:'#hud {visibility:hidden!important}'})
        assert.ok(before.equals(after),'stale HUD visible through wordmark')
      }
      await away.keyboard.press('KeyJ',{delay:80})
    }
    assert.equal(await away.evaluate(()=>window.lastSent),lastSent)
    const warning = home.locator('#network').filter({hasText:'Opponent offline'})
    if (matchId) {
      await warning.waitFor()
      assert.ok(await home.locator('#score').isVisible())
      assert.ok(await button(home,'Menu').isVisible())
      assert.ok(await button(home,'Lineup').isVisible())
      const first = await warning.textContent()
      assert.match(first,/AI 4[0-5]s$/)
      await home.locator('#network').filter({hasNotText:first}).waitFor()
      const next = await warning.textContent()
      assert.ok(parseInt(next.split('AI ')[1]) < parseInt(first.split('AI ')[1]))
      t.diagnostic(first+' → '+next)
    }
    await away.evaluate(()=>window.restoreSeat())
    await away.waitForFunction(()=>JSON.parse(sessionStorage.getItem('fifos.recovery.v1'))?.until===null)
    await home.waitForFunction(()=>window.room.seats[1].connected)
    await warning.waitFor({state:'hidden'})
    assert.equal(await home.evaluate(()=>window.dials.length),1)
    const restored = await saved(away)
    assert.ok(restored.token && restored.token!==original.token && restored.seat===original.seat)
    assert.equal(await away.evaluate(()=>window.room.code),code)
    if (matchId) {
      await away.waitForFunction(seq=>window.lastSent>seq && window.ack>seq,
        await away.evaluate(()=>window.lastSent))
      assert.equal(await away.evaluate(()=>window.state.matchId),matchId)
      await away.locator('#score').waitFor()
      assert.equal(await away.locator('#lobby [data-recovering]').count(),0)
      assert.ok(await button(away,'Menu').isVisible())
      assert.ok(await button(away,'Lineup').isVisible())
      await away.locator('#field:focus').waitFor()
    }
    t.diagnostic('Retired OPEN socket after '+Math.round(retired.at-start)+' ms')
  })
}

test('opponent warning ends at grace expiry and clears on exit',{
  skip:!url || process.env.C02_REALTIME!=='1',timeout:65000
},async t=>{
  const {home,away} = await heartbeatPair(t,'live')
  await away.close()
  const warning = home.locator('#network').filter({hasText:'Opponent offline'})
  await warning.waitFor()
  await button(home,'Claim forfeit win').waitFor({timeout:49000})
  await warning.waitFor({state:'hidden'})
  await button(home,'Claim forfeit win').click()
  await button(home,'Change Teams').waitFor()
  await warning.waitFor({state:'hidden'})
})

test('offline goalkeeper can choose a side before the AI shoots',options,async t => {
  const {page,advance} = await localGame(t,1)
  await button(page,'Practice').click()
  await page.getByLabel('Practice mode').selectOption('offline')
  await page.getByLabel('Rules').selectOption('true')
  await button(page,'Start Practice').click()
  await page.locator('#field:focus').waitFor()
  // Play the two home kickoffs, including the extra-time one.
  await advance(190)
  await page.keyboard.press('KeyJ')
  await advance(730)
  await page.keyboard.press('KeyJ')
  await advance(350)
  assert.deepEqual(await page.evaluate(()=>[window.state.phase,window.state.restart?.team]),['shootout',0])
  await page.keyboard.down('ArrowDown')
  await page.keyboard.down('KeyK')
  await advance(24)
  // Both keyups arrive before the next sample. The strike was still aimed
  // down when K came up, even though no direction remains on the keyboard.
  await page.keyboard.up('KeyK')
  await page.keyboard.up('ArrowDown')
  await advance(1)
  assert.ok(await page.evaluate(()=>window.state.ball.vel.z>1))
  const ready = await page.evaluate(()=>{
    const s = window.state
    for (let i=0;i<400 && s.shootout.team===0;i++) window.advance(1)
    // Allow confirmation, the next input sample and a human response.
    window.advance(24)
    return {tick:s.tick,keeper:s.restart?.keeperId,selected:s.selected[0],prepared:s.restart?.preparedTick}
  })
  t.diagnostic('AI prepared at tick '+ready.prepared+', keeper input at '+(ready.tick+1))
  assert.equal(ready.keeper,'CBA-nal')
  assert.equal(ready.selected,ready.keeper)
  assert.equal(ready.tick+1-ready.prepared,24)
  // A directionless tap must still allow a sidestep before committing.
  await page.keyboard.press('KeyK')
  await advance(3)
  const tap = await page.evaluate(()=>window.commands.slice(-3).filter(c=>c.edge!=='hold'))
  assert.deepEqual(tap.map(c=>[c.action,c.edge]),[['tackle','press'],['tackle','release']])
  await page.keyboard.down('KeyS')
  await advance(6)
  await page.keyboard.up('KeyS')
  assert.ok(await page.evaluate(()=>window.state.restart.keeperZ>0 && !window.state.restart.dive))
  await page.keyboard.down('KeyW')
  await advance(6)
  await page.keyboard.up('KeyW')
  await page.keyboard.down('ArrowUp')
  await page.keyboard.down('KeyI')
  await advance(1)
  await page.keyboard.up('ArrowUp')
  await page.keyboard.up('KeyI')
  await advance(1)
  const choice = await page.evaluate(()=>[window.commands.slice(-2).map(c=>[c.action,c.edge]),window.state.restart?.dive])
  assert.deepEqual(choice,[[['rush','press'],['rush','release']],-1])
  const result = await page.evaluate(()=>{
    const s=window.state
    const keeper=s.players.find(p=>p.id==='CBA-nal')
    const dives=[]
    while(s.shootout.team===1 && s.tick<2100) {
      window.advance(1)
      if (keeper.keeper?.mode==='dive') dives.push(keeper.keeper.side)
    }
    return {dive:s.lastRestart?.dive,team:s.shootout.kicks[1]?.team,dives:[...new Set(dives)]}
  })
  assert.deepEqual(result,{dive:-1,team:1,dives:[-1]})
})

test('trusted KeyL after a confirmed turnover starts the new action before the next practice poll',options,async t=>{
  const {page,advance} = await localGame(t)
  await button(page,'Practice').click()
  await button(page,'Start Practice').click()
  const edges = from => page.evaluate(tick=>window.commands.filter(c=>c.tick>=tick && c.edge!=='hold')
    .map(c=>[c.action,c.edge]),from)
  // Sprint straight ahead on the Overhead drill. The block at the first
  // turnover and the dribble at the second give both directions of the flip.
  for (const [tick,team,action] of [[69,1,'slide'],[88,0,'cross'],[89,0,'cross'],[90,0,'cross']]) {
    for (const windup of [false,true]) {
      await button(page,'Reset').click()
      await page.locator('#field:focus').waitFor()
      await page.keyboard.down('KeyD')
      await page.keyboard.down('ShiftLeft')
      // Start any held action before the turnover, even when the fresh
      // tap comes one or two steps later at the next replay sample.
      const turnover = team ? 69 : 88
      await advance(turnover-1)
      if (windup) await page.keyboard.down('KeyL')
      await advance(tick-turnover+1)
      assert.deepEqual(await page.evaluate(()=>[window.state.tick,
        window.state.possession ?? window.state.lastTouch?.team]),[tick,team])
      if (windup) await page.keyboard.up('KeyL')
      await page.keyboard.press('KeyL')
      await advance(4)
      await page.keyboard.up('KeyD')
      await page.keyboard.up('ShiftLeft')
      const previous = team ? 'cross' : 'slide'
      assert.deepEqual(await edges(turnover),[
        ...(windup ? [[previous,'press'],['cancel','press']] : []),
        [action,'press'],[action,'release']
      ])
    }
  }
})
