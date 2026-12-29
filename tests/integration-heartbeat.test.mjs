import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { WebSocket } from 'ws'
import { createRecovery } from '../recovery/index.mjs'
import { start } from '../server.mjs'

async function waitFor(read, label, timeout=6000) {
  const end = Date.now()+timeout
  do {
    const value = read()
    if (value) return value
    await sleep(25)
  } while (Date.now() < end)
  assert.fail('Timed out waiting for '+label)
}

async function pair(t, url, paused) {
  const dial = async (autoPong=true) => {
    const ws = new WebSocket(url,{autoPong})
    t.after(() => ws.terminate())
    const packets = []
    let probes = 0
    ws.on('ping',() => probes++)
    ws.on('message',data => packets.push({...JSON.parse(data),at:Date.now()}))
    await once(ws,'open')
    return {
      ws, packets, probes:()=>probes,
      send:(type,data) => ws.send(JSON.stringify({v:1,type,...data})),
      next:(type,check=()=>true) => waitFor(()=>packets.find(m=>m.type===type && check(m)),type)
    }
  }
  const survivor = await dial()
  const lost = await dial(false) // No close frame, no application traffic, no pong.
  const opened = Date.now()
  survivor.send('create',{nickname:'Home'})
  const {room:{code}} = await survivor.next('welcome')
  lost.send('join',{code,nickname:'Away'})
  const welcome = await lost.next('welcome')
  let frozen
  if (paused) {
    for (const p of [survivor,lost]) p.send('ready',{ready:true})
    const {matchId} = await survivor.next('load')
    for (const p of [survivor,lost]) p.send('loaded',{matchId})
    const {state} = await survivor.next('snapshot',m=>m.state.phase==='kickoff')
    survivor.send('input',{command:{matchId,tick:state.tick,seq:1,action:'pass',edge:'release',
      held:.2,move:{x:0,z:0},aim:{x:0,z:0},assist:.5,sprint:false,shield:false}})
    await survivor.next('snapshot',m=>m.state.phase==='live')
    for (const p of [survivor,lost]) p.send('pause')
    await survivor.next('lobby',m=>m.room.phase==='paused')
    const last = survivor.packets.findLast(m=>m.state || m.patch)
    frozen = {matchId,tick:last.tick ?? last.state.tick,clock:(last.state ?? last.patch).clock,
      index:survivor.packets.length}
  }

  // The client noticed the loss first. Run the real retry schedule on a
  // new connection while the old one is still present on the server.
  const replacement = await dial()
  const statuses = []
  const recovery = createRecovery({
    send:msg=>replacement.ws.send(JSON.stringify(msg)),
    connect:()=>assert.fail('The replacement transport must stay open'),
    onStatus:s=>statuses.push(s)
  })
  t.after(recovery.dispose)
  replacement.ws.on('message',data=>recovery.receive(JSON.parse(data)))
  recovery.receive(welcome)
  recovery.onClose()
  recovery.onOpen()
  const deadline = statuses.find(s=>s.type==='reconnecting').until
  await replacement.next('error',m=>m.code==='ALREADY_CONNECTED')
  const loss = await waitFor(()=>survivor.packets.find(m=>m.type==='disconnect'),'silent socket retirement',24000)
  assert.equal(loss.seat,1)
  assert.ok(lost.probes()>0 && survivor.probes()>0)
  assert.ok(loss.at-opened<24000)
  assert.ok(Math.abs(loss.until-loss.at-45000)<1000)
  const restored = await replacement.next('welcome')
  assert.ok(restored.at<deadline && restored.token!==welcome.token)
  assert.equal(restored.seat,1)
  assert.equal(restored.room.code,code)
  assert.ok(restored.room.seats.every(p=>p.connected))
  assert.equal(lost.ws.readyState,WebSocket.CLOSED)
  assert.equal(survivor.ws.readyState,WebSocket.OPEN)
  if (paused) {
    // Disconnect unpauses with a full baseline. There can be at most two
    // unreplicated ticks between the last 20 Hz frame and the pause.
    const resumed = survivor.packets.slice(frozen.index).find(m=>m.state || m.patch)
    assert.ok(Math.abs(resumed.at-loss.at)<1000)
    assert.ok(resumed.state.tick>=frozen.tick && resumed.state.tick<=frozen.tick+2)
    assert.ok(resumed.state.clock>=frozen.clock && resumed.state.clock<=frozen.clock+.25)
    const {state} = await replacement.next('snapshot')
    assert.equal(state.matchId,frozen.matchId)
    assert.ok(state.tick>=resumed.state.tick)
    await survivor.next('delta',m=>m.tick>state.tick)
    t.diagnostic(JSON.stringify({lastTick:frozen.tick,unpausedTick:resumed.state.tick,restoredTick:state.tick}))
  } else assert.equal(restored.room.phase,'lobby')
  t.diagnostic(JSON.stringify({paused,detectedMs:loss.at-opened,graceMs:loss.until-loss.at,
    recoveredMs:restored.at-opened,clientRemainingMs:deadline-restored.at}))
}

test('silent lobby and paused sockets retire within the active retry window', {
  skip:process.env.C02_REALTIME!=='1' && 'Set C02_REALTIME=1 for the real heartbeat interval',
  timeout:36000
},async t=>{
  const host = start({port:0,testMode:true})
  t.after(host.close)
  await once(host.server,'listening')
  const url = 'ws://127.0.0.1:'+host.server.address().port+'/ws'
  await Promise.all([pair(t,url,false),pair(t,url,true)])
})
