import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { effectiveKeeper } from '../contracts/keeper.mjs'
import { createMatch, stepMatch, substitute } from '../match/index.mjs'
import { clubs } from '../roster/index.mjs'
import { applyLineups, applyTactics } from '../lineup/index.mjs'

const [home, away] = clubs
const lobby = (pair = [home, away]) => ({
  phase: 'lobby', code: 'C17ABC',
  seats: pair.map(c => ({ clubId: c.id, connected: true, ready: true, loaded: false }))
})
const message = (fields = {}) => ({ v: 1, type: 'tactics', seq: 1, matchId: 'game', ...fields })
const lineup = (club, fields) => message({
  matchId: null, xi: [...club.xi], formation: club.formation, width: club.tactics.width, ...fields
})
const swap = (club, i = 1, seq = 1) => message({ seq, outId: club.xi[i], inId: club.bench[i + 1] })

function fixture(pair = [home, away]) {
  const players = pair.flatMap((c, team) => c.xi.map(id => {
    const { number, role, position, attributes } = c.players.find(p => p.id === id)
    return {
      id, team, number, role, position, attributes: { ...attributes }, stamina: 1,
      pos: { x: 0, z: 0 }, home: { x: 0, z: 0 }, facing: { x: team ? -1 : 1, z: 0 },
      vel: { x: 0, z: 0 }, balance: 1, stride: 0, recovery: 0, red: false, yellow: 0
    }
  }))
  return {
    matchId: 'game', phase: 'kickoff', tick: 0, period: 1, attack: [1, -1],
    clubs: pair.map(c => c.id), players, events: [],
    selected: pair.map(c => c.xi[1]), nextSelected: pair.map(c => c.xi[2]),
    restart: { kind: 'kickoff', team: 0, pos: { x: 0, z: 0 }, takerId: pair[0].xi[1] }
  }
}

function denied(state, seat, msg, ctx = { clubs }) {
  const before = structuredClone(state)
  assert.equal(applyTactics(state, seat, msg, ctx).ok, false)
  assert.deepEqual(state, before)
}

test('each A03 club can change XI and apply its shape before kickoff, without spending a sub', () => {
  const saved = structuredClone(clubs)
  for (let i = 0; i < clubs.length; i++) {
    const pair = [clubs[i], clubs[(i + 1) % clubs.length]]
    const room = lobby(pair)
    const s = fixture(pair)
    for (const seat of [0, 1]) {
      const msg = lineup(pair[seat])
      msg.xi[1] = pair[seat].bench[2]
      assert.deepEqual(applyTactics(room, seat, msg, { clubs }), { ok: true })
      assert.deepEqual(room.seats.map(p => p.ready), [false, false])
      denied(room, seat, msg)
      msg.xi[1] = 'changed-after-accept'
    }
    assert.equal(applyLineups(s, room, { clubs }).ok, true)
    assert.equal(applyLineups(s, room, { clubs }).ok, false)
    for (const seat of [0, 1]) {
      const team = s.players.filter(p => p.team === seat)
      const reserve = pair[seat].players.find(p => p.id === pair[seat].bench[2])
      assert.deepEqual(team.map(p => p.id), room.seats[seat].lineup.xi)
      assert.equal(s.selected[seat], reserve.id)
      assert.equal(team[1].number, reserve.number)
      assert.deepEqual(team[1].attributes, reserve.attributes)
      assert.ok(team[1].home.z * s.attack[seat] > 0)
      assert.ok(team.every(p => p.home.x * s.attack[seat] < 0))
      assert.equal(new Set(team.map(p => JSON.stringify(p.home))).size, 11)
    }
    assert.equal(s.restart.takerId, pair[0].bench[2])
    assert.equal(s.events.length, 0)
  }
  assert.deepEqual(clubs, saved)
})

