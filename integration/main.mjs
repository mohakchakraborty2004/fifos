import { DT, WS_PATH } from '../contracts/index.mjs'
import { createLoop } from '../runtime/index.mjs'
import { clubs, rosterVersion } from '../roster/index.mjs'
import { createInput } from '../input/index.mjs'
import { createLobby } from '../lobby/index.mjs'
import { createLineup } from '../lineup/index.mjs'
import { createHUD } from '../hud/index.mjs'
import { createSound } from '../sound/index.mjs'
import { createReplay } from '../replay/index.mjs'
import { createRecovery } from '../recovery/index.mjs'
import { createSync } from '../sync/index.mjs'
import { createPractice } from './practice.mjs'
import { message } from './simulation.mjs'
import { createScene } from './scene.mjs'

const element = id => document.getElementById(id)
let socket, room, local, sync, latest, input, editor, hud, replay
let seat = 0, attacking = true, power = 0, ping, sequence = 0
let noticeTimer, lastFrame = 0
const sound = createSound()
sound.setVolume(.7)
for (const name of ['pointerdown','keydown']) addEventListener(name,sound.unlock)
function notice(text) {
  clearTimeout(noticeTimer)
  element('notice').textContent = text
  noticeTimer = setTimeout(() => element('notice').textContent = '',3500)
}

const lobby = createLobby({root:element('lobby'),clubs,send,onPractice,
  onLineup:() => editor?.open(), onSettings:() => element('settings').showModal(),
  onControls:() => element('controls').showModal()})
let storage
try { storage = sessionStorage } catch { /* Private browsing can deny storage. */ }
const recovery = createRecovery({send:transmit,connect,storage,onStatus(status) {
  if (['rejected','expired','closed','left'].includes(status.type)) clearMatch()
  if (status.type === 'reconnecting') {
    lobby.update({status:{phase:'reconnecting',until:status.until}})
    lobby.setVisible(true)
  }
}})

function transmit(msg) {
  if (socket?.readyState !== WebSocket.OPEN) return false
  socket.send(JSON.stringify(msg))
  return true
}

function send(msg) {
  if (local) {
    const result = message(latest,0,msg)
    if (result?.ok === false) notice(result.reason)
    return true
  }
  if (msg.type === 'leave') {
    recovery.leave()
    socket.close()
    connect()
    return true
  }
  return transmit(msg)
}

function connect() {
  const url = new URL(WS_PATH,location.href)
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const ws = socket = new WebSocket(url)
  ws.onopen = () => {
    if (socket !== ws) return
    recovery.onOpen()
    transmit({v:1,type:'ping',time:Date.now()})
  }
  ws.onclose = () => {
    if (socket !== ws) return
    recovery.onClose()
    if (!room) setTimeout(() => { if (socket === ws) connect() },2000)
  }
  ws.onmessage = event => {
    if (socket === ws) receive(JSON.parse(event.data))
  }
}

function resetViews() {
  input?.dispose()
  hud?.dispose()
  replay?.dispose()
  sync?.dispose()
  editor?.dispose()
  input = hud = replay = sync = editor = latest = null
  sequence = power = 0
  attacking = true
}

function begin(side) {
  resetViews()
  seat = side
  editor = createLineup({root:document.body,send,clubs,seat})
  hud = createHUD({root:element('hud'),clubs,seat})
  replay = createReplay({send,seat})
  if (!local) sync = createSync({seat,send:transmit})
}

function clearMatch() {
  resetViews()
  local = room = null
  element('tools').hidden = true
  lobby.update({room:null,seat:null,status:''})
  lobby.setVisible(true)
  backdrop()
}

function confirm(state) {
  latest = state
  const side = state.restart?.team ?? state.possession ?? state.lastTouch?.team
  if (side != null) attacking = side === seat
  replay.record(state)
  sound.update(state,seat)
  editor.update(state)
  if (state.phase === 'countdown' && room) {
    lobby.update({status:{phase:'countdown',countdown:Math.ceil(state.countdown)}})
  }
  const visible = local || !['countdown','fulltime'].includes(state.phase)
  if (visible && !input) input = createInput()
  lobby.setVisible(!visible)
  element('tools').hidden = !visible
  element('reset').hidden = !local
  element('skip').hidden = state.phase !== 'goal'
  element('vote').hidden = !!local
}

