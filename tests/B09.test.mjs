import test from 'node:test'
import assert from 'node:assert/strict'
import { clubs, rosterVersion } from '../roster/index.mjs'
import { badge, chooseKits } from '../identity/index.mjs'

const rgb = hex => hex.slice(1).match(/../g).map(c => parseInt(c, 16))

function luminance(hex) {
  const [r, g, b] = rgb(hex).map(v => {
    const s = v / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a, b) {
  const ratio = (luminance(a) + 0.05) / (luminance(b) + 0.05)
  return Math.max(ratio, 1 / ratio)
}

test('every ordered pairing separates outfields, both keepers and official, including mirrors', () => {
  const before = structuredClone(clubs)
  const separation = rosterVersion === 'fifos-v1-rivals' ? 145 : 150
  for (const home of clubs) for (const away of clubs) {
    const kits = chooseKits(home, away)
    const fixture = home.id + '/' + away.id
    assert.deepEqual(kits, chooseKits(home, away))
    assert.deepEqual(Object.keys(kits).sort(), ['away', 'awayKeeper', 'home', 'homeKeeper', 'official'])
    assert.ok(contrast(kits.home.primary, kits.away.primary) >= 4, fixture)
    for (const part of ['shorts', 'socks']) {
      assert.ok(contrast(kits.home[part], kits.away[part]) >= 3, fixture)
    }
    const seen = []
    for (const kit of Object.values(kits)) {
      for (const part of ['primary', 'secondary', 'shorts', 'socks']) {
        assert.match(kit[part], /^#[a-f\d]{6}$/i)
      }
      assert.ok(contrast(kit.primary, kit.secondary) >= 4, fixture)
      for (const other of seen) {
        const [r, g, b] = rgb(other)
        const [x, y, z] = rgb(kit.primary)
        assert.ok(Math.hypot(r - x, g - y, b - z) >= separation || contrast(kit.primary, other) >= 3, fixture)
      }
      seen.push(kit.primary)
    }
  }
  assert.deepEqual(clubs, before)
})

test('each badge uses its own roster silhouette, motif and palette', () => {
  for (const key of ['silhouette', 'detail']) {
    assert.equal(new Set(clubs.map(c => c.crest[key])).size, clubs.length)
  }
  for (const club of clubs) {
    const svg = badge(club)
    assert.equal(svg, badge(structuredClone(club)))
    assert.match(svg, /^<svg .*<\/svg>$/)
    for (const d of [club.crest.silhouette, club.crest.detail]) assert.ok(svg.includes(`d="${d}"`))
    for (const colour of [club.home.primary, club.home.secondary]) assert.ok(svg.includes(`fill="${colour}"`))
  }
})

test('untrusted metadata cannot inject markup, styles or references', () => {
  const attack = '"><script>alert(1)</script><path onload="bad'
  const svg = badge({
    id: attack, name: attack, home: { primary: '#abcdef' + attack, secondary: 'url(https://bad)' },
    crest: { silhouette: 'M0 0' + attack, detail: 'M0 0" href="bad' },
  })
  assert.doesNotMatch(svg, /script|onload|href|bad|url\(/i)
})

// Optional real browser pass with the integration package's Playwright and Three.js.
// B09_CHROMIUM=$(command -v chromium) node --test tests/B09.test.mjs
if (process.env.B09_CHROMIUM) test('16px masks and actual sRGB shirt panels', async t => {
  const { chromium } = await import('playwright')
  const browser = await chromium.launch({ executablePath: process.env.B09_CHROMIUM })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.route('**/*', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
    if (!/^\/(identity|roster|node_modules\/three\/build)\/[\w.-]+\.m?js$/.test(path)) return route.abort()
    return route.fulfill({ path: new URL('..' + path, import.meta.url).pathname, contentType: 'text/javascript' })
  })
  await page.goto('http://identity.test/')
  const result = await page.evaluate(async () => {
    const THREE = await import('/node_modules/three/build/three.module.js')
    const { clubs } = await import('/roster/index.mjs')
    const { kitTexture, badge } = await import('/identity/index.mjs')
    const ctx = new OffscreenCanvas(16, 16).getContext('2d', { willReadFrequently: true })
    const masks = []
    const panels = {}
    const names = []
    const print = CanvasRenderingContext2D.prototype.fillText
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, width) {
      names.push([text, x, y])
      print.call(this, text, x, y, width)
    }
    for (const club of clubs) {
      const img = new Image()
      img.src = 'data:image/svg+xml,' + encodeURIComponent(badge(club))
      await img.decode()
      ctx.clearRect(0, 0, 16, 16)
      ctx.drawImage(img, 0, 0, 16, 16)
      const rgba = ctx.getImageData(0, 0, 16, 16).data
      masks.push(Array.from({ length: 256 }, (_, i) => rgba[i * 4 + 3] >= 128))
      for (const kit of [club.home, club.away, club.keeper]) {
        const colours = new Set()
        const backs = new Set()
        for (const player of club.players) {
          if ((player.position === 'GK') !== (kit === club.keeper)) continue
          const texture = kitTexture(THREE, club, kit, player)
          if (!texture.isCanvasTexture || texture.colorSpace !== THREE.SRGBColorSpace || !texture.flipY) {
            throw Error('Incorrect atlas settings')
          }
          const [name, u, v] = names.pop()
          if (names.length || name !== player.shirtName || u !== 384 || v >= 80) {
            throw Error('Expected the roster name once above the back number on ' + player.id)
          }
          const canvas = texture.image
          const pixels = canvas.getContext('2d')
          for (const x of [0, 256]) {
            const data = pixels.getImageData(x, 0, 256, 256).data
            const sums = [0, 0, 0]
            for (let i = 0; i < data.length; i += 4) {
              for (let j = 0; j < 3; j++) sums[j] += data[i + j]
            }
            colours.add('#' + sums.map(v => Math.round(v / 65536).toString(16).padStart(2, '0')).join(''))
          }
          const digits = pixels.getImageData(304, 80, 160, 140).data
          const key = digits.reduce((sum, v) => Math.imul(sum, 31) + v, 0)
          if (backs.has(key)) throw Error('Duplicate shirt number rendering for ' + player.id)
          backs.add(key)
          texture.dispose()
        }
        panels[kit.primary] = [...colours]
      }
    }
    return { masks, panels }
  })
  let smallestDifference = 256
  for (const [i, mask] of result.masks.entries()) {
    assert.ok(mask.filter(Boolean).length > 64)
    for (const prev of result.masks.slice(0, i)) {
      smallestDifference = Math.min(smallestDifference, mask.filter((pixel, j) => pixel !== prev[j]).length)
    }
  }
  t.diagnostic(`At 16px, the closest silhouette pair differs by ${smallestDifference} pixels`)
  assert.ok(smallestDifference >= 12)
  let minimum = Infinity
  for (const h of clubs) for (const a of clubs) {
    const { home, away } = chooseKits(h, a)
    for (const x of result.panels[home.primary]) for (const y of result.panels[away.primary]) {
      minimum = Math.min(minimum, contrast(x, y))
    }
  }
  t.diagnostic(`Minimum contrast between mean panel colours across ${clubs.length ** 2} fixtures is ${minimum.toFixed(2)}`)
  assert.ok(minimum >= 3 && Number.isFinite(minimum))
})
