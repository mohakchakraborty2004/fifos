import {pitch} from '../pitch/index.mjs'

const {depth, height, halfWidth, backX} = pitch.net
// Render cells per panel. Two cells per axis span one constraint.
const across = 30, tall = 10, deep = 8
export const panels = [[across, tall], [across, deep], [deep, tall], [deep, tall]]
  .map(([cols, rows]) => [2 * cols, 2 * rows])
const h = 1 / 60
const drag = Math.exp(-8 * h)
const tension = 135 * h * h
const gravity = pitch.gravity * h * h

// One physical knot every two rendered cells. All four panels share their
// edge particles, including the two back corners where three panels meet.
function pattern() {
  const anchors = [], free = [], links = [], lookup = new Map(), sewn = new Set()
  function knot(d, y, z) {
    const key = (d * (tall + 1) + y) * (across + 1) + z
    if (!lookup.has(key)) {
      lookup.set(key, anchors.length)
      anchors.push(d * depth / deep, y * height / tall, (2*z - across) * halfWidth / across)
      const rearTie = d === deep && y === tall && (z === 0 || z === across)
      free.push(d === 0 || y === 0 || rearTie ? 0 : 1)
    }
    return lookup.get(key)
  }
  function link(a, b, stiffness) {
    const key = Math.min(a,b) + ':' + Math.max(a,b)
    const wa = free[a/3], wb = free[b/3]
    if (sewn.has(key) || wa + wb === 0) return
    sewn.add(key)
    const length = Math.hypot(anchors[a] - anchors[b], anchors[a+1] - anchors[b+1], anchors[a+2] - anchors[b+2])
    const scale = stiffness / (wa + wb)
    // A small pre-stretch keeps the cord taut at rest.
    links.push(a, b, .994 * length, wa * scale, wb * scale)
  }
  const samples = []
  function panel([cols, lines], at) {
    const w = cols / 2, rows = lines / 2
    const grid = []
    for (let j = 0; j <= rows; j++) {
      for (let i = 0; i <= w; i++) {
        const a = at(i, j)
        const n = grid.length
        grid.push(a)
        if (i) link(a, grid[n-1], .58)
        if (j) link(a, grid[n-w-1], .58)
        if (i && j) {
          link(a, grid[n-w-2], .21)
          link(grid[n-1], grid[n-w-1], .21)
        }
      }
    }
    // Bilinear sampling at corners, edge midpoints and cell centres.
    for (let j = 0; j <= 2 * rows; j++) {
      for (let i = 0; i <= 2 * w; i++) {
        const a = (j >> 1) * (w + 1) + (i >> 1), b = a + (i & 1)
        const step = (j & 1) * (w + 1)
        samples.push(grid[a], grid[b], grid[a + step], grid[b + step])
      }
    }
  }
  panel(panels[0], (i,j) => knot(deep,j,i))
  panel(panels[1], (i,j) => knot(j,tall,i))
  panel(panels[2], (i,j) => knot(i,j,0))
  panel(panels[3], (i,j) => knot(i,j,across))
  return {anchor: Float64Array.from(anchors), free: Uint8Array.from(free),
    links: Float64Array.from(links), samples: Uint16Array.from(samples)}
}

// Damped position Verlet, followed by two passes of weighted distance
// constraints. The weak restoring springs represent the lacing tension.
function integrate({anchor, free}, p, prev) {
  for (let a = 0; a < p.length; a += 3) {
    if (!free[a/3]) continue
    for (let i = a; i < a + 3; i++) {
      const current = p[i]
      p[i] += drag * (current - prev[i]) + tension * (anchor[i] - current)
      prev[i] = current
    }
    p[a+1] -= gravity
  }
}

function constrain({anchor, links}, p) {
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < links.length; i += 5) {
      const a = links[i], b = links[i+1]
      const x = p[b] - p[a], y = p[b+1] - p[a+1], z = p[b+2] - p[a+2]
      const error = 1 - links[i+2] / Math.sqrt(x*x + y*y + z*z + 1e-14)
      if (error <= 0) continue // Slack cord cannot carry compression.
      const u = error * links[i+3], v = error * links[i+4]
      p[a] += u*x
      p[a+1] += u*y
      p[a+2] += u*z
      p[b] -= v*x
      p[b+1] -= v*y
      p[b+2] -= v*z
    }
  }
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i] - anchor[i], y = p[i+1] - anchor[i+1], z = p[i+2] - anchor[i+2]
    const r2 = x*x + y*y + z*z
    if (r2 > .94**2) {
      const scale = .94 / Math.sqrt(r2)
      p[i] = anchor[i] + x * scale
      p[i+1] = anchor[i+1] + y * scale
      p[i+2] = anchor[i+2] + z * scale
    }
    if (p[i+1] < 0) p[i+1] = 0
  }
}

function settle() {
  const model = pattern()
  const rest = model.anchor.slice(), prev = rest.slice()
  for (let i = 0; i < 100; i++) {
    integrate(model, rest, prev)
    constrain(model, rest)
  }
  return {...model, rest}
}

