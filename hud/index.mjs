import { present } from './presentation.mjs'
import { styles } from './styles.mjs'

/** @typedef {import('../contracts/index.mjs').State} State */
/** @typedef {import('../contracts/index.mjs').Club} Club */
/** @typedef {import('../contracts/index.mjs').Team} Team */
/**
 * @typedef {Object} Feedback
 * @property {number} [ping] Round trip milliseconds.
 * @property {string} [status] Connection state or short warning.
 * @property {boolean} [replayActive] The displayed frame is a replay. State stays authoritative.
 * @property {HTMLElement|null} [summaryRoot] Optional lobby slot for the full-time summary.
 * @property {number} [power] Local charge from 0 to 1.
 * @property {boolean} [throwActive] Current local press or hold of a supported keeper throw action.
 * Pass false or omit on release, cancellation, pause, replay, suspension or loss of control.
 * @property {Team} [seat] Overrides the local team until changed.
 * @property {(head:import('../contracts/index.mjs').V3) => {x:number,y:number}|null} [project]
 * Optional camera projection into root-relative CSS pixels. Return null if offscreen.
 */

const template = `
<style>${styles}</style>
<div id="board">
  <div id="strip">
    <span id="period"></span><span id="clock"></span><span id="added"></span>
    <span class="team"><i class="mark home"></i><span id="home"></span></span>
    <span id="score" aria-live="polite"></span>
    <span class="team"><span id="away"></span><i class="mark away"></i></span>
  </div>
  <div id="penalties" aria-live="polite" aria-atomic="true" hidden></div>
  <div id="calls" role="status" aria-atomic="true"><div id="first"></div><div id="second"></div></div>
</div>
<div id="signals">
  <div id="network" role="status" hidden></div>
  <div id="replay" role="status" hidden>Replay</div>
</div>
<div id="card">
  <div class="identity"><span id="number"></span><i id="badge"></i><span id="name"></span><span id="next"></span></div>
  <div class="gauge">STA<span id="stamina" role="meter" aria-label="Stamina"><i></i></span></div>
  <div class="gauge">
    <div id="powerLabel">PWR</div>
    <span id="power" role="meter" aria-label="Power"><i></i></span>
    <div id="throwCue" role="status" aria-atomic="true" hidden></div>
  </div>
</div>
<div id="radar" role="img">
  <div id="pitch">
    <svg viewBox="0 0 105 68" aria-hidden="true">
      <path d="M52.5 0V68 M0 14H16.5V54H0 M105 14H88.5V54H105 M0 25H5.5V43H0 M105 25H99.5V43H105"/>
      <circle cx="52.5" cy="34" r="9.15"/>
    </svg>
    <div id="players"></div><i id="ball"></i>
  </div>
</div>
<div id="cursor" hidden></div>
<div id="summary" role="region" aria-label="Match summary" hidden>
  <div class="heading" role="status"><span id="result"></span><span id="endTime"></span></div>
  <div class="result">
    <i class="mark home"></i><span id="left"></span><span id="finalScore"></span><span id="right"></span><i class="mark away"></i>
    <span id="finalPenalties" aria-live="polite" aria-atomic="true" hidden></span>
  </div>
  <div id="details">
    <div id="numbers">
      <div id="statsTitle" class="label">
        <span id="homeColumn"></span><span id="statsHeading">Match stats</span><span id="awayColumn"></span>
      </div>
      <div id="statScroll" class="scroll" tabindex="0" role="region" aria-labelledby="statsTitle">
        <table aria-label="Home and away statistics"><tbody id="stats"></tbody></table>
        <p id="controlNote" hidden></p>
      </div>
    </div>
    <div id="recent">
      <div id="eventsTitle" class="label">Recent events</div>
      <ol id="events" class="scroll" tabindex="0" aria-labelledby="eventsTitle"></ol>
    </div>
  </div>
</div>`

/** @typedef {ReturnType<typeof present>} View */

/** @param {HTMLElement} element @param {string} value */
function write(element, value) {
  if (element.textContent !== value) element.textContent = value
}

