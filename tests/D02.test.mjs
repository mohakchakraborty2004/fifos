import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {test} from 'node:test'
import {listCases,runCase} from '../sim-qa/index.mjs'

const simulation = new URL('../integration/simulation.mjs',import.meta.url)
const pending = !existsSync(simulation) && process.env.D02_STRICT !== '1'

// A pass at t=.15 can beat a predicted tackle or leave a real later touch.
// A null hold leaves the ball stationary. A zero hold releases a tap.
/** @type {Array<[string,string,number,number,string,(number|null)?]>} */
const settlementCases = [
  ['tackle','pass beats the extended boot',-.5,.95,'miss'],
  ['tackle','out of reach',-.5,1.05,'miss'],
  ['tackle','confirmed ball contact',-.5,.95,'win',null],
  ['tackle','confirmed after tap pass',-.5,.95,'win',0],
  ['tackle','pass escapes before player contact',-.12,.95,'playerFirst'],
  ['tackle','ordinary player-first foul',-.07,.95,'playerFirst'],
  ['slide','pass beats the extended boot',-.5,1.29,'miss'],
  ['slide','pass beats the extended boot',-.5,1.31,'miss'],
  ['slide','out of reach',-.5,1.42,'miss'],
  ['slide','confirmed ball contact',-.5,1.29,'win',null],
  ['slide','pass escapes before player contact',-.12,1.29,'playerFirst'],
  ['slide','ordinary player-first foul',-.07,1.29,'playerFirst']
]
for (const [action,label,runnerX,markerX,expected,held=.5] of settlementCases) {
  test(`D02 ${action} settlement seed 42, ${label} at x=${markerX}`,{skip:pending},async ()=>{
    const {matchFactory} = await import('../sim-qa/match.mjs')
    const {dt,place,xy} = await import('../sim-qa/support.mjs')
    const {s,runner,marker,tick} = (await matchFactory(42))()
    if (!runner || !marker) throw new Error('Missing challenge participants')
    place(runner,runnerX,0)
    place(marker,markerX,0)
    s.possession = 0
    const won = expected === 'win', foul = expected === 'playerFirst'
    const pass = held===null ? undefined : {action:'pass',edge:'release',held,aim:xy(0,1)}
    tick(pass,{action,edge:'press'})

    if (!s.lastTouch) throw new Error('Missing confirmed ball touch')
    /** @type {Array<{passes?:number,tackles?:number,fouls?:number}>} */
    const stats = s.stats
    const attempts = s.events.filter(e=>e.type==='tackle')
    const slide = action==='slide'
    const seconds = (slide ? .95 : .32) + (expected==='miss' ? .16 : 0)
    const durationTicks = Math.ceil(seconds/dt)
    assert.deepEqual({recovery:marker.recovery,attempts:attempts.length,tackles:stats[1].tackles,
      slideTicks:slide ? marker.impact?.durationTicks : null},
      {recovery:slide ? durationTicks*dt : seconds,attempts:1,tackles:1,
        slideTicks:slide ? durationTicks : null})
    if (slide) assert.deepEqual([marker.impact?.kind,marker.impact?.tick],['slide',s.tick])
    const [attempt] = attempts
    if (attempt.t == null) throw new Error('Missing tackle time')
    assert.equal(attempt.playerId,marker.id)
    assert.equal(attempt.kind,action)
    assert.equal(stats[0].passes,pass ? 1 : 0)
    const kicks = s.events.filter(e=>e.type==='kick')
    assert.deepEqual(kicks.map(e=>[e.playerId,e.kind,e.t]),pass ? [[runner.id,'pass',.15]] : [])
    assert.equal(s.lastTouch.playerId,won ? marker.id : runner.id)
    assert.equal(s.lastTouch.kind,won ? action : 'pass')
    if (won) {
      assert.equal(attempt.deliberate,true)
      assert.equal(attempt.t,s.lastTouch.t)
      assert.ok(attempt.t>.15 && attempt.t<=1)
    } else {
      assert.equal(s.lastTouch.t,.15)
      assert.equal(attempt.outcome,expected)
      assert.notEqual(attempt.deliberate,true)
      if (foul) assert.ok(attempt.t>.15 && attempt.t<1)
      else assert.equal(attempt.t,1)
    }

    const whistles = s.events.filter(e=>e.type==='whistle')
    assert.deepEqual([s.score,s.phase,stats[1].fouls,whistles.length],
      [[0,0],foul ? 'stoppage' : 'live',+foul,+foul])
    if (foul) {
      if (!s.restart) throw new Error('Missing direct free kick')
      assert.equal(whistles[0].reason,'careless challenge')
      assert.equal(whistles[0].playerId,marker.id)
      assert.deepEqual([s.restart.kind,s.restart.team,s.restart.pos.z],['direct',0,0])
      assert.ok(Math.abs(s.restart.pos.x-(runnerX+.165))<1e-8)
    } else assert.equal(s.restart,null)
  })
}