test('lobby rejects foreign IDs, duplicates, keeper errors, stale packets and locked edits', () => {
  const room = lobby()
  for (const change of [
    { xi: away.xi }, { xi: home.xi.slice(1) }, { xi: home.xi.with(1, home.xi[2]) },
    { xi: home.xi.with(0, home.bench[2]) }, { xi: home.xi.with(1, home.bench[0]) },
    { formation: '1-1-8' }, { width: 'constructor' }, { matchId: 'game' }, { outId: home.xi[0] }
  ]) denied(room, 0, lineup(home, change))
  denied({ ...room, phase: 'loading' }, 0, lineup(home))
  denied({ ...room, locked: true }, 0, lineup(home))
  assert.ok(applyTactics(room, 0, lineup(home), { clubs }).ok)
  room.seats[0].clubId = away.id
  const s = fixture()
  assert.equal(applyLineups(s, room, { clubs }).ok, false)
  assert.deepEqual(s, fixture())
})

test('plans mirror anchors without moving players or changing the opponent', () => {
  const s = fixture()
  s.phase = 'halftime'
  const original = structuredClone(s.players)
  const plan = message({ formation: '4-2-3-1', width: 'wide' })
  assert.ok(applyTactics(s, 1, plan, { clubs }).ok)
  assert.deepEqual(s.players.slice(0, 11), original.slice(0, 11))
  assert.ok(applyTactics(s, 0, plan, { clubs }).ok)
  s.players.forEach((p, i) => assert.deepEqual(p.pos, original[i].pos))
  for (let i = 0; i < 11; i++) {
    const { x, z } = s.players[i].home
    assert.equal(s.players[11 + i].home.x + x, 0)
    assert.equal(s.players[11 + i].home.z + z, 0)
  }
  denied(s, 1, plan)
  denied(s, 0, message({ seq: 2, width: 'wide' }))
})

test('socket seat, phase, candidate, plan and message checks precede B12', () => {
  const s = fixture()
  const ctx = { clubs, substitute() { assert.fail('unexpected B12 call') } }
  for (const phase of ['live', 'countdown', 'kickoff', 'setup', 'shootout', 'fulltime']) {
    s.phase = phase
    denied(s, 0, swap(home), ctx)
    denied(s, 0, message({ formation: '4-4-2', width: 'wide' }), ctx)
  }
  s.phase = 'stoppage'
  for (const bad of [null, '0', 2, -1]) denied(s, bad, swap(home), ctx)
  for (const fields of [
    { seq: 1.1 }, { seq: -1 }, { v: 2 }, { type: 'input' }, { matchId: 'other' },
    { team: 1 }, { seat: 1 }, { inId: away.bench[3] }, { outId: away.xi[1] },
    { inId: home.xi[2] }, { outId: home.bench[5] }, { inId: home.bench[0] },
    { xi: home.xi }, { formation: '4-4-2' }
  ]) denied(s, 0, { ...swap(home), ...fields }, ctx)
  s.players[1].red = true
  denied(s, 0, swap(home), ctx)
})

test('only the injected official context reaches B12 and its rejection is authoritative', () => {
  const s = fixture()
  s.phase = 'restart'
  const ctx = { clubs, substitute(state, seat, outId, inId, official) {
    assert.equal(state, s)
    assert.equal(official, ctx)
    assert.equal(official.substitutionSignal, undefined)
    assert.deepEqual([seat, outId, inId], [1, away.xi[1], away.bench[2]])
    return { ok: false, reason: 'opportunities' }
  } }
  const msg = { ...swap(away), substitutionSignal: { tick: 0, exception: true } }
  const before = structuredClone(s)
  assert.deepEqual(applyTactics(s, 1, msg, ctx), { ok: false, reason: 'opportunities' })
  assert.deepEqual(s, before)
})

function match() {
  const s = createMatch({ matchId: 'game', seed: 1, clubs: [home.id, away.id] })
  Object.assign(s, fixture())
  const ctx = {
    clubs, substitute, dt: 1 / 60,
    emit(type, data) {
      const event = { id: s.matchId + '-' + s.events.length, tick: s.tick, type, ...data }
      s.events.push(event)
      return event
    }
  }
  function stop() {
    s.phase = 'live'
    s.tick++
    stepMatch(s, { type: 'restart', team: 0, reason: 'touchline',
      restart: { kind: 'throw', team: 0, pos: { x: 7, z: 34 }, takerId: home.xi[1] } }, ctx)
  }
  return { s, ctx, stop }
}

