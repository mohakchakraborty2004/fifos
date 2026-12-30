import { icon, wordmark } from './artwork.mjs'
import { STADIUM, view } from './view.mjs'

const defaults = {halfSeconds: 360, knockout: false, weather: 'dry', stadium: STADIUM}
const recovery = {
  INVALID_CODE: 'Invalid room code. Check all six characters. Codes never contain I, L, O, 0 or 1.',
  ROOM_EXPIRED: 'Room unavailable or expired. Ask for a fresh invite or create a room.',
  ROOM_FULL: 'Room full. Both seats are taken. Try another code or create a room.',
  INVALID_NICKNAME: 'Enter a nickname of up to 64 characters.',
  INVALID_TOKEN: 'Your seat expired. Ask for a new invite.',
  ALREADY_CONNECTED: 'This seat is open on another device. Close it there before reconnecting.',
  LOAD_TIMEOUT: 'Loading timed out. Check your connection and ready up again.',
  RATE_LIMITED: 'Too many attempts. Wait a moment and try again.',
  SERVER_UNAVAILABLE: 'Server unavailable. Check your connection and try again, or go back to Practice.',
}

function issue(error) {
  const code = error?.code || error
  const reload = /VERSION|INCOMPATIBLE/i.test(code)
  const message = reload ? 'Incompatible game versions. Both players should reload the game.'
    : Object.hasOwn(recovery, code) ? recovery[code] : error?.message || String(code)
  return {error: message, reload, loadTimeout: code === 'LOAD_TIMEOUT'}
}

const normalise = text => text.trim().toUpperCase()
const graceMs = 45000
const phases = ['waiting','setup','lobby','loading','countdown','live','playing','paused','forfeit','fulltime','finished','results']

/**
 * @typedef {0|1} SeatIndex
 * @typedef {{connected:boolean,ready:boolean,nickname:string,clubId:string|null,loaded:boolean,
 *   swap?:boolean,rematch?:boolean,lineup?:{formation:string}}} LobbySeat
 * @typedef {{code:string,phase:string,matchId?:string,hostSeat?:SeatIndex,paired?:boolean,
 *   seats:[LobbySeat|null,LobbySeat|null],settings:typeof defaults,startsAt?:number,countdown?:number}} LobbyRoom
 * @typedef {{phase?:string,connection?:string,message?:string,startsAt?:number,countdown?:number,
 *   score?:number[]} & ({type:'disconnect',seat:SeatIndex,until:number,serverTime:number} |
 *   {type?:never,until?:number,serverTime?:number})} LobbyStatus
 * @typedef {{room?:LobbyRoom|null,seat?:SeatIndex|null,status?:string|LobbyStatus,
 *   ping?:number|null,error?:object|string|null}} LobbyPatch
 */

/**
 * Mount a private match menu over the stadium. The caller owns transport,
 * reconnect credentials, loading acknowledgements and the game clock.
 * @param {object} options
 * @param {HTMLElement} options.root
 * @param {object[]} options.clubs Roster order, home and away defaults first.
 * @param {(message:object) => unknown} options.send Send a full v1 message.
 * @param {(options:{clubs:string[],mode:'drill'|'offline',settings:object}) => void} options.onPractice
 * @param {() => void} options.onSettings
 * @param {() => void} options.onControls
 * @param {() => void} [options.onLineup] Open the local seat's lineup editor.
 */
