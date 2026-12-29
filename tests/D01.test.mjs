import test from 'node:test'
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