function receive(msg) {
  recovery.receive(msg)
  if (msg.type === 'pong') {
    ping = Date.now()-msg.time
    lobby.update({ping})
    return
  }
  if (msg.type === 'error') {
    if (latest) notice(msg.message)
    else lobby.update({error:msg})
    return
  }
  if (msg.type === 'disconnect') {
    lobby.update({status:msg})
    return
  }
  if (msg.type === 'welcome') {
    local = null
    begin(msg.seat)
  }
  if (msg.type === 'load') {
    if (msg.rosterVersion !== rosterVersion) {
      lobby.update({error:'VERSION'})
      return
    }
    begin(seat)
    transmit({v:1,type:'loaded',matchId:msg.matchId})
  }
  if (msg.room) {
    room = msg.room
    if (room.phase === 'lobby' && latest) begin(seat)
    if (room.phase === 'lobby') editor?.update(room)
    lobby.update({room,seat})
    if (['lobby','loading','countdown','fulltime','forfeit','paused'].includes(room.phase)) {
      lobby.setVisible(true)
      element('tools').hidden = true
    }
  }
  if (!sync?.receive(msg)) return
  if (msg.type === 'snapshot' || msg.type === 'delta') {
    sequence = Math.max(sequence,msg.ack)
    // Only accepted authoritative frames go to replay, tactics and audio.
    confirm(msg.type === 'snapshot' ? msg.state : {...latest,...msg.patch,tick:msg.tick})
  }
}

function onPractice(options) {
  local = createPractice(options)
  resetLocal()
}
function resetLocal() {
  begin(0)
  confirm(local.reset())
  element('reset').blur()
  render()
}

function step() {
  if (!latest || !input || latest.phase === 'fulltime' ||
      room?.phase === 'paused' || room?.phase === 'forfeit') return
  const dialog = document.querySelector('dialog[open]')
  if (local && dialog) return
  const c = input.sample({tick:latest.tick+1,matchId:latest.matchId,attacking,dt:DT,
    forward:scene.forward()})
  power = c.edge === 'hold' ? Math.min(1,c.held/.85) : 0
  if (local) {
    const next = local.step(c)
    if (next.tick % 3 === 0 || next.phase === 'fulltime') confirm(next)
  } else if (!dialog && socket.readyState === WebSocket.OPEN) {
    c.seq = ++sequence
    sync.input(c)
  }
}

function render() {
  if (!latest) return
  const now = performance.now()
  const frame = replay.sample(now) ?? sync?.sample(now) ?? latest
  scene.draw(frame,Math.min(.1,(now-lastFrame)/1000),seat)
  lastFrame = now
  hud.update(latest,{seat,ping:local ? undefined : ping,power,project:scene.project})
}

function backdrop() {
  const preview = createPractice({mode:'offline'}).getState()
  preview.players = []
  scene.draw(preview,DT,0)
}

element('settings').oninput = ({target}) => {
  if (target.name === 'volume') sound.setVolume(target.valueAsNumber)
  else scene.configure({[target.name]:target.type === 'checkbox' ? target.checked : target.valueAsNumber})
}
element('menu').onclick = () => element('pause').showModal()
element('options').onclick = () => element('settings').showModal()
element('help').onclick = () => element('controls').showModal()
element('team').onclick = () => editor.open()
element('skip').onclick = () => replay.skip()
element('reset').onclick = resetLocal
element('vote').onclick = () => send({v:1,type:'pause'})
element('exit').onclick = () => local ? clearMatch() : send({v:1,type:'leave'})

const scene = createScene(element('field'))
backdrop()
addEventListener('resize',() => {
  scene.resize()
  if (!latest) backdrop()
})
connect()
setInterval(() => transmit({v:1,type:'ping',time:Date.now()}),5000)
createLoop({step,render}).start()