for (const weather of ['dry','rain']) {
  test(`D02 rebound stationary drop, grazing and spin ${weather}`,{skip:pending},async t=>{
    const {reboundTrace,reboundDisplay} = await import('../sim-qa/rebounds.mjs')
    for (const route of ['drop','skim','backspin']) {
      const trace = reboundTrace({route,weather})
      const {hits,forecastError,settledSeconds,rollTick} = trace.summary
      assert.ok(hits.length && forecastError<1e-8)
      assert.ok(settledSeconds>0 && rollTick>=60*settledSeconds)
      assert.ok(trace.path.every(p=>p.h>=-1e-8))
      if (route==='drop') {
        assert.ok(hits[0].peak<2 && hits[0].peak>hits[1].peak && hits[1].peak>0)
        assert.ok(hits.every(h=>h.horizontal.every(v=>v===0)))
        assert.ok(Math.abs(hits[0].tick/60-Math.sqrt(4/9.81))<1/60)
      }
      const views = reboundDisplay(trace)
      assert.ok(views.every(v=>v.impacts[0].min>=-1e-8 && v.samples>0))
      assert.ok(views.filter(v=>!v.wire).every(v=>v.maxHeightErrorMm<1e-5))
      t.diagnostic(JSON.stringify({route,peaks:hits.slice(0,2).map(h=>h.peak),settledSeconds,rollTick,
        wirePeakErrorMm:views.filter(v=>v.wire).map(v=>v.maxHeightErrorMm)}))
    }
  })

  test(`D02 rebound uncontested reception both ends ${weather}`,{skip:pending},async t=>{
    const {playReception} = await import('../sim-qa/turn-inputs.mjs')
    for (const seat of [0,1]) {
      let rebound,receiver,first
      await playReception({weather,seat},s=>{
        receiver ??= s.selected[seat]
        if (s.ball.vel.y>0 && !s.lastTouch) rebound ??= s.tick
        if (!first && s.lastTouch) {
          first = s.lastTouch
          assert.ok(rebound && rebound<first.tick)
          assert.deepEqual([first.kind,first.playerId,s.possession],['dribble',receiver,seat])
        }
      })
      assert.ok(first)
      t.diagnostic(JSON.stringify({seat,receiver,rebound,tick:first.tick,t:first.t}))
    }
  })

  test(`D02 rebound 11v11 actual loft, grazing strike and spinning shot ${weather}`,{skip:pending},async t=>{
    const {reboundTrace} = await import('../sim-qa/rebounds.mjs')
    for (const route of ['loft','grazing','spin']) {
      const {summary:s} = reboundTrace({weather,route})
      assert.equal(s.launchKind,{loft:'loft',grazing:'power',spin:'placed'}[route])
      assert.ok(s.hits.length && s.forecastError<1e-8)
      assert.ok(s.hits[0].vy[0]<0 && s.hits[0].peak>0)
      if (route==='loft') {
        assert.equal(s.touches[0]?.id,'CBA-orl')
        assert.equal(s.end+1,s.touches[0].tick)
      }
      t.diagnostic(JSON.stringify({route,impact:s.hits[0],next:s.touches.slice(0,2)}))
    }
  })
}

test('D02 turning actual pad both arcs, release, brake and accelerate',{skip:pending},async()=>{
  const {measureTurn} = await import('../sim-qa/turns.mjs')
  for (const gear of ['walk','jog','sprint']) for (const carrier of [false,true]) {
    const run = options=>measureTurn({mode:'lane',gear,carrier,...options})
    for (const angle of [45,90,135,180]) {
      const a=run({angle,cue:true}), b=run({angle:-angle,cue:true})
      for (const {summary:s,rows} of [a,b]) {
        assert.equal(s.samples,120)
        assert.equal(s.response,0)
        assert.equal(s.side,Math.sign(s.angle))
        assert.ok(s.travelTicks!=null && s.hipTicks!=null)
        assert.ok(rows[1].vx>0,'instant velocity reversal')
        assert.ok(rows.every(r=>Number.isFinite(r.speed) && Number.isFinite(r.hip)))
      }
      assert.ok(Math.abs(a.summary.gap24+b.summary.gap24)<1e-6)
    }
    const stop=run({stop:true,angle:180}).summary
    assert.ok(stop.stopTick>=stop.cut && stop.stopTick<stop.exit)
    assert.equal(stop.response,0)
  }
})

test('D02 turning both ends walking into a cut with and without the ball',{skip:pending},async()=>{
  const {playWalk} = await import('../sim-qa/turn-inputs.mjs')
  for (const seat of [0,1]) for (const carrier of [true,false]) {
    let owner
    await playWalk({seat,carrier,angle:seat?-90:90},(s,c)=>{
      if (s.tick===100) {
        owner=s.selected[seat]
        const p=s.players.find(q=>q.id===owner)
        assert.equal(s.players.length,22)
        assert.equal(s.possession,carrier?seat:null)
        if (carrier) assert.equal(s.lastTouch.playerId,owner)
        assert.ok(p.vel.x*s.attack[seat]>0)
      }
      if (s.tick===101) {
        assert.equal(s.selected[seat],owner)
        assert.ok(c.move.z>0)
      }
    })
  }
})

