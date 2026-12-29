import { readFileSync } from 'node:fs'
import { analyze, scenes } from './index.mjs'

const read = path => JSON.parse(readFileSync(path, 'utf8'))
const [server, client, before] = process.argv.slice(2)
if (!client) throw new Error('Usage: node perf/report.mjs server.json client.json [baseline-report.json]')
const report = analyze(read(server), read(client))
if (before) {
  const baseline = read(before)
  report.baselineRevision = baseline.revision
  report.changedConditions = ['seed', 'settings', 'clubs', 'warmupTicks', 'clientHardware', 'serverHardware',
    'quality', 'buffers', 'resolution1080p', 'fullSides'].filter(k => JSON.stringify(report[k]) !== JSON.stringify(baseline[k]))
  report.deltaMs = {}
  for (const scene of scenes) {
    const delta = {}
    for (const [side, key] of [['client', 'intervalMs'], ['server', 'totalMs']]) {
      const current = report.results[scene][side][key]
      const old = baseline.results[scene][side][key]
      delta[side] = current && old && {
        median: current.median - old.median, p95: current.p95 - old.p95
      }
    }
    report.deltaMs[scene] = delta
  }
}
console.log(JSON.stringify(report, null, 2))
