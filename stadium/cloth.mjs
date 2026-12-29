import {pitch} from '../pitch/index.mjs'

const {depth, height, halfWidth, backX} = pitch.net
// Render cells per panel. Two cells per axis span one constraint.
const across = 30, tall = 10, deep = 8
export const panels = [[across, tall], [across, deep], [deep, tall], [deep, tall]]
  .map(([cols, rows]) => [2 * cols, 2 * rows])
const h = 1 / 60
const drag = Math.exp(-7.6 * h)
// Squared Courant number for a 4 m/s transverse wave on the 25 cm grid.
const propagation = (4 * h / .25) ** 2
const tension = 135 * h * h
const gravity = pitch.gravity * h * h

// One physical knot every two rendered cells. All four panels share their
// edge particles, including the two back corners where three panels meet.
function pattern() {
  const anchors = [], free = [], links = [], cords = [], lookup = new Map(), sewn = new Set()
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
  function link(a, b, diagonal = false) {
    const key = Math.min(a,b) + ':' + Math.max(a,b)
    const wa = free[a/3], wb = free[b/3]
    if (sewn.has(key) || wa + wb === 0) return
    sewn.add(key)
    const length = Math.hypot(anchors[a] - anchors[b], anchors[a+1] - anchors[b+1], anchors[a+2] - anchors[b+2])
    if (!diagonal) cords.push(a,b)
    const scale = (diagonal ? .21 : .58) / (wa + wb)
    // A small pre-stretch keeps the cord taut at rest.
    links.push(a, b, .994 * length, wa * scale, wb * scale)
  }
  const coarse = [], samples = [], curves = []
  function panel([cols, lines], at) {
    const w = cols / 2, rows = lines / 2
    const grid = []
    for (let j = 0; j <= rows; j++) {
      for (let i = 0; i <= w; i++) {
        const a = at(i, j)
        const n = grid.length
        grid.push(a)
        coarse.push(a)
        if (i) link(a, grid[n-1])
        if (j) link(a, grid[n-w-1])
        if (i && j) {
          link(a, grid[n-w-2], true)
          link(grid[n-1], grid[n-w-1], true)
        }
      }
    }
    // Bilinear sampling at corners, edge midpoints and cell centres.
    for (let j = 0; j <= 2 * rows; j++) {
      for (let i = 0; i <= 2 * w; i++) {
        const a = (j >> 1) * (w + 1) + (i >> 1), b = a + (i & 1)
        const step = (j & 1) * (w + 1)
        // Catmull-Rom midpoint correction, averaged across the other
        // axis. The first and last segments use linear extrapolation.
        const vertex = 3 * samples.length / 4
        function curve(l, r, stride, index, end) {
          const left = index === 1 ? l : l-stride
          const right = index === end-1 ? r : r+stride
          curves.push(vertex, grid[l], grid[r], grid[left], grid[right])
        }
        if (i & 1) {
          curve(a,b,1,i,2*w)
          curve(a+step,b+step,1,i,2*w)
        }
        if (j & 1) {
          curve(a,a+step,w+1,j,2*rows)
          curve(b,b+step,w+1,j,2*rows)
        }
        samples.push(grid[a], grid[b], grid[a + step], grid[b + step])
      }
    }
  }
  panel(panels[0], (i,j) => knot(deep,j,i))
  panel(panels[1], (i,j) => knot(j,tall,i))
  panel(panels[2], (i,j) => knot(i,j,0))
  panel(panels[3], (i,j) => knot(i,j,across))
  return {anchor: Float64Array.from(anchors), free: Uint8Array.from(free),
    curves: Uint16Array.from(curves), cords: Uint16Array.from(cords), coarse: Uint16Array.from(coarse),
    links: Float64Array.from(links), samples: Uint16Array.from(samples)}
}

