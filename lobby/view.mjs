import { selectKits } from '../roster/index.mjs'
import { icon, strip, wordmark } from './artwork.mjs'

// Club grounds are roster details. Only Harbour has a playable scene.
export const STADIUM = 'Harbour'

const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;')

function button(action, label, glyph = '', style = '', disabled = false) {
  return `<button type="button" aria-label="${escape(label)}" class="${style}" data-action="${action}" ${disabled ? 'disabled' : ''}>
    ${glyph ? icon(glyph) : ''}${escape(label)}</button>`
}

function select(name, label, current, options, disabled = false) {
  const values = options.map(([value, text]) =>
    `<option value="${escape(value)}" ${value === current ? 'selected' : ''}>${escape(text)}</option>`)
  return `<label>${label}<select name="${name}" aria-label="${label}" ${disabled ? 'disabled' : ''}>${values.join('')}</select></label>`
}

const back = button('home', 'Back', 'back')
const secondary = `<nav aria-label="More options">${button('practice', 'Practice', 'practice')}
  ${button('controls', 'Controls', 'controls')}${button('settings', 'Settings', 'settings')}</nav>`

function entry({screen, nickname, code, pending}, alert) {
  if (screen === 'home') return `<div class="entry">
    <h1>${wordmark}</h1>
    <div class="subtitle">Private Football</div>
    ${alert}
    ${button('create', 'Create Room', 'arrow', 'primary big')}
    ${button('join', 'Join Room', 'arrow', 'paper big')}
    ${secondary}</div>`

  const join = screen === 'join'
  const title = join ? 'Join Room' : 'Create Room'
  return `<form class="entry">
    ${back}<h1>${title}</h1>
    <label>Nickname<input aria-label="Nickname" name="nickname" autocomplete="nickname" maxlength="64" required
      placeholder="Your name" value="${escape(nickname)}"></label>
    ${join ? `<label>Room code<input aria-label="Room code" name="code" placeholder="K7M4PX" spellcheck="false"
      autocomplete="off" autocapitalize="characters" required value="${escape(code)}"></label>` : ''}
    ${alert}
    <button class="primary big" type="submit" aria-label="${pending ? 'Connecting' : title}" ${pending ? 'disabled' : ''}>${icon('arrow')}${pending ? 'Connecting…' : title}</button>
    ${button(join ? 'create' : 'join', join ? 'Create Room' : 'Join Room')}
  </form>`
}

function rules(settings, locked) {
  const {halfSeconds, weather, knockout} = settings
  const options = values => [...new Set(values)].map(value => [value, value])
  const lengths = [...new Set([180, 300, 360, 480, 600, halfSeconds])].sort((a,b) => a-b)
  return `<div class="rules">
    ${select('halfSeconds', 'Half duration', halfSeconds, lengths.map(s => [s, s % 60 ? s + ' sec' : s / 60 + ' min']), locked)}
    ${select('stadium', 'Stadium', STADIUM, [[STADIUM, STADIUM]], true)}
    ${select('weather', 'Conditions', weather, options(['dry', 'rain', weather]), locked)}
    ${select('knockout', 'Rules', knockout, [[false, 'Draw allowed'], [true, 'Knockout']], locked)}
  </div>`
}

function duel({clubs, room, seat, practice, phase, paired, reconnecting, expired}, selecting) {
  const local = !room
  const sides = [0, 1].map(i => {
    const id = local ? practice.clubs[i] : room.seats[i]?.clubId
    return clubs.find(c => c.id === id) || clubs[i]
  })
  const {home, away} = selectKits(...sides)
  const options = clubs.map(club => [club.id, club.name])
  return `<div class="duel">${sides.map((club, i) => {
    const player = room?.seats[i]
    const me = seat === i
    const pick = selecting && (local || (player && me))
    const emptySeat = paired ? 'Seat closed' : 'Waiting for friend'
    const name = local ? (i ? 'Computer' : 'You') : (player?.nickname || emptySeat)
    let state = player?.ready ? 'Ready' : 'Choosing'
    if (reconnecting) state = me ? (expired ? 'Disconnected' : 'Reconnecting…') : 'Unknown'
    else if (player && !player.connected) state = 'Disconnected'
    else if (phase === 'loading') state = player?.loaded ? 'Loaded' : 'Loading'
    else if (!selecting) state = player?.rematch ? 'Rematch' : 'Connected'
    const side = i ? 'Away' : 'Home'
    const style = club.tactics?.style
    const detail = selecting && style ? `<span class="hint">${escape(style)}</span>` : ''
    return `<section class="team" aria-label="${side}" style="--club:${club.home.primary};--trim:${club.home.secondary}">
      <div class="player">
        <span class="kicker">${side}${me && !local ? ' / You' : ''}</span>
        <strong dir="auto" title="${escape(name)}">${escape(name)}</strong>
        ${player ? `<span class="${!reconnecting && player.connected && player.ready ? 'accent' : ''}">${state}</span>` : ''}
      </div>
      <div class="colours">
        ${strip(i ? away : home, club.crest)}
        <div><b>${escape(club.id)}</b>
          <div class="club">${escape(club.name)}</div>
          <span>${escape(player?.lineup?.formation || club.formation)}</span>
        </div>
      </div>
      ${pick ? select('club' + i, local ? side + ' club' : 'Your club', club.id, options) : detail}
    </section>`
  }).join('')}</div>`
}

