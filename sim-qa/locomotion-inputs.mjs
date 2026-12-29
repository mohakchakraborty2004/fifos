import {command,xy} from './support.mjs'
import {playOpening} from './opening.mjs'

// Field axes, H1. The end ticks are inclusive. No input depends on the pose,
// the ball, team selection, or the outcome of an earlier command.
export const locomotionRoutes = {
  idle: {end:150,actor:'CBA-sar'},
  jockey: {end:180,actor:'CBA-sar'},
  pass: {end:96,actor:'CBA-sar'},
  stride: {end:270,actor:'CBA-orl'},
  near: {end:230,actor:'CBA-orl',cut:1},
  far: {end:230,actor:'CBA-orl',cut:-1},
  cutback: {end:501,actor:'CBA-sar'}
}

function input(s,route,cut,{release:passTick=38,aim=xy(.8,.6)}={}) {
  const t = s.tick+1
  const c = command(s,0,{assist:.5,aim:xy()})
  if (route==='idle') return c
  if (route==='jockey') {
    if (t>=39) Object.assign(c,{action:'contain',edge:t===39?'press':'hold',
      held:(t-39)/60,aim:xy(1,0),move:t<60?xy():t<116?xy(-1,0):xy(0,1)})
    return c
  }
  const short = route==='pass', release = short?passTick:45
  if (t>=19 && t<=release) c.move=xy(.25,.4)
  if (t>=3 && t<=release) Object.assign(c,{
    action:short?'pass':'through',aim:short?{...aim}:xy(.5,Math.sin(Math.PI/3)),
    edge:t===3?'press':t===release?'release':'hold',held:Math.min(release-3,t-2)/60
  })
  if (t>=111 && (cut || t<=205)) {
    c.move=cut && t>=165?xy(-.6,.8*cut):xy(1,0)
    c.sprint=!cut && t>=171
  }
  return c
}

/**
 * Production 11v11 practice. Observer receives the live mutable state after
 * each tick. Clone synchronously when retaining it. No renderer is required.
 * @param {number} seed
 * @param {keyof typeof locomotionRoutes} route
 * @param {(command:object,state:object)=>void} [record]
 */
export async function playLocomotion(seed=42,route='stride',record) {
  if (!Object.hasOwn(locomotionRoutes,route)) throw new RangeError('Unknown locomotion route '+route)
  const {createPractice}=await import('../integration/practice.mjs')
  const game=createPractice({seed})
  const s=game.getState()
  const {end,actor,cut}=locomotionRoutes[route]
  const events=[],selection=[],phases=[]
  function observe(c) {
    if (selection.at(-1)?.id!==s.selected[0]) selection.push({tick:s.tick,id:s.selected[0]})
    if (phases.at(-1)?.phase!==s.phase) phases.push({tick:s.tick,phase:s.phase})
    for (const e of s.events) if (e.tick===s.tick) events.push(structuredClone(e))
    record?.(c,s)
  }
  // Existing gamepad trace through the goal. Continue with ordinary idle
  // commands for C16's goal hold rather than synthesising replay frames.
  if (route==='cutback') await playOpening(game,'cutback',observe)
  while (s.tick<end) {
    const c=input(s,route,cut)
    game.step(c)
    observe(c)
  }
  return {seed,route,actor,end,events,selection,phases,score:[...s.score]}
}

/** Replay a legal diagonal reception, varying only aim and release time.
 * Watch the mutable state synchronously through six follow-through ticks. */
export async function playPassTransfer(seed=42,release=41,record,aim=xy(.8,.6)){
  if(!Number.isInteger(release)||release<4||release>45)throw new RangeError('Expected release tick 4–45')
  if(!(Math.hypot(aim.x,aim.z)<=1))throw new RangeError('Aim outside unit circle')
  const {createPractice}=await import('../integration/practice.mjs')
  const game=createPractice({seed})
  const s=game.getState()
  let hit
  for(let tick=1;tick<=release+6;tick++){
    const c=input(s,'pass',undefined,{release,aim})
    game.step(c)
    if(tick===release && s.lastTouch?.tick===tick && s.lastTouch.kind==='pass' &&
       s.lastTouch.playerId===s.selected[0])hit=structuredClone(s.lastTouch)
    record?.(c,s)
  }
  return {seed,release,aim,hit}
}