// Damped position Verlet, followed by two passes of weighted distance
// constraints. The weak restoring springs represent the lacing tension.
function integrate({anchor, free, rest, cords}, p, prev) {
  // Distance limits alone transmit little transverse motion on slack rows.
  // Exchange momentum along each warp/weft link about its sagged equilibrium.
  // A welded corner shares the same accumulator on all incident sheets.
  if (rest) {
    for (let j = 0; j < cords.length; j += 2) {
      const a = cords[j], b = cords[j+1]
      for (let k = 0; k < 3; k++) {
        const d = propagation * ((p[b+k] - rest[b+k]) - (p[a+k] - rest[a+k]))
        if (free[a/3]) prev[a+k] -= d
        if (free[b/3]) prev[b+k] += d
      }
    }
  }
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
  for (let i = 0; i < 200; i++) {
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
  return {part, x: sign*x - pitch.postX, y, z, nx: sign*normal.x, ny: normal.y, nz: normal.z}
}

function strike(model, p, prev, hit, sign) {
  const {part,x,y,z,nx,ny,nz} = contact(hit, sign)
  const {anchor, free} = model
  // Approximate effective mass of the patch coupled to the ball. Store the
  // impulse in Verlet velocity, advancing only the remaining tick fraction.
  const impulse = pitch.ballMass * Math.max(0, hit.speed ?? 26)
  // Narrow side panels and low shots near the ground lacing couple to
  // fewer free knots and therefore less mass.
  const coupling = (part === 'side' ? .96 : 1.10) - .36 * Math.max(0, 1 - y / .5)
  const velocity = Math.min(20, impulse / coupling)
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
function separate(xyz, model, ball, hit, sign, compact, age) {
  if (!ball || Math.abs(ball.x - hit.pos.x) > 2 || Math.abs(ball.z - hit.pos.z) > 2) return
  const {part,nx,ny,nz} = contact(hit, sign)
  const {samples, coarse, free, anchor} = model
  const radius = pitch.ballRadius
  const speed = hit.speed ?? 26
  const clearance = .014 * Math.min(1, speed / 2) * Math.max(0, 1 - age / 30)
  // B02 reports normal speed. The presented ball also supplies the slip
  // along the sheet since contact. Shear the pocket briefly in that
  // direction, without accumulating interpolated positions across frames.
  const dx = sign * (ball.x - hit.pos.x), dy = ball.y - hit.pos.y, dz = ball.z - hit.pos.z
  // Check membership by rest coordinates, including both copies of a seam.
  // An old back hit must not project side netting along the back normal.
  const axis = part === 'side' ? 2 : part === 'roof' ? 1 : 0
  const plane = axis === 2 ? Math.sign(hit.pos.z)*halfWidth : axis === 1 ? height : depth
  const normal = dx*nx + dy*ny + dz*nz
  const tx = dx - normal*nx, ty = dy - normal*ny, tz = dz - normal*nz
  const slip = Math.min(.38, .08 / Math.max(.001,Math.hypot(tx,ty,tz))) *
    Math.min(1, speed / 8) * Math.max(0, 1 - age / 12)

  for (let i = 0, j = 0; i < xyz.length; i += 3, j += 4) {
    const a = compact ? coarse[i/3] : samples[j], b = compact ? a : samples[j+3]
    if (!(free[a/3] || free[b/3])) continue
    let x = sign * (xyz[i]-ball.x), y = xyz[i+1]-ball.y, z = xyz[i+2]-ball.z
    if (slip > 0) {
      const r2 = (x+dx)**2 + (y+dy)**2 + (z+dz)**2
      const weight = slip * Math.max(0,1-r2)**2
      xyz[i] += sign * tx * weight
      xyz[i+1] = Math.max(0, xyz[i+1] + ty * weight)
      xyz[i+2] += tz * weight
      x += tx * weight
      y += ty * weight
      z += tz * weight
    }
    const r2 = x*x + y*y + z*z
    if (r2 > .09 || Math.abs(anchor[a+axis]-plane) > .001 || Math.abs(anchor[b+axis]-plane) > .001) continue
    const along = x*nx + y*ny + z*nz
    // Tangent paraboloid leaves clearance between adjacent rendered knots.
    const push = along + radius + clearance - (r2 - along*along) / (2*radius)
    if (push <= 0) continue
    const amount = push * Math.min(1, (.09 - r2) / .04)
    xyz[i] -= sign * nx * amount
    xyz[i+1] = Math.max(0, xyz[i+1] - ny * amount)
    xyz[i+2] -= nz * amount
  }
}

// Smooth only dynamic offsets. Shared boundaries have identical stencils
// on both panels, and pinning the frame also pins its interpolated knots.
function roundPocket(xyz, curves, offsets, sign) {
  for (let i = 0; i < curves.length; i += 5) {
    const v = curves[i], l = curves[i+1], r = curves[i+2]
    const before = curves[i+3], after = curves[i+4]
    for (let k = 0; k < 3; k++) {
      const a = offsets[l+k], b = offsets[r+k]
      const c = before === l ? 2*a - b : offsets[before+k]
      const d = after === r ? 2*b - a : offsets[after+k]
      xyz[v+k] += (k === 0 ? sign : 1) * (a + b - c - d) / 32
    }
    xyz[v+1] = Math.max(0,xyz[v+1])
  }
}

let template
/** Tick-driven, local coordinates in metres pointing into either goal. */
export function createCloth(sign, position, compact) {
  template ??= settle()
  const {rest, samples, coarse} = template
  const p = rest.slice(), prev = rest.slice()
  const offsets = compact ? null : new Float32Array(p.length)
  let applied = [], tick = -1, ballX, ballY, ballZ
  function publish() {
    const xyz = position.array
    if (compact) {
      for (let j = 0, i = 0; j < coarse.length; j++, i += 3) {
        const a = coarse[j]
        xyz[i] = sign * (pitch.postX + p[a])
        xyz[i+1] = p[a+1]
        xyz[i+2] = p[a+2]
      }
    } else for (let j = 0, i = 0; j < samples.length; j += 4, i += 3) {
      const a = samples[j], b = samples[j+1], c = samples[j+2], d = samples[j+3]
      xyz[i] = sign * (pitch.postX + .25 * (p[a] + p[b] + p[c] + p[d]))
      xyz[i+1] = .25 * (p[a+1] + p[b+1] + p[c+1] + p[d+1])
      xyz[i+2] = .25 * (p[a+2] + p[b+2] + p[c+2] + p[d+2])
    }
    if (offsets) {
      for (let i = 0; i < p.length; i++) offsets[i] = p[i] - rest[i]
      roundPocket(xyz, template.curves, offsets, sign)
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
    } else if (target === tick && ballX === ball?.x && ballY === ball?.y && ballZ === ball?.z) return
    let next = applied.length
    while (tick < target) {
      tick++
      integrate(template, p, prev)
      while (hits[next]?.tick === tick) strike(template, p, prev, hits[next++], sign)
      constrain(template, p)
    }
    applied = hits
    publish()
    ballX = ball?.x
    ballY = ball?.y
    ballZ = ball?.z
    const last = hits.at(-1)
    if (last) separate(position.array, template, ball, last, sign, compact, target - last.tick)
  }
}
