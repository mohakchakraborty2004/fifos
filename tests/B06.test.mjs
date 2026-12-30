import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { clubs } from '../roster/index.mjs'
import { view } from '../lobby/view.mjs'

const settings = {halfSeconds:360, knockout:false, weather:'dry', stadium:'Harbour'}
const seat = (nickname, clubId) => ({nickname, clubId, connected:true, ready:false, loaded:false})
const fixture = () => ({
  clubs, settings, seat:0, phase:'lobby',
  room:{code:'K7M4PX', settings, seats:[seat('Ada', 'CBA'), seat('Paz', 'VGR')]},
})

test('one club selector per client, host-only rules, escaped nicknames, no private data', () => {
  const model = fixture()
  model.room.seats[0].nickname = '<img src=x onerror=alert()>'
  model.room.seats[0].token = 'private-secret'
  model.room.seats[1].lineup = {formation:'3-5-2'}
  for (const index of [0,1]) {
    const html = view({...model, seat:index, lineup:true})
    assert.ok(html.includes('name="club' + index + '"'))
    assert.ok(!html.includes('name="club' + (1-index) + '"'))
    assert.equal(/name="halfSeconds"[^>]+disabled/.test(html), index === 1)
    assert.match(html, /3-5-2/)
    assert.match(html, /&lt;img/)
    assert.doesNotMatch(html, /<img|private-secret/)
    assert.match(html, /data-action="lineup"/)
  }
})

test('all supplied practice pairings render two strips and preserve roster data', () => {
  const before = structuredClone(clubs)
  for (const a of clubs) for (const b of clubs) {
    const practice = {clubs:[a.id,b.id], settings, mode:'offline'}
    const html = view({screen:'practice', clubs, practice})
    assert.equal(html.match(/class="strip"/g).length, 2)
    assert.ok(html.includes(a.name) && html.includes(b.name))
    assert.ok(html.includes('value="360" selected'))
  }
  assert.deepEqual(clubs, before)
})

test('only Harbour appears even with a former club stadium in the saved settings', () => {
  const stale = {...settings,stadium:clubs[0].stadium}
  const practice = {clubs:['CBA','VGR'],settings:stale,mode:'offline'}
  for (const model of [fixture(), {...fixture(),settings:stale}, {...fixture(),seat:1,settings:stale},
    {clubs,screen:'practice',practice}]) {
    const stadium = view(model).match(/<select name="stadium"[^>]*>(.*?)<\/select>/)[1]
    assert.equal(stadium,'<option value="Harbour" selected>Harbour</option>')
  }
})

test('ready lock, loading, forfeit and rematch menus follow authority', () => {
  const model = fixture()
  model.room.seats.forEach(p => { p.ready = true })
  assert.doesNotMatch(view(model), /<select|data-action="ready"/)
  model.phase = 'loading'
  assert.match(view(model), /Loading match/)
  model.interruption = 'Opponent disconnected'
  assert.doesNotMatch(view(model), /data-action="forfeit"/)
  model.phase = 'forfeit'
  model.room.seats[1] = null
  assert.match(view(model), /data-action="forfeit"/)
  assert.match(view(model), /data-action="changeTeams"/)
  const finished = {...fixture(),phase:'fulltime',status:{score:[2,1]}}
  assert.doesNotMatch(view(finished), /2 – 1/)
  assert.match(view(finished), /aria-label="Rematch"/)
  finished.room.seats[0].rematch = true
  assert.match(view(finished), /data-action="rematch" disabled/)
})

