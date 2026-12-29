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

test('D02 practice keyboard slide and recovery across both 20 Hz views seed=42', {
  skip:pending && 'integration/simulation.mjs pending'
}, async t => {
  const {playPracticeSlide} = await import('../sim-qa/index.mjs')
  const {createSync,encodeSnapshot} = await import('../sync/index.mjs')
  let now = 0, prior = null, onset, recovered, stride
  const views = [0,1].map(seat => createSync({seat,now:() => now,send:() => {}}))
  const sarlo = s => s.players.find(p => p.id === 'CBA-sar')
  const challenges = []
  try {
    await playPracticeSlide(42,(command,s) => {
      const p = sarlo(s)
      challenges.push(...s.events.filter(e => e.tick === s.tick && e.type === 'tackle' && e.playerId === p.id))
      if (s.tick === 97) {
        assert.deepEqual([command.action,command.edge,s.selected[0]],['slide','press',p.id])
        assert.deepEqual([s.lastTouch?.tick,s.lastTouch?.playerId,s.lastTouch?.kind],[s.tick,p.id,'slide'])
        assert.equal(p.impact?.kind,'slide')
        onset = structuredClone(p.impact)
        stride = p.stride
      }
      if (onset && !recovered) {
        const age = s.tick-onset.tick
        if (age < onset.durationTicks) {
          assert.deepEqual(p.impact,onset)
          assert.equal(p.stride,stride,'running stride during slide at tick '+s.tick)
          assert.ok(p.recovery>0)
        } else {
          assert.ok(!p.impact && !p.recovery,'slide still locked at tick '+s.tick)
          recovered = s.tick
        }
      }
      if (s.tick%3 !== 0) return
      now = s.tick*1000/60
      const packet = encodeSnapshot(s,prior,command.seq,now)
      prior = structuredClone(s)
      for (const view of views) {
        assert.ok(view.receive(packet))
        const sample = view.sample()
        assert.deepEqual([sample.tick,sarlo(sample).impact,sarlo(sample).recovery],[s.tick,p.impact,p.recovery])
      }
    })
    assert.deepEqual(challenges.map(e => [e.tick,e.kind,e.deliberate]),[[97,'slide',true]])
    assert.ok(recovered>onset.tick)
    assert.deepEqual([prior.phase,prior.score],['live',[0,0]])
    t.diagnostic(JSON.stringify({onset,recovered}))
  } finally {
    for (const view of views) view.dispose()
  }
})

for (const moving of [false,true]) for (const z of [-.13,.13]) {
  const foot = z>0 ? 'right' : 'left'
  test(`D02 pass skin ${moving ? 'moving' : 'stationary'} ${foot} seed=42`, {
    skip:pending && 'integration/simulation.mjs pending'
  }, async t => {
    const {inspectPass} = await import('../sim-qa/skins.mjs')
    const result = await inspectPass(42,moving,z)
    t.diagnostic(JSON.stringify(result))
    assert.ok(result.drift<=1e-6,`support foot drift ${result.drift} m`)
    for (const {name,floor,distance} of result.surfaces) {
      assert.ok(floor>=-.001,`${name} floor ${floor} m`)
      assert.ok(Math.abs(distance-.11)<=.005,`${name} expected .110 ± .005 m, actual ${distance} m`)
    }
    if (!moving) assert.ok(Math.abs(result.toe-.159)<=.01,`toe distance ${result.toe} m`)
  })
}
