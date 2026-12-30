import {createPractice} from '../integration/practice.mjs'
import {step} from '../integration/simulation.mjs'
import {samples} from '../contracts/samples.mjs'
import {clubs} from '../roster/index.mjs'
import {createInput} from '../input/index.mjs'
import {movePlayer} from '../movement/index.mjs'
import {planStrikes} from '../strike/index.mjs'
import {planDuels,confirmDuels} from '../duels/index.mjs'
import {planTouches,updatePossession} from '../dribble/index.mjs'
import {stepBall} from '../ball/index.mjs'
import {matchFactory} from './match.mjs'
import {command,dt,launch,place,xy,xyz} from './support.mjs'

const vector = (angle,m=1) => xy(m*Math.cos(angle*Math.PI/180),m*Math.sin(angle*Math.PI/180))
const routes = {
  loft:['loft',49,2,0], grazing:['power',50,20,.5], spin:['placed',50,30,.5],
  high:['loft',50,30,.5], through:['through',60,42,.5]
}

function opening(s,route,move,sprint=false) {
  const [action,angle,held,assist] = routes[route]
  const tick = s.tick+1, start = 45-held
  return command(s,0,{move:tick>=19 && tick<=45 ? xy(.25,.4) : move,
    aim:vector(angle),assist,sprint,...(tick>=start && tick<=45 ? {action,
      edge:tick===start?'press':tick===45?'release':'hold',held:Math.min(tick-start+1,held)*dt} : {})})
}

// The callback receives borrowed live state and the input just applied. Clone to retain.
function practice(seed,weather,end,input,record) {
  const game = createPractice({seed,settings:{weather}})
  const s = game.getState()
  record(s,null)
  while (s.tick<end) {
    const c = input(s,s.tick+1)
    game.step(c)
    record(s,c)
  }
  return s
}

export function playBounce({seed=42,weather='dry',route='loft'}={},record=()=>{}) {
  return practice(seed,weather,route==='high'?320:210,(s,t)=>
    opening(s,route,route==='loft' && t>=119 ? xy(.45,.2) : xy()),record)
}

// Signed world degrees from +X. Use a one-frame side cue before a precise
// reversal. With cue=false an exact antipode has no requested left/right arc.
function stick(t,cut,angle,gear,stop,cue) {
  if (stop && t>=cut && t<cut+75) return xy()
  const age = t-cut-(stop?75:0)
  const m = gear==='walk'?.35:1
  if (age<0) return xy(m,0)
  if (Math.abs(angle)===180) return age===0 && cue ? vector(Math.sign(angle)*135,m) : xy(-m,0)
  return vector(angle,m)
}

/** Live AI opposition. carrier describes intent, never a possession override. */
export function playTurn({seed=42,weather='dry',angle=90,gear='jog',carrier=true,
  cut=199,stop=false,cue=true,releaseSprint=Infinity}={},record=()=>{}) {
  return practice(seed,weather,cut+119,(s,t)=>{
    const move = t<112 ? xy() : t<166 ? xy(1) : stick(t,cut,angle,gear,stop,cue)
    return opening(s,carrier?'through':'high',move,gear==='sprint' && t>=166 && t<releaseSprint)
  },record)
}

/** C01 prediction control. Real integrated step, isolated initial lane. */
export async function playReversal({seed=42}={},record=()=>{}) {
  const {s,runner} = (await matchFactory(seed))()
  place(runner,0,0).facing = xy(-1)
  launch(s,xyz(-5,.11,-6))
  record(s,null)
  for (let t=1;t<=185;t++) {
    const c = command(s,0,{move:xy(t<=90?-1:1),sprint:true})
    step(s,[c,null],[true,true])
    record(s,c)
  }
  return s
}

/** Independent C06/B03 movement control or full C03 gamepad contact lane.
 * Initial conditions only. No injected touch, actor teleport or scripted result. */
