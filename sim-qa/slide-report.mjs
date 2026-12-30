import {inspectSlide} from './index.mjs'

const report = await inspectSlide(42)
if (process.argv.includes('--json')) console.log(JSON.stringify(report))
else printSummary(report)

function printSummary({seed,slider,opponent,onset,recovered,frames}) {
  console.log('Seed',seed,slider,'vs',opponent,'slide',onset,'recovered',recovered)
  console.log('Slide onset joint step',frames[0].jointStep)
  const lowest = frames.reduce((a,b)=>a.hipsY<b.hipsY ? a : b)
  console.log('Lowest hips',lowest.hipsY.toFixed(4),'m at tick',lowest.tick)
  for (const level of ['broadcast','close']) {
    const ticks = frames.filter(f=>f[level].intersections).map(f=>f.tick)
    console.log(level,'crossing ticks',ticks.join(',') || 'none')
    const peak = frames.reduce((a,b)=>(a[level].deepest?.depthMm ?? 0)>(b[level].deepest?.depthMm ?? 0) ? a : b)
    const hit = peak[level].deepest
    if (hit) console.log(level,'deepest sample',hit.depthMm.toFixed(2),'mm at tick',peak.tick,hit.slider,hit.opponent)
  }
  console.log('tick hips_m shared_px broadcast_mm close_mm broadcast_pairs (slider/opponent)')
  const depth = scan => scan.deepest?.depthMm.toFixed(2) ?? (scan.intersections ? 'crossing' : '-')
  for (const f of frames) {
    console.log(f.tick,f.hipsY.toFixed(4),f.sharedPixels,depth(f.broadcast),depth(f.close),
      Object.keys(f.broadcast.pairs).join(' ') || '-')
  }
}
