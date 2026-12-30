import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'

/** One native WebSocket per player. Node 22 supplies WebSocket globally. */
export async function connect(url, receive, closed) {
  const socket = new WebSocket(url)
  socket.onmessage = ({ data }) => receive(data)
  socket.onclose = ({ code }) => closed(code)
  await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = () => reject(new Error('WebSocket connection failed'))
  })
  return { send: data => socket.send(data), close: () => socket.close() }
}

/**
 * Use an independent cookie jar, page, JS realm and real browser socket per seat.
 * The protocol driver remains in Node. No access to application globals or DOM.
 * @param {import('playwright-core').Browser} browser
 */
export function playwrightTransport(browser) {
  return async (url, receive, closed) => {
    const context = await browser.newContext()
    try {
      const page = await context.newPage()
      // A real same-origin text resource gives Chromium a loopback document
      // without starting the app's input pump. testLobby covers the UI itself.
      const document = new URL('/contracts/index.mjs', url)
      document.protocol = 'http:'
      await page.goto(document.href)
      await page.exposeFunction('frame', receive)
      await page.exposeFunction('ended', closed)
      await page.evaluate(url => new Promise((resolve, reject) => {
        const socket = window.qaSocket = new WebSocket(url)
        socket.onopen = () => resolve()
        socket.onerror = () => reject(new Error('Browser WebSocket connection failed'))
        socket.onmessage = ({ data }) => window.frame(data)
        socket.onclose = ({ code }) => window.ended(code)
      }), url)
      return {
        send: data => page.evaluate(data => window.qaSocket.send(data), data),
        close: () => context.close()
      }
    } catch (error) {
      await context.close()
      throw error
    }
  }
}

/** Seeded jitter on each leg. Preserve WebSocket ordering. Model a lost
 * reliable frame by stalling the queue for one additional RTT. Only disposable
 * movement updates can actually be discarded, never base-dependent deltas. */
function link(rtt, seed, counters) {
  let due = 0
  const queue = []
  let timer
  function drain() {
    while (queue.length && queue[0].due <= performance.now()) queue.shift().fn()
    if (queue.length) timer = setTimeout(drain, Math.ceil(queue[0].due - performance.now()))
  }
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 2 ** 32
  }
  function deliver(fn, disposable = false) {
    if (!rtt) return fn()
    const lost = random() < 0.02
    if (lost && disposable) {
      counters.dropped++
      return
    }
    if (lost) counters.stalls++
    const now = performance.now()
    due = Math.max(due, now + rtt * (0.4 + 0.2 * random())) + (lost ? rtt : 0)
    // Equal deadlines after a stall must still preserve receive order.
    queue.push({ fn, due })
    if (queue.length === 1) timer = setTimeout(drain, Math.ceil(due - now))
  }
  return { deliver, stop() { clearTimeout(timer); queue.length = 0 } }
}

export function distribution(values) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const percentile = p => +sorted[Math.ceil(p * sorted.length) - 1].toFixed(3)
  return { n: sorted.length, median: percentile(0.5), p95: percentile(0.95), max: percentile(1) }
}

// Pass onStepMs to B05 in loopback test mode and log summary() after a run.
// This measures work on the server independently of replication cadence.
export function measureSimulation() {
  const times = []
  return { onStepMs: ms => times.push(ms), summary: () => distribution(times) }
}

/** @typedef {import('../contracts/index.mjs').State} State */

/** Independent sequencing, delta base, sync client, event ledger and timings
 * for each connection. Keep credentials out of assertion diffs and reports. */
