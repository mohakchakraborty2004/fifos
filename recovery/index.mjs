const KEY = 'fifos.recovery.v1'
const GRACE_MS = 45_000
const RECEIPT_RETRY_MS = [500, 1000]

/** @typedef {0|1} Seat */
/** @typedef {{token:string,seat:Seat,until:number|null}} Session */
/** @typedef {{v:1,type:'resumed',resumeId:string}} Receipt */
/**
 * @typedef {object} RecoveryStatus
 * @property {'connected'|'reconnecting'|'resuming'|'expired'|'rejected'|'left'|'closed'|'opponent-disconnected'|'opponent-reconnected'|'opponent-timeout'} type
 * @property {Seat} seat Affected seat.
 * @property {number} [until] Local epoch ms for retries, server epoch ms for opponent.
 */

/**
 * One instance per seat and server. Forward only the current socket's callbacks.
 * Call onOpen on initial connection too, so a reload can recover the session.
 * Forward snapshots to sync as usual. "connected" confirms seat ownership, and
 * the server's full snapshot supplies the state to resume playing from. If
 * receive returns false, retire that socket and skip handling the welcome.
 *
 * @param {object} options
 * @param {(message:import('../contracts/index.mjs').ClientMessage|Receipt)=>void|boolean} options.send
 * @param {()=>void|Promise<void>} options.connect Reopen transport, forwarding open/close.
 * @param {Pick<Storage,'getItem'|'setItem'|'removeItem'>} [options.storage] Per-tab, server-scoped session storage.
 * @param {(status:RecoveryStatus)=>void} [options.onStatus] Never includes a token.
 */
