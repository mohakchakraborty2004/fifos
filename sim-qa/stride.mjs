import {Vector3} from 'three'
import {createViews} from './skins.mjs'
import {replayRates} from './flight.mjs'
import {matchFactory} from './match.mjs'
import {between,launch,place,radius,same,xy,xyz} from './support.mjs'

// A flat ankle at both ends of a rendered interval is a candidate plant.
// Classify using height, never horizontal motion, so slipping counts.
export async function inspectStride(seed,sign=1) {
  const make = await matchFactory(seed)
  const views = createViews()
  try {
    return replayRates(make,300,({s,runner:p,tick},fps) => {
      place(p,-12,6)
      // Keep the other outfielders too far from the ball to trigger auto-selection.
      s.players.filter(q=>q!==p).forEach((q,i) => place(q,-44+q.team*5,-25+5*(i%11)))
      launch(s,xyz(10,radius,6+sign*6))
      const model = views.model(p)
      let previous,peak = 0
      const samples = {start:[],sprint:[],cut:[],brake:[]}
      return {
        advance() {
          const move = s.tick<120 ? xy(1) : s.tick<210 ? xy(0,sign) : xy()
          tick({move,sprint:true})
          same([p.id,null],[s.selected[0],s.lastTouch])
          peak = Math.max(peak,Math.hypot(p.vel.x,p.vel.z))
        },
        draw() {
          views.update(s,1/fps)
          model.draw(s,1/fps)
          if (previous?.tick===s.tick) return
          const speed = Math.hypot(p.vel.x,p.vel.z)
          const feet = ['left','right'].map(side => new Vector3().setFromMatrixPosition(model.joints[side+'Foot'].matrixWorld))
          const flat = f => Math.abs(f.y-.045*model.height)<=1e-5
          if (previous && speed>1 && previous.speed>1) {
            const stage = s.tick<=65 ? 'start' : s.tick<=120 ? 'sprint' : s.tick<=210 ? 'cut' : 'brake'
            // Lower of the two feet that remained grounded. Exclude flight,
            // toe-off and foot changes. Do not count duplicate 120 Hz draws.
            const i = feet[0].y<=feet[1].y ? 0 : 1
            if (flat(feet[i]) && flat(previous.feet[i])) {
              samples[stage].push({tick:s.tick,slip:feet[i].distanceTo(previous.feet[i])})
            }
          }
          previous = {feet,speed,tick:s.tick}
        },
        result() {
          between('peak sprint',peak,7,9.5)
          between('stopped',previous.speed,0,.001)
          const stages = {}
          for (const [stage,rows] of Object.entries(samples)) {
            const locked = rows.filter(r => r.slip<.001).length
            const worst = rows.sort((a,b) => b.slip-a.slip)[0]
            stages[stage] = {plants:rows.length,locked,worst}
          }
          return {peak,stages}
        },
        dispose:model.dispose
      }
    })
  } finally {
    views.dispose()
  }
}