// Run with the shared integration dev dependencies on loopback only.
async function browserFor(t) {
  let playwright
  try {
    playwright = await import('playwright')
  } catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error
    t.skip('Install the integration Playwright dev dependency for browser checks')
    return
  }
  const {chromium} = playwright
  const executablePath = [process.env.CHROMIUM_PATH, chromium.executablePath(),
    '/usr/local/bin/chromium', '/usr/bin/chromium'].find(path => path && existsSync(path))
  if (!executablePath) return t.skip('Chromium unavailable')
  const browser = await chromium.launch({executablePath})
  const server = createServer(async (req,res) => {
    const path = new URL(req.url,'http://127.0.0.1').pathname
    if (path === '/') return res.writeHead(200,{'Content-Type':'text/html'}).end(`
      <!doctype html><main></main><script type="module">
        import {createLobby} from '/lobby/index.mjs'
        import {clubs} from '/roster/index.mjs'
        window.sent = []
        window.ui = createLobby({root:document.querySelector('main'), clubs,
          send:message=>window.socket ? socket.send(JSON.stringify(message)) : sent.push(message), onPractice:result=>window.result=result,
          onLineup:()=>window.editor=true, onSettings:()=>{}, onControls:()=>{}})
      </script>`)
    if (!/^\/(lobby|roster)\/[\w.-]+\.(mjs|css)$/.test(path)) return res.writeHead(404).end()
    const source = await readFile(new URL('..' + path, import.meta.url)).catch(() => null)
    if (!source) return res.writeHead(404).end()
    res.writeHead(200,{'Content-Type':path.endsWith('.css') ? 'text/css' : 'text/javascript'}).end(source)
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(async () => { await browser.close(); server.close() })
  return {browser,server}
}

async function connect(page) {
  await page.evaluate(() => new Promise((resolve,reject) => {
    window.socket = new WebSocket('ws://' + location.host + '/ws')
    socket.onerror = () => reject(new Error('WebSocket connection failed'))
    socket.onopen = () => {
      const token = sessionStorage.getItem('seat')
      if (token) socket.send(JSON.stringify({v:1,type:'resume',token}))
      resolve()
    }
    socket.onmessage = event => {
      const packet = JSON.parse(event.data)
      const {type,seat,room} = packet
      if (type === 'welcome') {
        sessionStorage.setItem('seat',packet.token)
        if (packet.resumeId) event.currentTarget.send(JSON.stringify({v:1,type:'resumed',resumeId:packet.resumeId}))
        ui.update({room,seat})
      }
      if (type === 'lobby' && window.heldRooms) return window.heldRooms.push(room)
      if (type === 'disconnect') {
        window.disconnect = packet
        ui.update({status:packet})
      }
      if (type === 'load') {
        window.load = packet
        if (window.clientVersion && window.clientVersion !== packet.rosterVersion) {
          return ui.update({room,error:'VERSION'})
        }
      }
      if (type === 'lobby' || type === 'load') ui.update({room})
      if (type === 'error') ui.update({error:packet})
      if (type === 'closed') {
        sessionStorage.removeItem('seat')
        ui.update({room:null})
      }
    }
  }))
}

async function client({browser,server,viewport = {width:1280,height:720}}, query = '', online = false) {
  const page = await browser.newPage({viewport})
  page.setDefaultTimeout(5000)
  await page.goto('http://127.0.0.1:' + server.address().port + '/' + query)
  await page.waitForFunction(() => window.ui)
  if (online) await connect(page)
  return {
    page,
    click: name => page.getByRole('button',{name,exact:true}).click(),
    field: name => page.getByLabel(name,{exact:true}),
    next: () => page.evaluate(() => sent.shift()),
    update: data => page.evaluate(data => ui.update(data),data),
  }
}

async function onlineBrowser(t) {
  const browser = await browserFor(t)
  if (!browser) return
  for (const dir of ['rooms','host']) {
    if (!existsSync(new URL('../' + dir + '/index.mjs', import.meta.url))) return t.skip('Requires A04 and B05')
  }
  const {createDirectory} = await import('../rooms/index.mjs')
  const {createHost} = await import('../host/index.mjs')
  const {rosterVersion} = await import('../roster/index.mjs')
  const {WebSocketServer} = await import('ws')
  const wss = new WebSocketServer({server:browser.server, path:'/ws'})
  // Stop at the load boundary, before both clients acknowledge simulation assets.
  const host = createHost({wss, createDirectory, clubs, rosterVersion})
  t.after(() => { host.close(); wss.close() })
  return {...browser,wss}
}

test('two browser contexts create, recover, join, choose, swap and ready via A04 and B05', async t => {
  const browser = await onlineBrowser(t)
  if (!browser) return
  const a = await client(browser,'',true)
  const b = await client(browser,'',true)
  await a.click('Create Room')
  await a.field('Nickname').fill(' Ada ')
  await a.click('Create Room')
  const code = await a.page.locator('[data-room-code]').textContent()
  assert.match(code,/^[A-HJ-KM-NP-Z2-9]{6}$/)
  assert.ok(await a.page.getByRole('button',{name:'Ready'}).isDisabled())
  await b.click('Join Room')
  await b.field('Nickname').fill('Paz')
  await b.field('Room code').fill('0O1ILX')
  await b.click('Join Room')
  assert.match(await b.page.getByRole('alert').innerText(),/Invalid room code/)
  await b.field('Room code').fill(code === 'AAAAAA' ? 'BBBBBB' : 'AAAAAA')
  await b.click('Join Room')
  await b.page.getByRole('alert').filter({hasText:'expired'}).waitFor()
  assert.equal(await b.field('Nickname').inputValue(),'Paz')
  await b.field('Room code').fill('  ' + code.toLowerCase() + ' ')
  await b.click('Join Room')
  assert.equal(await b.page.locator('[data-room-code]').textContent(),code)
  assert.ok(await b.field('Half duration').isDisabled())
  await a.field('Half duration').selectOption('180')
  await a.field('Your club').selectOption('VGR')
  await b.page.getByRole('heading',{name:/choose different clubs/i}).waitFor()
  await b.field('Your club').selectOption('CBA')
  await a.click('Swap sides')
  await b.click('Accept swap')
  await a.page.getByRole('region',{name:'Away'}).getByLabel('Your club').waitFor()
  assert.ok(await a.field('Half duration').isEnabled())
  assert.ok(await b.field('Half duration').isDisabled())
  await b.click('Ready')
  await b.page.getByRole('button',{name:'Unready'}).waitFor()
  await a.field('Conditions').selectOption('rain')
  await b.page.getByRole('button',{name:'Ready',exact:true}).waitFor()
  await a.click('Ready')
  await b.click('Ready')
  await Promise.all([a,b].map(c => c.page.waitForFunction(() => !!window.load)))
  const load = await a.page.evaluate(() => window.load)
  assert.deepEqual(load,await b.page.evaluate(() => window.load))
  assert.deepEqual(load.room.settings,{...settings,halfSeconds:180,weather:'rain'})
  assert.deepEqual(load.room.seats.map(p=>[p.nickname,p.clubId,p.ready]),[['Paz','CBA',true],['Ada','VGR',true]])
  assert.equal(load.room.phase,'loading')
  for (const c of [a,b]) {
    assert.equal(await c.field('Your club').count(),0)
    await c.update({status:{phase:'countdown',countdown:3}})
    assert.equal(await c.page.locator('[data-count]').innerText(),'3')
  }
})

async function joinPair(browser) {
  const host = await client(browser,'',true)
  await host.click('Create Room')
  await host.field('Nickname').fill('Ada')
  await host.click('Create Room')
  const code = await host.page.locator('[data-room-code]').textContent()
  const guest = await client(browser,'?room='+code,true)
  await guest.field('Nickname').fill('Paz')
  await guest.click('Join Room')
  await guest.page.locator('[data-room-code]').waitFor()
  return {host,guest}
}

test('a stale client keeps Reload after its compatible peer acknowledges loading', async t => {
  const browser = await onlineBrowser(t)
  if (!browser) return
  const {host,guest} = await joinPair(browser)
  await guest.page.evaluate(() => { window.clientVersion = 'stale' })
  await host.click('Ready')
  await guest.click('Ready')
  const reload = guest.page.getByRole('button',{name:'Reload'})
  await reload.waitFor()
  await host.page.waitForFunction(() => !!window.load)
  await host.page.evaluate(() => socket.send(JSON.stringify({v:1,type:'loaded',matchId:window.load.matchId})))
  await guest.page.getByText('Loaded',{exact:true}).waitFor()
  assert.ok(await reload.isVisible())
  assert.match(await guest.page.getByRole('alert').innerText(),/Incompatible game versions/)
  assert.equal(await host.page.getByRole('alert').count(),0)
  await host.click('Change Teams')
  await guest.page.getByRole('button',{name:'Ready',exact:true}).waitFor()
  assert.equal(await reload.count(),0)
})

test('VERSION persists only for the same room and loading match ID', async t => {
  const browser = await browserFor(t)
  if (!browser) return
  const c = await client(browser)
  const {room} = fixture()
  const load = {...room,phase:'loading',matchId:'first'}
  const reload = c.page.getByRole('button',{name:'Reload'})
  await c.update({room:load,seat:0,error:'VERSION'})
  await c.update({room:load,ping:33})
  assert.ok(await reload.isVisible())
  for (const next of [{...load,matchId:'second'},{...load,code:'BBBBBB'},{...load,phase:'lobby'},null]) {
    await c.update({room:load,seat:0,error:'VERSION'})
    await c.update({room:next})
    assert.equal(await reload.count(),0)
    assert.equal(await c.page.getByRole('alert').count(),0)
  }
  await c.update({room,seat:0,error:'VERSION'})
  await c.update({room:load})
  assert.equal(await reload.count(),0)
  const unidentified = {...room,phase:'loading'}
  await c.update({room:unidentified,error:'VERSION'})
  await c.update({room:unidentified})
  assert.equal(await reload.count(),0)
})

test('creator reload after pre-kickoff departure hides sealed invites until Change Teams', async t => {
  const browser = await onlineBrowser(t)
  if (!browser) return
  const firstConnection = once(browser.wss,'connection')
  const creator = await client(browser,'',true)
  const [originalSocket] = await firstConnection
  const guest = await client(browser,'',true)
  const button = name => creator.page.getByRole('button',{name,exact:true})
  const code = creator.page.locator('[data-room-code]')
  await creator.click('Create Room')
  await creator.field('Nickname').fill('Ada')
  await creator.click('Create Room')
  const initial = await code.textContent()
  assert.ok(await button('Copy Invite Link').isVisible())
  await guest.click('Join Room')
  await guest.field('Nickname').fill('Paz')
  await guest.field('Room code').fill(initial)
  await guest.click('Join Room')
  await guest.click('Leave')
  await guest.click('Confirm leave')
  await button('Change Teams').waitFor()

  // Wait for socket release to isolate lobby restoration from resume races.
  const closed = once(originalSocket,'close')
  await creator.page.reload()
  await closed
  await connect(creator.page)
  assert.equal(await code.textContent(),initial)
  assert.equal(await button('Copy Invite Link').count(),0)
  assert.equal(await button('Copy Code').count(),0)
  assert.doesNotMatch(await creator.page.locator('.match').textContent(),/Waiting for/)
  await guest.click('Join Room')
  await guest.field('Nickname').fill('Paz')
  await guest.field('Room code').fill(initial)
  await guest.click('Join Room')
  await guest.page.getByRole('alert').filter({hasText:'expired'}).waitFor()

  await creator.click('Change Teams')
  await button('Copy Invite Link').waitFor()
  assert.ok(await button('Copy Code').isVisible())
  const fresh = await code.textContent()
  assert.notEqual(fresh,initial)
  await creator.page.evaluate(() => {
    Object.defineProperty(navigator.clipboard,'writeText',{value:async url => { window.invite = url }})
  })
  await creator.click('Copy Invite Link')
  assert.equal(await creator.page.evaluate(() => window.invite),new URL(creator.page.url()).origin + '/?room=' + fresh)
  await guest.field('Room code').fill(fresh)
  await guest.click('Join Room')
  assert.equal(await guest.page.locator('[data-room-code]').textContent(),fresh)
})

test('a fresh lobby restores Change Teams for either survivor and resets on room changes', async t => {
  const browser = await browserFor(t)
  if (!browser) return
  const {room} = fixture()
  const fresh = {...room,phase:'lobby',code:'J4HX6F',paired:false,seats:[room.seats[0],null]}
  for (const index of [0,1]) {
    const c = await client(browser)
    const button = name => c.page.getByRole('button',{name,exact:true})
    // The first welcome after reload has no earlier two-seat snapshot.
    const survivor = {...room,phase:'lobby',paired:true,seats:room.seats.map((p,i) => i === index ? p : null)}
    await c.update({room:survivor,seat:index})
    assert.ok(await button('Change Teams').isVisible())
    assert.equal(await button('Copy Code').count(),0)
    assert.doesNotMatch(await c.page.locator('.match').textContent(),/Waiting for/)
    await c.click('Change Teams')
    assert.deepEqual(await c.next(),{v:1,type:'changeTeams'})

    await c.update({room:fresh,seat:0})
    assert.ok(await button('Copy Code').isVisible())
    assert.equal(await button('Change Teams').count(),0)
    await c.update({room:{...room,phase:'lobby',paired:true},seat:index})
    assert.ok(await button('Ready').isEnabled())
    assert.equal(await button('Change Teams').count(),0)
    await c.update({room:survivor})
    assert.ok(await button('Change Teams').isVisible())
    await c.update({room:null,seat:null})
    assert.ok(await button('Create Room').isVisible())
    await c.update({room:{...fresh,code:room.code},seat:0})
    assert.ok(await button('Copy Code').isVisible())
    assert.equal(await button('Change Teams').count(),0)
  }
})

for (const first of ['duration','weather']) {
  test('rapid settings edits survive delayed host echoes, ' + first + ' first', async t => {
    const browser = await onlineBrowser(t)
    if (!browser) return
    const host = await client(browser,'',true)
    const guest = await client(browser,'',true)
    await host.click('Create Room')
    await host.field('Nickname').fill('Ada')
    await host.click('Create Room')
    const code = await host.page.locator('[data-room-code]').textContent()
    await guest.click('Join Room')
    await guest.field('Nickname').fill('Paz')
    await guest.field('Room code').fill(code)
    await guest.click('Join Room')
    await guest.click('Ready')
    await host.page.locator('.team').last().getByText('Ready',{exact:true}).waitFor()

    // Let the server process both edits before the creator sees either reply.
    await host.page.evaluate(() => { window.heldRooms = [] })
    const edits = [['Half duration','180'],['Conditions','rain']]
    if (first === 'weather') edits.reverse()
    for (const [label,value] of edits) await host.field(label).selectOption(value)
    await host.page.waitForFunction(() => window.heldRooms.length === 2)
    const replies = await host.page.evaluate(() => window.heldRooms)
    assert.deepEqual(replies[1].settings,{...settings,halfSeconds:180,weather:'rain'})
    for (const room of replies) {
      assert.deepEqual(room.seats.map(p => p.ready),[false,false])
      await host.update({room})
    }
    for (const c of [host,guest]) {
      await c.page.waitForFunction(() => document.querySelector('[name=halfSeconds]').value === '180' &&
        document.querySelector('[name=weather]').value === 'rain')
      assert.equal(await c.field('Stadium').inputValue(),'Harbour')
      assert.ok(await c.page.getByRole('button',{name:'Ready',exact:true}).isEnabled())
    }
  })
}

test('fixed Stadium preserves readiness and canonical settings in rooms and practice', async t => {
  const browser = await browserFor(t)
  if (!browser) return
  const c = await client(browser)
  const stadium = c.field('Stadium')
  const checkVenue = async () => {
    assert.ok(await stadium.isVisible())
    assert.ok(await stadium.isDisabled())
    assert.deepEqual(await stadium.locator('option').allTextContents(),['Harbour'])
    // A restored field may try to select a venue that is no longer available.
    await stadium.evaluate((field,old) => {
      field.value = old
      field.dispatchEvent(new Event('change',{bubbles:true}))
    },clubs[0].stadium)
    assert.equal(await stadium.inputValue(),'Harbour')
    assert.equal(await c.next(),undefined)
  }
  await c.click('Practice')
  await checkVenue()
  await c.click('Start Practice')
  assert.deepEqual(await c.page.evaluate(()=>result.settings),settings)
  await c.field('Practice mode').selectOption('offline')
  await c.field('Conditions').selectOption('rain')
  await c.field('Half duration').selectOption('180')
  await c.field('Rules').selectOption('true')
  await c.click('Start Practice')
  assert.deepEqual(await c.page.evaluate(()=>result.settings),
    {...settings,weather:'rain',halfSeconds:180,knockout:true})

  const {room} = fixture()
  room.settings = {...settings,stadium:clubs[1].stadium}
  room.seats[1].ready = true
  for (const seat of [1,0]) {
    await c.update({room:{...room,hostSeat:0},seat})
    await checkVenue()
    assert.equal(await c.field('Conditions').isDisabled(),seat === 1)
    assert.equal(await c.page.locator('.team').last().locator('.accent').textContent(),'Ready')
  }
  await c.field('Half duration').selectOption('180')
  await c.field('Conditions').selectOption('rain')
  await c.field('Rules').selectOption('true')
  for (const patch of [{halfSeconds:180},{weather:'rain'},{knockout:true}]) {
    assert.deepEqual(await c.next(),{v:1,type:'settings',settings:patch})
  }
})

test('invite, recovery messages, local options, visibility and disposal', async t => {
  const browser = await browserFor(t)
  if (!browser) return
  const c = await client(browser,'?room=k7m4px')
  assert.equal(await c.field('Room code').inputValue(),'K7M4PX')
  for (const code of ['ROOM_FULL','VERSION_MISMATCH','RATE_LIMITED','SERVER_UNAVAILABLE']) {
    await c.update({error:{code}})
    assert.ok(await c.page.getByRole('alert').isVisible())
  }
  await c.click('Back')
  await c.click('Practice')
  await c.field('Practice mode').selectOption('offline')
  await c.field('Home club').selectOption(clubs.at(-1).id)
  await c.field('Rules').selectOption('true')
  await c.click('Start Practice')
  assert.deepEqual(await c.page.evaluate(()=>window.result), {
    clubs:[clubs.at(-1).id,'VGR'],mode:'offline',settings:{...settings,knockout:true},
  })
  assert.equal(await c.next(),undefined)
  await c.page.evaluate(()=>ui.setVisible(false))
  assert.ok(await c.page.locator('.fifos-lobby').isHidden())
  await c.page.evaluate(()=>ui.dispose())
  assert.equal(await c.page.locator('.fifos-lobby').count(),0)
})

test('B05 disconnect keeps the original deadline on a delayed browser restore despite clock skew', async t => {
  const browser = await onlineBrowser(t)
  if (!browser) return
  const {host,guest} = await joinPair(browser)
  const count = host.page.locator('[data-count]')
  let now = Date.now()
  t.mock.method(Date,'now',() => now)
  await host.page.clock.setFixedTime(new Date(now+60000))
  await guest.page.close()
  await host.page.getByText('Disconnected',{exact:true}).waitFor()
  assert.equal(await count.textContent(),'45s')
  const first = await host.page.evaluate(() => window.disconnect)
  assert.equal(first.until-first.serverTime,45000)
  const closed = once([...browser.wss.clients][0],'close')
  await host.page.reload()
  await closed
  now += 42000
  await host.page.clock.setFixedTime(new Date(now-60000))
  await connect(host.page)
  await host.page.waitForFunction(() => !!window.disconnect)
  const restored = await host.page.evaluate(() => window.disconnect)
  assert.equal(restored.until,first.until)
  assert.equal(restored.until-restored.serverTime,3000)
  assert.equal(await count.textContent(),'3s')
})

test('peer and retry countdowns survive repeats and wall clock jumps, then reset on fresh rooms', async t => {
  const browser = await browserFor(t)
  if (!browser) return
  const now = 1700000000000
  for (const skew of [-60000,60000]) {
    const c = await client(browser)
    const clock = c.page.clock
    await clock.install({time:new Date(now+skew-10000)})
    await clock.pauseAt(new Date(now+skew))
    const count = c.page.locator('[data-count]')
    const {room} = fixture()
    room.seats[1].connected = false
    const status = {type:'disconnect',seat:1,serverTime:now,until:now+45000}
    await c.update({room,seat:0,status})
    assert.equal(await count.textContent(),'45s')
    await clock.fastForward(42000)
    await c.update({room})
    assert.equal(await count.textContent(),'3s')
    await c.update({status})
    assert.equal(await count.textContent(),'3s')
    await clock.setSystemTime(new Date(now-skew))
    await c.update({room})
    assert.equal(await count.textContent(),'3s')

    const retry = {phase:'reconnecting',until:now-skew+17500}
    await c.update({status:retry})
    assert.equal(await count.textContent(),'18s')
    await clock.fastForward(5000)
    await c.update({status:retry})
    assert.equal(await count.textContent(),'13s')
    await c.update({status})
    assert.equal(await count.textContent(),'13s')
    await c.update({room:fixture().room})
    assert.equal(await count.textContent(),'')
    await c.update({room,status:{...status,serverTime:now+44999}})
    assert.equal(await count.textContent(),'1s')
    await clock.fastForward(5)
    assert.equal(await count.textContent(),'')
    await c.update({room:{...room,code:'BBBBBB'},seat:0,status})
    assert.equal(await count.textContent(),'45s')
    await c.update({room:null})
    await c.update({room:fixture().room,seat:0})
    assert.equal(await count.textContent(),'')
  }
})

test('local retries mask both stale seats until a fresh room arrives for host or guest', async t => {
  const browser = await browserFor(t)
  if (!browser) return
  const c = await client(browser)
  const now = 1700000000000
  await c.page.clock.setFixedTime(new Date(now))
  const labels = () => c.page.locator('.team .player span:last-child').allTextContents()
  const connection = c.page.locator('[data-connection]')
  for (const seat of [0,1]) {
    const room = {...fixture().room,phase:'live',hostSeat:0,matchId:'live'}
    room.seats.forEach(p => { p.ready = true })
    await c.update({room,seat,ping:33})
    assert.deepEqual(await labels(),['Connected','Connected'])
    await c.update({status:{phase:'reconnecting',until:now+37500}})
    const expected = seat === 0 ? ['Reconnecting…','Unknown'] : ['Unknown','Reconnecting…']
    assert.deepEqual(await labels(),expected)
    assert.equal(await connection.textContent(),'Reconnecting…')
    assert.equal(await c.page.locator('[data-count]').textContent(),'38s')
    assert.equal(await c.page.locator('.player .accent').count(),0)
    await c.update({ping:18})
    await c.update({status:'Connected'})
    assert.deepEqual(await labels(),expected)
    assert.equal(await connection.textContent(),'Reconnecting…')

    await c.update({room,seat})
    assert.deepEqual(await labels(),['Connected','Connected'])
    assert.equal(await c.page.locator('[data-count]').textContent(),'')
    assert.match(await connection.textContent(),/^Connected/)
    room.seats[1-seat].connected = false
    await c.update({room,status:{type:'disconnect',seat:1-seat,until:now+42500,serverTime:now}})
    assert.deepEqual(await labels(),seat === 0 ? ['Connected','Disconnected'] : ['Disconnected','Connected'])
    assert.equal(await c.page.locator('[data-count]').textContent(),'43s')
    await c.update({room:fixture().room})
    assert.deepEqual(await labels(),['Choosing','Choosing'])
  }
})

test('recovery reveals the timer once after Ready, masks the HUD and respects later scrolling', async t => {
  const browser = await browserFor(t)
  if (!browser) return
  for (const viewport of [{width:480,height:270},{width:1280,height:720}]) {
    const c = await client({...browser,viewport})
    const shell = c.page.locator('.fifos-lobby')
    const scroll = () => shell.evaluate(el => el.scrollTop)
    const background = () => shell.evaluate(el => getComputedStyle(el).backgroundColor)
    const visible = show => c.page.evaluate(show => ui.setVisible(show),show)
    const compact = viewport.width === 480
    const {room} = fixture()
    await c.update({room,seat:1})
    const normal = await background()
    await shell.evaluate(el => { el.scrollTop = el.scrollHeight })
    if (compact) assert.ok(await scroll() > 0)
    await c.click('Ready')
    assert.deepEqual(await c.next(),{v:1,type:'ready',ready:true})
    room.seats.forEach(p => { p.ready = true })
    await c.update({room:{...room,phase:'countdown'}})
    await visible(false)
    room.phase = 'live'
    await c.update({room})

    const recover = async () => {
      // The recovery status arrives while the lobby has no layout.
      const status = {phase:'reconnecting',until:Date.now()+45000}
      await c.update({status})
      await visible(true)
      const timer = c.page.locator('[data-count]')
      const box = await timer.boundingBox()
      assert.equal(await scroll(),0)
      assert.ok(box && box.y >= 0 && box.y + box.height <= viewport.height)
      assert.match(await background(),/^rgb\(/)
      if (compact) {
        await shell.evaluate(el => { el.scrollTop = 120 })
        const count = await timer.textContent()
        await c.update({status})
        await visible(true)
        await c.page.waitForFunction(old => document.querySelector('[data-count]').textContent !== old,count)
        assert.equal(await scroll(),120)
      }
    }
    await recover()
    await c.update({room})
    assert.equal(await background(),normal)
    await visible(false)
    await recover()
    await c.click('Leave')
    await c.click('Confirm leave')
    assert.deepEqual(await c.next(),{v:1,type:'leave'})
    await c.update({room:null,seat:null,status:''})
    assert.equal(await background(),normal)
    assert.ok(await c.page.getByRole('button',{name:'Create Room'}).isVisible())
  }
})

test('private invite, lineup, disconnect, forfeit and confirmed leave controls', async t => {
  const browser = await browserFor(t)
  if (!browser) return
  const c = await client(browser,'?token=not-for-sharing#private')
  await c.page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {value:async value => { window.copied = value }})
  })
  const {room} = fixture()
  await c.update({room:{...room,seats:[room.seats[0],null]},seat:0})
  await c.click('Copy Invite Link')
  assert.equal(await c.page.evaluate(()=>window.copied),new URL(c.page.url()).origin + '/?room=K7M4PX')
  await c.click('Copy Code')
  assert.equal(await c.page.evaluate(()=>window.copied),'K7M4PX')
  await c.update({room})
  await c.click('Lineup')
  assert.equal(await c.page.evaluate(()=>window.editor),true)
  await c.update({room:{...room,phase:'live'},status:{type:'disconnect',seat:1,until:46000,serverTime:1000}})
  assert.match(await c.page.locator('[data-count]').textContent(),/^4[45]s$/)
  assert.equal(await c.page.locator('[data-action=forfeit]').count(),0)
  await c.update({room:{...room,phase:'forfeit',seats:[room.seats[0],null]}})
  await c.click('Claim forfeit win')
  assert.deepEqual(await c.next(),{v:1,type:'forfeit'})
  await c.click('Change Teams')
  assert.deepEqual(await c.next(),{v:1,type:'changeTeams'})
  await c.update({room:{...room,phase:'fulltime'}})
  await c.click('Rematch')
  assert.deepEqual(await c.next(),{v:1,type:'rematch'})
  await c.click('Leave')
  await c.click('Stay')
  assert.equal(await c.next(),undefined)
  await c.click('Leave')
  await c.click('Confirm leave')
  assert.deepEqual(await c.next(),{v:1,type:'leave'})
  await c.update({room:null})
  assert.ok(await c.page.getByRole('button',{name:'Create Room'}).isVisible())
})

