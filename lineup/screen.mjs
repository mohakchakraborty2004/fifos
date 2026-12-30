import { keeperMismatch } from './management.mjs'
import { formations, shape, widths } from './shape.mjs'
import { style } from './style.mjs'

/** @param {HTMLElement} root */
export function screen(root) {
  const doc = root.ownerDocument
  const host = doc.createElement('div')
  const view = host.attachShadow({ mode: 'open' })
  // Only static markup here. All squad and match text is set via textContent.
  view.innerHTML = `<style>${style}</style>
    <dialog aria-labelledby="team">
      <header>
        <h1 id="team">Team management</h1>
        <nav aria-label="View team">
          <button data-team="0">Home</button><button data-team="1">Away</button>
        </nav>
        <button id="close" aria-label="Close team management">Close ×</button>
      </header>
      <section class="tools">
        <label>Formation<select id="formation"></select></label>
        <label>Width<select id="width"></select></label>
        <button id="apply" class="primary">Apply tactics</button>
      </section>
      <div class="facts"><strong id="phase"></strong><span id="counts"></span></div>
      <main>
        <div class="pitch" aria-label="On the pitch"></div>
        <div><h2 id="reserves"></h2><div class="bench"></div></div>
      </main>
      <footer>
        <div role="status"><b id="pair"></b><small id="hint"></small></div>
        <button class="primary" id="confirm">Substitute</button>
      </footer>
    </dialog>`
  root.append(host)
  const get = selector => view.querySelector(selector)
  const dialog = get('dialog')
  const pitch = get('.pitch')
  const bench = get('.bench')
  const formation = get('#formation')
  const width = get('#width')
  const apply = get('#apply')
  const confirm = get('#confirm')
  function element(tag, cls, text = '') {
    const node = doc.createElement(tag)
    node.className = cls
    node.textContent = text
    return node
  }
  for (const [select, choices] of [[formation, formations], [width, Object.keys(widths)]]) {
    for (const value of choices) {
      const option = element('option', '', value[0].toUpperCase() + value.slice(1))
      option.value = value
      select.append(option)
    }
  }

  function playerButton(p, starter, selected, captain) {
    const button = element('button', 'player')
    button.dataset.id = p.id
    button.setAttribute('aria-pressed', String(p.id === selected))
    const fitness = Math.round(p.stamina * 100)
    const card = p.red ? 'red' : p.yellow ? 'yellow' : ''
    if (card) button.dataset.card = card
    button.disabled = !!p.red || !!p.waiting
    const details = [p.name, p.role, p.foot + ' foot', p.id === captain && 'Captain',
      p.waiting && 'Waiting to enter', card && card + ' card', starter && fitness + '% stamina'].filter(Boolean).join(' · ')
    button.title = details
    button.setAttribute('aria-label', p.number + ' ' + details)
    button.append(element('span', 'number', p.number),
      element('span', 'name', (starter ? p.shortName : p.name) + (p.id === captain ? ' (C)' : '')))
    if (p.waiting) {
      button.append(element('span', 'role', 'Waiting'))
    } else if (starter) {
      const energy = element('span', fitness < 40 ? 'energy low' : 'energy')
      const bar = element('i', '')
      bar.style.width = fitness + '%'
      energy.append(bar)
      button.append(energy)
    } else {
      const [skill, rating] = Object.entries(p.attributes).sort((a, b) => b[1] - a[1])[0]
      button.prepend(element('span', 'role', p.role))
      button.append(element('span', 'rating', skill.slice(0, 3).toUpperCase() + ' ' + rating))
    }
    return button
  }

  function draw(model, draft, outId, inId) {
    const { club, side, own, starters, reserves, captain, phase, counts, locked, reason, pre } = model
    const focus = view.activeElement?.dataset.id
    const scroll = bench.scrollTop
    get('#team').textContent = club.name
    for (const button of view.querySelectorAll('[data-team]')) {
      const i = Number(button.dataset.team)
      button.disabled = !model.teams[i]
      button.textContent = (model.teams[i] ?? 'Waiting') + (i === model.seat ? ' · You' : '')
      button.setAttribute('aria-pressed', String(i === side))
    }
    formation.value = draft.formation
    width.value = draft.width
    formation.disabled = width.disabled = locked || !own || model.waiting > 0
    apply.disabled = formation.disabled ||
      (formation.value === model.formation && width.value === model.width)
    get('#phase').textContent = phase
    get('#counts').textContent = counts
    get('#reserves').textContent = 'Bench · ' + reserves.length
    const kit = side === 0 ? club.home : club.away
    const [r, g, b] = kit.primary.slice(1).match(/../g).map(hex => parseInt(hex, 16))
    pitch.style.setProperty('--shirt', kit.primary)
    pitch.style.setProperty('--ink', r * .299 + g * .587 + b * .114 > 145 ? '#101c27' : '#fff')
    pitch.replaceChildren(element('div', 'box'), element('div', 'box far'))
    let offset = 0
    for (const line of shape(formation.value, width.value, 1)) {
      const row = element('div', 'row')
      row.style.width = (line.length === 1 ? 100 : 55 + 45 * Math.abs(line[0].z) / widths.wide) + '%'
      for (const p of starters.slice(offset, offset + line.length).reverse()) {
        row.append(playerButton(p, true, outId, captain))
      }
      pitch.append(row)
      offset += line.length
    }
    bench.replaceChildren(...reserves.map(p => playerButton(p, false, inId, captain)))
    bench.scrollTop = scroll
    if (focus) Array.from(view.querySelectorAll('.player')).find(b => b.dataset.id === focus)
      ?.focus({ preventScroll: true })
    const off = starters.find(p => p.id === outId)
    const on = reserves.find(p => p.id === inId)
    const wrongKeeper = off && on && keeperMismatch(starters, off, on, model.keeper)
    confirm.disabled = !own || !!reason || !off || !on || wrongKeeper
    confirm.textContent = pre ? 'Swap players' : 'Substitute'
    get('#pair').textContent = off || on
      ? (off?.shortName ?? 'Choose starter') + ' → ' + (on?.shortName ?? 'Choose reserve')
      : 'Select a starter and a reserve'
    const p = on ?? off
    const keeperHint = model.keeper && model.keeper.position !== 'GK' && on?.position !== 'GK'
      ? 'This swap would change the stand-in goalkeeper.' : 'Keep one goalkeeper on the pitch.'
    get('#hint').textContent = !own ? 'Opponent squad · View only' : reason ||
      (wrongKeeper ? keeperHint :
        p ? [p.name, p.role, p.foot + ' foot', 'Pace ' + p.attributes.pace,
          'Pass ' + p.attributes.passing, 'Tackle ' + p.attributes.tackling].join(' · ')
        : pre ? 'Changes before kick-off do not use substitutions.' : 'The bar beneath each player shows stamina.')
  }
  get('#close').onclick = () => dialog.close()
  return { host, dialog, pitch, bench, formation, width, apply, confirm, draw, nav: get('nav') }
}
