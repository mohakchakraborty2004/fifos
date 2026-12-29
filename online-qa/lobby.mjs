import assert from 'node:assert/strict'
import { until } from './client.mjs'

/** Actual application screens, in addition to the protocol-level journeys.
 * Observe only public load fields. Never capture a trace containing tokens.
 * @param {{url:string, browser:import('playwright-core').Browser}} options */
export async function testLobby({ url, browser }) {
  const origin = new URL(url)
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname) &&
    origin.protocol === 'http:' && !origin.username && !origin.password)
  const contexts = []
  async function visit() {
    const context = await browser.newContext()
    contexts.push(context)
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)
    const client = {
      page, actions: [],
      click: name => page.getByRole('button', { name, exact: true }).click(),
      field: name => page.getByLabel(name, { exact: true })
    }
    page.on('websocket', ws => {
      if (new URL(ws.url()).pathname !== '/ws') return
      ws.on('framesent', ({ payload }) => {
        const msg = JSON.parse(String(payload))
        if (msg.type !== 'input' || !client.load || msg.command.matchId !== client.load.matchId) return
        const { seq, move, action, edge } = msg.command
        if (Math.hypot(move.x, move.z) > 0) client.moved ??= seq
        if (action !== 'none') {
          const last = client.actions.at(-1)
          if (last?.action !== action || last.edge !== edge) client.actions.push({ seq, action, edge })
        }
      })
      ws.on('framereceived', ({ payload }) => {
        const msg = JSON.parse(String(payload))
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
    const home = await visit()
    const away = await visit()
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
    // B04 defaults. Context selects J pass/contain and K shot/tackle.
    await Promise.all(both.map(async (c, i) => {
      const key = i ? 'KeyA' : 'KeyD'
      await c.page.keyboard.down(key)
      await c.page.keyboard.press('KeyJ', { delay: 150 })
      await c.page.keyboard.press('KeyK', { delay: 250 })
      await c.page.keyboard.up(key)
    }))
    await until([], 'acknowledged movement and J/K actions on both pages', () =>
      both.every(c => c.ack >= c.moved &&
        ['press', 'hold', 'release'].every(edge => c.actions.some(a => a.seq <= c.ack && a.edge === edge)) &&
        c.actions.some(a => a.seq <= c.ack && ['pass', 'contain'].includes(a.action)) &&
        c.actions.some(a => a.seq <= c.ack && ['shot', 'tackle'].includes(a.action))))
    return { ...home.load, actions: both.map(c => c.actions) }
  } finally {
    await Promise.all(contexts.map(c => c.close()))
  }
}
