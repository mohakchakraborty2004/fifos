import test from 'node:test'
import assert from 'node:assert/strict'
import { connect, openClient, until } from '../online-qa/client.mjs'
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

test('D01 receipt • connected swaps and rematches confirm only the latest assignment', async t => {
  const sent = [], bound = [], forwarded = []
  let deliver, end, client
  const transport = async (_, receive, closed) => {
    deliver = msg => receive(JSON.stringify({ v: 1, ...msg }))
    end = closed
    return {
      send(raw) {
        const msg = JSON.parse(raw)
        assert.ok(msg.type === 'resumed' && msg.v === 1)
        assert.deepEqual(Object.keys(msg).sort(), ['resumeId', 'type', 'v'])
        sent.push([msg.resumeId, client.seat, client.token])
      },
      close() {}
    }
  }
  function createSync({ seat }) {
    bound.push(seat)
    return {
      receive(msg) {
        assert.ok(!('resumeId' in msg || 'token' in msg))
        forwarded.push(msg.type)
      },
      dispose() {}
    }
  }
  client = await openClient({ transport, createSync }, 0)
  t.after(() => client.close())
  deliver({ type: 'welcome', seat: 0, token: 'initial' })
  deliver({ type: 'welcome', seat: 1, token: 'pending', resumeId: 'swap' })
  await Promise.resolve()
  deliver({ type: 'welcome', seat: 1, token: 'pending', resumeId: 'rematch' })
  await until([client], 'both receipts sent', () => client.welcomes === 3)
  assert.deepEqual(sent, [['swap', 1, 'pending'], ['rematch', 1, 'pending']])
  assert.deepEqual(bound, [0, 1])
  const echo = resumeId => deliver({ type: 'resumed', resumeId })
  echo('swap')
  echo('unrelated')
  assert.equal(client.receiptEchoes, 0)
  echo('rematch')
  echo('rematch')
  assert.equal(client.receiptEchoes, 1)
  assert.equal(client.welcomes, 3)
  assert.deepEqual(forwarded, ['welcome', 'welcome', 'welcome'])
  deliver({ type: 'welcome', seat: 0, token: 'last', resumeId: 'next' })
  await until([client], 'receipt without echo', () => client.welcomes === 4)
  end(1006)
  echo('next')
  deliver({ type: 'welcome', seat: 1, token: 'late', resumeId: 'retired' })
  await Promise.resolve()
  client.check()
  assert.equal(client.receiptEchoes, 1)
  assert.ok(client.seat === 0 && client.token === 'last')
  assert.equal(sent.length, 3)
})

test('D01 reload • first control from snapshot after dropping queued actions', { skip }, async t => {
  log(t, await testReload({ url }))
})

test('D01 rotation • recover the same owner after a lost swap welcome', { skip }, async t => {
  const endpoint = new URL('/ws', url)
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname) &&
    endpoint.protocol === 'http:' && !endpoint.username && !endpoint.password)
  endpoint.protocol = 'ws:'
  const { createSync } = await import('../sync/index.mjs')
  async function open(id, transport) {
    const client = await openClient({ url: endpoint.href, transport, createSync }, id)
    t.after(() => client.close())
    return client
  }
  const host = await open(0)
  host.send('create', { nickname: 'Iris' })
  await until([host], 'create', () => host.welcomes)
  let drop = false
  const guest = await open(1, async (address, receive, closed) => {
    const socket = await connect(address, raw => {
      if (drop && JSON.parse(raw).type === 'welcome') return socket.close()
      receive(raw)
    }, closed)
    return socket
  })
  guest.send('join', { code: host.room.code, nickname: 'Theo' })
  await until([host, guest], 'paired', () => guest.welcomes && host.room.seats[1]?.connected)
  drop = true
  host.send('swap')
  guest.send('swap')
  await until([host], 'swap disconnected owner', () => host.disconnect && host.receiptEchoes === 1)
  guest.check()
  assert.equal(guest.welcomes, 1)
  assert.equal(host.disconnect.seat, 0)
  assert.equal(host.seat, 1)
  const recovered = await open(2)
  recovered.send('resume', { token: guest.token })
  await until([host, recovered], 'confirm new owner seat', () =>
    recovered.errors.length || (recovered.receiptEchoes === 1 && host.room.seats[0].connected))
  assert.deepEqual(recovered.errors, [])
  assert.equal(recovered.seat, 0)
  assert.equal(recovered.room.hostSeat, 1)
  assert.deepEqual(recovered.room.seats.map(s => [s.nickname, s.clubId]), [['Theo', 'VGR'], ['Iris', 'CBA']])
  assert.deepEqual(recovered.room.seats, host.room.seats)
  assert.ok(recovered.token !== guest.token)
  const stale = await open(3)
  stale.send('resume', { token: guest.token })
  await until([stale], 'old credential retired', () => stale.errors.length || stale.welcomes)
  assert.deepEqual(stale.errors, ['INVALID_TOKEN'])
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