test('only online fulltime reserves an empty HUD slot and never infers a result', () => {
  const model = fixture()
  for (const phase of ['lobby','loading','live','paused','forfeit']) {
    assert.doesNotMatch(view({...model,phase}), /data-match-summary/)
  }
  const practice = {clubs:['CBA','VGR'], settings, mode:'offline'}
  assert.doesNotMatch(view({clubs,screen:'practice',practice,phase:'fulltime'}), /data-match-summary/)
  const html = view({...model,phase:'fulltime'})
  assert.match(html, /<section data-match-summary[^>]*><\/section>/)
  assert.doesNotMatch(html, /class="duel"|0\s*[-–:]\s*0/)
})

test('fulltime votes retain the HUD, scroll and focus on small screens until the match changes', async t => {
  const browser = await browserFor(t)
  if (!browser) return
  const c = await client(browser)
  const {page} = c
  const room = {...fixture().room,phase:'fulltime',matchId:'first'}
  const slot = page.locator('[data-match-summary]')
  await c.update({room,seat:0})
  assert.equal(await slot.innerHTML(),'')
  // C14 owns the contents. Use a tall report with a focusable control.
  await slot.evaluate(root => {
    window.originalSummary = root
    root.innerHTML = '<strong>CBA 2 – 1 VGR</strong><div style="height:180px"></div>' +
      '<button data-action="leave">Match events</button><div style="height:900px"></div>'
  })
  const inViewport = element => {
    const rect = element.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= innerWidth &&
      rect.top >= 0 && rect.bottom <= innerHeight
  }
  for (const [width,height] of [[320,480],[568,320]]) {
    await page.setViewportSize({width,height})
    await slot.evaluate(root => { root.scrollTop = 0 })
    assert.ok(await slot.locator('strong').evaluate(inViewport))
    await slot.getByRole('button').click()
    assert.equal(await c.next(),undefined)
    await slot.evaluate(root => { root.scrollTop = 180 })
    room.seats[1].rematch = true
    await c.update({room,status:{phase:'fulltime',score:[2,1]},ping:77})
    await c.update({status:'Connected'})
    assert.equal(await page.getByText('2 – 1').count(),1)
    assert.match(await page.locator('h1').textContent(),/Rematch requested/)
    assert.ok(await slot.evaluate(root => root === window.originalSummary &&
      root.scrollTop === 180 && document.activeElement === root.querySelector('button')))
    for (const name of ['Leave','Change Teams','Rematch']) {
      assert.ok(await page.getByRole('button',{name,exact:true}).evaluate(inViewport),name)
    }
    await c.click('Rematch')
    assert.deepEqual(await c.next(),{v:1,type:'rematch'})
    await slot.getByRole('button').focus()
    room.seats[0].rematch = true
    await c.update({room})
    assert.ok(await page.getByRole('button',{name:'Rematch requested'}).isDisabled())
    assert.ok(await slot.evaluate(root => root === window.originalSummary &&
      root.scrollTop === 180 && document.activeElement === root.querySelector('button')))
    room.seats.forEach(p => { p.rematch = false })
    await c.update({room})
  }
  await c.update({room:{...room,matchId:'second'}})
  assert.equal(await slot.innerHTML(),'')
  assert.ok(await page.evaluate(() => !window.originalSummary.isConnected))
  await c.update({room:{...room,phase:'lobby'}})
  assert.equal(await slot.count(),0)
  assert.ok(await page.locator('.duel').isVisible())
})
