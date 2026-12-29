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
  default: throw new Error('Expected turns, neighbors, bounce, contacts, feet or wire')
}