export function createLobby({root, clubs, send, onPractice, onSettings, onControls, onLineup}) {
  const doc = root.ownerDocument
  // The lobby is mounted in a live browser document.
  const win = /** @type {Window} */ (doc.defaultView)
  const url = new URL(win.location.href)
  const code = normalise(url.searchParams.get('room') || '')
  const clipboard = win.navigator.clipboard
  const shell = doc.createElement('div')
  shell.className = 'fifos-lobby'
  shell.innerHTML = `<link rel="stylesheet" href="${new URL('./lobby.css', import.meta.url)}">
    <div class="frame"><div class="mast">
      <div class="brand">${wordmark}<span>Private Football</span></div>
      <span class="network">${icon('signal')}<span data-connection></span></span>
    </div><div class="content"></div></div>`
  root.append(shell)
  const content = shell.querySelector('.content')
  const connection = shell.querySelector('[data-connection]')
  /** @type {Omit<LobbyPatch,'error'> & {
   *   clubs:typeof clubs,code:string,nickname:string,screen:string,phase:string,error:string,
   *   reload?:boolean,loadTimeout?:boolean,expired?:boolean,interruption?:string,
   *   confirming:boolean,pending:boolean,clipboard:boolean,lineup:boolean,paired:boolean,
   *   reconnecting:boolean,creator:boolean|null,settings:typeof defaults,
   *   practice:{mode:'drill'|'offline',clubs:string[],settings:typeof defaults}
   * }} */
  const model = {
    clubs, code, nickname: '', screen: code ? 'join' : 'home', room: null, seat: null,
    status: '', ping: null, error: '', phase: '', confirming: false, pending: false,
    clipboard: !!clipboard?.writeText && /^https?:$/.test(url.protocol), lineup: !!onLineup,
    paired: false, reconnecting: false, creator: null, settings: {...defaults},
    practice: {mode: 'drill', clubs: clubs.slice(0, 2).map(c => c.id), settings: {...defaults}},
  }
  let disposed = false
  let timer, pendingTimer, feedbackTimer
  /** @type {number|null} */
  let retryEnd = null
  /** @type {number|null} */
  let peerEnd = null
  /** @type {number|null} */
  let kickoffEnd = null
  let previousMarkup = ''
  let summaryKey = null

  function network() {
    const {status, ping, room} = model
    if (model.reconnecting) {
      connection.textContent = model.expired ? 'Disconnected' : 'Reconnecting…'
      return
    }
    const text = typeof status === 'string' ? status : status?.message || status?.connection
    const label = text || (room || Number.isFinite(ping) ? 'Connected' : 'Private session')
    connection.textContent = label + (ping != null && Number.isFinite(ping) ? '  ·  ' + Math.round(ping) + ' ms' : '')
  }

  /** @param {LobbyPatch} patch */
  function updateDeadlines(patch) {
    const {room,seat} = model
    if (!room || seat == null) return
    const status = typeof patch.status === 'string' ? undefined : patch.status
    const now = win.performance.now()
    if (room.phase === 'forfeit') peerEnd = null
    else if (status?.type === 'disconnect' && status.seat !== seat) {
      // A restore can replay a nearly expired deadline. Measure both
      // timestamps on the host and never extend grace on a duplicate.
      const remaining = status.until - status.serverTime
      const duration = Number.isFinite(remaining) ? Math.min(graceMs, remaining) : graceMs
      peerEnd = Math.min(peerEnd ?? Infinity, now + duration)
    } else if (patch.room) {
      // A restored welcome can precede its disconnect packet.
      if (room.seats[1-seat]?.connected !== false) peerEnd = null
      else peerEnd ??= now + graceMs
    }

    const startsAt = status?.startsAt ?? room.startsAt
    if (startsAt != null && Number.isFinite(startsAt) && (kickoffEnd == null || status?.serverTime != null)) {
      kickoffEnd = now + (startsAt - (status?.serverTime ?? Date.now()))
    } else if (room.phase !== 'countdown' && status?.phase !== 'countdown') kickoffEnd = null
  }

  function graceDeadline() {
    return model.reconnecting ? retryEnd : peerEnd
  }

  // Never infer a kickoff or a match result from a local timer.
  function clock() {
    clearTimeout(timer)
    if (disposed || shell.hidden || !model.room) return
    const {room, status, phase} = model
    const countdown = phase === 'countdown'
    const graceEnd = graceDeadline()
    const deadline = graceEnd ?? (countdown ? kickoffEnd : null)
    const step = typeof status === 'string' ? undefined : status?.countdown
    let count = countdown && graceEnd == null ? String(step ?? room.countdown ?? '') : ''
    if (deadline != null && Number.isFinite(deadline)) {
      const ms = deadline - win.performance.now()
      if (ms > 0) {
        count = Math.ceil(ms / 1000) + (graceEnd != null ? 's' : '')
        timer = setTimeout(clock, ms % 1000 + 1)
      } else if (graceEnd != null && !model.expired) {
        render()
        return
      }
    }
    const display = content.querySelector('[data-count]')
    if (display) display.textContent = count ?? ''
  }

  function matchStatus() {
    const {room, status, seat} = model
    if (!room || seat == null) return
    const tag = typeof status === 'string' ? status.toLowerCase() : status?.phase ?? ''
    model.phase = room.phase === 'forfeit' ? 'forfeit' : phases.includes(tag) ? tag : room.phase || 'lobby'
    const me = room.seats[seat]
    const other = room.seats[1-seat]
    // A resumed client may never have seen the other seat occupied.
    model.paired = room.paired ?? (model.paired || !!other)
    // Transport activity alone cannot confirm either seat after a local drop.
    const dropped = model.reconnecting || me?.connected === false ||
      /^(offline|reconnecting|disconnected)$/i.test(tag)
    model.reconnecting = dropped
    const interrupted = room.phase !== 'forfeit' && (dropped || peerEnd != null)
    const missing = model.paired && !other
    if (dropped && interrupted && retryEnd == null) {
      const until = typeof status === 'string' || status?.type === 'disconnect' ? undefined : status?.until
      retryEnd = win.performance.now() + (until != null && Number.isFinite(until) ? until - Date.now() : graceMs)
    }
    const graceEnd = graceDeadline()
    model.expired = missing || (graceEnd != null && graceEnd <= win.performance.now())
    model.interruption = model.expired ? (dropped ? 'Reconnect time expired' : 'Opponent left')
      : interrupted ? (dropped ? 'Reconnecting…' : 'Opponent disconnected') : ''
  }

  function render(focus) {
    if (disposed) return
    matchStatus()
    network()
    const key = model.room && model.phase === 'fulltime'
      ? JSON.stringify([model.room.code, model.room.matchId]) : null
    shell.dataset.screen = key ? 'fulltime' : model.room ? 'room' : model.screen
    const markup = view(model)
    if (markup !== previousMarkup || key !== summaryKey) {
      const current = doc.activeElement
      const restore = content.contains(current) && !current.closest('[data-match-summary]') &&
        (current.name || current.dataset.action)
      if (key && key === summaryKey) {
        // Never detach the HUD's subtree. Even reinserting it would lose focus.
        const next = doc.createElement('template')
        next.innerHTML = markup
        for (const selector of [':scope > header', ':scope > footer']) {
          const part = content.firstElementChild.querySelector(selector)
          const replacement = next.content.firstElementChild.querySelector(selector)
          if (!part.isEqualNode(replacement)) part.replaceWith(replacement)
        }
      } else {
        content.innerHTML = markup
      }
      previousMarkup = markup
      summaryKey = key
      const target = focus || restore
      if (target) {
        const controls = key ? content.querySelector(':scope > .match > footer') : content
        controls.querySelector(`[name="${target}"],[data-action="${target}"]`)?.focus({preventScroll: true})
      }
    }
    // Recovery can arrive before setVisible(true). Reset the Ready scroll
    // position on the first visible render only, never on a retry or tick.
    if (!model.reconnecting) shell.removeAttribute('data-recovering')
    else if (!shell.hidden && !shell.hasAttribute('data-recovering')) {
      shell.setAttribute('data-recovering', '')
      shell.scrollTop = 0
    }
    clock()
  }

  /** Partial updates. Use room:null on exit. Ping is RTT in ms. For a
   * countdown pass status:{phase:'countdown', countdown:3} on each step,
   * or supply startsAt and serverTime as epoch ms once. Peer disconnects
   * carry {type:'disconnect',seat,until,serverTime} in server epoch ms.
   * Local retries carry {phase:'reconnecting',until} in browser epoch ms.
   * @param {LobbyPatch} patch
   */
  function update(patch) {
    if (disposed) return
    if ('ping' in patch) model.ping = patch.ping
    if (Object.keys(patch).every(k => k === 'ping' || (k === 'status' && patch.status === model.status))) return network()
    if ('room' in patch) {
      const room = patch.room
      const sameRoom = room && model.room?.code === room.code
      if (model.room?.code !== room?.code) {
        // B05 swaps playing seats without transferring creator privileges.
        model.creator = room ? (model.screen === 'create' || patch.seat === 0) : null
        model.screen = 'home'
        model.confirming = model.paired = false
        model.seat = null
        model.status = ''
        peerEnd = kickoffEnd = null
      }
      // The peer's loaded acknowledgement echoes the same failing load.
      const sameLoad = sameRoom && room.phase === 'loading' && model.room?.phase === 'loading' &&
        room.matchId && model.room.matchId === room.matchId
      if (!(sameLoad && model.reload) && !(sameRoom && model.loadTimeout)) {
        model.error = ''
        model.reload = false
      }
      model.room = room
      model.settings = {...defaults, ...room?.settings, stadium: STADIUM}
      if (room) model.code = ''
      // A load timeout is immediately followed by the server's lobby reset.
      model.loadTimeout = false
      if (!('status' in patch) &&
          (model.reconnecting || typeof model.status === 'object' || phases.includes(model.status ?? ''))) {
        model.status = ''
      }
      model.reconnecting = false
      retryEnd = null
    }
    if ('seat' in patch) model.seat = patch.seat
    if (model.room?.hostSeat != null) model.creator = model.room.hostSeat === model.seat
    if ('status' in patch) model.status = patch.status
    updateDeadlines(patch)
    if (patch.error || patch.room || model.screen === 'home') {
      model.pending = false
      clearTimeout(pendingTimer)
    }
    if ('error' in patch) Object.assign(model, patch.error ? issue(patch.error) : {error: '', reload:false, loadTimeout:false})
    render(patch.error && model.screen === 'join' ? 'code' : undefined)
  }

  function transmit(type, fields = {}) {
    if (!model.reload) model.error = ''
    const failed = () => update({error: 'SERVER_UNAVAILABLE'})
    try {
      const result = send({v: 1, type, ...fields})
      if (result === false) failed()
      else Promise.resolve(result).catch(failed)
    } catch (error) {
      update({error: error.code ? error : 'SERVER_UNAVAILABLE'})
    }
  }

  function submit(event) {
    event.preventDefault()
    if (model.pending) return
    const nickname = model.nickname.trim()
    const join = model.screen === 'join'
    if (!nickname || nickname.length > 64) return update({error: 'INVALID_NICKNAME'})
    if (join && !/^[A-HJ-KM-NP-Z2-9]{6}$/i.test(model.code.trim())) return update({error: 'INVALID_CODE'})
    model.code = normalise(model.code)
    model.pending = true
    model.error = ''
    pendingTimer = setTimeout(() => update({error: 'SERVER_UNAVAILABLE'}), 12000)
    render()
    transmit(model.screen, join ? {nickname, code: model.code} : {nickname})
  }

  async function copy(invite) {
    if (!model.room) return
    const code = model.room.code
    const link = new URL(url.origin + url.pathname)
    link.searchParams.set('room', code)
    const feedback = content.querySelector('[data-feedback]')
    try {
      await clipboard.writeText(invite ? link.href : code)
      feedback.textContent = invite ? 'Invite copied' : 'Code copied'
    } catch {
      if (!feedback.isConnected) return
      const selection = win.getSelection()
      selection.selectAllChildren(content.querySelector('[data-room-code]'))
      feedback.textContent = 'Copy the selected code manually.'
    }
    clearTimeout(feedbackTimer)
    feedbackTimer = setTimeout(() => { feedback.textContent = '' }, 3500)
  }

  function click(event) {
    const action = event.target.closest('button')?.dataset.action
    if (!action) return
    const {room, seat} = model
    switch (action) {
      case 'create': case 'join': case 'practice': case 'home':
        clearTimeout(pendingTimer)
        model.pending = false
        model.screen = action
        model.error = ''
        return render('nickname')
      case 'controls': return onControls()
      case 'settings': return onSettings()
      case 'lineup': return onLineup()
      case 'play': return onPractice(structuredClone(model.practice))
      case 'reload': return win.location.reload()
      case 'copy': case 'invite': return copy(action === 'invite')
      case 'quit': case 'stay':
        model.confirming = action === 'quit'
        return render(model.confirming ? 'stay' : 'quit')
      case 'leave':
        model.confirming = false
        return transmit('leave')
      case 'ready':
        if (seat == null || !room?.seats[seat]) return
        return transmit('ready', {ready: !room.seats[seat].ready})
      case 'swap': case 'changeTeams': case 'rematch': case 'pause': case 'forfeit':
        return transmit(action)
    }
  }

  function change({target}) {
    const {name, value} = target
    if (name === 'stadium') {
      target.value = STADIUM
      return
    }
    const local = !model.room
    if (name === 'mode') model.practice.mode = value
    else if (name.startsWith('club')) {
      if (!local) return transmit('choose', {clubId: value})
      model.practice.clubs[Number(name.at(-1))] = value
    } else if (Object.hasOwn(defaults, name)) {
      const field = name === 'halfSeconds' ? Number(value) : name === 'knockout' ? value === 'true' : value
      // Other fields may have changed since the last room echo.
      if (!local) return transmit('settings', {settings: {[name]: field}})
      model.practice.settings[name] = field
    } else return
    render()
  }

  function input({target}) {
    /** @type {string} */
    const name = target.name
    if (name === 'nickname' || name === 'code') model[name] = target.value
  }
  for (const [type, handle] of Object.entries({input, change, click, submit})) {
    content.addEventListener(type, event => {
      if (!event.target.closest('[data-match-summary]')) handle(event)
    })
  }
  render()

  return {
    update,
    setVisible(visible) {
      shell.hidden = !visible
      if (visible) render()
      else clearTimeout(timer)
    },
    dispose() {
      disposed = true
      clearTimeout(timer)
      clearTimeout(pendingTimer)
      clearTimeout(feedbackTimer)
      shell.remove()
    },
  }
}
