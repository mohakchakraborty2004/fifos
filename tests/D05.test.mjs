import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseEnv } from 'node:util'
import { clubs, rosterVersion } from '../roster/index.mjs'
import { WS_PATH } from '../contracts/index.mjs'
import { openClient, until } from '../online-qa/client.mjs'
import { testLobby } from '../online-qa/lobby.mjs'

const read = file => readFile(new URL('../' + file, import.meta.url), 'utf8')
const url = process.env.FIFOS_RELEASE_URL
const skip = !url && 'Set FIFOS_RELEASE_URL to the unpacked npm start origin for release acceptance'

test('D05 release defaults, locked runtime notices and saved squads', async () => {
  const config = parseEnv(await read('distribution/server.env.example'))
  assert.deepEqual(config, { HOST: '127.0.0.1', PORT: '8080', FIFOS_TEST_MODE: '0' })
  const { packages } = JSON.parse(await read('package-lock.json'))
  const credits = await read('distribution/CREDITS.md')
  for (const name of Object.keys(packages[''].dependencies)) {
    assert.ok(credits.includes(packages['node_modules/' + name].version), name)
    assert.ok(credits.includes((await read('node_modules/' + name + '/LICENSE')).trim()), name)
  }
  assert.equal(clubs.length, 8)
  for (const club of clubs) {
    assert.equal(club.players.length, 23)
    assert.equal(new Set(club.xi).size, 11)
    assert.ok(club.xi.every(id => club.players.some(player => player.id === id)))
  }
})

function localOrigin() {
  const origin = new URL(url)
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname))
  assert.equal(origin.protocol, 'http:')
  assert.equal(origin.href, origin.origin + '/')
  return origin
}

test('D05 production host pairs two seats and advances a shared match', { skip }, async t => {
  const socket = new URL(WS_PATH, localOrigin())
  socket.protocol = 'ws:'
  const peers = []
  t.after(() => Promise.all(peers.map(p => p.close())))
  for (const seat of [0, 1]) peers.push(await openClient({ url: socket.href }, seat))
  const [a, b] = peers
  a.send('create', { nickname: 'Host' })
  await until(peers, 'created', () => a.welcomes)
  b.send('join', { nickname: 'Guest', code: a.room.code })
  await until(peers, 'joined', () => b.welcomes && a.room.seats[1]?.connected)
  assert.deepEqual([a.seat, b.seat], [0, 1])
  assert.equal(a.room.code, b.room.code)
  assert.ok(a.token !== b.token)
  for (const p of peers) p.send('ready', { ready: true })
  await until(peers, 'load', () => peers.every(p => p.loads))
  assert.equal(a.load.matchId, b.load.matchId)
  assert.equal(a.load.rosterVersion, rosterVersion)
  for (const p of peers) p.send('loaded', { matchId: p.load.matchId })
  await until(peers, 'clock advances', () => peers.every(p => p.state?.tick > 0))
  const tick = Math.min(a.state.tick, b.state.tick)
  assert.equal(a.frames.get(tick).players.length, 22)
  assert.deepEqual(a.frames.get(tick), b.frames.get(tick))
  for (const p of peers) assert.deepEqual(p.errors, [])
})

// Compare the integrated sources with the actual production server, including
// optional visual paths that a particular browser or graphics tier may skip.
async function checkVisualFiles(origin) {
  const folders = ['athlete', 'ball', 'camera', 'identity', 'lighting', 'motion', 'pitch', 'stadium']
  for (const folder of folders) {
    const dir = new URL('../' + folder + '/', import.meta.url)
    for (const name of await readdir(dir)) {
      if (!/^[\w-]+\.mjs$/.test(name)) continue
      const path = '/' + folder + '/' + name
      const response = await fetch(new URL(path, origin), { redirect: 'error' })
      assert.equal(response.status, 200, 'Missing release file ' + path)
      assert.match(response.headers.get('content-type'), /^(text|application)\/javascript\b/)
      const expected = await readFile(new URL(name, dir))
      assert.ok(expected.equals(Buffer.from(await response.arrayBuffer())), 'Stale release file ' + path)
    }
  }
}

