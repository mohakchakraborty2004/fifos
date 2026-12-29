import {measureTurn,turnMatrix} from './turns.mjs'
import {reboundTrace,reboundDisplay} from './rebounds.mjs'
import {inspectTurn,inspectTurnContacts} from './turn-display.mjs'

const [task='turns',opts] = process.argv.slice(2)
const options = opts ? JSON.parse(opts) : undefined
const print = data=>console.log(JSON.stringify(data))
switch (task) {
  case 'turns':
    if (options) print(measureTurn(options))
    else for (const route of turnMatrix()) print(measureTurn(route).summary)
    break
  case 'neighbors':
    for (const cut of [198,199,200]) for (const angle of [0,-90,90,180]) {
      const {summary,rows} = measureTurn({...options,cut,angle})
      print({summary,t254:rows.find(r=>r.tick===254),contacts:rows.filter(r=>r.contact)})
    }
    break
  case 'bounce':
    for (const route of options?[options.route]:['drop','backspin','skim','loft','long','grazing','spin']) {
      for (const weather of options?.weather?[options.weather]:['dry','rain']) {
        const trace = reboundTrace({...options,route,weather})
        print({...trace.summary,display:reboundDisplay(trace)})
      }
    }
    break
  case 'sprint-contacts': {
    // Count touches, not meshes. Preserve zero-contact routes and report
    // adjacent intersections separately from the contact-frame decision.
    const total = {routes:0,renewed:0,touches:0,misses:0}
    const levels = ['close','broadcast'].map(level=>({level,gaps:0,penetrations:0,
      opposite:0,endpoint:0,adjacent:0,misses:0}))
    const seed = options?.seed??42
    for (let cut=195;cut<=203;cut++) for (const angle of [45,-45,90,-90,135,-135,180,-180]) {
      const hits = inspectTurnContacts({mode:'practice',gear:'sprint',seed,cut,angle,from:cut,to:cut+44})
      total.routes++
      if (hits.length) total.renewed++
      for (const h of hits) {
        const named = ['L','R'].indexOf(h.foot)
        if (!h.drawn || named<0 || h.impact.length!==2 || h.endpoint.length!==2)
          throw new Error(`Incomplete sprint sample at cut ${cut}, angle ${angle}, tick ${h.tick}`)
        let missed = false
        for (const [i,row] of levels.entries()) {
          const gap = h.impact[i][named], other = h.impact[i][1-named]
          const end = Math.min(...h.endpoint[i])
          if (![gap,other,end].every(Number.isFinite)) throw new Error('Invalid boot distance')
          if (gap>10) row.gaps++
          if (gap< -10) row.penetrations++
          if (other< -10) row.opposite++
          if (end< -10) row.endpoint++
          if (h.adjacent.some(([,pair])=>Math.min(...pair[i])< -10)) row.adjacent++
          if (Math.abs(gap)>10 || other< -10 || end< -10) {
            row.misses++
            missed = true
          }
        }
        total.touches++
        if (missed) total.misses++
      }
      print({seed,cut,angle,hits})
    }
    print({seed,total,levels})
    break
  }
  case 'window':
    for (const rate of [{fps:30},{fps:30,odd:true},{fps:60},{fps:120}]) {
      const frames = []
      const hits = inspectTurnContacts(options,rate,row=>frames.push(row))
      print({rate,hits,frames})
    }
    break
  case 'contacts':
    for (const rate of [{fps:30},{fps:30,odd:true},{fps:60},{fps:120}])
      print({rate,hits:inspectTurnContacts(options,rate)})
    break
  case 'feet':
    for (const trace of options?[options]:[90,-90].map(angle=>({mode:'lane',angle,jockey:true}))) {
      for (const {rows,...r} of await inspectTurn(trace)) print({trace,...r})
    }
    break
  case 'wire':
    for (const seat of [0,1]) for (const paired of [false,true]) {
      const rates = [30,60,120].map(fps=>({wire:true,seat,paired,fps}))
      for (const {rows,...r} of await inspectTurn({mode:'reversal',...options},rates)) print(r)
    }
    break
  default: throw new Error('Expected turns, neighbors, bounce, contacts, window, sprint-contacts, feet or wire')
}
