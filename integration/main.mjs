import { createRenderBudget, createLowBudget } from './render-budget.mjs'
import { chargePower, createOnlineMeter, cursorProjector, sameControl } from './controls.mjs'
import { receiveEvent } from './events.mjs'
import { DT, RECONNECT_MS, WS_PATH } from '../contracts/index.mjs'
import { createLoop } from '../runtime/index.mjs'
import { clubs, rosterVersion } from '../roster/index.mjs'
import { createInput } from '../input/index.mjs'
import { createLobby } from '../lobby/index.mjs'
import { createLineup } from '../lineup/index.mjs'
import { createHUD } from '../hud/index.mjs'
import { createSound } from '../sound/index.mjs'
import { predictFlight } from '../ball/index.mjs'
import { createReplay } from '../replay/index.mjs'
import { createRecovery } from '../recovery/index.mjs'
import { createSync } from '../sync/index.mjs'
import { createPractice } from './practice.mjs'
import { message } from './simulation.mjs'
import { createScene } from './scene.mjs'
import { createOverview } from './overview.mjs'

const element = id => document.getElementById(id)
let socket, challenge, opponentGrace
let room, local, sync, latest, hud, replay
/** @type {ReturnType<typeof createLineup> | null} */
let editor = null
/** @type {ReturnType<typeof createInput> | null} */
let input = null
/** @type {0|1} */
let seat = 0
const onlineMeter = createOnlineMeter()
let attacking = true, power = 0, ping, sequence = 0
// Match keeper.distribute. A throw has no wind-up power online.
const throwActions = new Set(['pass','through','driven','loft','cross','shot'])
/** @type {string|null} */
let thrower = null
let replayActive = false
let noticeTimer, lastFrame = 0
/** @type {string | undefined} */
let noticeCode
let sound, audioMatch, endTimer, volume = .7
function stopSound() {
  clearTimeout(endTimer)
  endTimer = null
  sound?.dispose()
  sound = audioMatch = null
}
function unlockSound() {
  if (!sound) {
    sound = createSound()
    sound.setVolume(volume)
  }
  void sound.unlock()
}
for (const name of ['pointerdown','keydown']) addEventListener(name,unlockSound)
function playSound(state) {
  if (!sound || endTimer) return
  audioMatch = state.matchId
  sound.update(state,seat)
  if (state.phase === 'fulltime') endTimer = setTimeout(stopSound,1800)
}
function notice(text,code) {
  noticeCode = code
  clearTimeout(noticeTimer)
  element('notice').textContent = text
  if (code !== 'WAITING_FOR_FRAME') {
    noticeTimer = setTimeout(() => element('notice').textContent = '',3500)
  }
}

function showFrameWait(waiting = false) {
  if (waiting && noticeCode !== 'WAITING_FOR_FRAME') notice('Reconnecting…','WAITING_FOR_FRAME')
  if (!waiting && noticeCode === 'WAITING_FOR_FRAME') notice('')
}

const lobby = createLobby({root:element('lobby'),clubs,send,onPractice,
  onLineup:() => editor?.open(), onSettings:() => element('settings').showModal(),
  onControls:() => element('controls').showModal()})