export function createRecovery({ send, connect, storage, onStatus = () => {} }) {
  /** @type {Session|null} */
  let session = null
  // Only the current transport can confirm its latest rotation. Never save
  // this ID or an older credential across connections.
  /** @type {string|null} */
  let pendingReceipt = null
  /** @type {ReturnType<typeof setTimeout>|undefined} */
  let receiptRetry
  /** @type {boolean|null} */
  let open = null
  let disposed = false
  let delay = 250
  let serverOffset = 0
  /** @type {ReturnType<typeof setTimeout>|undefined} */
  let retry
  /** @type {ReturnType<typeof setTimeout>|undefined} */
  let expiry
  /** @type {ReturnType<typeof setTimeout>|undefined} */
  let opponentTimer
  /** @type {{seat:Seat,until:number}|null} */
  let opponent = null

  try {
    const saved = JSON.parse(storage?.getItem(KEY) ?? 'null')
    if (typeof saved?.token === 'string' && saved.token &&
        (saved.seat === 0 || saved.seat === 1) &&
        (saved.until === null || Number.isFinite(saved.until))) {
      session = saved
    }
  } catch { /* Storage may be disabled or unreadable. */ }

  function persist() {
    try {
      if (session) storage?.setItem(KEY, JSON.stringify(session))
      else storage?.removeItem(KEY)
    } catch { /* Retain the current credential in memory. */ }
  }

  function cancelRetries() {
    clearTimeout(retry)
    clearTimeout(expiry)
    retry = expiry = undefined
    delay = 250
  }

  function clearReceipt() {
    clearTimeout(receiptRetry)
    receiptRetry = undefined
    pendingReceipt = null
  }

  // Only an echo clears the deadline. After the last attempt the connection
  // remains usable and a delayed matching echo can still confirm ownership.
  /** @param {string} resumeId */
  function sendReceipt(resumeId, attempt = 0) {
    try {
      if (send({ v: 1, type: 'resumed', resumeId }) === false) return false
    } catch {
      return false
    }
    if (pendingReceipt === resumeId && attempt < RECEIPT_RETRY_MS.length) {
      receiptRetry = setTimeout(() => {
        if (open && pendingReceipt === resumeId) sendReceipt(resumeId, attempt + 1)
      }, RECEIPT_RETRY_MS[attempt])
    }
    return true
  }

  function clearOpponent() {
    clearTimeout(opponentTimer)
    opponent = null
  }

  /** @param {'left'|'expired'|'closed'|'rejected'} type */
  function finish(type) {
    cancelRetries()
    clearOpponent()
    clearReceipt()
    const previous = session
    session = null
    persist()
    if (previous) onStatus({ type, seat: previous.seat })
  }

  // A failed dial or a second close must never renew the original grace period.
  function graceDeadline() {
    if (!session) return
    if (session.until === null) {
      session.until = Date.now() + GRACE_MS
      persist()
    }
    const remaining = session.until - Date.now()
    if (remaining <= 0) {
      finish('expired')
      return
    }
    expiry ??= setTimeout(() => finish('expired'), remaining)
    return session.until
  }

  function scheduleRetry() {
    if (!session || retry !== undefined) return
    const until = graceDeadline()
    if (until === undefined) return
    retry = setTimeout(() => {
      retry = undefined
      if (graceDeadline() === undefined) return
      // ALREADY_CONNECTED can race the old socket's close on the server.
      if (open) return resume()
      try {
        Promise.resolve(connect()).catch(onClose)
      } catch {
        onClose()
      }
    }, delay)
    delay = Math.min(delay * 2, 4000)
    onStatus({ type: 'reconnecting', seat: session.seat, until })
  }

  function resume() {
    const until = graceDeadline()
    if (!session || until === undefined) return
    onStatus({ type: 'resuming', seat: session.seat, until })
    try {
      send({ v: 1, type: 'resume', token: session.token })
    } catch {
      onClose()
    }
  }

  function onOpen() {
    if (disposed || open) return
    open = true
    clearTimeout(retry)
    retry = undefined
    resume()
  }

  function onClose() {
    if (disposed) return
    open = false
    clearReceipt()
    scheduleRetry()
  }

  /** @param {Seat} seat @param {number} until */
  function interrupted(seat, until) {
    if (opponent?.seat === seat && opponent.until === until) return
    clearOpponent()
    opponent = { seat, until }
    // Only the server can settle the forfeit. This signal is for the UI.
    opponentTimer = setTimeout(() => {
      onStatus({ type: 'opponent-timeout', seat })
    }, Math.max(0, until - (Date.now() + serverOffset)))
    onStatus({ type: 'opponent-disconnected', seat, until })
  }

  /** @param {import('../contracts/index.mjs').ServerMessage|Receipt} msg */
  function receive(msg) {
    if (disposed || open === false || msg?.v !== 1) return
    if (msg.type === 'resumed') {
      if (session && pendingReceipt !== null && msg.resumeId === pendingReceipt) {
        clearReceipt()
        session.until = null
        persist()
      }
      return
    }
    if (msg.type === 'welcome') {
      if ((msg.seat !== 0 && msg.seat !== 1) || typeof msg.token !== 'string' || !msg.token) return
      const { resumeId, seat, token } = msg
      if (resumeId !== undefined) {
        if (!open || !session || typeof resumeId !== 'string' || !resumeId) return false
        if (resumeId === pendingReceipt) return
      }
      if (session && session.seat !== seat) clearOpponent()
      // The owner can change sides. A second rotation may reuse the token
      // with a new receipt ID. Store the complete assignment before sending.
      clearReceipt()
      pendingReceipt = resumeId ?? null
      session = { token, seat, until: pendingReceipt ? session?.until ?? null : null }
      persist()
      if (pendingReceipt) {
        if (!sendReceipt(pendingReceipt)) {
          onClose()
          return false
        }
        if (!open || disposed) return false
      }
      open = true
      // A queued receipt can still be lost. Suspend expiry while connected,
      // but retain the retry deadline for a drop or reload until the echo.
      cancelRetries()
      onStatus({ type: 'connected', seat })
    }
    if (!open || !session) return
    if (msg.type === 'closed') return finish('closed')
    if (session.until !== null && !pendingReceipt) {
      if (msg.type !== 'error') return
      if (msg.code === 'ALREADY_CONNECTED' || msg.code === 'RATE_LIMITED') return scheduleRetry()
      return finish('rejected')
    }
    if (msg.type === 'snapshot' || msg.type === 'delta') {
      if (Number.isFinite(msg.serverTime)) serverOffset = msg.serverTime - Date.now()
    } else if (msg.type === 'disconnect' && msg.seat !== session.seat && Number.isFinite(msg.until)) {
      interrupted(msg.seat, msg.until)
    } else if (opponent && (msg.type === 'lobby' || msg.type === 'welcome' || msg.type === 'load')) {
      const { seat } = opponent
      if (msg.room.seats[seat]?.connected) {
        clearOpponent()
        onStatus({ type: 'opponent-reconnected', seat })
      }
    }
  }

  /** Confirmed quit. Disarm recovery even if the socket fails during send. */
  function leave() {
    if (disposed || !session) return
    const notify = open
    open = false
    finish('left')
    if (notify) {
      try { send({ v: 1, type: 'leave' }) } catch { /* Already disconnected. */ }
    }
  }

  /** Stop observing the socket, preserving the credential for a tab reload. */
  function dispose() {
    disposed = true
    clearReceipt()
    cancelRetries()
    clearOpponent()
    session = null
  }

  return { receive, onClose, onOpen, leave, dispose }
}
