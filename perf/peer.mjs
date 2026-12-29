import { installClientProbe } from './browser.mjs'

/** One command per newly received authoritative state. The backward kickoff
 * tests defensive transitions, including the possibility of a corner.
 */
function controlHome(peer) {
  const s = peer.state
  const aim = { x: 1, z: 0 }
  if (s.phase === 'kickoff') {
    peer.command({ action: 'power', held: 0.85, aim: { x: -1, z: 0.38 }, edge: 'release' })
  } else if (s.phase === 'restart' && s.restart.team === 0) {
    peer.command({ action: 'pass', edge: 'release', held: 0.2, aim })
  } else if (s.phase === 'live') {
    const p = s.players.find(q => q.id === s.selected[0])
    const x = s.ball.pos.x - p.pos.x
    const z = s.ball.pos.z - p.pos.z
    const distance = Math.hypot(x, z) || 1
    const near = distance < 2
    peer.command({
      action: near ? 'shot' : 'none', edge: near ? 'release' : 'hold', held: near ? 0.6 : 0,
      move: { x: x / distance, z: z / distance }, sprint: true, aim
    })
  }
}

/** Measure Away with a real protocol opponent on the same host.
 * @param {object} chromium Playwright browser type
 * @param {object} options Inject D01 openClient and until from online-qa/client.mjs.
 */
export async function captureWithPeer(chromium, { url, launch, quality = 'auto', openClient, until }) {
  const ws = new URL('/ws', url)
  if (ws.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(ws.hostname)) {
    throw new Error('Use an HTTP loopback QA URL')
  }
  if (!['auto', 'low', 'high'].includes(quality)) throw new Error('Unsupported quality')
  ws.protocol = 'ws:'
  const peer = await openClient({ url: ws.href }, 0)
  let browser, driver, failure
  try {
    browser = await chromium.launch(launch)
    peer.send('create', { nickname: 'Home' })
    const viewport = { width: 1920, height: 1080 }
    const page = await browser.newPage({
      viewport: quality === 'low' ? { width: 768, height: 432 } : viewport
    })
    page.on('pageerror', err => { failure ??= err })
    await page.addInitScript(installClientProbe, { quality })
    await page.goto(url)
    await page.setViewportSize(viewport)
    const click = name => page.getByRole('button', { name, exact: true }).click()
    await click('Join Room')
    await page.getByLabel('Nickname').fill('Away')
    await until([peer], 'room', () => peer.room)
    await page.getByLabel('Room code').fill(peer.room.code)
    await click('Join Room')
    await click('Ready')
    peer.send('ready', { ready: true })
    await until([peer], 'load', () => peer.load)
    peer.send('loaded', { matchId: peer.load.matchId })
    let last = -1
    driver = setInterval(() => {
      if (failure || !peer.state || last === peer.state.tick) return
      last = peer.state.tick
      try { controlHome(peer) } catch (error) { failure = error }
    }, 15)
    await page.waitForFunction(() => window.d04Capture().frames.length >= 2)
    await page.keyboard.down('Shift')
    await page.keyboard.down('KeyA')
    const deadline = performance.now() + 60000
    for (let n = 0; peer.state.tick < 1950; n++) {
      peer.check()
      if (failure) throw failure
      if (performance.now() > deadline) throw new Error('Match failed to reach tick 1950')
      await page.keyboard.press(n % 2 ? 'KeyJ' : 'KeyK', { delay: n % 2 ? 175 : 480 })
    }
    const result = await page.evaluate(() => window.d04Capture())
    if (failure) throw failure
    peer.send('leave')
    return result
  } finally {
    clearInterval(driver)
    await peer.close()
    await browser?.close()
  }
}
