import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { until } from './client.mjs'

/** Actual application screens, in addition to the protocol-level journeys.
 * Observe only public load fields. Never capture a trace containing tokens.
 * @param {{url:string, browser:import('playwright-core').Browser, secondBrowser?:import('playwright-core').Browser, rapid?:boolean, log?:Function}} options */
export async function testLobby({ url, browser, secondBrowser, rapid = !secondBrowser, log }) {
  const origin = new URL(url)
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname) &&
    origin.protocol === 'http:' && !origin.username && !origin.password)
  const contexts = []
  async function visit(process) {
    const context = await process.newContext({ viewport: { width: 1280, height: 720 } })
    contexts.push(context)
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)
    const client = {
      page, actions: [], errors: {}, releases: [], kicks: [],
      sent: 0, peak17ms: 0, peak1s: 0, maxGapMs: 0,
      click: name => page.getByRole('button', { name, exact: true }).click(),
      field: name => page.getByLabel(name, { exact: true })
    }
    if (secondBrowser) {
      // Chromium timestamps avoid mistaking delayed Playwright callbacks for bursts.
      const cdp = await context.newCDPSession(page)
      await cdp.send('Network.enable')
      const times = []
      cdp.on('Network.webSocketFrameSent', ({ timestamp, response }) => {
        if (response.opcode !== 1) return
        const msg = JSON.parse(response.payloadData)
        if (msg.type !== 'input') return
        const ms = timestamp * 1000
        if (times.length) client.maxGapMs = Math.max(client.maxGapMs, Math.round(ms - times.at(-1)))
        times.push(ms)
        while (ms - times[0] >= 1000) times.shift()
        client.peak1s = Math.max(client.peak1s, times.length)
        client.peak17ms = Math.max(client.peak17ms, times.filter(t => ms - t < 1000 / 60).length)
        client.sent++
      })
    }
    page.on('websocket', ws => {
      if (new URL(ws.url()).pathname !== '/ws') return
      ws.on('framesent', ({ payload }) => {
        const msg = JSON.parse(String(payload))
        if (msg.type !== 'input' || !client.load || msg.command.matchId !== client.load.matchId) return
        const { seq, move, action, edge } = msg.command
        if (edge === 'release') client.releases.push({ seq, action })
        if (Math.hypot(move.x, move.z) > 0) client.moved ??= seq
        if (action !== 'none') {
          const last = client.actions.at(-1)
          if (edge !== 'hold' || last?.action !== action || last.edge !== edge) client.actions.push({ seq, action, edge })
        }
      })
      ws.on('framereceived', ({ payload }) => {
        const msg = JSON.parse(String(payload))
        if (msg.type === 'error') {
          const key = msg.code === 'RATE_LIMITED' && msg.message.includes('queued') ? 'QUEUE_FULL' : msg.code
          client.errors[key] = (client.errors[key] ?? 0) + 1
        }
        if (msg.type === 'event' && msg.event.type === 'kick' && msg.event.kind === 'pass' &&
            msg.event.team === 0 && !client.kickoffTaken) client.kicks.push(msg.event.id)
        if (msg.type === 'event' && msg.event.type === 'restart' && msg.event.reason === 'taken') {
          client.kickoffTaken = true
        }
        if (msg.type === 'load') {
          const { matchId, seed, rosterVersion, room } = msg
          client.load = { matchId, seed, rosterVersion, clubs: room.seats.map(s => s.clubId) }
        }
        if (msg.type === 'snapshot') {
          client.snapshot = msg.state.matchId
          client.phase = msg.state.phase
        }
        if (msg.type === 'delta' && msg.patch.phase) client.phase = msg.patch.phase
        if ('ack' in msg) {
          client.ack = msg.ack
          client.tick = msg.state?.tick ?? msg.tick
        }
      })
    })
    await page.goto(url)
    return client
  }
  try {
    const home = await visit(browser)
    const away = await visit(secondBrowser ?? browser)
    await home.click('Create Room')
    await home.field('Nickname').fill('Ada')
    await home.click('Create Room')
    const invite = home.page.locator('[data-room-code]')
    await invite.waitFor()
    const code = (await invite.innerText()).trim()
    assert.match(code, /^[A-HJ-KM-NP-Z2-9]{6}$/)
    await away.click('Join Room')
    await away.field('Nickname').fill('Ben')
    await away.field('Room code').fill(code.toLowerCase())
    await away.click('Join Room')
    await home.field('Your club').selectOption('CBA')
    await away.field('Your club').selectOption('VGR')
    await home.click('Ready')
    await away.click('Ready')
    await until([], 'both app pages load a real match', () =>
      [home, away].every(c => c.snapshot && c.snapshot === c.load?.matchId), 20_000)
    assert.deepEqual(home.load, away.load)
    assert.deepEqual(home.load.clubs, ['CBA', 'VGR'])
    const both = [home, away]
    await until([], 'app kickoff', () =>
      both.every(c => c.tick >= 180 && ['live', 'kickoff', 'restart'].includes(c.phase)), 15_000)
    if (!rapid) {
      // Only real keyboard controls. No delayed frames, retries or simulated loss.
      await Promise.all(both.map(async ({ page }, i) => {
        const key = i ? 'KeyA' : 'KeyD'
        await page.keyboard.down(key)
        await page.keyboard.press('KeyJ', { delay: 320 })
        await page.keyboard.up(key)
      }))
      await sleep(10_000)
      const clients = both.map(({ page, click, field, load, ...summary }) => summary)
      log?.({ ...home.load, clients })
      for (const [seat, c] of clients.entries()) {
        const action = seat ? 'contain' : 'pass'
        assert.ok(c.sent > 0 && c.ack >= c.moved, 'no acknowledged movement')
        assert.deepEqual(c.actions.filter(a => a.edge !== 'hold').map(a => [a.action, a.edge]),
          [[action, 'press'], [action, 'release']], 'missing or repeated J transitions')
        assert.equal(c.releases.length, 1, 'missed or repeated J release')
        assert.equal(c.releases[0].action, action)
        assert.ok(c.ack >= c.releases[0].seq, 'release unacknowledged')
        assert.equal(c.kicks.length, 1, 'missing or repeated kickoff pass')
        assert.deepEqual(c.errors, {}, 'normal keyboard play rejected by host')
      }
      assert.deepEqual(home.kicks, away.kicks)
      return { ...home.load, clients }
    }
    // B04 defaults. Context selects J pass/contain and K shot/tackle.
    await Promise.all(both.map(async (c, i) => {
      const key = i ? 'KeyA' : 'KeyD'
      await c.page.keyboard.down(key)
      await c.page.keyboard.press('KeyJ', { delay: 150 })
      await c.page.keyboard.press('KeyK', { delay: 250 })
      await c.page.keyboard.up(key)
    }))
    // Preserve rapid taps across slow render frames. Both buttons can be
    // pressed and released between samples, without a sampled hold.
    await sleep(6000)
    const clients = both.map(({ page, click, field, load, ...summary }) => summary)
    log?.({ ...home.load, clients })
    for (const c of clients) {
      assert.ok(c.ack >= c.moved, 'no acknowledged movement')
      assert.deepEqual(c.errors, {}, 'normal keyboard play rejected by host')
      const edges = c.actions.filter(a => a.edge !== 'hold')
      assert.deepEqual(edges.map(a => a.edge), ['press', 'release', 'press', 'release'],
        'missing or repeated rapid J/K transitions')
      assert.deepEqual(c.releases, [edges[1], edges[3]].map(({ action, seq }) => ({ action, seq })))
      for (const [index, actions] of [[0, ['pass', 'contain']], [2, ['shot', 'tackle']]]) {
        assert.ok(actions.includes(edges[index].action))
        assert.equal(edges[index + 1].action, edges[index].action)
        assert.ok(c.ack >= edges[index + 1].seq, 'release unacknowledged')
      }
    }
    return { ...home.load, clients }
  } finally {
    await Promise.all(contexts.map(c => c.close()))
  }
}
