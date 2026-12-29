import test from 'node:test'
import assert from 'node:assert/strict'
import { clubs, rosterVersion } from '../roster/index.mjs'
import { badge, chooseKits, kitSurface } from '../identity/index.mjs'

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

test('shared knit has periodic unit normals, tailored seams and independently owned maps', async () => {
  const T = await import('three')
  const surface = kitSurface(T)
  const { normalMap, roughnessMap } = surface
  const { width, height, data } = normalMap.image
  assert.equal(width, height * 2)
  assert.equal(normalMap.format, T.RGBAFormat)
  assert.equal(roughnessMap.format, T.RGFormat)
  let releases = 0
  for (const map of [normalMap, roughnessMap]) {
    assert.equal(map.colorSpace, T.NoColorSpace)
    assert.equal(map.image.width, width)
    assert.equal(map.image.height, height)
    assert.ok(map.flipY && map.generateMipmaps && map.version > 0)
    assert.equal(map.minFilter, T.LinearMipmapLinearFilter)
    assert.equal(map.magFilter, T.LinearFilter)
    assert.equal(map.wrapS, T.RepeatWrapping)
    assert.equal(map.wrapT, T.RepeatWrapping)
    map.addEventListener('dispose', () => releases++)
  }
  // Crops are expressed in the 512 x 256 colour atlas coordinate system.
  function sample(u, v) {
    let slope = 0, finish = 0
    const scale = width / 512
    for (let y = -8; y < 8; y++) for (let x = -8; x < 8; x++) {
      const i = (v * scale + y) * width + u * scale + x
      const nx = data[i * 4] / 127.5 - 1
      const ny = data[i * 4 + 1] / 127.5 - 1
      const nz = data[i * 4 + 2] / 127.5 - 1
      assert.ok(nz > 0 && Math.abs(Math.hypot(nx, ny, nz) - 1) < .008)
      slope += nx * nx + ny * ny
      finish += roughnessMap.image.data[i * 2 + 1]
    }
    return { slope: slope / 256, finish: finish / 256 }
  }
  const body = sample(128, 128)
  assert.ok(body.slope > .005 && body.slope < .05)
  assert.ok(sample(16, 128).finish > body.finish)
  for (const [u, v] of [[128, 37.5], [384, 22], [128, 246], [38, 128], [7, 128], [128, 28]]) {
    const seam = sample(u, v)
    assert.ok(seam.slope > 2 * body.slope && seam.finish < body.finish)
  }
  // The cloth pulls diagonally at the arm and gathers at the waistband,
  // but does not become glossier at the crests of these folds.
  for (const [x, y] of [[51, 110], [64, 211]]) {
    const fold = sample(x, y)
    assert.ok(fold.slope > 2 * body.slope)
    assert.equal(fold.finish, body.finish)
  }
  // The left and right sides must continue the vent repeat across U=0.
  const row = width * height / 2
  for (const [map, stride] of [[normalMap, 4], [roughnessMap, 2]]) {
    const block = x => map.image.data.subarray((row + x) * stride, (row + x + 8) * stride)
    assert.deepEqual(block(0), block(width - 8))
    // The hem and neck taper to the same plain stitch at the V boundary.
    const wrap = y => map.image.data[(y * width + width / 4) * stride]
    const reference = height / 2
    for (const y of [-1, 0]) {
      assert.ok(Math.abs(wrap((y + height) % height) - wrap(reference + y)) <= 5)
    }
  }
  const other = kitSurface(T)
  assert.deepEqual(other.normalMap.image.data, data)
  assert.deepEqual(other.roughnessMap.image.data, roughnessMap.image.data)
  other.dispose()
  assert.equal(releases, 0)
  surface.dispose()
  surface.dispose()
  assert.equal(releases, 2)
})

// Optional real browser pass with the integration package's Playwright and Three.js.
// B09_CHROMIUM=$(command -v chromium) node --test tests/B09.test.mjs
async function browserPage(t) {
  const { chromium } = await import('playwright')
  const env = { ...process.env }
  delete env.DISPLAY
  const browser = await chromium.launch({
    executablePath: process.env.B09_CHROMIUM, env,
    args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
  })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.route('**/*', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
    if (!/^\/(athlete|identity|roster|node_modules\/three\/build)\/[\w.-]+\.m?js$/.test(path)) return route.abort()
    return route.fulfill({ path: new URL('..' + path, import.meta.url).pathname, contentType: 'text/javascript' })
  })
  await page.goto('http://identity.test/')
  return page
}