test('B12 substitution removes the outgoing selection for both snapshot and delta clients', () => {
  const { s, ctx, stop } = match()
  denied(s, 0, swap(home), ctx)
  stop()
  s.nextSelected[0] = s.selected[0]
  const initial = JSON.stringify(s)
  const msg = swap(home)
  assert.ok(applyTactics(s, 0, msg, ctx).ok)
  denied(s, 0, swap(home, 2), ctx)
  denied(s, 0, message({ seq: 2, outId: msg.inId, inId: msg.outId }), ctx)
  const { players, events, selected, nextSelected, restart, lineup, personnel } = s
  const delta = JSON.stringify({ players, events, selected, nextSelected, restart, lineup, personnel })
  for (const client of [JSON.parse(JSON.stringify(s)), Object.assign(JSON.parse(initial), JSON.parse(delta))]) {
    assert.equal(client.players.length, 22)
    assert.equal(client.players.some(p => p.id === msg.outId), false)
    assert.equal(client.players.filter(p => p.id === msg.inId).length, 1)
    assert.equal(client.selected[0], msg.inId)
    assert.equal(client.nextSelected[0], msg.inId)
    assert.notEqual(client.restart.takerId, msg.outId)
    assert.equal(client.selected[1], away.xi[1])
    assert.deepEqual(client.personnel[0].replaced, [msg.outId])
    const subs = client.events.filter(e => e.type === 'sub')
    assert.equal(subs.length, 1)
    assert.equal(subs[0].playerId, msg.inId)
  }
})

test('B12 groups changes, enforces three windows and permits the fifth at the interval', () => {
  const { s, ctx, stop } = match()
  stop()
  const change = i => applyTactics(s, 0, swap(home, i, i), ctx)
  assert.ok(change(1).ok)
  s.phase = 'restart'
  assert.ok(change(2).ok)
  assert.equal(s.personnel[0].opportunities, 1)
  assert.ok(applyTactics(s, 1, swap(away), ctx).ok)
  assert.equal(s.personnel[1].used, 1)
  stop()
  assert.ok(change(3).ok)
  stop()
  assert.ok(change(4).ok)
  stop()
  assert.equal(change(5).reason, 'windowLimit')
  s.phase = 'halftime'
  assert.ok(change(6).ok)
  assert.equal(s.personnel[0].used, 5)
  assert.equal(s.personnel[0].opportunities, 3)
  assert.equal(change(7).reason, 'subLimit')
})

test('late exits remain unselectable and client-supplied exceptions cannot force entry', () => {
  const { s, ctx, stop } = match()
  stop()
  ctx.substitutionSignal = { tick: s.tick }
  s.tick += 601
  const msg = { ...swap(home), substitutionSignal: { tick: s.tick, exception: 'injury' } }
  assert.ok(applyTactics(s, 0, msg, ctx).ok)
  assert.equal(s.personnel[0].waiting[0].player.id, msg.inId)
  assert.ok(!s.players.some(p => p.id === msg.outId || p.id === msg.inId))
  assert.ok(![msg.inId, msg.outId].includes(s.selected[0]))
  denied(s, 0, { ...swap(home, 2, 2), inId: msg.inId }, ctx)
  ctx.substitutionSignal.exception = 'injury'
  assert.ok(applyTactics(s, 1, swap(away), ctx).ok)
  assert.equal(s.personnel[1].waiting.length, 0)
})

const seats = /** @type {const} */ ([0, 1])

