/** Test-only preload for Node >=22.15. Interpose at the host factory boundary
 * so the integrated entry point still owns the listener, rooms and simulation.
 */
import { registerHooks } from 'node:module'
import { writeFileSync } from 'node:fs'
import { cpus, availableParallelism, totalmem, platform, release, arch } from 'node:os'
import { execFileSync } from 'node:child_process'
import { createServerProbe } from './index.mjs'

const output = process.env.FIFOS_PERF_SERVER
if (process.env.FIFOS_TEST_MODE !== '1' || !output) {
  throw new Error('D04 requires loopback FIFOS_TEST_MODE=1 and FIFOS_PERF_SERVER=<output.json>')
}

const host = new URL('../host/index.mjs', import.meta.url).href
registerHooks({
  load(url, context, next) {
    if (url !== host) return next(url, context)
    return {
      format: 'module', shortCircuit: true,
      source: `import { createHost as original } from '${host}?d04'
        export * from '${host}?d04'
        import { instrument } from '${import.meta.url}'
        export function createHost(deps) { return original(instrument(deps)) }`
    }
  }
})

/** @param {object} deps B05 createHost arguments. */
export function instrument(deps) {
  if (!deps.options?.testMode) throw new Error('Host testMode required for D04')
  const { wrap, ticks, matches } = createServerProbe()
  const hardware = {
    cpu: cpus()[0]?.model, logicalCpus: availableParallelism(), memoryBytes: totalmem(),
    os: [platform(), release(), arch()].join(' '), node: process.version
  }
  let revision = 'unknown'
  try {
    revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch { /* Unversioned distribution. */ }
  function save() {
    writeFileSync(output, JSON.stringify({ revision, hardware, matches, ticks }))
    console.error(`D04 wrote ${ticks.length} server samples to ${output}`)
  }
  console.error(`D04 after capture run: kill -USR2 ${process.pid}`)
  process.on('SIGUSR2', save)
  return wrap(deps)
}
