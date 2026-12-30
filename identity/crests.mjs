// Final cuts in the roster's 24-unit artwork. Keep the accents broad enough
// for the 16px scoreboard and reuse the exact same layers for embroidery.
const highlights = new Map([
  ['CBA', 'M10.5 9H13.5V12H10.5ZM16 10 23 8V10L16 11Z'], // lantern and beam
  ['VGR', 'M4 4 10 11 6 9ZM20 4 14 11 18 9Z'], // glass facets
  ['BWF', 'M12 2 13.5 6 12 9 10.5 6ZM6 20H18V21H6Z'],
  ['OSC', 'M2 5 7 3V5L2 7ZM17 19 22 17V19L17 21Z'],
  ['DWH', 'M10 4H14V6H10ZM6 8H18V9H6Z'],
  ['LFS', 'M2 4 8 7 10 10ZM22 4 16 7 14 10Z'],
  ['KSR', 'M14 10 17 6 19 11 17 10 16 11Z'],
  ['VQT', 'M4 6 7 5 6 10ZM9 4 12 3 9 8Z'],
])

// SVG goes directly into HUD markup. Only admit literal hex and path data.
const hex = /^#[a-f\d]{6}$/i
const path = /^M[MLHVCSQTAZmlhvcsqtaz0-9., +\-]+$/
/** @param {unknown} value @param {RegExp} pattern @param {string} fallback */
function safe(value, pattern, fallback) {
  return typeof value === 'string' && pattern.test(value) ? value : fallback
}

/** @typedef {import('../contracts/index.mjs').Club & {crest?: {silhouette:string, detail:string}}} Club */
/** @param {Club} club */
function layers(club) {
  const silhouette = safe(club.crest?.silhouette, path, 'M2 2H22V12Q22 19 12 23Q2 19 2 12Z')
  const detail = safe(club.crest?.detail, path, 'M6 6 12 12 18 6V12L12 18 6 12Z')
  const base = safe(club.home.primary, hex, '#102333')
  const accent = safe(club.home.secondary, hex, '#FFF8EA')
  const edge = parseInt(base.slice(3, 5), 16) > 160 ? '#132132' : '#FFF8EA'
  const shapes = [[base, silhouette, edge], [accent, detail]]
  const highlight = highlights.get(club.id)
  if (highlight) shapes.push(['#FFFDF4', highlight])
  return shapes
}

/** @param {Club} club @returns {string} Inline SVG with no external resources. */
export function badge(club) {
  const label = safe(club.id, /^[A-Z0-9]{2,5}$/, 'Club')
  const paths = layers(club).map(([fill, d, edge]) => {
    const rim = edge ? ` stroke="${edge}" stroke-linejoin="round" stroke-width="2" paint-order="stroke"` : ''
    return `<path fill="${fill}" d="${d}"${rim}/>`
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1 -1 26 26" width="24" height="24" role="img" aria-label="${label}">${paths.join('')}</svg>`
}

/** @param {CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D} ctx @param {Club} club */
export function sewBadge(ctx, club) {
  ctx.save()
  ctx.translate(155, 46)
  ctx.scale(1.6, 1.6)
  ctx.lineJoin = 'round'
  for (const [fill, d, edge] of layers(club)) {
    const shape = new Path2D(d)
    if (edge) {
      ctx.lineWidth = 2
      ctx.strokeStyle = edge
      ctx.stroke(shape)
    }
    ctx.fillStyle = fill
    ctx.fill(shape)
  }
  ctx.restore()
}
