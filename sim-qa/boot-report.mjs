import {inspectBootContacts} from './index.mjs'

const carry = process.argv.includes('--carry')
const reports = []
for (const seed of [42,20260054]) reports.push(await inspectBootContacts(seed,{carry}))
if (process.argv.includes('--json')) console.log(JSON.stringify(reports))
else for (const {seed,contacts,score,goalTick,carry:scan} of reports) {
  console.log('Seed',seed,'score',score.join('–'),'goal tick',goalTick)
  if (scan) {
    printCarry(scan)
    continue
  }
  console.log('tick t seconds player kind wire | close and broadcast (foot gap_mm estimated_mm point_mm prior_ball_mm end_ball_mm)')
  for (const {hit,seconds,close,broadcast} of contacts) {
    const levels = [close,broadcast].map(level=>{
      const f = level[level.foot]
      const values = [f.gapMm,f.estimatedGapMm,f.pointDistanceMm,f.priorBallGapMm,f.endBallGapMm]
      return [level.foot,...values.map(v=>v?.toFixed(2) ?? '-')].join(' ')
    })
    console.log(hit.tick,hit.t.toFixed(6),seconds.toFixed(6),hit.playerId,hit.kind,hit.foot ?? '-', '|',levels.join(' | '))
  }
}

function printCarry(scan) {
  const ranges = rows=>rows.map(r=>r.start===r.end ? r.start : r.start+'–'+r.end).join(', ') || 'none'
  console.log(scan.playerId,'ticks 135–305 at 60 Hz')
  for (const level of ['close','broadcast']) {
    const data = scan[level]
    console.log(level,'both boots above',scan.airMm,'mm for at most',data.longestTicks,
      'ticks ('+(1000*data.longestSeconds).toFixed(1)+' ms), peak',data.peakMm.toFixed(2),'mm at',data.peakTick)
    console.log('  Longest intervals',ranges(data.airborne.filter(r=>r.ticks===data.longestTicks)))
    console.log('  All intervals',ranges(data.airborne))
    for (const side of ['L','R']) {
      const foot = data[side]
      console.log(' ',side,'support ≤'+scan.supportMm+' mm,',foot.supportTicks,'ticks,',
        'min',(Math.abs(foot.minMm)<.0005 ? 0 : foot.minMm).toFixed(3),'mm, intervals',ranges(foot.support))
    }
  }
}
