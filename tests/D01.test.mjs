import test from 'node:test'
import assert from 'node:assert/strict'
import { openClient, until } from '../online-qa/client.mjs'
import {
  testLobby, testRooms, testLoading, testQuit, testReload, testJourney,
  testOpenPlay, testCooperativeGoal, testSave, testTimeout, playwrightTransport
} from '../online-qa/index.mjs'

const journey = process.env.FIFOS_QA_LEGACY === '1' ? testJourney : testOpenPlay
const power = process.env.FIFOS_QA_POWER === '1'
const skipReplay = process.env.FIFOS_QA_SKIP_REPLAY === '1'
const url = process.env.FIFOS_QA_URL
const skip = !url && 'Set FIFOS_QA_URL to a running loopback FIFOS_TEST_MODE=1 server'
const log = (t, result) => t.diagnostic(JSON.stringify(result))

test('D01 rooms • invalid, simultaneous and third joins, expiry', { skip }, async t => {
  log(t, await testRooms({ url }))
})

test('D01 loading • locked settings and recovery from a missing acknowledgement', { skip }, async t => {
  const { createSync } = await import('../sync/index.mjs')
  log(t, await testLoading({ url, createSync }))
})

test('D01 quit • accept same-tick forfeit and reject duplicate and stale snapshots', { skip }, async t => {
  const { createSync } = await import('../sync/index.mjs')
  log(t, await testQuit({ url, createSync }))
})

test('D01 receipt • store rotation before sending and wait for the current transport', async t => {
  const receipt = Promise.withResolvers()
  const sent = []
  let welcome, client
  const transport = async (_, receive) => {
    welcome = fields => receive(JSON.stringify({ v: 1, type: 'welcome', seat: 1, ...fields }))
    return {
      send(raw) {
        const msg = JSON.parse(raw)
        sent.push(msg.type)
        if (msg.type === 'resumed') {
          assert.ok(client.token === 'replacement', 'rotation not stored before receipt')
          assert.deepEqual(Object.keys(msg).sort(), ['resumeId', 'type', 'v'])
          assert.ok(msg.v === 1 && msg.resumeId === 'rotation')
          return receipt.promise
        }
      },
      close() {}
    }
  }
  client = await openClient({ transport }, 0)
  t.after(() => client.close())
  welcome({ token: 'initial' })
  assert.equal(client.welcomes, 1)
  client.send('resume', { token: client.token })
  await Promise.resolve()
  welcome({ token: 'legacy' })
  assert.equal(client.welcomes, 2)
  client.send('resume', { token: client.token })
  await Promise.resolve()
  welcome({ token: 'replacement', resumeId: 'rotation' })
  await Promise.resolve()
  client.check()
  assert.deepEqual(sent, ['resume', 'resume', 'resumed'])
  assert.equal(client.welcomes, 2)
  receipt.resolve()
  await until([client], 'receipt dispatched', () => client.welcomes === 3)
})

test('D01 reload • first control from snapshot after dropping queued actions', { skip }, async t => {
  log(t, await testReload({ url }))
})

test('D01 save • power shot and credited keeper intervention', { skip }, async t => {
  await testSave({ url, log: result => log(t, result) })
})

test('D01 journey • two sockets, recovery, full time, rematch', { skip }, async t => {
  await journey({ url, power, skipReplay, log: result => log(t, result) })
})

test('D01 timeout • real grace, expired resume and forfeit', { skip }, async t => {
  log(t, await testTimeout({ url }))
})

for (const rtt of [50, 100, 180]) {
  test(`D01 network • simulated ${rtt} ms RTT, jitter and 2% loss model`, { skip }, async t => {
    const { createSync } = await import('../sync/index.mjs')
    await journey({ url, power, skipReplay, createSync, rtt, log: result => log(t, result) })
  })
}

test('D01 cooperative keeper own goal • 180ms RTT, jitter and 2% loss', { skip }, async t => {
  const { createSync } = await import('../sync/index.mjs')
  await testCooperativeGoal({ url, createSync, log: result => log(t, result) })
})

async function launch(t) {
  const { chromium } = await import('playwright-core')
  const browser = await chromium.launch({ executablePath: process.env.FIFOS_QA_CHROMIUM })
  t.after(() => browser.close())
  return browser
}

test('D01 Playwright • two real lobby screens and keyboard controls', { skip }, async t => {
  const [browser, secondBrowser] = await Promise.all([launch(t), launch(t)])
  await testLobby({ url, browser, secondBrowser, rapid: true, log: result => log(t, result) })
})

test('D01 Playwright • direct browser stalls and one J release per seat', { skip }, async t => {
  const [browser, secondBrowser] = await Promise.all([launch(t), launch(t)])
  await testLobby({ url, browser, secondBrowser, log: result => log(t, result) })
})

test('D01 Playwright • separate Chromium contexts over /ws', { skip }, async t => {
  const transport = playwrightTransport(await launch(t))
  await journey({ url, power, skipReplay, transport, log: result => log(t, result) })
})