/** @param {HTMLElement} element @param {number} fraction */
function meter(element, fraction) {
  const value = String(Math.round(fraction * 100))
  if (element.getAttribute('aria-valuenow') !== value) {
    element.setAttribute('aria-valuenow', value)
    element.style.setProperty('--fill', value + '%')
  }
}

/** @param {HTMLElement} element @param {View['ball']} point */
function place(element, point) {
  element.style.left = point.left + '%'
  element.style.top = point.top + '%'
}

/**
 * Mount in a positioned match viewport. Only this overlay is removed on dispose.
 * @param {{root:HTMLElement,clubs:Club[],seat:Team}} options
 */
export function createHUD({ root, clubs, seat }) {
  const doc = root.ownerDocument
  const host = doc.createElement('div')
  const shadow = host.attachShadow({ mode: 'open' })
  shadow.innerHTML = template
  const ui = /** @type {Record<string,HTMLElement>} */ (
    Object.fromEntries([...shadow.querySelectorAll('[id]')].map(el => [el.id, el]))
  )
  const roster = new Map()
  for (const club of clubs) {
    for (const player of club.players) roster.set(player.id, player)
  }
  const dots = new Map()
  const previous = new Set()
  /** @type {string | undefined} */
  let matchId
  let lastTick = -1
  let lastDetails = ''
  let mount = root
  host.setAttribute('aria-label', 'Match')
  host.setAttribute('role', 'group')
  host.hidden = true
  root.append(host)

  function clearDetails() {
    ui.stats.replaceChildren()
    ui.events.replaceChildren()
    ui.controlNote.hidden = true
    write(ui.controlNote, '')
    lastDetails = ''
  }

  /** @param {View['broadcast']} broadcast @param {string} score */
  function renderSummary({ summary, teams, clock, period, penalties }, score) {
    if (!summary) return
    write(ui.result, mount === root ? summary.result : summary.result.replace(/^Full-time · /, ''))
    write(ui.endTime, penalties ? period : clock)
    write(ui.left, teams[0])
    write(ui.right, teams[1])
    write(ui.finalScore, score)
    write(ui.homeColumn, teams[0])
    write(ui.awayColumn, teams[1])
    const key = JSON.stringify([summary.rows, summary.events])
    if (lastDetails === key) return
    clearDetails()
    lastDetails = key
    ui.numbers.hidden = !summary.rows.length
    ui.recent.hidden = !summary.events.length
    ui.statsHeading.className = summary.rows.length > 4 ? 'more' : ''
    ui.eventsTitle.className = summary.events.length > 4 ? 'label more' : 'label'
    for (const text of summary.events) {
      const entry = doc.createElement('li')
      entry.textContent = text
      ui.events.append(entry)
    }
    for (const stat of summary.rows) {
      const { home, label, away } = stat
      const row = doc.createElement('tr')
      if ('detail' in stat) {
        write(ui.controlNote, stat.detail)
        ui.controlNote.hidden = false
        row.title = stat.detail
        row.setAttribute('aria-describedby', 'controlNote')
      }
      for (const value of [home, label, away]) {
        const col = doc.createElement(value === label ? 'th' : 'td')
        col.textContent = String(value)
        row.append(col)
      }
      ui.stats.append(row)
    }
  }

  /** @param {View} view */
  function renderRadar(view) {
    const { teams, attack } = view.broadcast
    const direction = attack[seat] === 1 ? 'right' : 'left'
    ui.radar.setAttribute('aria-label',
      `${teams[0]} circles, ${teams[1]} squares. ${teams[seat]} attacking ${direction}.`)
    place(ui.ball, view.ball)
    const active = new Set()
    for (const point of view.dots) {
      active.add(point.id)
      let dot = dots.get(point.id)
      if (!dot) {
        dot = doc.createElement('i')
        dots.set(point.id, dot)
        ui.players.append(dot)
      }
      dot.className = 'mark ' + (point.team === 0 ? 'home' : 'away') +
        (point.selected ? ' selected' : point.next ? ' next' : '')
      place(dot, point)
    }
    for (const [id, dot] of dots) {
      if (active.has(id)) continue
      dot.remove()
      dots.delete(id)
    }
  }

  /** @param {State} s @param {View['local']} local @param {Feedback} feedback */
  function renderLocal(s, local, { project, throwActive }) {
    ui.card.hidden = !local
    const pixel = local && project?.(local.head)
    ui.cursor.hidden = !pixel
    // Online hand distribution has zero kick power. Only the current input
    // sample distinguishes a throw from idle or an unsupported action.
    const live = s.phase === 'live' && !s.restart
    const holding = live && !!local && s.ball.heldBy === local.id
    const hint = throwActive === true ? 'Aim · Release to throw' : 'Aim · Pass to throw'
    ui.throwCue.hidden = !holding
    write(ui.throwCue, holding ? hint : '')
    if (!local) return
    if (pixel) ui.cursor.style.transform = `translate(${pixel.x}px,${pixel.y}px) translate(-50%,-100%)`
    ui.badge.className = 'mark ' + (seat === 0 ? 'home' : 'away')
    write(ui.number, String(local.number))
    write(ui.name, local.name)
    write(ui.next, local.next == null ? '' : 'Next ' + local.next)
    meter(ui.stamina, local.stamina)
    ui.powerLabel.hidden = ui.power.hidden = holding

    // An automatic throw can leave the key down. Clear only the thrower's
    // release frame, preserving throw-ins and the receiver's own charge.
    const released = live && s.lastTouch?.kind === 'throw' && s.lastTouch.playerId === local.id &&
      s.lastTouch.tick === s.tick && s.lastRestart?.tick !== s.tick
    meter(ui.power, holding || released ? 0 : local.power)
  }

  /** @param {State} s @param {Feedback} feedback */
  function update(s, feedback = {}) {
    if (previous.has(s.matchId) || (matchId === s.matchId && s.tick < lastTick)) return
    if (matchId != null && matchId !== s.matchId) {
      previous.add(matchId)
      ui.statScroll.scrollTop = ui.events.scrollTop = 0
    }
    // Move only our own host. Lobby re-renders can provide a fresh slot after the final snapshot.
    const target = s.phase === 'fulltime' ? feedback.summaryRoot ?? root : root
    if (target !== mount) {
      target.append(host)
      host.className = target === root ? '' : 'inline'
      mount = target
    }
    matchId = s.matchId
    lastTick = s.tick
    seat = feedback.seat ?? seat
    const view = present(s, roster, seat, feedback)
    const { teams, score, period, clock, added, lines, summary, penalties } = view.broadcast
    const tally = score.join(' – ')
    host.hidden = false
    ui.network.hidden = !view.warning || mount !== root
    ui.replay.hidden = !feedback.replayActive
    write(ui.network, view.warning)
    ui.penalties.hidden = !!summary || !penalties
    ui.finalPenalties.hidden = !summary || !penalties
    write(ui.penalties, summary ? '' : penalties)
    write(ui.finalPenalties, summary ? penalties : '')
    ui.board.hidden = !!summary
    ui.radar.hidden = !!summary || !!feedback.replayActive
    ui.summary.hidden = !summary
    renderLocal(s, view.local, feedback)
    if (summary) {
      renderSummary(view.broadcast, tally)
      return
    }
    if (lastDetails) {
      clearDetails()
      write(ui.endTime, '')
    }
    write(ui.period, period)
    write(ui.clock, clock)
    ui.added.hidden = !added
    write(ui.added, added)
    write(ui.home, teams[0])
    write(ui.away, teams[1])
    write(ui.score, tally)
    ui.first.className = view.broadcast.countingDown ? 'countdown' : ''
    write(ui.first, lines[0] ?? '')
    write(ui.second, lines[1] ?? '')
    if (!ui.radar.hidden) renderRadar(view)
  }

  return { update, dispose: () => host.remove() }
}