if (process.env.B09_CHROMIUM) test('16px masks and actual sRGB shirt panels', async t => {
  const page = await browserPage(t)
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

if (process.env.B09_CHROMIUM) test('B10 knit detail under grazing light fades at match distance', async t => {
  const page = await browserPage(t)
  const stats = await page.evaluate(async () => {
    const T = await import('/node_modules/three/build/three.module.js')
    const { clubs } = await import('/roster/index.mjs')
    const { kitTexture, kitSurface } = await import('/identity/index.mjs')
    const { createAthlete } = await import('/athlete/index.mjs')
    const renderer = new T.WebGLRenderer()
    const scene = new T.Scene()
    const camera = new T.OrthographicCamera(-1, 1, 1, -1, .1, 300)
    camera.position.set(0, .69, 3)
    const key = new T.DirectionalLight(0xffffff, 3.8)
    key.position.set(-4, 1, 1)
    scene.add(key, new T.AmbientLight(0xffffff, 1))
    const surface = kitSurface(T)
    let releases = 0
    for (const map of [surface.normalMap, surface.roughnessMap]) {
      map.addEventListener('dispose', () => releases++)
    }
    const ctx = new OffscreenCanvas(512, 512).getContext('2d', { willReadFrequently: true })
    const stats = []
    for (const club of clubs.slice(0, 2)) {
      const player = club.players.find(p => p.id === club.captain)
      const texture = kitTexture(T, club, club.home, player)
      const athlete = createAthlete(T, { club, player, kit: club.home, texture, surface })
      const mesh = athlete.root.getObjectByProperty('isSkinnedMesh', true)
      const material = mesh.material.find(m => m.map === texture)
      if (material.normalMap !== surface.normalMap || material.roughnessMap !== surface.roughnessMap ||
          material.normalScale.x !== .55 || material.normalScale.y !== .55 || material.roughness !== .94) {
        throw Error('B10 surface binding changed')
      }
      athlete.root.scale.setScalar(1 / player.height)
      scene.add(athlete.root)
      function frame(detail, size, stature, offset) {
        renderer.setSize(size, size)
        camera.zoom = 2 * stature / size
        // Three LOD divides camera distance by zoom. Exercise the actual
        // broadcast geometry for the far samples, including the 64px case.
        camera.position.z = stature <= 64 ? 180 : 3
        camera.position.x = offset / stature
        camera.updateProjectionMatrix()
        material.normalMap = detail ? surface.normalMap : null
        material.roughnessMap = detail ? surface.roughnessMap : null
        material.needsUpdate = true
        renderer.render(scene, camera)
        if (athlete.root.getCurrentLevel() !== Number(stature <= 64) || renderer.info.render.calls !== 2) {
          throw Error('Unexpected shirt LOD or draw count')
        }
        if (renderer.getContext().getError()) throw Error('Shirt render failed')
        ctx.drawImage(renderer.domElement, 0, 0)
        return ctx.getImageData(0, 0, size, size).data
      }
      // Compare paired frames so motion of a silhouette or number does not
      // count as fabric shimmer. Move across a pixel in four subpixel steps.
      for (const facing of ['front', 'back']) for (const stature of [2400, 64, 25, 14]) {
        athlete.root.rotation.y = facing === 'back' ? Math.PI : 0
        const size = stature > 64 ? 512 : 32
        let peak = 0, sum = 0, count = 0
        for (const offset of size === 512 ? [0] : [0, .25, .5, .75]) {
          const flat = frame(false, size, stature, offset)
          const knit = frame(true, size, stature, offset)
          for (let i = 0; i < flat.length; i += 4) {
            const diff = Math.max(
              Math.abs(flat[i] - knit[i]),
              Math.abs(flat[i + 1] - knit[i + 1]),
              Math.abs(flat[i + 2] - knit[i + 2]),
            )
            peak = Math.max(peak, diff)
            sum += diff
            if (diff) count++
          }
        }
        stats.push({ club: club.id, facing, stature, peak, mean: sum / (count || 1), count })
      }
      athlete.dispose()
      texture.dispose()
      if (releases) throw Error('Athlete disposed shared fabric')
    }
    surface.dispose()
    renderer.dispose()
    return stats
  })
  for (const { club, facing, stature, peak, mean, count } of stats) {
    t.diagnostic(`${club} ${facing} at ${stature}px, peak RGB channel change ${peak}, mean over changed pixels ${mean.toFixed(2)}`)
    if (stature > 64) assert.ok(peak >= 10 && count > 10000)
    else assert.ok(peak <= 6)
  }
})
