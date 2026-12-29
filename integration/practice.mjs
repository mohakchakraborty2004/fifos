import { create, step } from './simulation.mjs'
import { DEFAULT_SETTINGS } from '../contracts/index.mjs'
import { pitch } from '../pitch/index.mjs'

// A drill is an initial condition. From tick one only the normal match pipeline runs.
function openingPass(s) {
  function choose(team) {
    const pool = s.players.filter(p => p.team === team && p.position !== 'GK')
    return (...roles) => {
      const match = roles.map(role => pool.find(p => p.id === role || p.role === role)).find(Boolean)
      return pool.splice(match ? pool.indexOf(match) : 0,1)[0]
    }
  }
  const home = choose(0), away = choose(1)
  const receiver = home('CBA-sar','AM','CM')
  const wing = home('CBA-orl','RW','RM','RB')
  const passer = home('DM','CM','CB')
  const striker = home('ST','SS'), runner = home('CM','AM','SS','LM')
  const marker = away('DM','CM','CB')
  const fullback = away('LB','LM','CB'), centre = away('CB')
  function place(p,x,z,vx=0,vz=0) {
    p.pos = {x,z}
    p.vel = {x:vx,z:vz}
  }
  place(passer,8,1)
  place(receiver,18,1)
  receiver.facing = {x:-1,z:0}
  place(marker,19.1,0.8)
  place(wing,28,21,5.8,0)
  place(fullback,31.5,17,1,0)
  place(centre,32,4)
  place(striker,29,5,3,0)
  place(runner,11,-9,4,1)
  s.selected = [receiver.id,marker.id]
  s.nextSelected = [wing.id,fullback.id]
  s.phase = 'live'
  s.countdown = 0
  s.restart = null
  s.ball.pos = {x:9,y:pitch.ballRadius,z:1}
  s.ball.vel = {x:17,y:0,z:0}
  s.ball.spin = {x:0,y:0,z:-17/pitch.ballRadius}
  s.lastTouch = {playerId:passer.id,team:0,kind:'pass',tick:0,t:0,
    pos:{...s.ball.pos},deliberate:true,save:false}
}

/** Same human seat and AI routing used by a host with one connected player. */
export function createPractice({clubs=['CBA','VGR'],mode='drill',settings,seed=42}={}) {
  if (settings?.stadium !== undefined && settings.stadium !== DEFAULT_SETTINGS.stadium) {
    throw new RangeError('Unsupported stadium')
  }
  const config = structuredClone({matchId:'local-'+mode,seed,settings,clubs})
  let state
  function reset() {
    state = create(config)
    if (mode === 'drill') openingPass(state)
    return state
  }
  reset()
  return {reset,getState:()=>state,step(command) {
    step(state,[command,null],[true,false])
    return state
  }}
}
