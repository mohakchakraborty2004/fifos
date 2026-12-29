import {inspectBootContacts} from './index.mjs'

const reports = []
for (const seed of [42,20260054]) reports.push(await inspectBootContacts(seed))
if (process.argv.includes('--json')) console.log(JSON.stringify(reports))
else for (const {seed,contacts,score,goalTick} of reports) {
  console.log('Seed',seed,'score',score.join('–'),'goal tick',goalTick)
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
