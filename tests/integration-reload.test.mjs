import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'

const url = process.env.FIFOS_QA_URL
if (url) assert.ok(['127.0.0.1','localhost','[::1]'].includes(new URL(url).hostname))

async function until(condition) {
  for (let i=0; i<300; i++) {
    if (condition()) return
    await sleep(50)
  }
  assert.fail('Timed out waiting for '+condition)
}

const button = (page,name) => page.getByRole('button',{name,exact:true}).click()
async function start(home,away) {
  await Promise.all([home.goto(url),away.goto(url)])
  await button(home,'Create Room')
  await home.getByLabel('Nickname').fill('Nora')
  await button(home,'Create Room')
  await button(away,'Join Room')
  await away.getByLabel('Room code').fill((await home.locator('[data-room-code]').innerText()).trim())
  await away.getByLabel('Nickname').fill('Leo')
  await button(away,'Join Room')
  await button(home,'Ready')
  await button(away,'Ready')
}

test('resumed browser restores pitch controls after dialogs and a multi-second stall', {
  skip: !url && 'Requires the loopback FIFOS_QA_URL', timeout: 45000
}, async t => {
  const { chromium } = await import('playwright')
  const browser = await chromium.launch({executablePath:process.env.FIFOS_QA_CHROMIUM})
  t.after(() => browser.close())
  const home = await browser.newPage()
  const away = await browser.newPage()
  // Send ordered cancellation edges just before reload. Closing in the same
  // task leaves validated but unconsumed input on the real host.
  await home.addInitScript(() => {
    window.WebSocket = class extends WebSocket {
      send(data) {
        const {command} = JSON.parse(data)
        if (command) {
          window.disconnectWithQueue = () => {
            for (let i=1;i<=5;i++) {
              const cancel = {...command,action:'cancel',edge:'press',held:0,seq:command.seq+i}
              super.send(JSON.stringify({v:1,type:'input',command:cancel}))
            }
            this.close()
            location.reload()
          }
        }
        super.send(data)
      }
    }
  })
  let restored, firstAfterRestore
  const errors = []
  let sent = -1, floor = -1, postProbe, probeReceived = false
  let release, matchId, resumes = 0, ack = -1, move, peerTick = 0, stallTick
  for (const page of [home,away]) {
    page.on('websocket',socket => {
      socket.on('framereceived',({payload}) => {
        const msg = JSON.parse(payload)
        if (msg.type === 'error') errors.push(msg.code)
        if (page === away) {
          peerTick = msg.state?.tick ?? msg.tick ?? peerTick
        } else {
          if (msg.type === 'welcome') resumes++
          if (stallTick && msg.type === 'pong' && !Number.isInteger(msg.time)) probeReceived = true
          if (msg.type === 'snapshot') {
            matchId = msg.state.matchId
            if (resumes===2) restored ??= {ack:msg.ack,inputSeq:msg.inputSeq}
          }
          if (msg.ack != null) ack = msg.ack
        }
      })
      if (page === home) socket.on('framesent',({payload}) => {
        const {command} = JSON.parse(payload)
        if (command?.edge === 'release') release = command
        if (!command) return
        sent = command.seq
        if (restored) firstAfterRestore ??= command
        if (probeReceived) postProbe ??= command
        // Model a delayed observer of an already-transmitted command.
        if (command.move.x > .5) setTimeout(() => {
          if (command.seq > floor) move ??= command
        },65)
      })
    })
  }
  await start(home,away)
  await until(() => matchId && ack >= 0)
  const id = matchId
  // Check pass release at the human kickoff. During reload the AI takes
  // over, so possession can change and correctly cancel a charged pass.
  await button(home,'Lineup')
  await home.getByRole('dialog').waitFor()
  await home.keyboard.press('KeyJ',{delay:120})
  await home.keyboard.press('Escape')
  await home.getByRole('dialog').waitFor({state:'hidden'})
  t.diagnostic('Focus after lineup dismissal '+await home.evaluate(() => document.activeElement.id))
  await home.locator('#field:focus').waitFor()
  assert.equal(release,undefined)
  await home.keyboard.press('KeyJ',{delay:200})
  await until(() => release && ack >= release.seq)
  assert.equal(release.action,'pass')
  await Promise.all([home.waitForEvent('load'),home.evaluate(() => window.disconnectWithQueue())])
  await home.locator('#tools').waitFor()
  assert.equal(resumes,2)
  assert.equal(matchId,id)
  await until(() => firstAfterRestore && ack >= firstAfterRestore.seq)
  t.diagnostic(JSON.stringify({restored,firstSeq:firstAfterRestore.seq}))
  assert.ok(restored.inputSeq>restored.ack)
  assert.equal(firstAfterRestore.seq,restored.inputSeq+1)
  assert.equal(firstAfterRestore.action,'none')
  await button(home,'Menu')
  await button(home,'Settings')
  await home.getByLabel('Zoom').focus()
  await home.keyboard.press('ArrowRight')
  assert.equal(await home.getByLabel('Zoom').inputValue(),'1.05')
  await button(home,'Done')
  await home.locator('#field:focus').waitFor()
  await button(home,'Menu')
  await button(home,'Controls')
  await button(home,'Done')
  await home.locator('#field:focus').waitFor()
  for (const [panel,exit] of [
    ['Menu','Back'],['Menu','Escape'],['Menu','Pause vote'],
    ['Lineup','Close team management'],['Lineup','Escape']
  ]) {
    await button(home,panel)
    await home.getByRole('dialog').waitFor()
    if (exit === 'Escape') await home.keyboard.press(exit)
    else await button(home,exit)
    await home.locator('#field:focus').waitFor()
    floor = Math.max(sent,ack)
    move = null
    await home.keyboard.press('KeyD',{delay:300})
    await until(() => move && ack >= move.seq)
    t.diagnostic(panel+' / '+exit+' movement acknowledged '+move.seq)
  }
  stallTick = peerTick
  const before = ack
  // Block the renderer only. The actual host and the other seat keep playing.
  await home.evaluate(() => {
    const end = performance.now()+2650
    while (performance.now() < end) {}
  })
  await until(() => peerTick > stallTick+120 && postProbe && ack >= postProbe.seq)
  assert.ok(postProbe.seq > before)
  assert.ok(postProbe.tick > stallTick+120)
  floor = Math.max(sent,ack)
  move = null
  await home.keyboard.down('KeyD')
  await until(() => move && ack >= move.seq)
  await home.keyboard.up('KeyD')
  t.diagnostic(JSON.stringify({stallTick,peerTick,moveTick:move.tick,ack,errors}))
  assert.ok(move.seq > floor)
  assert.equal(move.matchId,id)
  assert.ok(move.tick > stallTick+120)
  assert.deepEqual(errors,[])
})