function contact(hit, sign) {
  const {x, y = 1, z} = hit.pos
  // Older fixtures have no part or normal. B02's normal points towards
  // the incident ball, including when it strikes the outside of the net.
  const part = hit.part ?? (Math.abs(x) > backX - .2 ? 'back' : y > height - .22 ? 'roof' : 'side')
  const normal = hit.normal ?? (part === 'roof' ? {x: 0, y: -1, z: 0} :
    part === 'side' ? {x: 0, y: 0, z: -Math.sign(z)} : {x: -sign, y: 0, z: 0})
  return {x: sign*x - pitch.postX, y, z, nx: sign*normal.x, ny: normal.y, nz: normal.z}
}

function strike(model, p, prev, hit, sign) {
  const {x,y,z,nx,ny,nz} = contact(hit, sign)
  const {anchor, free} = model
  // Approximate effective mass of the patch coupled to the ball. Store the
  // impulse in Verlet velocity, advancing only the remaining tick fraction.
  const impulse = pitch.ballMass * Math.max(0, hit.speed ?? 26)
  const velocity = Math.min(20, impulse / 1.22)
  const t = hit.t ?? 0
  for (let a = 0; a < p.length; a += 3) {
    if (!free[a/3]) continue
    const r2 = (anchor[a]-x)**2 + (anchor[a+1]-y)**2 + (anchor[a+2]-z)**2
    if (r2 > 1.44) continue
    const travel = h * velocity * Math.exp(-r2 / .32)
    const advance = (t - 1) * travel
    p[a] += nx * advance
    p[a+1] += ny * advance
    p[a+2] += nz * advance
    const offset = t * travel
    prev[a] += nx * offset
    prev[a+1] += ny * offset
    prev[a+2] += nz * offset
  }
}

// One-way collision against the presented ball on the struck sheet. Push
// the sampled mesh behind the sphere along the contact normal. Never feed
// an interpolated ball pose into the fixed-step simulation or vice versa.
function separate(xyz, model, ball, hit, sign) {
  if (!ball || Math.abs(ball.x - hit.pos.x) > 2 || Math.abs(ball.z - hit.pos.z) > 2) return
  const {nx,ny,nz} = contact(hit, sign)
  const {samples, free} = model
  const radius = pitch.ballRadius
  for (let i = 0, j = 0; i < xyz.length; i += 3, j += 4) {
    const x = sign * (xyz[i]-ball.x), y = xyz[i+1]-ball.y, z = xyz[i+2]-ball.z
    const r2 = x*x + y*y + z*z
    if (r2 > .09) continue
    const along = x*nx + y*ny + z*nz
    // Tangent paraboloid leaves clearance between adjacent rendered knots.
    const push = along + radius + .014 - (r2 - along*along) / (2*radius)
    if (push <= 0 || !(free[samples[j]/3] || free[samples[j+3]/3])) continue
    const amount = push * Math.min(1, (.09 - r2) / .04)
    xyz[i] -= sign * nx * amount
    xyz[i+1] = Math.max(0, xyz[i+1] - ny * amount)
    xyz[i+2] -= nz * amount
  }
}

let template
/** Tick-driven, local coordinates in metres pointing into either goal. */
export function createCloth(sign, position) {
  template ??= settle()
  const {rest, samples} = template
  const p = rest.slice(), prev = rest.slice()
  let applied = [], tick = -1
  function publish() {
    const xyz = position.array
    for (let j = 0, i = 0; j < samples.length; j += 4, i += 3) {
      const a = samples[j], b = samples[j+1], c = samples[j+2], d = samples[j+3]
      xyz[i] = sign * (pitch.postX + .25 * (p[a] + p[b] + p[c] + p[d]))
      xyz[i+1] = .25 * (p[a+1] + p[b+1] + p[c+1] + p[d+1])
      xyz[i+2] = .25 * (p[a+2] + p[b+2] + p[c+2] + p[d+2])
    }
    position.needsUpdate = true
  }
  publish()
  return function deform(hits, target, ball) {
    if (!hits.length && !applied.length) return
    hits.sort((a,b) => a.tick - b.tick || (a.t ?? 0) - (b.t ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    // Cached event objects come from the stadium's per-match event history.
    // Reconstruct from rest on a seek, late delivery or changed history.
    if (!applied.length || target < tick || applied.some((e,i) => e !== hits[i]) ||
        hits[applied.length]?.tick <= tick) {
      p.set(rest)
      prev.set(rest)
      tick = hits.length ? hits[0].tick - 1 : target
      applied = []
    } else if (target === tick) return
    let next = applied.length
    while (tick < target) {
      tick++
      integrate(template, p, prev)
      while (hits[next]?.tick === tick) strike(template, p, prev, hits[next++], sign)
      constrain(template, p)
    }
    applied = hits
    publish()
    if (hits.length) separate(position.array, template, ball, hits.at(-1), sign)
  }
}
