import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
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

test('D05 unpacked game joins from two browser profiles and acknowledges play', { skip }, async t => {
  const origin = localOrigin()
  const response = await fetch(origin, { redirect: 'error' })
  assert.equal(response.status, 200, 'npm start must serve the game at /')
  assert.match(response.headers.get('content-type'), /^text\/html/)
  assert.equal((await fetch(new URL('/metrics', origin))).status, 404, 'Disable test mode')
  const { chromium } = await import('playwright')
  const browser = await chromium.launch({ executablePath: process.env.FIFOS_QA_CHROMIUM })
  t.after(() => browser.close())
  const match = await testLobby({ url: origin.href, browser })
  assert.equal(match.rosterVersion, rosterVersion)
  t.diagnostic('Two browser profiles joined match ' + match.matchId)
})