test('compact full time allows immediate rematch despite a late input', {
  skip: !url && 'Requires the loopback FIFOS_QA_URL', timeout: 60000
}, async t => {
  const { chromium } = await import('playwright')
  const browser = await chromium.launch({executablePath:process.env.FIFOS_QA_CHROMIUM})
  t.after(() => browser.close())
  const pages = await Promise.all([browser.newPage(),browser.newPage()])
  const initial = new Map(), errors = []
  const fulltime = [], matches = []
  let phase, period, finished
  for (const [seat,page] of pages.entries()) {
    let view, livePeriod, nextPress = 0, pressing = false
    // Loopback only. Exercise the real protocol with short halves and deliver
    // a final gameplay packet late to provoke an actual NOT_PLAYING response.
    await page.addInitScript(() => {
      window.WebSocket = class extends WebSocket {
        constructor(...args) {
          super(...args)
          this.addEventListener('message',({data}) => {
            const msg = JSON.parse(data)
            if (msg.type === 'welcome' && msg.seat === 0 && msg.room.phase === 'lobby') {
              super.send(JSON.stringify({v:1,type:'settings',settings:{halfSeconds:9}}))
            }
            if (msg.state?.phase === 'fulltime' && this.lastInput) super.send(this.lastInput)
          })
        }
        send(data) {
          if (JSON.parse(data).type === 'input') this.lastInput = data
          super.send(data)
        }
      }
    })
    page.on('websocket',socket => socket.on('framereceived',({payload}) => {
      const msg = JSON.parse(payload)
      if (msg.type === 'error') errors.push(msg.code)
      if (msg.state) {
        if (view?.matchId !== msg.state.matchId) {
          livePeriod = undefined
          nextPress = 0
        }
        view = msg.state
      } else if (msg.patch && view?.matchId === msg.matchId) {
        Object.assign(view,msg.patch)
      } else return
      // Leave both opening kickoffs to the focus checks below. During play
      // an incidental free kick can wait indefinitely for the human taker.
      if (view.phase === 'live') livePeriod = view.period
      const r = view.restart
      if (livePeriod === view.period && ['restart','kickoff'].includes(view.phase) &&
          r?.team === seat && r.kind !== 'drop' && r.takerId && view.selected[seat] === r.takerId &&
          view.tick >= r.preparedTick + 30 && view.tick >= nextPress && !pressing) {
        t.diagnostic(`Seed ${view.seed} tick ${view.tick} seat ${seat} taking ${r.kind} with ${r.takerId}`)
        nextPress = view.tick + 60
        pressing = true
        page.keyboard.press('KeyJ',{delay:200}).catch(error => errors.push(error.message))
          .finally(() => { pressing = false })
      }
      matches[seat] = view.matchId
      if (view.phase === 'fulltime') fulltime[seat] = view.tick
      if (seat !== 0) return
      phase = view.phase
      period = view.period
      if (msg.state && !initial.has(view.matchId)) initial.set(view.matchId,view.stats)
      if (phase === 'fulltime') finished ??= performance.now()
    }))
  }
  await start(...pages)
  await until(() => phase === 'kickoff')
  await pages[0].locator('#first').filter({hasText:'Kick-off'}).waitFor()
  await pages[0].keyboard.press('KeyJ',{delay:200})
  await until(() => phase === 'live')
  await pages[1].locator('#tools').waitFor()
  await pages[1].locator('#clock').waitFor()
  await until(() => phase === 'halftime')
  await button(pages[1],'Lineup')
  await pages[1].keyboard.press('Escape')
  await pages[1].locator('#field:focus').waitFor()
  await until(() => phase === 'kickoff' && period === 2)
  // Wait for the kicking seat to display its own restart. The other
  // socket can see the transition while the away renderer is still at HT.
  await pages[1].locator('#first').filter({hasText:'Kick-off'}).waitFor()
  await pages[1].keyboard.press('KeyJ',{delay:200})
  await until(() => phase === 'live')
  await Promise.all(pages.map(page => page.setViewportSize({width:480,height:270})))
  await Promise.all(pages.map(async page => {
    const rematch = page.getByRole('button',{name:'Rematch',exact:true})
    await rematch.waitFor()
    await until(() => errors.length >= 2)
    assert.equal(await page.locator('#notice').innerText(),'')
    assert.ok(await rematch.evaluate(btn => {
      const r = btn.getBoundingClientRect()
      return btn.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
    }))
    await rematch.click({timeout:2000})
  }))
  const elapsed = Math.round(performance.now()-finished)
  t.diagnostic('Both compact rematch votes submitted within '+elapsed+' ms')
  assert.ok(elapsed < 3500)
  assert.ok(errors.every(code => code === 'NOT_PLAYING'))
  assert.ok(fulltime[0] > 0)
  assert.equal(fulltime[1],fulltime[0])
  await until(() => initial.size === 2 && matches[0] === matches[1])
  for (const stats of initial.values()) {
    assert.ok(stats.every(team => Object.values(team).every(n => n === 0)))
  }
})