/** @param {0|1} seat */
function dismissedKeeper(seat) {
  const { s, ctx, stop } = match()
  const keeper = effectiveKeeper(s, seat)
  if (!keeper) throw new Error('Missing starting goalkeeper')
  keeper.red = true
  stop()
  /** @param {string} outId @param {string} inId */
  function change(outId, inId, seq = 1) {
    return applyTactics(s, seat, { v: 1, type: 'tactics', matchId: s.matchId, outId, inId, seq }, {
      ...ctx, tick: s.tick, rng: () => 0, prevBall: s.ball.pos, commands: {}, contacts: [], touches: [], evidence: [], path: []
    })
  }
  return { s, ctx, change }
}

test('outfield changes retain the stand-in until a reserve keeper enters for another player', () => {
  for (const seat of seats) {
    const { s, ctx, change } = dismissedKeeper(seat)
    const { xi, bench } = clubs[seat]
    const keeper = () => effectiveKeeper(s, seat)?.id
    assert.equal(keeper(), xi[1])
    // CBA-sul to CBA-fel and VGR-rak to VGR-dun.
    assert.deepEqual(change(xi[3], bench[2], 1), { ok: true })
    assert.equal(keeper(), xi[1])
    denied(s, seat, message({ outId: xi[4], inId: xi[3], seq: 2 }), ctx)
    assert.deepEqual(change(xi[4], bench[0], 2), { ok: true })
    assert.equal(keeper(), bench[0])
    denied(s, seat, message({ outId: xi[1], inId: bench[1], seq: 3 }), ctx)
    denied(s, seat, message({ outId: bench[0], inId: bench[3], seq: 3 }), ctx)
    assert.deepEqual(change(xi[1], bench[3], 3), { ok: true })
    assert.equal(keeper(), bench[0])
    assert.equal(s.players.filter(p => p.team === seat && !p.red).length, 10)
    assert.equal(s.personnel[seat].used, 3)
    assert.equal(s.personnel[seat].opportunities, 1)
  }
})

test('a dismissed keeper stays off and the stand-in can leave for a reserve keeper', () => {
  for (const seat of seats) {
    const { s, ctx, change } = dismissedKeeper(seat)
    const { xi, bench } = clubs[seat]
    denied(s, seat, message({ outId: xi[0], inId: bench[0] }), ctx)
    denied(s, seat, message({ outId: xi[1], inId: bench[2] }), ctx)
    assert.ok(change(xi[1], bench[0]).ok)
    assert.equal(effectiveKeeper(s, seat)?.id, bench[0])
    assert.equal(s.players.filter(p => p.team === seat && !p.red).length, 10)
  }
})

test('an earlier injured slot cannot silently displace the acting keeper', () => {
  const { s, ctx, change } = dismissedKeeper(0)
  s.personnel[0].injuries.push({ playerId: home.xi[1], clearedTick: null })
  assert.equal(effectiveKeeper(s, 0)?.id, home.xi[2])
  denied(s, 0, swap(home), ctx)
  assert.ok(change(home.xi[3], home.bench[2]).ok)
  assert.equal(effectiveKeeper(s, 0)?.id, home.xi[2])
})

test('a pending keeper reserves the only keeper slot and B12 still enforces the limit', () => {
  const { s, ctx, change } = dismissedKeeper(0)
  Object.assign(ctx, { substitutionSignal: { tick: s.tick } })
  s.tick += 601
  const { xi, bench } = home
  assert.ok(change(xi[4], bench[0]).ok)
  assert.equal(s.personnel[0].waiting[0].player.id, bench[0])
  assert.equal(effectiveKeeper(s, 0)?.id, xi[1])
  denied(s, 0, message({ outId: xi[3], inId: bench[1], seq: 2 }), ctx)
  s.competition.subs = 1
  assert.equal(change(xi[3], bench[2], 2).reason, 'subLimit')
})