test('D05 unpacked game joins from two browser profiles and acknowledges play', { skip }, async t => {
  const origin = localOrigin()
  const response = await fetch(origin, { redirect: 'error' })
  assert.equal(response.status, 200, 'npm start must serve the game at /')
  assert.match(response.headers.get('content-type'), /^text\/html/)
  assert.equal((await fetch(new URL('/metrics', origin))).status, 404, 'Disable test mode')
  await checkVisualFiles(origin)
  for (const path of ['/.env', '/.git/config', '/.ao/session.json', '/distribution/package.py',
    '/athlete/MAKEHUMAN.md', '/athlete/PROVENANCE.md', '/athlete/MakeHuman.exe',
    '/athlete/tools/convert.mjs', '/athlete/credentials.mjs', '/athlete/private-trace.mjs',
    '/online-qa/trace.mjs', '/online-qa/trace.jsonl', '/reference/footage.mp4']) {
    const result = await fetch(new URL(path, origin), { method: 'HEAD', redirect: 'error' })
    assert.equal(result.status, 404, 'Unexpected public route ' + path)
  }
  const { chromium } = await import('playwright')
  const browser = await chromium.launch({ executablePath: process.env.FIFOS_QA_CHROMIUM })
  t.after(() => browser.close())
  const match = await testLobby({ url: origin.href, browser })
  assert.equal(match.rosterVersion, rosterVersion)
  t.diagnostic('Two browser profiles joined match ' + match.matchId)
})

// DOM event timestamps and handler dispatch can differ greatly on software
// renderers. Align Chromium's monotonic socket times to performance.now().
async function observeKeys(p) {
  const cdp = await p.page.context().newCDPSession(p.page)
  await cdp.send('Performance.enable')
  await cdp.send('Network.enable')
  const { metrics } = await cdp.send('Performance.getMetrics')
  const start = metrics.find(m => m.name === 'NavigationStart').value
  p.moves = []
  cdp.on('Network.webSocketFrameSent', ({ timestamp, response }) => {
    const msg = JSON.parse(response.payloadData)
    if (msg.type !== 'input' || msg.command.matchId !== p.matchId) return
    const { seq, move, action, edge, held } = msg.command
    p.moves.push({ seq, time: (timestamp - start) * 1000, moving: Math.hypot(move.x, move.z) > 0 })
    const key = ['pass', 'contain'].includes(action) ? p.J : ['shot', 'tackle'].includes(action) ? p.K : null
    if (!key) return
    key[edge] ??= seq
    if (edge === 'release') key.heldMs = Math.round(held * 1000)
  })
  await p.page.evaluate(() => {
    for (const type of ['keydown', 'keyup']) {
      addEventListener(type, event => {
        if (!event.repeat && /^Key[ADJK]$/.test(event.code)) {
          performance.mark(event.code + type, { detail: event.timeStamp })
        }
      }, { capture: true, passive: true })
    }
  })
}

async function measureKeys(p) {
  const events = await p.page.evaluate(() => Object.fromEntries(
    performance.getEntriesByType('mark').filter(e => /^Key[ADJK]key(down|up)$/.test(e.name))
      .map(e => [e.name, { event: e.detail, dispatch: e.startTime }])
  ))
  const movement = p.seat ? 'KeyA' : 'KeyD'
  const down = events[movement + 'keydown'].dispatch
  const up = events[movement + 'keyup'].dispatch
  const move = p.moves.find(m => m.moving && m.time >= down && m.time < up)
  const neutral = p.moves.find(m => !m.moving && m.time >= up)
  p.moved = move?.seq ?? null
  p.neutral = neutral?.seq ?? null
  for (const key of ['J', 'K']) {
    const press = events['Key' + key + 'keydown']
    const release = events['Key' + key + 'keyup']
    p[key].domMs = Math.round(release.event - press.event)
    p[key].dispatchMs = Math.round(release.dispatch - press.dispatch)
  }
}