let storage
try { storage = sessionStorage } catch { /* Private browsing can deny storage. */ }
let resumeDeadline = 0
const recovery = createRecovery({send:transmit,connect,storage,onStatus(status) {
  if (status.type === 'resuming' && status.until != null) {
    // Preserve remaining grace if the browser clock changes before welcome.
    resumeDeadline = performance.now() + (status.until - Date.now())
  }
  if (['rejected','expired','closed','left'].includes(status.type)) clearMatch()
  // A retry can still be open with a welcome in flight. Its queued room
  // and match packets must never reach the new, unseated lobby.
  if (status.type === 'expired') {
    detachSocket()
    connect()
  }
  if (status.type === 'reconnecting') {
    lowBudget.interrupt()
    // The lobby owns focus until a resumed match is actually confirmed.
    element('tools').hidden = true
    editor?.close()
    for (const dialog of document.querySelectorAll('dialog.panel[open]')) dialog.close()
    if (document.activeElement === element('field')) element('field')?.blur()
    showFrameWait(false)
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
    if (msg.type === 'skip') return true
    const result = message(latest,0,msg)
    if (result?.ok === false) notice(result.reason)
    // The local loop is paused while the lineup dialog is open.
    else if (result?.ok && msg.type === 'tactics') editor?.update(latest)
    return true
  }
  if (msg.type === 'rematch' || msg.type === 'changeTeams') {
    stopSound()
    unlockSound()
  }
  if (msg.type === 'leave') {
    leaveRoom()
    connect()
    return true
  }
  return transmit(msg)
}

function leaveRoom() {
  // Cancel pending resume timers and forget this tab's credential. Retire
  // the socket before any queued welcome, close or reconnect callback runs.
  recovery.leave()
  detachSocket()
}

function detachSocket() {
  const previous = socket
  socket = null
  previous?.close()
  recovery.onClose()
}

const responseTimeout = 10_000
function connect() {
  if (local || socket) return
  const url = new URL(WS_PATH,location.href)
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const ws = socket = new WebSocket(url)
  // The browser may never deliver close for a broken connection. Keep a
  // single outstanding heartbeat per transport, including the input probe.
  let timer = setTimeout(retire,responseTimeout), expected
  function retire() {
    clearTimeout(timer)
    if (socket !== ws) return
    socket = null
    if (ws.readyState < WebSocket.CLOSING) ws.close()
    releaseInput()
    recovery.onClose()
    if (!room && !socket) setTimeout(connect,2000)
  }
  challenge = time => {
    if (socket !== ws || ws.readyState !== WebSocket.OPEN) return
    clearTimeout(timer)
    expected = time
    timer = setTimeout(retire,responseTimeout)
    transmit({v:1,type:'ping',time})
  }
  ws.onopen = () => {
    if (socket !== ws) return
    recovery.onOpen()
    challenge(Date.now())
  }
  ws.onclose = retire
  ws.onmessage = event => {
    if (socket !== ws) return
    const msg = JSON.parse(event.data)
    if (msg.type === 'pong') {
      if (msg.time !== expected) return
      expected = null
      clearTimeout(timer)
      timer = setTimeout(() => { if (socket === ws) challenge(Date.now()) },5000)
    }
    // Save and acknowledge a rotated credential before binding this seat.
    if (recovery.receive(msg) === false) return retire()
    if (socket === ws && msg.type !== 'resumed') receive(msg)
  }
}

function releaseInput() {
  onlineMeter.reset()
  power = 0
  thrower = null
  removeEventListener('keydown',networkInput)
  removeEventListener('keyup',networkInput)
  lastSample = 0
  suspended = null
  input?.dispose()
  input = null
}
// The host accepts a two-second tick window. After a long gap, queued
// frames can arrive in a burst. A pong on this ordered socket separates
// the backlog from the next authoritative update generated after our ping.
const maxFrameGap = 1300
let frameAt, probe, sequenceMatch, serverOffset = Infinity
/** @type {{continuous:boolean} | null} */
let suspended = null
/** @type {number | null} */
let probeDeadline = null
function waitForFrame() {
  lowBudget.interrupt()
  if (probe != null) return
  power = 0
  thrower = null
  if (input && !suspended) {
    input.suspend()
    suspended = {continuous:true}
  }
  probeDeadline = performance.now()+maxFrameGap
  probe = Date.now()+.5
  challenge(probe)
}
function resetViews() {
  showFrameWait(false)
  if (local || !room || room.phase === 'lobby') lowBudget = createLowBudget()
  else lowBudget.interrupt()
  scene?.resetHistory?.()
  frameAt = probe = probeDeadline = opponentGrace = null
  serverOffset = Infinity
  releaseInput()
  replayActive = false
  hud?.dispose()
  replay?.dispose()
  sync?.dispose()
  editor?.dispose()
  input = hud = replay = sync = editor = latest = null
  if (temporaryLow && (local || !room || room.phase === 'lobby')) {
    changeView(element('settings').querySelector('[name="quality"]').value)
  } else resetRenderBudget()
  attacking = true
}

function begin(side) {
  resetViews()
  seat = side
  editor = createLineup({root:document.body,send,clubs,seat})
  hud = createHUD({root:element('hud'),clubs,seat})
  replay = createReplay({send,seat,predictFlight})
  if (!local) sync = createSync({seat,send:transmit})
}

function clearMatch() {
  stopSound()
  local = room = null
  resetViews()
  element('tools').hidden = true
  lobby.update({room:null,seat:null,status:''})
  lobby.setVisible(true)
  backdrop()
}

function panelOpen() {
  // A disabled Substitute button can move focus out of the open shadow dialog.
  return editor?.isOpen() || document.querySelector('dialog[open]')
}

function enableInput() {
  if (input || !latest || element('tools').hidden || panelOpen()) return
  if (!local && (probe != null || frameAt == null || performance.now()-frameAt > maxFrameGap)) return
  input = createInput()
  input.confirmContext(attacking)
  if (!local) {
    // Read B04 after its own listeners, within the same budget as timer polls.
    addEventListener('keydown',networkInput)
    addEventListener('keyup',networkInput)
  }
}

function focusField() {
  if (!element('tools').hidden && !panelOpen()) element('field').focus({preventScroll:true})
}

// Native dialogs restore their opener's focus. Use the pitch as that opener
// so keyboard navigation stays native inside panels and gameplay resumes on exit.
function openPanel(open) {
  focusField()
  releaseInput()
  open()
}

/** @param {import('../contracts/index.mjs').State} state */
function localHolder(state) {
  const id = state.ball.heldBy
  return state.phase === 'live' && !state.restart && id && state.selected[seat] === id ? id : null
}

/** @param {import('../contracts/index.mjs').State} state */
function confirmInputContext(state) {
  if (thrower && localHolder(state) !== thrower) thrower = null
  const side = state.restart?.team ?? state.possession ?? state.lastTouch?.team
  if (side != null) attacking = side === seat
  input?.confirmContext(attacking)
}

function confirm(state) {
  latest = state
  if (state.phase === 'fulltime') opponentGrace = null
  if (state.phase === 'fulltime' && (noticeCode === 'NOT_PLAYING' || noticeCode === 'LOW_HAZE')) notice('')
  confirmInputContext(state)
  // Offline frames reach replay directly, without the network projection.
  const offline = !!local
  let frame = state
  if (offline && state.discipline && Object.hasOwn(state.discipline,'shove')) {
    const {shove,...discipline} = state.discipline
    frame = {...state,discipline}
  }
  replay.record(frame)
  playSound(state)
  editor?.update(state)
  if (state.phase === 'countdown' && room) {
    lobby.update({status:{phase:'countdown',countdown:Math.ceil(state.countdown)}})
  }
  const visible = offline || !['countdown','fulltime'].includes(state.phase)
  // A restore can supply a snapshot before its pong and first fresh frame.
  const checking = visible && !offline && !input && probeDeadline != null
  showFrameWait(checking)
  const entering = visible && !checking && element('tools').hidden
  lobby.setVisible(!visible)
  element('tools').hidden = !visible || checking
  element('reset').hidden = !offline
  element('vote').hidden = offline
  if (entering) focusField()
  if (visible) enableInput()
}

function receive(msg) {
  if (msg.type === 'pong') {
    if (msg.time === probe) {
      probe = null
      frameAt = null
      return
    }
    ping = Date.now()-msg.time
    lobby.update({ping})
    return
  }
  if (msg.type === 'error') {
    if (latest?.phase === 'fulltime' && msg.code === 'NOT_PLAYING') return
    if (latest) notice(msg.message,msg.code)
    else lobby.update({error:msg})
    return
  }
  if (msg.type === 'disconnect') {
    if (msg.seat !== seat && room?.matchId) {
      opponentGrace = {until:msg.until,deadline:performance.now()+RECONNECT_MS}
    }
    lobby.update({status:msg})
    return
  }
  if (msg.type === 'welcome') {
    local = null
    begin(msg.seat)
    if (msg.room.matchId) waitForFrame()
  }
  const incompatible = msg.type === 'load' && msg.rosterVersion !== rosterVersion
  if (msg.type === 'load' && !incompatible) {
    if (audioMatch && audioMatch !== msg.matchId) stopSound()
    begin(seat)
    transmit({v:1,type:'loaded',matchId:msg.matchId})
  }
  if (msg.room) {
    room = msg.room
    if (room.seats[1-seat]?.connected !== false || ['lobby','forfeit','fulltime'].includes(room.phase)) {
      opponentGrace = null
    }
    if (room.phase === 'lobby' && latest) begin(seat)
    if (room.phase === 'lobby') editor?.update(room)
    if (['paused','forfeit','fulltime'].includes(room.phase)) releaseInput()
    const result = room.phase === 'fulltime' && latest ? {status:{phase:'fulltime',score:latest.score}} : {}
    const showLobby = ['lobby','loading','countdown','fulltime','forfeit','paused'].includes(room.phase)
    // An active welcome confirms the seat before its first snapshot. Keep the
    // original local retry deadline until confirm() takes over the cue.
    if (!showLobby && msg.type === 'welcome' && room.matchId) {
      const until = Date.now() + (resumeDeadline - performance.now())
      lobby.update({room,seat,status:{phase:'reconnecting',until}})
    } else {
      // Bind VERSION to this load before the peer’s acknowledgement updates the room.
      lobby.update({room,seat,...(incompatible ? {error:'VERSION'} : result)})
    }
    if (showLobby) {
      showFrameWait(false)
      lobby.setVisible(true)
      element('tools').hidden = true
    }
  }
  if (msg.type === 'event') return receiveEvent(sync,replay,msg)
  if (!sync?.receive(msg)) return
  if (msg.type === 'snapshot' || msg.type === 'delta') {
    const now = performance.now()
    // The first accepted frame after the exact pong can establish a new
    // wall-clock offset. A second stall can age even this frame in transit.
    if (probe == null && probeDeadline != null) {
      if (now > probeDeadline) waitForFrame()
      else {
        serverOffset = Infinity
        probeDeadline = null
      }
    }
    // A busy renderer may drain old messages one by one without any single
    // long gap. Estimate each frame's age relative to the fastest delivery.
    // Never use this estimate to change a command tick or advance the match.
    serverOffset = Math.min(serverOffset,now-msg.serverTime)
    const received = msg.serverTime+serverOffset
    if ((input && frameAt != null && now-frameAt > maxFrameGap) || now-received > maxFrameGap) {
      waitForFrame()
    }
    frameAt = received
    const state = msg.type === 'snapshot' ? msg.state : {...latest,...msg.patch,tick:msg.tick}
    if (suspended && input) {
      // Check every accepted frame, including those queued before the pong.
      // A turnover and recovery between endpoints still invalidates the hold.
      suspended.continuous &&= sameControl(latest,state,seat)
      if (!suspended.continuous) onlineMeter.reset()
      if (probe == null && now-received <= maxFrameGap) {
        input.resume({continuous:suspended.continuous,freshAt:performance.now()})
        suspended = null
      }
    }
    if (sequenceMatch !== state.matchId) {
      sequenceMatch = state.matchId
      sequence = 0
    }
    // A restore can retire queued commands without consuming them. The
    // private input floor advances only our next send, never C01's ack.
    const floor = msg.type === 'snapshot' && Number.isSafeInteger(msg.inputSeq) ? msg.inputSeq : -1
    sequence = Math.max(sequence,msg.ack,floor)
    const confirmedPower = onlineMeter.confirm(state,seat,msg.ack)
    power = suspended ? 0 : confirmedPower
    // Only accepted authoritative frames go to replay, tactics and audio.
    confirm(state)
  }
}

function onPractice(options) {
  if (options.clubs[0] === options.clubs[1]) return notice('Choose two different clubs.')
  leaveRoom()
  local = createPractice(options)
  resetLocal()
}
function resetLocal() {
  stopSound()
  unlockSound()
  begin(0)
  confirm(local.reset())
  focusField()
  // Tick zero resets the ball and motion histories even if the previous
  // software frame exhausted the render budget for this interval.
  render(true)
}

/** @param {number} dt @param {ReturnType<typeof createInput>} controls */
function sample(dt,controls) {
  const state = latest
  const command = controls.sample({tick:state.tick+1,matchId:state.matchId,attacking,dt,
    penaltyTaker: (state.phase==="restart" || state.phase==="shootout") && state.restart?.kind==="penalty" &&
      state.restart.team===seat && !state.restart.released && state.restart.takerId===state.selected[seat],
    forward:scene.forward()})
  thrower = !replayActive && (command.edge === 'press' || command.edge === 'hold') &&
    throwActions.has(command.action) ? localHolder(state) : null
  return command
}

// Catch up simulation time locally only. Network input samples never run in this loop.
function step() {
  if (!local || latest.phase === 'fulltime' || panelOpen()) return
  enableInput()
  if (!input) return
  const command = sample(DT,input)
  power = chargePower(latest,seat,command)
  // A new keyboard handler starts at 1 after every dialog. Local play
  // consumes one command per simulation tick for the entire match.
  command.seq = command.tick
  const next = local.step(command)
  // Local possession can change between replay and audio samples.
  if (next.tick % 3 === 0 || next.phase === 'fulltime') confirm(next)
  else confirmInputContext(next)
}

// One sample per real time slot, triggered by a key transition or timer wakeup.
// No accumulated movement or hold samples are replayed after a stalled render.
let lastSample = 0
function networkInput() {
  if (local || !sync || !latest || !input || suspended || probeDeadline != null || latest.phase === 'fulltime' ||
      room?.phase === 'paused' || room?.phase === 'forfeit' ||
      socket?.readyState !== WebSocket.OPEN || panelOpen()) {
    lastSample = 0
    return
  }
  const now = performance.now()
  if (now-frameAt > maxFrameGap) return waitForFrame()
  if (now - lastSample < DT*1000 || socket.bufferedAmount > 8192) return
  lastSample = now
  const command = sample(DT,input)
  command.seq = sequence+1
  if (sync.input(command)) {
    sequence++
    power = onlineMeter.sample(latest,seat,command,now)
  }
}

// Resolution and temporary tier changes never write the user's selection.
let temporaryLow = false, onlineWidth = Infinity, yieldUntil = 0, budget
let lowBudget = createLowBudget()
document.addEventListener('visibilitychange',()=>lowBudget.interrupt())
function resetRenderBudget() {
  const previous = onlineWidth
  onlineWidth = temporaryLow ? 960 : Infinity
  budget = createRenderBudget()
  yieldUntil = lastFrame = 0
  if (previous !== onlineWidth) scene?.resize(onlineWidth)
}

function opponentWarning(now) {
  if (!opponentGrace || latest.phase === 'fulltime') return
  // A restore can precede the first time sample. Tighten the local deadline
  // when the offset is known, without extending it when a probe resets it.
  opponentGrace.deadline = Math.min(opponentGrace.deadline,opponentGrace.until+serverOffset)
  const remaining = opponentGrace.deadline-now
  if (remaining > 0) return `Opponent offline · AI ${Math.ceil(remaining/1000)}s`
}

function render(force = false) {
  if (!latest) return
  const now = performance.now()
  const liveLow = scene.softwareLow && !local && !force && !document.hidden &&
    room?.phase === 'live' && latest.phase === 'live' && input && !suspended &&
    probe == null && frameAt != null && now-frameAt <= maxFrameGap
  if (liveLow) {
    if (lowBudget.sample(now)) notice('Slow frames detected. Stadium haze reduced for this room.','LOW_HAZE')
  } else lowBudget.interrupt()
  if (!force && scene.ready?.() === false) return
  if (!local && latest.phase !== 'fulltime' && room?.phase !== 'paused' &&
      (probe != null || frameAt == null || now-frameAt > maxFrameGap)) return
  if (!local && !force && scene.quality === 'high' && latest.phase !== 'fulltime') {
    if (now < yieldUntil) return
    const elapsed = lastFrame ? now-lastFrame : 0
    const action = budget(elapsed)
    if (action === 'low') {
      changeView('low',true)
      return
    }
    if (action === 'reduce') {
      onlineWidth = 960
      scene.resize(onlineWidth)
    }
    if (elapsed > 200) {
      // Let pending socket events and physical transitions run before drawing.
      yieldUntil = now+65
      lastFrame = 0
      return
    }
  }
  const replayTiming = {}
  const replayFrame = replay.sample(now,scene.advanceReplay,replayTiming)
  replayActive = replayFrame !== null
  if (replayActive) thrower = null
  // A sync sample may display an earlier ball than its authoritative tick.
  // Only the visible replay ball may be ahead of its confirmed frame.
  const timing = {}
  const sampled = replayFrame ? null : sync?.sample(now,timing)
  const frame = replayFrame ?? sampled ?? latest
  const ballView = replayFrame && Number.isFinite(replayTiming.ballTick) &&
    replayTiming.ballTick > frame.tick ? replayTiming.ballView : undefined
  const ballTick = sampled ? timing.ballTick : ballView ? replayTiming.ballTick : frame.tick
  if (!replayFrame && document.activeElement === element('skip')) focusField()
  element('skip').hidden = !replayFrame
  if (liveLow && !replayFrame) lowBudget.submitted(performance.now())
  const direct = !local && !replayFrame && latest.phase !== 'fulltime' && lowBudget.direct
  scene.draw(frame,Math.min(.1,(now-lastFrame)/1000),seat,replayActive,ballTick,direct,sampled ? timing.playerTicks : undefined,ballView)
  lastFrame = now
  const summaryRoot = !local && latest.phase === 'fulltime'
    ? element('lobby').querySelector('[data-match-summary]') : undefined
  const status = opponentWarning(now)
  const project = cursorProjector(latest,sampled,seat,scene.project)
  hud.update(latest,{seat,status,ping:local ? undefined : ping,power,project,
    throwActive:thrower !== null,replayActive,summaryRoot})
}

function backdrop() {
  const preview = createPractice({mode:'offline'}).getState()
  preview.players = []
  scene.draw(preview,DT,0)
}

const cameraSettings = {replayAngle:'broadcast',reducedMotion:false}
function updateCameraSettings() {
  const selector = element('settings').querySelector('[name="replayAngle"]')
  const overhead = scene.quality === 'overhead'
  selector.disabled = overhead || cameraSettings.reducedMotion
  selector.value = selector.disabled ? 'broadcast' : cameraSettings.replayAngle
  scene.configure(cameraSettings)
}
element('settings').oninput = ({target}) => {
  if (target.name === 'volume') {
    volume = target.valueAsNumber
    sound?.setVolume(volume)
  }
  else if (target.name === 'quality') changeView(target.value)
  else {
    if (target.name === 'replayAngle') cameraSettings.replayAngle = target.value
    else cameraSettings[target.name] = target.type === 'checkbox' ? target.checked : target.valueAsNumber
    updateCameraSettings()
  }
}
document.addEventListener('focusin',event => {
  if (event.target === element('field')) enableInput()
})
for (const dialog of document.querySelectorAll('dialog.panel')) {
  dialog.addEventListener('close',focusField)
}
element('menu').onclick = () => openPanel(() => element('pause').showModal())
element('options').onclick = () => element('settings').showModal()
element('help').onclick = () => element('controls').showModal()
element('team').onclick = () => openPanel(() => editor?.open())
element('skip').onclick = () => {
  replay.skip()
  focusField()
}
element('reset').onclick = resetLocal
element('vote').onclick = () => send({v:1,type:'pause'})
element('exit').onclick = () => {
  if (!local) return send({v:1,type:'leave'})
  clearMatch()
  connect()
}

// A canvas cannot switch between GL and 2D contexts. Replace only the
// drawing surface, keeping the match, keyboard, replay and socket intact.
function replaceCanvas() {
  const canvas = element('field')
  scene?.dispose()
  scene = null
  const next = canvas.cloneNode()
  canvas.replaceWith(next)
  return next
}

function changeView(quality,automatic = false) {
  const refocus = document.activeElement === element('field')
  const canvas = scene ? replaceCanvas() : element('field')
  lowBudget = createLowBudget()
  temporaryLow = automatic
  resetRenderBudget()
  try {
    scene = createScene(canvas,{quality})
    if (automatic) scene.resize(onlineWidth)
    updateCameraSettings()
    if (latest) render()
    else backdrop()
  } catch (error) {
    console.warn('Stadium graphics unavailable',error)
    scene = createOverview(replaceCanvas())
    updateCameraSettings()
    if (latest) render()
    else backdrop()
  }
  if (refocus) focusField()
  const status = element('quality-status')
  status.hidden = !automatic || scene.quality !== 'low'
  if (!status.hidden) notice(status.textContent)
  if (quality !== 'overhead' && scene.quality === 'overhead') {
    notice('Stadium graphics unavailable. Using the overhead view.')
  }
}

let scene
connect()
changeView('auto')
addEventListener('resize',() => {
  scene.resize(onlineWidth)
  if (!latest) backdrop()
})
setInterval(networkInput,Math.ceil(DT*1000))
createLoop({step,render:() => render()}).start()