function practiceView(model) {
  const {practice} = model
  return `<div class="row">${back}<h1>Practice</h1>
    ${select('mode', 'Practice mode', practice.mode, [['drill', 'Training drill'], ['offline', 'Offline match']])}</div>
    ${duel(model, true)}
    ${rules(practice.settings, false)}
    <div class="row actions">${button('controls', 'Controls', 'controls')}
    ${button('play', 'Start Practice', 'arrow', 'primary')}</div>`
}

function roomView(model, alert) {
  const {room, seat, phase, settings, clipboard, confirming, interruption, status} = model
  const me = room.seats[seat]
  const other = room.seats[1-seat]
  const paired = me?.connected && other?.connected && !interruption
  const selecting = ['lobby', 'waiting', 'setup'].includes(phase) && !room.seats.every(p => p?.ready)
  const finished = ['fulltime', 'finished', 'results'].includes(phase)
  const waiting = !other && selecting && seat === 0 && !model.paired
  let heading = ''
  let actions = ''
  if (phase === 'forfeit') {
    heading = 'Opponent left'
    actions = button('changeTeams', 'Change Teams', 'swap') +
      button('forfeit', 'Claim forfeit win', 'check', 'primary')
  } else if (interruption && !finished) {
    heading = interruption
    if (!other && model.paired) actions = button('changeTeams', 'Change Teams', 'swap', 'primary')
  } else if (finished) {
    heading = 'Full time'
    // At online full time the HUD supplies the authoritative score and stats.
    const score = status?.score || room.score
    if (phase !== 'fulltime' && score) heading += '  ·  ' + score.join(' – ')
    actions = button('changeTeams', 'Change Teams', 'swap') +
      button('rematch', me?.rematch ? 'Rematch requested' : 'Rematch', 'arrow', 'primary', !paired || me?.rematch)
    if (other?.rematch) heading += '  ·  Rematch requested'
  } else if (selecting) {
    const clash = paired && me.clubId && me.clubId === other.clubId
    heading = waiting ? 'Waiting for a friend' : clash ? 'Choose different clubs' : 'Choose sides'
    const swap = me?.swap ? 'Cancel swap' : other?.swap ? 'Accept swap' : 'Swap sides'
    actions = (model.lineup ? button('lineup', 'Lineup', 'practice') : '') +
      button('swap', swap, 'swap', '', !paired) +
      button('ready', me?.ready ? 'Unready' : 'Ready', 'check', 'primary', !paired || clash)
  } else if (phase === 'countdown') {
    heading = 'Kick-off'
  } else if (phase === 'loading' || ['setup','lobby','waiting'].includes(phase)) {
    heading = room.seats.every(p => p?.loaded) ? 'Waiting for kick-off' : 'Loading match…'
    if (phase === 'loading') actions = button('changeTeams', 'Change Teams', 'swap')
  } else {
    heading = phase === 'paused' ? 'Match paused' : 'Match in progress'
    actions = button('pause', phase === 'paused' ? 'Resume match' : 'Request pause', '', 'primary', !paired)
  }
  const invite = waiting ? button('copy', 'Copy Code', 'copy') +
    (clipboard ? button('invite', 'Copy Invite Link', 'link') : '') : ''
  const quit = waiting ? 'Cancel room' : 'Leave'
  const host = model.creator ?? seat === 0
  return `<header class="row">
      <div class="code"><span class="kicker">Room code</span><strong data-room-code>${escape(room.code)}</strong></div>
      ${invite}<span class="hint" role="status" data-feedback></span>
      <h1 aria-live="polite">${escape(heading)} <span class="accent" data-count></span></h1>
    </header>
    ${phase === 'fulltime'
      ? '<section data-match-summary tabindex="0" aria-label="Match summary"></section>'
      : duel(model, selecting && !interruption)}
    ${selecting ? rules(settings, !host || !!interruption) : ''}
    <footer>${alert}
    <div class="row actions">${confirming ?
      `<strong>Leave this room?</strong>${button('stay', 'Stay')}${button('leave', 'Confirm leave', 'arrow', 'paper')}` :
      button('quit', quit, 'back') + button('settings', 'Settings', 'settings') + actions}
    </div></footer>`
}

export function view(model) {
  const {room, screen, error} = model
  const alert = error ? `<div role="alert">${escape(error)}
    ${model.reload ? button('reload', 'Reload') : ''}</div>` : ''
  if (!room && screen !== 'practice') return entry(model, alert)
  return `<div class="match">${room ? roomView(model, alert) : practiceView(model)}</div>`
}
