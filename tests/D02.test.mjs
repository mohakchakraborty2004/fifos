import {existsSync} from 'node:fs'
import {test} from 'node:test'
import {listCases,runCase} from '../sim-qa/index.mjs'

const simulation = new URL('../integration/simulation.mjs',import.meta.url)
const pending = !existsSync(simulation) && process.env.D02_STRICT !== '1'
for (const {id,scope,seed} of listCases()) {
  test(`D02 ${scope} ${id} seed=${seed}`, {
    skip:pending && 'integration/simulation.mjs pending'
  }, async t => {
    const {actual} = await runCase(id,seed)
    const {frames,...summary} = actual
    t.diagnostic(JSON.stringify(summary))
  })
}