for (const seed of [42,20260054]) test(`D02 turning 11v11 cut versus straight seed=${seed}`,{skip:pending},async t=>{
  const {measureTurn} = await import('../sim-qa/turns.mjs')
  const straight = measureTurn({seed,angle:0})
  assert.equal(straight.summary.initialPossession,0)
  for (const angle of [-90,90,180]) {
    const run=measureTurn({seed,angle})
    assert.deepEqual(run.rows[0],straight.rows[0])
    assert.equal(run.summary.response,0)
    assert.equal(run.summary.id,'CBA-orl')
    assert.ok(run.rows[1].vx>0)
    t.diagnostic(JSON.stringify(run.summary))
  }
})

test('D02 turning jockey support and 20Hz encoded reversal',{skip:pending},async t=>{
  const {inspectTurn} = await import('../sim-qa/turn-display.mjs')
  for (const angle of [-90,90]) {
    const [turn] = await inspectTurn({angle,jockey:true},[{fps:60}])
    assert.equal(turn.levels.length,2)
    for (const level of turn.levels) {
      assert.ok(level.loadedSamples.every(n=>n>0))
      assert.ok(level.driftMm.p95<=20)
    }
    t.diagnostic(JSON.stringify({angle,levels:turn.levels}))
  }
  for (const seat of [0,1]) {
    const rates = [60,120].map(fps=>({wire:true,seat,fps,paired:fps===120}))
    for (const {rows,levels,...r} of await inspectTurn({mode:'reversal'},rates)) {
      assert.ok(r.rotated>0 && r.draws===45*r.fps/60)
      assert.equal(r.heldJumps,0)
      if (rows[0].cursor!=null && seat===0) {
        assert.equal(r.rotated,45)
        assert.ok(r.rootError<1e-5)
      }
      t.diagnostic(JSON.stringify(r))
    }
  }
})

// Opt in when evaluating C03 named touches with C06 boot placement.
const carrierTraces = []
if (process.env.D02_TURN_CONTACTS==='1') {
  carrierTraces.push(
    // Both walk arcs share this uninterrupted approach before the cut at 101.
    {mode:'lane',gear:'walk',angle:0,from:1,to:100},
    ...[-25,25].map(angle=>({mode:'lane',gear:'walk',angle,from:101,to:220})),
    ...[-45,-90,90,-180,180].map(angle=>({mode:'practice',gear:'jog',angle,from:199,to:255}))
  )
}
if (process.env.D02_SPRINT_CONTACTS==='1') {
  // A shallow turn, both reversal cues, the next input tick and both late
  // diagonals. Include a control with multiple clean touches at full speed.
  for (const [cut,angle] of [[200,-45],[201,90],[201,180],[201,-180],[202,180],[203,135],[203,-135],[203,180]]) {
    carrierTraces.push({mode:'practice',gear:'sprint',cut,angle,from:cut,to:cut+44})
  }
}
for (const trace of carrierTraces) {
  const name = trace.gear==='sprint' ? 'sprint surface cut='+trace.cut : 'carrier surface '+trace.mode
  test(`D02 ${name} ${trace.angle} seed=42`,async()=>{
    const {inspectTurnContacts} = await import('../sim-qa/turn-display.mjs')
    const misses = []
    let confirmed
    for (const rate of [{fps:30},{fps:30,odd:true},{fps:60},{fps:120}]) {
      const hits = inspectTurnContacts(trace,rate)
      assert.ok(hits.length>=2,'expected renewed and follow-up dribbles in the measured interval')
      const signatures = hits.map(({tick,t,foot})=>[tick,t,foot])
      confirmed ??= signatures
      assert.deepEqual(signatures,confirmed,'confirmed touches changed with display cadence')
      for (const hit of hits) {
        assert.ok(['L','R'].includes(hit.foot),'missing confirmed dribble foot')
        assert.ok(Number.isFinite(hit.t) && hit.t>=0 && hit.t<=1)
        const scheduled = rate.fps!==30 || hit.tick%2===Number(!!rate.odd)
        assert.equal(hit.drawn,scheduled,'missing or unscheduled display sample at '+hit.tick)
        if (!scheduled) continue
        for (const levels of [hit.impact,hit.endpoint]) {
          assert.equal(levels.length,2)
          for (const feet of levels) {
            assert.equal(feet.length,2)
            assert.ok(feet.every(Number.isFinite))
          }
        }
        for (const [level,feet] of hit.impact.entries()) {
          const named = hit.foot==='L'?0:1
          const gap = feet[named], other = feet[1-named]
          const endpoint = hit.endpoint[level]
          if (!(Math.abs(gap)<=10 && other>=-10 && endpoint.every(d=>d>=-10))) {
            misses.push({...rate,level,tick:hit.tick,foot:hit.foot,gap,other,endpoint})
          }
        }
      }
    }
    assert.deepEqual(misses,[])
  })
}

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

