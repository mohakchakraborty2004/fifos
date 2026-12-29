import assert from 'node:assert/strict'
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

test('D02 practice reset replays the full cutback with identical inputs seed=42', {
  skip:pending && 'integration/simulation.mjs pending'
}, async () => {
  const {createPractice} = await import('../integration/practice.mjs')
  const {playOpening} = await import('../sim-qa/opening.mjs')
  const drill = createPractice({seed:42})
  const initial = structuredClone(drill.getState())
  const frames = []
  const result = await playOpening(drill,'cutback',(input,state) => {
    frames.push({input:structuredClone(input),state:JSON.stringify(state)})
  })
  assert.deepEqual(result.score,[1,0])
  assert.deepEqual(drill.reset(),initial)
  for (const {input,state} of frames) {
    const replay = drill.step(input)
    assert.ok(JSON.stringify(replay) === state,`practice replay diverged at tick ${input.tick}`)
  }
})

for (const {id,seed} of listCases().filter(c => c.id.startsWith('contact-'))) {
  test(`D02 impact ${id} seed=${seed}`, {
    skip:pending && 'integration/simulation.mjs pending'
  }, async () => {
    const {verifyImpacts} = await import('../sim-qa/contacts.mjs')
    await verifyImpacts(id,seed)
  })
  test(`D02 motion ${id} seed=${seed}`, {
    skip:pending && 'integration/simulation.mjs pending'
  }, async t => {
    const {inspectContact,verifyMotion} = await import('../sim-qa/motion.mjs')
    const {renders} = await inspectContact(id,seed)
    t.diagnostic(JSON.stringify(renders))
    verifyMotion(id,renders)
  })
}