export function playLane({seed=42,angle=90,gear='jog',carrier=true,stop=false,
  approach=100,fixedAim=true,shield=false,jockey=false,cue=false,weather='dry'}={},record=()=>{}) {
  const s = samples().live
  const p = s.players.find(q=>q.id===(jockey?'CBA-ban':'CBA-orl'))
  Object.assign(s,{players:[p],seed,tick:jockey?79:0,selected:[p.id,null],
    possession:carrier && !jockey ? 0 : null})
  s.settings.weather = weather
  place(p,0,0)
  launch(s,carrier && !jockey ? xyz(.5,.11,0) : xyz(20,.11,25))
  const {input,pad} = controller()
  const cut = jockey?201:approach+1
  record(s,null)
  try {
    while (s.tick<(jockey?290:approach+120)) {
      const tick = ++s.tick
      const move = stick(tick,cut,angle,gear,stop,cue)
      pad.axes = [move.x,move.z,+fixedAim,0]
      pad.buttons[7] = {pressed:gear==='sprint',value:+(gear==='sprint')}
      pad.buttons[6] = {pressed:shield,value:+shield}
      const c = jockey ? {move,sprint:false,shield:true,aim:xy(1)} :
        input.sample({tick,matchId:s.matchId,attacking:true})
      let n = (seed ^ Math.imul(tick,0x9e3779b1))>>>0
      const ctx = {tick,dt,clubs,commands:{[p.id]:c},contacts:[],touches:[],evidence:[],
        prevBall:{...s.ball.pos},rng:()=>((n=(Math.imul(n,1664525)+1013904223)>>>0)/2**32),
        emit:(type,data)=>({type,tick,...data})}
      movePlayer(p,c,ctx)
      if (!jockey) {
        if (!p || !('action' in c)) throw new Error('Missing lane player or gamepad command')
        const full = Object.assign(ctx,{path:[],commands:{[p.id]:c}})
        planStrikes(s,full)
        planDuels(s,full)
        planTouches(s,full)
        stepBall(s,full)
        confirmDuels(s,full)
        updatePossession(s,full)
      }
      record(s,c,ctx.touches)
    }
  } finally { input.dispose() }
  return s
}

function controller() {
  const pad = {connected:true,axes:[],buttons:[]}
  const target = Object.assign(new EventTarget(),{navigator:{getGamepads:()=>[pad]},
    document:Object.assign(new EventTarget(),{activeElement:null})})
  const input = createInput({target})
  return {input,pad}
}

/** A01 shared B04 practice routes. No state intervention. */
export function playPad({seed=42,weather='dry',angle=-90,loft=false}={},record=()=>{}) {
  const {input,pad} = controller()
  try {
    return practice(seed,weather,loft?380:320,(s,tick)=>{
      const scale = .85+.15/Math.hypot(.25,.4)
      const move = tick>=19 && tick<=45 ? xy(.25*scale,.4*scale) :
        loft || tick<111 ? xy() : stick(tick,201,angle,'sprint',false,false)
      const aim = tick>45 ? xy() : loft ? xy(-1) : vector(60)
      pad.axes = [move.x,move.z,aim.x,aim.z]
      pad.buttons = []
      if (tick>=(loft?9:3) && tick<45) {
        pad.buttons[3] = {pressed:true}
        if (loft) pad.buttons[12] = {pressed:true}
      }
      if (!loft && tick>=138) pad.buttons[7] = {pressed:true}
      return input.sample({tick,matchId:s.matchId,attacking:true})
    },record)
  } finally { input.dispose() }
}

/** Integrated two-seat control for walking with the ball at the turn.
 * Stage a free lane once, then use step with no injected contacts. */
export async function playWalk({seed=42,seat=0,angle=90,carrier=true}={},record=()=>{}) {
  const {s,runner,marker} = (await matchFactory(seed))()
  const p = seat ? marker : runner
  const sign = s.attack[seat]
  place(p,0,0)
  launch(s,carrier ? xyz(.5*sign,.11) : xyz(-5,.11,-6))
  s.possession = carrier ? seat : null
  record(s,null)
  for (let t=1;t<=220;t++) {
    const move = stick(t,101,angle,'walk',false,true)
    const c = command(s,seat,{move:xy(sign*move.x,sign*move.z)})
    const inputs = [null,null]
    inputs[seat] = c
    step(s,inputs,[true,true])
    record(s,c)
  }
  return s
}

/** One free, spinning delivery in a 22-player match with an uncontested
 * receiver. Fixed initial positions for both weather settings and teams. */
export async function playReception({seed=42,seat=0,weather='dry'}={},record=()=>{}) {
  const {s,runner,marker} = (await matchFactory(seed))({weather})
  const sign = s.attack[seat]
  const receiver = seat ? marker : runner
  place(receiver,4.5*sign,0).facing = xy(-sign)
  launch(s,xyz(0,2.11),xyz(4*sign,0),xyz(0,0,4*sign))
  record(s,null)
  for (let tick=1;tick<=150;tick++) {
    const c = command(s,seat)
    const inputs = [null,null]
    inputs[seat] = c
    step(s,inputs,[true,true])
    record(s,c)
  }
  return s
}