for (const moving of [false,true]) for (const dir of [1,-1]) for (const z of [-.13,0,.13]) {
  const foot = z===0 ? 'central L' : z*dir>0 ? 'right' : 'left'
  test(`D02 pass skin ${moving ? 'moving' : 'stationary'} ${foot} dir=${dir} seed=42`, {
    skip:pending && 'integration/simulation.mjs pending'
  }, async t => {
    const {inspectPass} = await import('../sim-qa/skins.mjs')
    const {rates} = await inspectPass(42,moving,z,dir)
    t.diagnostic(JSON.stringify(rates))
    for (const result of rates) {
      const label = result.fps+'fps '+result.foot
      assert.ok(result.drift<=1e-6,label+' support foot drift '+result.drift+' m')
      assert.ok(result.warp<=.26,label+' peak ankle displacement '+result.warp+' m/tick')
      for (const {name,floor,distance} of result.surfaces) {
        assert.ok(floor>=-.001,label+' '+name+' floor '+floor+' m')
        assert.ok(Math.abs(distance-.11)<=.005,label+' '+name+' expected .110 ± .005 m, actual '+distance+' m')
      }
      assert.ok(result.toe<result.opposite,label+' opposite toe was closer')
      if (!moving) assert.ok(Math.abs(result.toe-.159)<=.01,label+' toe distance '+result.toe+' m')
    }
  })
}

for (const sign of [-1,1]) {
  test(`D02 ground slip start, sprint, cut Z${sign}, brake seed=42`, {
    skip:pending && 'integration/simulation.mjs pending'
  }, async t => {
    const {inspectStride} = await import('../sim-qa/stride.mjs')
    const reports = await inspectStride(42,sign)
    t.diagnostic(JSON.stringify(reports))
    for (const {fps,stages} of reports) {
      for (const [phase,stage] of Object.entries(stages)) {
        const label = fps+'fps '+phase+' '+JSON.stringify(stage)
        assert.ok(stage.locked>stage.plants/2,'expected a majority of grounded samples below 1 mm, '+label)
        assert.ok(stage.worst.slip<.01,'grounded foot moved at least 1 cm, '+label)
      }
    }
  })
}

for (const z of [-3.25,-1.5,1.5,3.25,'low','curve']) {
  const low = z==='low' || z==='curve'
  const seed = low ? 42 : 20260064
  test(`D02 glove surface Z=${z} seed=${seed}`, {
    skip:pending && 'integration/simulation.mjs pending'
  }, async t => {
    const {inspectGloves} = await import('../sim-qa/gloves.mjs')
    const reports = await inspectGloves(seed,z)
    t.diagnostic(JSON.stringify(reports))
    const reachable = low || Math.abs(z)<2
    for (const {fps,dive,save,kind,pos,score,levels} of reports) {
      assert.equal(!!save,reachable)
      assert.ok(dive>0 && (!save || dive<save))
      if (reachable) assert.equal(kind,'parry')
      if (low) assert.ok(pos.y<.5,'low save')
      if (reachable) assert.equal(save,z==='low' ? 179 : z==='curve' ? 183 : 25)
      assert.deepEqual(score,reachable ? [0,0] : [1,0])
      for (const level of levels) {
        const label = fps+'fps '+JSON.stringify(level)
        if (!reachable) assert.ok(level.closest>0,'glove touched an unsaved shot '+label)
        // 30 Hz can skip an even-numbered impact. Never compare a post-save
        // pose to the earlier ball centre in that case.
        else if (fps!==30 || save%2===1) assert.ok(Math.abs(level.gap)<=.025,'expected glove within 25 mm '+label)
        assert.ok(level.peakStep<=.26,'glove step exceeded .26 m/tick '+label)
      }
    }
  })
}
test('D02 practice placed shot bends into a keeper dive seed=42', {
  skip:pending && 'integration/simulation.mjs pending'
}, async t => {
  const {playCurvedShot} = await import('../sim-qa/index.mjs')
  const {clearance,palmPosition} = await import('../sim-qa/flight.mjs')
  let prior,rebound
  const trace = await playCurvedShot(42,(_,s) => {
    const keeper = s.players.find(p=>p.id==='VGR-ave')
    const hand = palmPosition(keeper)
    const hit = s.lastTouch
    if (hit?.tick===s.tick && hit.save) {
      assert.equal(keeper.keeper.mode,'dive')
      assert.equal(s.ball.heldBy,null)
      assert.equal(hit.deliberate,false)
      assert.equal(s.events.filter(e=>e.type==='save').length,1)
      rebound = {gap:clearance(prior.hand,hand,hit),incoming:prior.vel,outgoing:{...s.ball.vel}}
    }
    prior = {hand,vel:{...s.ball.vel}}
  })
  t.diagnostic(JSON.stringify({...trace,rebound}))
  assert.equal(trace.save?.tick,183)
  const {gap,incoming,outgoing} = rebound
  assert.ok(Math.abs(gap)<=.001,'glove clearance '+gap+' m')
  const speed = v => Math.hypot(v.x,v.y,v.z)
  assert.ok(incoming.x>0 && incoming.z<0 && outgoing.x<0 && outgoing.z>0)
  assert.ok(speed(outgoing)<speed(incoming))
  assert.equal(trace.shot?.player,'CBA-orl')
  assert.ok(Math.abs(trace.bend)>.1 && trace.shot.spinY*trace.bend<0)
  assert.ok(trace.dive>trace.shot.tick && trace.dive<trace.save?.tick)
  assert.deepEqual([trace.save.playerId,trace.save.kind,trace.score],['VGR-ave','parry',[0,0]])
})

