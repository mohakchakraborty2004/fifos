import {check} from './support.mjs'

const degrees = 180/Math.PI
const separation = (a,b) => Math.hypot(a.x-b.x,a.z-b.z)
const wrap = angle => Math.atan2(Math.sin(angle),Math.cos(angle))

// Choose constant patches in the +Z-forward bind pose. Never follow the
// changing lowest vertex across the sole, which would measure a rolling shoe.
export function soleProbe(mesh,boot) {
  const pos = mesh.geometry.attributes.position
  const bottom = Math.min(...boot.vertices.map(i=>pos.getY(i)))
  const sole = boot.vertices.map((i,k)=>({k,y:pos.getY(i),z:pos.getZ(i)}))
    .filter(p=>p.y<=bottom+.004)
  const rear = Math.min(...sole.map(p=>p.z)), front = Math.max(...sole.map(p=>p.z))
  const heel = sole.filter(p=>p.z<=rear+.25*(front-rear))
  const fore = sole.filter(p=>p.z>=rear+.6*(front-rear))
  check(heel.length && fore.length && front-rear>.08,'distinct sole patches',{rear,front})
  function patch(indices) {
    const points = boot.points()
    let x = 0, z = 0, y = Infinity
    for (const {k} of indices) {
      const p = points[k]
      x += p.x
      z += p.z
      y = Math.min(y,p.y)
    }
    return {x:x/indices.length,z:z/indices.length,minMm:1000*y}
  }
  return () => {
    const h = patch(heel), f = patch(fore)
    return {heel:h,fore:f,yaw:Math.atan2(f.x-h.x,f.z-h.z),minMm:boot.clearanceMm()}
  }
}

export function distribution(items) {
  const sorted = items.slice().sort((a,b)=>a-b)
  return {count:sorted.length,p95:sorted[Math.ceil(sorted.length*.95)-1]??null,max:sorted.at(-1)??null}
}

// No horizontal velocity or animation phase enters load selection. Group
// consecutive samples before testing yaw. Preserve singletons and pivots.
export function stances(samples) {
  const windows = []
  let current, toeOnly = 0, heelOnly = 0
  for (const {tick,heel,fore,yaw,down} of samples) {
    if (down) { current = undefined; continue }
    const h = heel.minMm<=5, f = fore.minMm<=5
    if (!h || !f) {
      if (f) toeOnly++
      if (h) heelOnly++
      current = undefined
      continue
    }
    if (!current) {
      const window = {start:tick,end:tick,samples:0,slipMm:0,turnDeg:0}
      windows.push(window)
      current = {window,heel,fore,yaw}
    }
    const w = current.window
    w.samples++
    w.end = tick
    w.turnDeg = Math.max(w.turnDeg,Math.abs(wrap(yaw-current.yaw))*degrees)
    w.slipMm = Math.max(w.slipMm,1000*separation(heel,current.heel),1000*separation(fore,current.fore))
    w.type = w.samples===1 ? 'single' : w.turnDeg>12 ? 'pivot' : 'loaded'
  }
  const slip = distribution(windows.filter(w=>w.type==='loaded').map(w=>w.slipMm))
  return {windows,toeOnly,heelOnly,slip}
}