// Preserve a fixed rapid sequence independently of the shared lobby journey.
// Keep only action sequences, counts and public match data. Never log invites.
async function twoProcesses(t, { spaced = false, overhead = false } = {}) {
  const origin = localOrigin()
  const { chromium } = await import('playwright')
  const modules = ['/node_modules/three/build/three.module.js', '/node_modules/three/build/three.core.js',
    '/athlete/index.mjs', '/identity/index.mjs']
  if ((await readdir(new URL('../athlete/', import.meta.url))).includes('anatomy.mjs')) {
    modules.push('/athlete/anatomy.mjs', '/athlete/surface.mjs', '/identity/surface.mjs')
  }
  async function player() {
    const browser = await chromium.launch({
      executablePath: process.env.FIFOS_QA_CHROMIUM,
      args: overhead ? ['--disable-webgl'] : []
    })
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
    page.setDefaultTimeout(15_000)
    const p = {
      page, rejected: 0, limited: 0, liveTicks: new Set(), ack: -1, J: {}, K: {},
      external: 0, loaded: new Set(),
      click: name => page.getByRole('button', { name, exact: true }).click(),
      field: name => page.getByLabel(name, { exact: true })
    }
    // Count off-site attempts even if blocked. Never retain query strings.
    page.on('request', request => {
      const target = new URL(request.url())
      if (['http:', 'https:'].includes(target.protocol) && target.origin !== origin.origin) p.external++
    })
    page.on('response', response => {
      const target = new URL(response.url())
      if (target.origin === origin.origin && response.ok()) p.loaded.add(target.pathname)
    })
    page.on('websocket', socket => {
      if (new URL(socket.url()).origin !== 'ws://' + origin.host) p.external++
      if (socket.url() !== 'ws://' + origin.host + WS_PATH) return
      socket.on('framereceived', ({ payload }) => {
        const msg = JSON.parse(String(payload))
        if (msg.type === 'error') {
          p.rejected++
          if (msg.code === 'RATE_LIMITED') p.limited++
        }
        if (msg.type === 'welcome') p.seat = msg.seat
        if (msg.type === 'snapshot') p.matchId = msg.state.matchId
        if (msg.type === 'snapshot' || msg.type === 'delta') {
          p.ack = msg.ack
          p.phase = msg.state?.phase ?? msg.patch?.phase ?? p.phase
          if (p.phase === 'live') p.liveTicks.add(msg.state?.tick ?? msg.tick)
        }
      })
    })
    return p
  }

  const home = await player()
  const away = await player()
  const both = [home, away]
  await home.page.goto(origin.href)
  await home.click('Create Room')
  await home.field('Nickname').fill('Nora')
  await home.click('Create Room')
  const code = (await home.page.locator('[data-room-code]').innerText()).trim()
  assert.ok(/^[A-HJ-KM-NP-Z2-9]{6}$/.test(code))
  if (spaced) {
    await home.page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: origin.origin })
    await home.click('Copy Invite Link')
    await home.page.getByText('Invite copied').waitFor()
    const invite = await home.page.evaluate(() => navigator.clipboard.readText())
    assert.ok(invite === origin.href + '?room=' + code, 'Invite must preserve the server address')
    await away.page.goto(invite)
    assert.ok(await away.field('Room code').inputValue() === code, 'Code must be prefilled')
  } else {
    await away.page.goto(origin.href)
    await away.click('Join Room')
    await away.field('Room code').fill(code)
  }
  await away.field('Nickname').fill('Leo')
  await away.click('Join Room')
  await away.field('Your club').waitFor()
  await Promise.all(both.map(observeKeys))
  await home.click('Ready')
  await away.click('Ready')
  await Promise.all(both.map(p => p.page.locator('#tools').waitFor()))
  assert.deepEqual(both.map(p => p.seat), [0, 1])
  assert.ok(home.matchId && home.matchId === away.matchId)
  await Promise.all(both.map(async (p, side) => {
    const key = side ? 'KeyA' : 'KeyD'
    await p.page.keyboard.down(key)
    await p.page.keyboard.press('KeyJ', { delay: spaced ? 320 : 150 })
    if (spaced) await sleep(600)
    await p.page.keyboard.press('KeyK', { delay: spaced ? 320 : 250 })
    await p.page.keyboard.up(key)
    await p.page.locator('#clock').waitFor()
    const view = await p.page.locator('#field').evaluate(canvas => {
      const gl = canvas.getContext('webgl2')
      if (gl && !gl.isContextLost()) return 'stadium'
      if (canvas.getContext('2d')) return 'overhead'
    })
    assert.equal(view, overhead ? 'overhead' : 'stadium')
  }))
  try {
    await until([], 'shared live play', () => home.liveTicks.intersection(away.liveTicks).size >= 60, 20_000)
  } finally {
    await Promise.all(both.map(measureKeys))
    for (const { seat, moved, neutral, J, K, ack, rejected, limited } of both) {
      t.diagnostic(JSON.stringify({ seat, moved, neutral, J, K, ack, rejected, limited }))
    }
  }
  assert.deepEqual(both.map(p => p.rejected), [0, 0], 'Server errors during normal browser play')
  for (const p of both) {
    assert.equal(p.external, 0, 'Match must run with only the local server')
    if (!overhead) {
      for (const path of modules) assert.ok(p.loaded.has(path), 'Browser did not load ' + path)
    }
    assert.ok(p.moved && p.moved <= p.ack, 'No acknowledged movement sent before keyup')
    assert.ok(p.neutral > p.moved && p.neutral <= p.ack, 'No acknowledged neutral return after keyup')
    for (const key of ['J', 'K']) {
      const { press, hold, release, domMs, heldMs } = p[key]
      assert.ok(press < hold && hold < release && release <= p.ack,
        `Seat ${p.seat} missing acknowledged ${key} press/hold/release`)
      // Allow for millisecond rounding when converting the transmitted seconds.
      assert.ok(Math.abs(heldMs - domMs) <= 1,
        `Seat ${p.seat} ${key} sent ${heldMs} ms for a ${domMs} ms DOM interval`)
    }
  }
}

test('D05 rapid manual join in two WebGL processes', { skip }, t => twoProcesses(t))
test('D05 spaced keys after copied invite in two WebGL processes', { skip }, t =>
  twoProcesses(t, { spaced: true }))
test('D05 rapid manual join with WebGL disabled', { skip }, t =>
  twoProcesses(t, { overhead: true }))