test('D02 practice broadcast shot past diving keeper seed=42', {
  skip:pending && 'integration/simulation.mjs pending'
}, async t => {
  const {playOpeningGoal} = await import('../sim-qa/index.mjs')
  const trace = await playOpeningGoal(42)
  t.diagnostic(JSON.stringify(trace))
  assert.equal(trace.shot?.player,'CBA-orl')
  assert.deepEqual(trace.goals.map(e=>[e.playerId,e.team]),[['CBA-orl',0]])
  assert.equal(trace.goals[0].tick,181)
  assert.ok(trace.shot.tick<trace.dive && trace.dive<trace.goals[0].tick)
  assert.deepEqual(trace.score,[1,0])
})

for (const [route,miss,impact,turnover,shot,foot,dive,finish] of [
  ['inside',120,'pressure',null,145,'L',187,197],
  ['outside',156,null,151,157,'R',200,237],
  ['loss',120,'stumble',150,null,null,null,null]
]) {
  test('D02 native 11v11 duel '+route+' seed=42',{skip:pending},async () => {
    const {playDuel} = await import('../sim-qa/index.mjs')
    const {createPractice} = await import('../integration/practice.mjs')
    const replay = createPractice({seed:42})
    const impacts = []
    const result = await playDuel(42,route,(c,s)=>{
      assert.equal(s.players.length,22)
      assert.equal(s.tick,c.tick)
      assert.equal(JSON.stringify(replay.step(structuredClone(c))),JSON.stringify(s),'input replay tick '+s.tick)
      for (const p of s.players) if (p.impact?.tick===s.tick && p.impact.kind===impact)
        impacts.push([p.id,s.tick])
    })
    const {attacker,defender,events,recovery,recovered} = result
    assert.ok(events.some(e=>e.playerId===attacker && e.kind==='dribble' && e.tick<miss))
    assert.ok(events.some(e=>e.playerId===defender && e.tick===miss && e.outcome==='miss'))
    assert.equal(recovery,miss)
    assert.equal(recovered,miss+29)
    if (impact) {
      const t = route==='inside' ? 134 : 132
      for (const id of [attacker,defender]) assert.ok(impacts.some(([p,tick])=>p===id && tick===t))
    }
    if (turnover) assert.ok(events.some(e=>e.playerId===defender && e.tick===turnover && e.kind==='pass'))
    const shots = events.filter(e=>e.kind==='shot' && e.playerId===attacker)
    assert.deepEqual(shots.map(e=>[e.tick,e.foot]),shot ? [[shot,foot]] : [])
    assert.equal(result.dive??null,dive)
    if (finish) assert.ok(events.some(e=>e.tick===finish && (route==='inside' ?
      e.kind==='parry' && e.playerId==='VGR-ave' : e.type==='goal' && e.playerId===attacker)))
    assert.deepEqual(result.score,route==='outside' ? [1,0] : [0,0])
  })
}

test('D02 load is determined before testing slip, excluding pivot and toe roll',async () => {
  const {stances,distribution} = await import('../sim-qa/stance.mjs')
  const foot = (tick,x,yaw=0,height=0) => ({tick,yaw,
    heel:{x,z:0,minMm:height},fore:{x,z:.15,minMm:0}})
  const result = stances([foot(1,0),foot(2,.012),foot(3,.024),foot(4,.3,0,15),
    foot(5,0),foot(6,.4,.5),foot(7,0,0,10),foot(8,0)])
  assert.deepEqual(result.windows.map(w=>w.type),['loaded','pivot','single'])
  assert.deepEqual(result.slip,{count:1,p95:24,max:24})
  assert.equal(result.toeOnly,2)
  assert.deepEqual(distribution(Array.from({length:20},(_,i)=>20-i)),{count:20,p95:19,max:20})
  assert.equal(distribution([]).p95,null)
})