test('a lobby reserve starts for free and the original starter can enter after a goal', () => {
  const { s, ctx } = match()
  const room = lobby()
  const msg = lineup(home)
  msg.xi[1] = home.bench[2]
  assert.ok(applyTactics(room, 0, msg, ctx).ok)
  assert.ok(applyLineups(s, room, ctx).ok)
  assert.equal(s.personnel[0].used, 0)
  assert.equal(s.selected[0], msg.xi[1])
  s.phase = 'live'
  s.tick++
  stepMatch(s, { type: 'goal', team: 0, reason: 'goal' }, ctx)
  while (s.phase === 'goal' && s.tick < 200) {
    s.tick++
    stepMatch(s, null, ctx)
  }
  assert.equal(s.phase, 'kickoff')
  const reverse = message({ outId: msg.xi[1], inId: home.xi[1] })
  assert.ok(applyTactics(s, 0, reverse, ctx).ok)
  assert.equal(s.personnel[0].used, 1)
  assert.equal(s.selected[0], home.xi[1])
})

/** @param {test.TestContext} t @returns {Promise<import('playwright').Page|undefined>} */
async function editorPage(t) {
  const playwright = await import('playwright').catch(error => {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error
  })
  if (!playwright) return t.skip('Playwright unavailable')
  const { chromium } = playwright
  const executablePath = [process.env.FIFOS_QA_CHROMIUM, process.env.CHROMIUM_PATH,
    chromium.executablePath(), '/usr/local/bin/chromium', '/usr/bin/chromium'].find(p => p && existsSync(p))
  if (!executablePath) return t.skip('Chromium unavailable')
  const browser = await chromium.launch({ executablePath })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.route('http://localhost/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<button id="open">Team</button>' })
    if (path !== '/ball/index.mjs' && !/^\/(lineup|match|discipline|dribble|contracts|pitch)\/\w+\.mjs$/.test(path)) return route.abort()
    return route.fulfill({ contentType: 'text/javascript', path: fileURLToPath(new URL('..' + path, import.meta.url)) })
  })
  await page.goto('http://localhost/')
  return page
}

test('the editor allows an outfield swap and a reserve keeper after a dismissal on either side', /** @param {test.TestContext} t */ async t => {
  const page = await editorPage(t)
  if (!page) return
  for (const seat of seats) {
    const { s } = dismissedKeeper(seat)
    const { xi, bench } = clubs[seat]
    const ui = await page.evaluateHandle(async ({ s, clubs, seat }) => {
      const { createLineup, applyTactics } = await import('../lineup/index.mjs')
      const { substitute } = await import('../match/index.mjs')
      const { effectiveKeeper } = await import('../contracts/keeper.mjs')
      /** @param {object} msg */
      function send(msg) {
        const request = /** @type {Parameters<typeof applyTactics>[2]} */ (msg)
        const result = applyTactics(s, seat, request, {
          clubs, substitute, dt: 1 / 60, tick: s.tick, rng: () => 0, prevBall: s.ball.pos,
          commands: {}, contacts: [], touches: [], evidence: [], path: [],
          emit: (type, data) => ({ id: String(request.seq), tick: s.tick, type, ...data })
        })
        if (result.ok) editor.update(s)
      }
      const editor = createLineup({ root: document.body, clubs, seat, send })
      editor.update(s)
      editor.open()
      return { editor, keeperId: () => effectiveKeeper(s, seat)?.id }
    }, { s, clubs, seat })
    /** @param {string} id */
    const starter = id => page.locator(`.pitch [data-id="${id}"]`)
    /** @param {string} id */
    const reserve = id => page.locator(`.bench [data-id="${id}"]`)
    const confirm = page.locator('#confirm')
    assert.ok(await starter(xi[0]).isDisabled())
    await starter(xi[1]).click()
    await reserve(bench[0]).click()
    assert.ok(await confirm.isEnabled())
    await reserve(bench[2]).click()
    assert.ok(await confirm.isDisabled())
    await starter(xi[3]).click()
    assert.ok(await confirm.isEnabled(), await page.locator('#hint').textContent())
    await confirm.click()
    assert.equal(await starter(bench[2]).count(), 1)
    assert.equal(await ui.evaluate(view => view.keeperId()), xi[1])
    await starter(xi[4]).click()
    await reserve(bench[0]).click()
    assert.ok(await confirm.isEnabled())
    await confirm.click()
    assert.equal(await ui.evaluate(view => view.keeperId()), bench[0])
    await starter(xi[1]).click()
    await reserve(bench[1]).click()
    assert.ok(await confirm.isDisabled())
    await reserve(bench[3]).click()
    assert.ok(await confirm.isEnabled())
    await confirm.click()
    assert.equal(await starter(xi[1]).count(), 0)
    assert.equal(await ui.evaluate(view => view.keeperId()), bench[0])
    await ui.evaluate(view => view.editor.dispose())
    await ui.dispose()
  }
})