test('stale probes keep a physical charge only across continuous control', {
  skip: !url && 'Requires the loopback FIFOS_QA_URL', timeout: 45000
}, async t => {
  const { chromium } = await import('playwright')
  const browser = await chromium.launch({executablePath:process.env.FIFOS_QA_CHROMIUM,
    args:['--disable-webgl']})
  t.after(() => browser.close())
  const home = await browser.newPage()
  const away = await browser.newPage()
  const errors = []
  function observe(page) {
    const trace = {commands:[],fresh:[],probes:0,ack:-1,kicks:new Set()}
    let waiting = false, pong = false
    page.on('pageerror',error=>errors.push(error.message))
    page.on('websocket',socket=>{
      socket.on('framesent',({payload})=>{
        const msg = JSON.parse(payload)
        if (msg.type === 'ping' && !Number.isInteger(msg.time)) {
          trace.probes++
          waiting = true
          pong = false
        }
        if (msg.command) {
          if (waiting) errors.push('input before fresh snapshot')
          trace.commands.push(msg.command)
        }
      })
      socket.on('framereceived',({payload})=>{
        const msg = JSON.parse(payload)
        if (msg.type === 'error') errors.push(msg.code)
        if (msg.type === 'pong' && !Number.isInteger(msg.time)) pong = true
        if (msg.ack == null) return
        trace.ack = msg.ack
        const update = msg.state ?? msg.patch
        trace.phase = update.phase ?? trace.phase
        // The AI may play the next pass before the other browser recovers.
        if (update.restart?.kind === 'kickoff') trace.taker = update.restart.takerId
        for (const e of update.events ?? []) {
          if (e.type === 'kick' && e.playerId === trace.taker) trace.kicks.add(e.id)
        }
        if (waiting && pong) {
          waiting = false
          trace.fresh.push(trace.commands.length)
        }
      })
    })
    return trace
  }
  const a = observe(home), b = observe(away)
  await start(home,away)
  await until(()=>a.ack>0 && b.ack>0)
  async function charge(page,trace) {
    const start = trace.commands.length
    await page.keyboard.down('KeyJ')
    await until(()=>trace.commands.slice(start).some(c=>c.edge==='press' && c.seq<=trace.ack))
    return start
  }
  function stall(page) {
    return page.evaluate(()=>{
      const end = performance.now()+1750
      while (performance.now()<end) {}
    })
  }
  async function recover(trace,n) {
    await until(()=>trace.fresh.length>n && trace.commands[trace.fresh[n]]?.seq<=trace.ack)
    return trace.commands[trace.fresh[n]]
  }
  // Release while blocked. Chromium can deliver the keyup after the backlog.
  const first = await charge(home,a)
  await Promise.all([stall(home), sleep(350).then(()=>home.keyboard.up('KeyJ'))])
  assert.equal((await recover(a,0)).action,'cancel')
  assert.equal(a.commands.slice(first).filter(c=>c.edge==='release').length,0)
  assert.equal(a.phase,'kickoff')
  // Only release the next charge after the fresh hold has been consumed.
  const second = await charge(home,a)
  await stall(home)
  const resumed = await recover(a,1)
  assert.equal(resumed.action,'pass')
  assert.equal(resumed.edge,'hold')
  assert.ok(resumed.held>1.3)
  // Away also holds J, but loses the kickoff context while blocked.
  const defending = await charge(away,b)
  await Promise.all([stall(away),sleep(300).then(()=>home.keyboard.up('KeyJ'))])
  assert.equal((await recover(b,0)).action,'cancel')
  await away.keyboard.up('KeyJ')
  await until(()=>a.phase==='live' && a.kicks.size>0 && b.ack>b.commands[b.fresh[0]].seq+2)
  const action = a.commands.slice(second)
  assert.equal(action.filter(c=>c.edge==='press').length,1)
  assert.equal(action.filter(c=>c.edge==='release').length,1)
  assert.equal(a.kicks.size,1)
  assert.equal(b.commands.slice(defending).filter(c=>c.edge==='release').length,0)
  for (const [trace,expected] of [[a,2],[b,1]]) {
    assert.equal(trace.probes,expected)
    assert.equal(trace.commands.filter(c=>c.action==='cancel').length,1)
  }
  assert.deepEqual(errors,[])
  t.diagnostic(JSON.stringify({hold:resumed.held,kicks:a.kicks.size,errors}))
})