test('D02 actual C16 cadence, hidden advances and paired rig observations',{skip:pending},async t => {
  const {inspectDuel} = await import('../sim-qa/index.mjs')
  const {tracks} = await inspectDuel(42,'outside')
  for (const {hz,mode,frames,players,drawn,warmed} of tracks) {
    if (mode==='pitchside') {
      assert.equal(drawn[0],87)
      assert.ok(drawn.every(tick=>tick%3===0))
      assert.equal(warmed.length>0,hz===30)
      assert.deepEqual([...new Set([...drawn,...warmed])].sort((a,b)=>a-b),
        Array.from({length:79},(_,i)=>87+3*i))
    }
    assert.ok(frames.every((f,i)=>!i || f.tick>frames[i-1].tick))
    for (const id of ['CBA-orl','VGR-hal']) {
      const player = players[id]
      assert.equal(player.samples,frames.length)
      for (const level of ['close','broadcast']) {
        const {L,R,slip,contacts} = player[level]
        assert.ok(L.windows.length && R.windows.length && slip.count>0)
        assert.ok(Number.isFinite(slip.p95) && slip.p95<=slip.max)
        if (mode==='live' && hz===60 && id==='CBA-orl')
          assert.ok(contacts.some(c=>c.tick===157 && c.foot==='R' && c.named))
        t.diagnostic(JSON.stringify({id,level,hz,mode,slip}))
      }
    }
  }
})

test('D02 fall follows player-first foul and dismissal, with official restart',{skip:pending},async () => {
  const {inspectDuel} = await import('../sim-qa/index.mjs')
  const {scenario:s,tracks:[live]} = await inspectDuel(42,'fall',{rates:[60]})
  assert.ok(s.impacts.some(i=>i.playerId===s.attacker && i.tick===120 && i.kind==='fall'))
  assert.ok(s.events.some(e=>e.tick===120 && e.playerId===s.defender && e.outcome==='playerFirst'))
  assert.ok(s.events.some(e=>e.tick===120 && e.playerId===s.defender && e.color==='red'))
  assert.ok(s.events.some(e=>e.tick===120 && e.restart?.kind==='direct' && e.restart.team===0))
  assert.ok(live.frames.filter(f=>f.tick>=120).every(f=>f.players[1]===null))
  assert.ok(live.players[s.attacker].hipsY[0]<.28)
})

test('D02 duel loss both 30 Hz phases count every loaded sample',{skip:pending},async t => {
  const {inspectDuel} = await import('../sim-qa/index.mjs')
  const {tracks} = await inspectDuel(42,'loss',{rates:[30],phase:'both'})
  assert.deepEqual(tracks.map(track=>track.phase),['even','odd'])
  for (const {phase,drawn,players,frames} of tracks) {
    assert.deepEqual(drawn,Array.from({length:102},(_,i)=>2*i+(phase==='odd'?1:2)))
    for (const [slot,id] of ['CBA-orl','VGR-ven'].entries()) for (const level of ['close','broadcast']) {
      const player = players[id][level]
      for (const side of ['L','R']) {
        const {windows,flatSamples,loadedSamples,vertices} = player[side]
        const flat = frames.map(f=>f.players[slot][level][side])
          .filter(s=>Math.max(s.heel.minMm,s.fore.minMm)<=5)
        assert.equal(flatSamples,flat.length)
        assert.equal(windows.reduce((n,w)=>n+w.samples,0),flatSamples)
        assert.ok(loadedSamples>0 && loadedSamples<=flatSamples)
        const eligible = windows.filter(w=>w.type==='loaded')
        assert.equal(loadedSamples,eligible.reduce((n,w)=>n+w.samples,0))
        const worst = eligible.reduce((a,b)=>a.vertexMm>b.vertexMm?a:b)
        assert.equal(worst.vertexMm,vertices.max)
        assert.ok(Number.isFinite(vertices.p95) && worst.vertexMm+1e-8>=worst.slipMm)
        t.diagnostic(JSON.stringify({phase,id,level,side,flatSamples,loadedSamples,vertices,worst}))
      }
    }
  }
})