export async function openClient({ url, transport = connect, rtt = 0, createSync }, id) {
  const counters = { dropped: 0, stalls: 0, sent: 0, received: 0 }
  const up = link(rtt, 123 + 2 * id, counters)
  const down = link(rtt, 124 + 2 * id, counters)
  const start = performance.now()
  const pending = new Map()
  const traffic = { peakIssued1s: 0, peakSent1s: 0, peakSent17ms: 0, rateErrors: {} }
  const issued = [], sent = []
  function noteInput(times, seq) {
    const now = performance.now() - start
    times.push(now)
    while (now - times[0] >= 1000) times.shift()
    if (times === issued) traffic.peakIssued1s = Math.max(traffic.peakIssued1s, times.length)
    else {
      traffic.peakSent1s = Math.max(traffic.peakSent1s, times.length)
      const batch = times.filter(t => now - t < 1000 / 60)
      if (batch.length > traffic.peakSent17ms) {
        traffic.peakSent17ms = batch.length
        traffic.burst = { seq, ms: batch.map(t => +t.toFixed(1)) }
      }
    }
  }
  const responses = [], corrections = [], tickIntervals = []
  let failure, stopped = false, pendingReceipt, sync, previousFrame
  const client = {
    id, frames: new Map(), events: new Map(), kickAcks: new Map(), phases: new Set(), errors: [],
    ack: -1, seq: 0, snapshots: 0, welcomes: 0, receiptEchoes: 0, loads: 0,
    /** @type {State|null} */
    state: null,
    send, command, close, check, report
  }

  function check() {
    if (failure) throw failure
  }

  function record(event) {
    assert.ok(typeof event.id === 'string' && event.id.length, 'missing event ID')
    const previous = client.events.get(event.id)
    if (previous) assert.deepEqual(event, previous, 'event ID changed meaning')
    else client.events.set(event.id, event)
  }

  function apply(msg) {
    const before = client.state
    if (msg.type === 'snapshot') {
      client.inputSeq = msg.inputSeq
      client.state = msg.state
      client.snapshots++
    } else {
      assert.equal(before?.matchId, msg.matchId, 'delta without matching snapshot')
      assert.equal(before.tick, msg.baseTick, 'delta base mismatch')
      client.state = { ...before, ...msg.patch, tick: msg.tick }
    }
    const s = client.state
    assert.equal(s.matchId, client.load?.matchId ?? client.room.matchId, 'foreign state')
    assert.ok(!before || s.tick >= before.tick, 'tick regressed')
    assert.ok(Number.isInteger(msg.ack) && msg.ack >= client.ack, 'ack regressed')
    assert.ok(Number.isFinite(msg.serverTime), 'missing server time')
    if (msg.revision !== undefined || client.revision !== undefined) {
      assert.ok(Number.isSafeInteger(msg.revision) && msg.revision > 0, 'invalid seat revision')
      if (client.revision !== undefined || client.load) {
        assert.equal(msg.revision, (client.revision ?? 0) + 1, 'seat revision discontinuity')
      }
      client.revision = msg.revision
    }
    client.ack = msg.ack
    const now = performance.now()
    for (const [seq, when] of pending) {
      if (seq > msg.ack) break
      responses.push(now - when)
      pending.delete(seq)
    }
    if (previousFrame && s.tick > previousFrame.tick && s.phase === 'live' && previousFrame.live) {
      tickIntervals.push((msg.serverTime - previousFrame.time) / (s.tick - previousFrame.tick))
    }
    previousFrame = { tick: s.tick, time: msg.serverTime, live: s.phase === 'live' }
    client.phases.add(s.phase)
    client.frames.set(s.tick, s)
    if (client.frames.size > 80) client.frames.delete(client.frames.keys().next().value)
    assert.equal(new Set(s.events.map(e => e.id)).size, s.events.length, 'duplicate event within state')
    s.events.forEach(record)
    // An event may arrive ahead of its state. Bound attribution by the ack
    // on this seat's first authoritative frame containing that kick.
    for (const e of s.events) {
      if (e.type === 'kick' && !client.kickAcks.has(e.id)) client.kickAcks.set(e.id, msg.ack)
    }

    if (sync) {
      sync.receive(structuredClone(msg))
      const rendered = sync.sample(now)
      assert.equal(rendered?.matchId, s.matchId, 'sync displaying wrong match')
      client.displayedPhase = rendered.phase
    }
  }

  function receive(raw) {
    if (stopped || failure) return
    try {
      const msg = JSON.parse(raw)
      assert.equal(msg.v, 1)
      if (msg.type === 'welcome') {
        if (client.ended !== undefined) return
        assert.ok(msg.token && typeof msg.token === 'string', 'missing seat credential')
        assert.ok(msg.seat === 0 || msg.seat === 1, 'invalid seat')
        if (sync && client.seat !== msg.seat) {
          sync.dispose()
          sync = undefined
        }
        client.seat = msg.seat
        client.token = msg.token
        // A swap or rematch can reissue a provisional credential with a
        // new receipt ID. Confirm each welcome, even on an existing socket.
        pendingReceipt = msg.resumeId
        if (msg.resumeId !== undefined) {
          assert.ok(typeof msg.resumeId === 'string' && msg.resumeId, 'invalid resume receipt ID')
          transmit({ v: 1, type: 'resumed', resumeId: msg.resumeId }, () => { client.welcomes++ })
        } else client.welcomes++
        delete msg.token
        delete msg.resumeId
      }
      assert.ok(!/"[^"]*token[^"]*"\s*:/i.test(JSON.stringify(msg)) &&
        !(msg.type !== 'welcome' && client.token && raw.includes(client.token)), 'credential exposed')
      if (msg.room) {
        client.room = msg.room
        if (msg.room.phase === 'countdown') client.phases.add('countdown')
      }
      switch (msg.type) {
        case 'resumed':
          // Private confirmation, never a sync message or a second welcome.
          if (client.ended === undefined && pendingReceipt && msg.resumeId === pendingReceipt) {
            pendingReceipt = undefined
            client.receiptEchoes++
          }
          return
        case 'welcome':
          if (!sync && createSync) sync = createSync({
            send: transmit, seat: msg.seat, onCorrection: metres => corrections.push(metres)
          })
          break
        case 'load':
          if (client.load?.matchId !== msg.matchId) {
            client.state = null
            client.frames.clear()
            client.phases.clear()
            client.events.clear()
            client.kickAcks.clear()
            pending.clear()
            previousFrame = null
            client.revision = undefined
            client.ack = -1
            client.seq = 0
          }
          client.load = msg
          client.loads++
          break
        case 'snapshot': case 'delta': return apply(msg)
        case 'event': record(msg.event); break
        case 'error':
          assert.ok(/^[A-Za-z0-9_-]+$/.test(msg.code), 'missing error code')
          if (msg.code === 'RATE_LIMITED') {
            const reason = msg.message.includes('queued') ? 'queue' : 'limiter'
            traffic.rateErrors[reason] = (traffic.rateErrors[reason] ?? 0) + 1
          }
          client.errors.push(msg.code)
          break
        case 'disconnect': client.disconnect = msg; break
        case 'closed': client.closed = msg.reason; break
        case 'pong': client.pong = msg.time; break
      }
      sync?.receive(msg)
    } catch (error) {
      failure = error
    }
  }

  const socket = await transport(url, data => {
    counters.received += Buffer.byteLength(data)
    down.deliver(() => receive(data))
  }, code => {
    client.ended = code
  })

  function transmit(msg, onSent) {
    const raw = JSON.stringify(msg)
    if (msg.type === 'input') noteInput(issued, msg.command.seq)
    up.deliver(() => {
      if (stopped) return
      if (msg.type === 'input') noteInput(sent, msg.command.seq)
      counters.sent += Buffer.byteLength(raw)
      Promise.resolve().then(async () => {
        if (stopped || client.ended !== undefined) return
        const sent = await socket.send(raw)
        if (onSent && !stopped && client.ended === undefined) {
          assert.ok(sent !== false, 'resume receipt send failed')
          onSent()
        }
      }).catch(error => { failure = error })
    }, msg.type === 'input' && msg.command.action === 'none')
  }

  function send(type, fields = {}) {
    check()
    transmit({ v: 1, type, ...fields })
  }

  /** @param {Partial<import('../contracts/index.mjs').Command>} overrides */
  function command(overrides) {
    const { tick, matchId } = client.state
    const c = {
      matchId, tick, seq: ++client.seq, move: { x: 0, z: 0 }, aim: { x: 1, z: 0 },
      action: 'none', edge: 'hold', held: 0, sprint: false, shield: false, assist: 1,
      ...overrides
    }
    pending.set(c.seq, performance.now())
    if (sync) sync.input(c)
    else send('input', { command: c })
    return c
  }

  function report() {
    const seconds = (performance.now() - start) / 1000
    return {
      seat: client.seat, revision: client.revision, phases: [...client.phases], tick: client.state?.tick,
      errors: client.errors.slice(-5), traffic, ...counters,
      errorCounts: Object.fromEntries([...new Set(client.errors)].map(code =>
        [code, client.errors.filter(error => error === code).length])),
      upBytesPerSecond: Math.round(counters.sent / seconds),
      downBytesPerSecond: Math.round(counters.received / seconds),
      inputToAckMs: distribution(responses), syncCorrectionM: distribution(corrections),
      serverClockMsPerTick: distribution(tickIntervals)
    }
  }

  async function close() {
    if (stopped) return
    stopped = true
    up.stop()
    down.stop()
    sync?.dispose()
    await socket.close()
  }
  return client
}

/** Poll accumulated observations, including transient phases. Fail at the
 * first protocol error, even if a later frame would satisfy the predicate. */
export async function until(peers, label, predicate, timeout = 6000) {
  const deadline = performance.now() + timeout
  for (;;) {
    peers.forEach(p => p.check())
    if (predicate()) return
    if (performance.now() > deadline || peers.some(p => p.ended !== undefined)) {
      throw new Error(`${label}: ${JSON.stringify(peers.map(p => p.report()))}`)
    }
    await sleep(10)
  }
}
