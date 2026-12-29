// Original lettering drawn on a 60-unit cap line.
export const wordmark = `<svg class="wordmark" viewBox="0 0 266 60" role="img" aria-label="FIFOS">
  <g transform="translate(11) skewX(-10)" fill="currentColor">
    <path d="M0 0h49v14H18v10h25v13H18v23H0zM54 0h18v60H54zM79 0h49v14H97v10h25v13H97v23H79z"/>
    <path fill-rule="evenodd" d="M144 0h28l12 12v36l-12 12h-28l-12-12V12zm9 14-3 3v26l3 3h10l3-3V17l-3-3z"/>
    <path d="M201 0h43v14h-33l-3 3v3l3 3h21l12 12v13l-12 12h-43V46h34l3-3v-4l-3-3h-21l-12-12V11z"/>
    <path fill="var(--lime)" d="M248 0h7v14h-7z"/>
  </g></svg>`

const paths = {
  arrow: 'M3 12h17m-7-7 7 7-7 7',
  back: 'M21 12H4m7-7-7 7 7 7',
  practice: 'M2 4h20v16H2zM12 4v16M2 9h3v6H2m20-6h-3v6h3M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  controls: 'M8 6h8c4 0 5 5 6 11 0 3-3 3-6-1H8c-3 4-6 4-6 1C3 11 4 6 8 6zM6 11h4m-2-2v4m7-1h.1m2-2h.1',
  settings: 'M3 5h4m4 0h10M3 12h10m4 0h4M3 19h4m4 0h10M7 3h4v4H7zm6 7h4v4h-4zm-6 7h4v4H7z',
  copy: 'M8 8h12v13H8zM4 16V3h11',
  link: 'M9 15l6-6m-5-2 3-3a5 5 0 0 1 7 7l-3 3m-3 3-3 3a5 5 0 0 1-7-7l3-3',
  swap: 'M3 8h17l-5-5m6 13H4l5 5',
  check: 'M3 12l6 6L21 5',
  signal: 'M4 19v-2m5 2v-6m5 6V9m5 10V5',
}

export function icon(name) {
  return `<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="${paths[name]}"/></svg>`
}

const motifs = {
  'diagonal-sash': 'M72 12L27 64v17l46-52z',
  pinstripes: 'M36 14v68m9-65v65m10-65v65m9-68v68',
  chevron: 'M27 21l23 13 23-13v10L50 44 27 31z',
  shoulders: 'M14 15L38 4l5 9-32 10zm72 0L62 4l-5 9 32 10z',
  hoop: 'M27 33h46v14H27z',
}

/** Render the selected roster strip, including its shorts and sock colours. */
export function strip(kit, crest) {
  const { primary, secondary, shorts, socks, pattern } = kit
  const badge = crest ? `<g transform="translate(55 22) scale(.43)">
    <path fill="${secondary}" d="${crest.silhouette}"/><path fill="${primary}" d="${crest.detail}"/></g>` : ''
  return `<svg class="strip" aria-hidden="true" viewBox="0 0 100 135" fill="${primary}">
    <path fill="${socks}" d="M29 115h17l-1 18H30zm25 0h17l-1 18H55z"/>
    <path fill="${shorts}" d="M26 78h48l4 31-24 2-4-14-4 14-24-2z"/>
    <path d="M36 4q14 6 28 0l22 10 12 23-17 9-8-14v50H27V32l-8 14-17-9 12-23z"/>
    <g fill="${secondary}">
      <path d="${motifs[pattern] || ''}" stroke="${pattern === 'pinstripes' ? secondary : 'none'}"/>
      <path d="M35 4q15 24 30 0l-4 1q-11 13-22 0zM2 37l17 9 2-4-17-9zm96 0-17 9-2-4 17-9z"/>
    </g>
    <path fill="#000" opacity=".27" d="M36 4q14 6 28 0-14 21-28 0zM27 32v50h9l-5-23 4-17-5 4-6-23zM73 32v50h-8l5-25-3-18zM26 82h48v5H26z"/>
    <path fill="#fff" opacity=".14" d="M15 15l19-9 3 4-19 8-11 14zm27 6 7 2-4 50-5-9zM28 89h4l-4 18h-4z"/>
    ${badge}</svg>`
}