for (const [route,id,tick,foot,kind] of [
  ['loss','VGR-ven',169,'L','pass'],['outside','CBA-orl',157,'R','shot']
]) test('D02 duel '+route+'-late two-tick cut delay',{skip:pending},async t=>{
  const {playDuel,inspectDuel} = await import('../sim-qa/index.mjs')
  const commands = []
  const original = await playDuel(42,route,c=>{commands[c.tick]=structuredClone(c)})
  const late = route+'-late'
  await playDuel(42,late,c=>{
    const i = c.tick
    const source = commands[i>=original.cut && i<=original.cut+22 ? i-2 : i]
    assert.deepEqual(c,{...commands[i],move:source.move,sprint:source.sprint})
  })
  const {tracks} = await inspectDuel(42,late,{rates:[30,60],phase:'both'})
  for (const {phase,hz,mode,players} of tracks) {
    if (mode!=='live') continue
    const {peaks,close,broadcast} = players[id]
    assert.ok(Number.isFinite(peaks.ankleMm.ankleMm) && peaks.ankleMm.from<peaks.ankleMm.tick)
    for (const level of [close,broadcast]) {
      const hit = level.contacts.find(c=>c.tick===tick)
      if (phase==='even') assert.equal(hit,undefined)
      else {
        assert.ok(hit?.named && hit.foot===foot && hit.kind===kind)
        assert.ok(Number.isFinite(hit.impactGapMm) && Number.isFinite(hit.endGapMm))
      }
    }
    t.diagnostic(JSON.stringify({phase,hz,id,ankle:peaks.ankleMm,rotation:peaks.angleRad,
      contacts:[close,broadcast].map(l=>l.contacts.find(c=>c.tick===tick))}))
  }
})

test('D02 ordinary 11v11 commands reproduce both feet, full sprint, braking and opposed cuts',{skip:pending},async()=>{
  const {playLocomotion}=await import('../sim-qa/index.mjs')
  const traces={}
  for(const route of ['idle','jockey','pass','stride','near','far']){
    const frames=traces[route]=[]
    const a=await playLocomotion(42,route,(c,s)=>{
      assert.equal(c.tick,s.tick)
      assert.equal(s.players.length,22)
      const p=s.players.find(q=>q.id===s.selected[0])
      frames[s.tick]={c:structuredClone(c),id:p.id,...p.vel,facing:{...p.facing},ball:{...s.ball.pos}}
    })
    assert.deepEqual(a.phases,[{tick:1,phase:'live'}])
    if(route==='pass'||route==='stride'){
      const pass=a.events.find(e=>e.type==='kick' && e.tick===(route==='pass'?38:45))
      assert.equal(pass?.foot,route==='pass'?'R':'L')
    }
  }
  const {idle,jockey,stride,near,far}=traces
  assert.ok(idle.slice(1).every(r=>!r.c.sprint && r.c.action==='none'))
  assert.ok(jockey[100].x<0 && jockey[100].facing.x>0 && jockey[160].z>0)
  assert.ok(stride[201].x>stride[170].x && stride[170].x>0)
  assert.equal(stride[270].id,'CBA-orl')
  assert.ok(Math.hypot(stride[270].x,stride[270].z)<.01)
  assert.deepEqual(near.slice(1,165),far.slice(1,165))
  assert.ok(near[225].z>0 && far[225].z<0)
  await playLocomotion(42,'stride',(c,s)=>{
    assert.deepEqual(c,stride[s.tick].c)
    assert.deepEqual(s.ball.pos,stride[s.tick].ball)
  })
})

test('D02 locomotion samples include mode changes, repeated draws, both soles and AI pairs',{skip:pending},async()=>{
  const {inspectLocomotion}=await import('../sim-qa/index.mjs')
  const {tracks}=await inspectLocomotion(42,'stride',{frames:true,ids:['CBA-orl','CBA-ban','CBA-rim']})
  assert.deepEqual(tracks.map(t=>t.phase??t.hz),['even','odd',60,120])
  for(const {drawn,players,pairs,cameras} of tracks){
    assert.deepEqual(cameras.map(c=>c.tick),drawn)
    assert.ok(pairs.some(p=>p.a==='CBA-ban' && p.b==='CBA-rim' && p.peak?.samples>1))
    const p=players['CBA-orl']
    assert.deepEqual(p.rows.map(r=>r.tick),[...new Set(drawn)])
    for(const level of ['close','broadcast']){
      const b=p[level]
      assert.ok(b.transitions.some(t=>t.before==='sprint' && t.after==='brake'))
      assert.ok(b.transitions.some(t=>t.action==='dribble'))
      for(const side of ['L','R']){
        const count=p.rows.filter(r=>r[level][side].minMm<=5).length
        assert.equal(b.at5[side].grounded,count)
        assert.ok(count>0 && b.at6[side].grounded>=count)
      }
    }
  }
  assert.deepEqual(tracks[2].players['CBA-orl'].broadcast.plants,tracks[3].players['CBA-orl'].broadcast.plants)
})

test('D02 cutback clip measures visible C16 snapshots separately from hidden history',{skip:pending},async()=>{
  const {inspectLocomotion}=await import('../sim-qa/index.mjs')
  const {scenario,tracks}=await inspectLocomotion(42,'cutback',{ids:['CBA-sar'],rates:[30]})
  assert.deepEqual(scenario.score,[1,0])
  const clip=tracks.find(t=>t.mode==='pitchside')
  assert.ok(clip.warmed.length>0 && clip.drawn.includes(378) && clip.drawn.includes(381))
  assert.ok(!clip.drawn.includes(379))
  assert.ok(clip.drawn.every(t=>t%3===0 && !clip.warmed.includes(t)))
  assert.equal(clip.players['CBA-sar'].all.samples,new Set(clip.drawn).size)
})