test('editor.isOpen follows native dismissal, submission and teardown without moving focus', async t => {
  const page = await editorPage(t)
  if (!page) return
  const { s } = match()
  s.phase = 'halftime'
  s.lifecycle.started = true
  await page.evaluate(async ({ clubs, room, halftime }) => {
    const { createLineup, applyTactics } = await import('/lineup/index.mjs')
    const { substitute } = await import('/match/index.mjs')
    window.sent = []
    window.halftime = halftime
    // Offline substitutions refresh the editor synchronously during the click.
    function send(msg) {
      sent.push(msg)
      const ctx = { clubs, substitute, dt: 1 / 60, emit() {} }
      if (msg.matchId && applyTactics(halftime, 0, msg, ctx).ok) editor.update(halftime)
    }
    window.editor = createLineup({ root: document.body, clubs, seat: 0, send })
    document.querySelector('#open').onclick = () => editor.open()
    editor.update(room)
  }, { clubs, room: lobby(), halftime: s })
  const isOpen = () => page.evaluate(() => editor.isOpen())
  const open = () => page.click('#open')
  assert.equal(await isOpen(), false)
  await open()
  assert.equal(await isOpen(), true)
  await page.click('#close')
  assert.equal(await isOpen(), false)
  assert.equal(await page.evaluate(() => document.activeElement.id), 'open')

  await open()
  await page.locator('dialog').evaluate(dialog => {
    dialog.addEventListener('cancel', event => event.preventDefault(), { once: true })
  })
  await page.keyboard.press('Escape')
  assert.equal(await isOpen(), true)
  await page.keyboard.press('Escape')
  assert.equal(await isOpen(), false)
  assert.equal(await page.evaluate(() => document.activeElement.id), 'open')
  assert.deepEqual(await page.evaluate(() => sent), [])

  await open()
  await page.selectOption('#width', 'wide')
  await page.click('#apply')
  assert.equal(await isOpen(), true)
  assert.deepEqual(await page.evaluate(() => sent), [lineup(home, { width: 'wide' })])
  assert.ok(await page.locator('#apply').evaluate(button => button.matches(':focus')))
  await page.evaluate(() => editor.close())
  assert.equal(await isOpen(), false)

  const change = swap(home)
  await page.evaluate(() => editor.update(halftime))
  await open()
  await page.click(`.pitch [data-id="${change.outId}"]`)
  await page.click(`.bench [data-id="${change.inId}"]`)
  const confirm = page.locator('#confirm')
  await confirm.focus()
  assert.ok(await confirm.evaluate(button => button.matches(':focus')))
  await confirm.click()
  assert.ok(await confirm.isDisabled())
  await page.waitForFunction(() => document.activeElement === document.body, undefined, { timeout: 5000 })
  assert.ok(await page.evaluate(() => document.activeElement === document.body))
  assert.equal(await isOpen(), true)
  assert.deepEqual(await page.evaluate(() => sent[1]), { ...change, seq: 2 })
  assert.equal(await page.locator(`.pitch [data-id="${change.inId}"]`).count(), 1)
  await page.keyboard.press('Tab')
  assert.equal(await isOpen(), true)
  await page.evaluate(s => editor.update(s), { ...fixture(), players: [] })
  assert.equal(await isOpen(), false)

  await page.evaluate(room => editor.update(room), lobby())
  await open()
  assert.equal(await isOpen(), true)
  await page.evaluate(() => editor.dispose())
  assert.equal(await isOpen(), false)
  assert.equal(await page.locator('dialog').count(), 0)
  assert.equal(await page.evaluate(() => document.activeElement.id), 'open')
})