test('D02 named pass measures impact independently of the visible endpoint',{skip:pending},async()=>{
  const {inspectLocomotion}=await import('../sim-qa/index.mjs')
  const options={rates:[60]}
  const control=await inspectLocomotion(42,'pass',options)
  const probe=await inspectLocomotion(42,'pass',{...options,measureImpacts:true})
  assert.deepEqual(probe.tracks,control.tracks)
  const impact=probe.impacts.find(r=>r.hit.kind==='pass')
  assert.equal(impact.hit.foot,'R')
  assert.ok(impact.hit.t>0 && impact.hit.t<1)
  for(const level of ['close','broadcast']){
    const endpoint=probe.tracks[0].players['CBA-sar'][level].contacts.find(r=>r.tick===impact.hit.tick)
    assert.equal(endpoint.foot,'R')
    assert.ok([endpoint.R,impact[level].R.gapMm,impact[level].R.pointMm].every(Number.isFinite))
  }
})

// Optional B10 staging. Keep the motion-only control runnable on its own.
if(process.env.D02_KIT==='1'){
  test('D02 B10 kit keeps the right pass and both sole tracks unchanged',async()=>{
    const {inspectLocomotion}=await import('../sim-qa/index.mjs')
    const options={measureImpacts:true}
    const control=await inspectLocomotion(42,'pass',options)
    const kit=await inspectLocomotion(42,'pass',{...options,kitMotion:true})
    assert.equal(kit.kitMotion,true)
    assert.deepEqual(kit.tracks,control.tracks)
    assert.deepEqual(kit.impacts,control.impacts)
  })

  test('D02 B10 repeat, reverse and reset seeks reproduce both teams and meshes',async()=>{
    const {inspectKitSeeks}=await import('../sim-qa/kit.mjs')
    const {snapshots,results}=await inspectKitSeeks()
    assert.ok(snapshots>1)
    for(const label of ['seek','reset']){
      const rows=results.filter(r=>r.label===label)
      assert.ok(rows[0].hidden>0)
      assert.ok(rows.some((r,i)=>i && r.tick<rows[i-1].tick))
    }
  })
}

test('D02 diagonal pass command trace covers both sides of the foot change',{skip:pending},async()=>{
  const {playPassTransfer}=await import('../sim-qa/index.mjs')
  for(const release of [40,41,42,43]){
    const {hit}=await playPassTransfer(42,release,(c,s)=>{
      assert.equal(c.tick,s.tick)
      assert.deepEqual(c.move,c.tick>=19 && c.tick<=release?{x:.25,z:.4}:{x:0,z:0})
      assert.equal(c.action,c.tick>=3 && c.tick<=release?'pass':'none')
      if(c.tick===release){
        assert.equal(c.held,(release-3)/60)
        assert.equal(c.edge,'release')
        assert.deepEqual(c.aim,{x:.8,z:.6})
      }
    })
    assert.deepEqual([hit?.tick,hit?.playerId,hit?.foot],[release,'CBA-sar',release===43?'L':'R'])
  }
})

// Independently enable this regression on either side of the B10 rollout.
// Check both legs even when a 30 Hz draw skips the actual release.
if(process.env.D02_TRANSFER==='1'){
  for(const [release,x,z] of [
    ...[36,37,38,39,40,41,42,43,44,45].map(t=>[t,.8,.6]),
    [38,1,0],[38,.6,-.8],[40,.6,.8]
  ])test(`D02 carrier pass release ${release} aim ${x},${z} seed=42`,async()=>{
    const {inspectPassTransfer}=await import('../sim-qa/index.mjs')
    const {tracks,hit}=await inspectPassTransfer(42,release,{
      aim:{x,z},kitMotion:process.env.D02_KIT==='1'
    })
    const errors=[]
    for(const {hz,phase,impact,frames} of tracks){
      const label=phase??hz
      assert.equal(Boolean(impact),hz!==30 || (release%2===1)===(phase==='odd'))
      for(const side of ['L','R']){
        for(const f of frames){
          const step=f.ankleMm[side]/(f.tick-f.from)
          if(!(step<=260.001))errors.push([label,f.tick,side,'ankle mm/tick',step])
        }
        for(const level of ['close','broadcast']){
          if(impact){
            const {gapMm,pointMm}=impact[level][side]
            if(side===hit.foot?!(Math.abs(gapMm)<=10 && pointMm<=10):!(gapMm>=-.001))
              errors.push([label,level,side,'impact gap/point mm',gapMm,pointMm])
          }
          for(const f of frames)if(f.tick>=release && !(f[level][side].gapMm>=-.001))
            errors.push([label,level,f.tick,side,'endpoint gap mm',f[level][side].gapMm])
        }
      }
    }
    assert.deepEqual(errors,[])
  })
}
