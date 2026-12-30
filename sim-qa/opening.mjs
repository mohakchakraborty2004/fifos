import {clearance,palmPosition} from './flight.mjs'
import {between,check,goal,outcome,same} from './support.mjs'

// Real B04 pad inputs with a fixed +X right, -Z up basis. Button-down ranges
// end immediately before release. Angles are measured from +X towards +Z.
const through = release => ({buttons:[3],release,hold:42,angle:60})
const routes = {
  cushion: {until:70},
  sprint: {until:70,sprint:true},
  shot: {until:210,kicks:[through(45),{buttons:[1],release:120,hold:42,angle:-36}]},
  cross: {until:325,kicks:[through(45),{buttons:[2],release:120,hold:18,angle:-98},
    {buttons:[5,13,1],release:173,hold:28,angle:-12}]},
  cutback: {until:440,carry:true,kicks:[through(45),{buttons:[5,2],release:305,hold:42,angle:-135},
    {buttons:[1],release:379,hold:42,angle:-20}]}
}

function padAt(route,tick) {
  const kick = route.kicks?.find(k => tick >= k.release - k.hold && tick <= k.release)
  const buttons = []
  if (kick && tick < kick.release) for (const id of kick.buttons) buttons[id] = {pressed:true}
  if (route.sprint && tick >= 19) buttons[7] = {pressed:true}
  const angle = kick && kick.angle * Math.PI / 180
  // Invert B04's radial dead zone so sample() returns move=(0.25,0.4).
  const scale = 0.85 + 0.15 / Math.hypot(0.25,0.4)
  const receive = tick >= 19 && tick <= (route.kicks?.[0].release ?? route.until)
  const carry = route.carry && tick >= 112 && tick <= 305
  const axes = [receive ? 0.25*scale : Number(carry),receive ? 0.4*scale : 0,
    kick ? Math.cos(angle) : 0,kick ? Math.sin(angle) : 0]
  return {buttons,axes}
}

function lineAt(s,kick) {
  // Players are at tick end. Evaluate the upright body axes at the actual
  // B02 contact fraction, including when a defender touches it later that tick.
  const x = p => p.pos.x - p.vel.x * (1-kick.t) / 60
  const defender = s.players.filter(p => p.team === 1 && !p.red).sort((a,b) => x(b)-x(a))[1]
  const wingX = x(s.players.find(p => p.id === 'CBA-orl'))
  const frame = s.offside?.frames?.[0]
  const flagged = frame?.tick === kick.tick && frame.runners.some(p => p.playerId === 'CBA-orl')
  return {tick:kick.tick,defender:defender.id,lineX:x(defender),wingX,margin:x(defender)-wingX,flagged}
}

/** Drive a new or reset practice session through its public one-seat API. */
export function playOpening(drill,name,record) {
  return play(drill,routes[name],record)
}

async function play(drill,route,record) {
  const {createInput} = await import('../input/index.mjs')
  let pad
  const target = Object.assign(new EventTarget(),{navigator:{getGamepads:() => [pad]}})
  const input = createInput({target})
  const s = drill.getState()
  const sar = s.players.find(p => p.id === 'CBA-sar')
  const touches = []
  let line, gap, possession, attacking = true
  try {
    for (let tick = 1; tick <= route.until && s.phase === 'live'; tick++) {
      pad = padAt(route,tick)
      const c = input.sample({tick,matchId:s.matchId,attacking})
      if (tick === 19) {
        between('move X',c.move.x,0.249999,0.250001)
        between('move Z',c.move.z,0.399999,0.400001)
      }
      drill.step(c)
      record?.(c,s)
      // Local practice refreshes the attacking context every third tick.
      if (tick % 3 === 0) {
        const team = s.restart?.team ?? s.possession ?? s.lastTouch?.team
        if (team != null) attacking = team === 0
      }
      if (tick === 60) {
        gap = Math.hypot(sar.pos.x-s.ball.pos.x,sar.pos.z-s.ball.pos.z)
        possession = s.possession
      }
      // A matching AI kick must not substitute for the human's release.
      if (route.kicks?.some(k => k.release === tick)) {
        const kick = s.events.find(e => e.tick === tick && e.type === 'kick' &&
          e.playerId === s.selected[0] && e.kind === c.action)
        check(c.edge === 'release' && kick,'confirmed kick by selected player',
          {tick,command:c,selected:s.selected[0],lastTouch:s.lastTouch})
      }
      for (const e of s.events) {
        // B02 confirms contacts with a deliberate flag. A planned tackle
        // or a challenge which missed the ball has no such flag.
        if (e.tick !== tick || typeof e.deliberate !== 'boolean') continue
        touches.push({tick,id:e.playerId,team:e.team,kind:e.kind})
        if (e.kind === 'through' && e.playerId === sar.id) line = lineAt(s,e)
      }
    }
  } finally {
    input.dispose()
  }
  return {gap,possession,line,touches,phase:s.phase,score:[...s.score]}
}

async function practice(seed) {
  const {createPractice} = await import('../integration/practice.mjs')
  return createPractice({mode:'drill',seed})
}

async function firstTouch(_make,seed) {
  const drill = await practice(seed)
  const initial = structuredClone(drill.getState())
  const commands = []
  const close = await playOpening(drill,'cushion',c => commands.push(c))
  same(initial,drill.reset())
  const sprint = await playOpening(drill,'sprint',c => {
    same({...commands[c.tick-1],sprint:c.tick >= 19},c)
  })
  for (const trace of [close,sprint]) {
    same('CBA-sar',trace.touches[0]?.id)
    between('first contact tick',trace.touches[0]?.tick,32,34)
  }
  between('cushioned gap at tick 60 (m)',close.gap,0.25,0.36)
  between('sprint gap at tick 60 (m)',sprint.gap,1.10,1.30)
  same([0,null],[close.possession,sprint.possession])
  check(!close.touches.some(t => t.team === 1),'home keeps the ball',close)
  const turnover = sprint.touches.find(t => t.team === 1)
  check(turnover?.id === 'VGR-obu' && turnover.tick >= 65 && turnover.tick <= 69,
    'first away touch by VGR-obu near tick 67',sprint)
  return {cushion:close.gap,sprint:sprint.gap,turnover}
}

function nextTouch(trace,id,kind) {
  const index = trace.touches.findIndex(t => t.id === id && t.kind === kind)
  check(index >= 0,{id,kind},trace)
  return trace.touches[index+1]
}

/** Repeat the same 42-tick charge at different release times. */
export async function throughReleases(seed, ticks) {
  const drill = await practice(seed)
  const rows = []
  for (const tick of ticks) {
    // The full charge needs 42 earlier ticks. Without a pass, Kestan
    // takes the ball on 82, ending this particular reception.
    if (!Number.isInteger(tick) || tick < 43 || tick > 82) throw new RangeError('Expected release tick 43–82')
    drill.reset()
    const trace = await play(drill,{until:tick+90,kicks:[through(tick)]})
    const next = nextTouch(trace,'CBA-sar','through')
    same(tick,trace.line.tick)
    rows.push({...trace.line,next,phase:trace.phase})
  }
  return rows
}

async function windows(_make,seed) {
  const passes = await throughReleases(seed,[45,60,81])
  for (const pass of passes) {
    check(pass.margin > 0 && !pass.flagged && pass.phase === 'live',
      'winger onside and play continues',pass)
  }
  same(['CBA-orl','VGR-ven','VGR-kes'],passes.map(p => p.next?.id))
  return {passes}
}

// C08's revised prediction delays the dive. Keep the original goal timing
// and compare the unimpeded shot with the actual flight past the keeper.
async function straightShot(_make,seed) {
  const {predictFlight} = await import('../ball/index.mjs')
  const drill = await practice(seed)
  const keeper = drill.getState().players.find(p=>p.id==='VGR-ave')
  let previous,dive,free
  let minGap = Infinity
  const trace = await playOpening(drill,'shot',(_,s) => {
    if (s.tick<120) return
    const hand = palmPosition(keeper)
    if (!dive && keeper.keeper.mode==='dive') dive = s.tick
    if (previous) {
      for (let i=1;i<=4;i++) {
        const pos = predictFlight(previous.ball,i/240,s.settings.weather).pos
        minGap = Math.min(minGap,clearance(previous.hand,hand,{pos,t:i/4}))
      }
    }
    if (s.tick===169) free = predictFlight(s.ball,20/60,s.settings.weather).pos
    previous = {hand,ball:structuredClone(s.ball)}
  })
  const s = drill.getState()
  const wing = nextTouch(trace,'CBA-sar','through')
  same({tick:116,id:'CBA-orl',team:0,kind:'dribble'},wing)
  same({tick:120,id:'CBA-orl',team:0,kind:'shot'},nextTouch(trace,'CBA-orl','dribble'))
  same(undefined,nextTouch(trace,'CBA-orl','shot'))
  same(153,dive)
  check(minGap>0,'positive sampled glove clearance',minGap)
  const goals = s.events.filter(e=>e.type==='goal')
  same(0,s.events.filter(e=>e.type==='save').length)
  same([[189,'CBA-orl',0]],goals.map(e=>[e.tick,e.playerId,e.team]))
  same(goal,outcome(s,goals[0]))
  check(free.x>52.61 && Math.abs(free.z)<3.55 && free.y<2.33,'inside goal at tick 189',free)
  for (const axis of ['x','y','z']) between('free flight '+axis,Math.abs(s.ball.pos[axis]-free[axis]),0,1e-6)
  return {wing,dive,minGap,free,goalTick:goals[0].tick,score:s.score}
}

async function finish(seed,name) {
  const drill = await practice(seed)
  const trace = await playOpening(drill,name)
  const s = drill.getState()
  const wing = nextTouch(trace,'CBA-sar','through')
  check(wing?.id === 'CBA-orl' && wing.kind === 'dribble','controlled winger reception',trace)
  if (name === 'cross') {
    const header = nextTouch(trace,'CBA-orl','cross')
    check(header?.id === 'CBA-ban' && header.kind === 'header','Bando meets the cross',trace)
    return {wing,header,next:nextTouch(trace,'CBA-ban','header'),score:s.score}
  }
  const scorer = 'CBA-sar'
  const receiver = nextTouch(trace,'CBA-orl','cutback')
  check(receiver?.id === scorer && receiver.kind === 'dribble','Sarlo receives cutback',trace)
  const shot = trace.touches.find(t => t.id === scorer && t.kind === 'shot')
  const goals = s.events.filter(e => e.type === 'goal')
  check(shot && goals.length === 1 && goals[0].playerId === scorer,'one goal by '+scorer,trace)
  same(415,goals[0].tick)
  same(goal,outcome(s,goals[0]))
  return {wing,shot,goalTick:goals[0].tick,score:s.score}
}

export const openingCases = {
  'practice-sprint':firstTouch,
  'practice-through':windows,
  'practice-cutback':(_,seed) => finish(seed,'cutback'),
  'practice-cross':(_,seed) => finish(seed,'cross'),
  'practice-shot':straightShot
}

/** Actual default broadcast camera and keyboard. Receives no mutable setup state.
 * @param {number} [seed]
 * @param {(command:object,state:object)=>void} [record] Read-only per-tick observer
 */
export async function playPracticeSlide(seed=42,record) {
  const THREE = await import('three')
  const {createCamera} = await import('../camera/index.mjs')
  const {createPractice} = await import('../integration/practice.mjs')
  const {createInput} = await import('../input/index.mjs')
  const drill = createPractice({seed})
  const camera = new THREE.PerspectiveCamera(20,16/9,.2,300)
  const broadcast = createCamera(THREE,camera)
  const target = new EventTarget()
  const input = createInput({target})
  const key = (type,code) => target.dispatchEvent(Object.assign(new Event(type),{code}))
  const s = drill.getState()
  let attacking = true
  try {
    for (let tick=1;tick<=180;++tick) {
      broadcast.update(s,1/60,0)
      if (tick === 59) {
        key('keydown','KeyD')
        key('keydown','ShiftLeft')
      }
      if (tick === 97) key('keydown','KeyL')
      if (tick === 98) for (const code of ['KeyD','ShiftLeft','KeyL']) key('keyup',code)
      const forward = camera.getWorldDirection(new THREE.Vector3())
      const command = input.sample({tick,matchId:s.matchId,attacking,forward})
      drill.step(command)
      record?.(command,s)
      if (tick%3 === 0) {
        const side = s.restart?.team ?? s.possession ?? s.lastTouch?.team
        if (side != null) attacking = side === 0
      }
    }
  } finally {
    input.dispose()
    broadcast.dispose()
  }
}

/** Standard pad, broadcast camera and one-seat opening. Right-stick angle is
 * clockwise from screen right. Left axes invert the 15% radial dead zone. */
export function playCurvedShot(seed=42,record,followTicks=0) {
  return playBroadcastShot(seed,record,true,followTicks)
}

export function playOpeningGoal(seed=42,record) {
  return playBroadcastShot(seed,record,false)
}

async function playBroadcastShot(seed,record,placed,followTicks=0) {
  const release = placed ? 122 : 124
  const aim = placed ? -54 : -58
  const THREE = await import('three')
  const {createCamera} = await import('../camera/index.mjs')
  const {createPractice} = await import('../integration/practice.mjs')
  const {createInput} = await import('../input/index.mjs')
  const drill = createPractice({seed})
  const camera = new THREE.PerspectiveCamera(20,16/9,.2,300)
  const broadcast = createCamera(THREE,camera)
  const s = drill.getState()
  let pad,attacking=true,shot,dive,save,bend=0
  const input = createInput({target:Object.assign(new EventTarget(),{navigator:{getGamepads:()=>[pad]}})})
  const keeper = s.players.find(p => p.team===1 && p.position==='GK')
  try {
    for (let tick=1;tick<=210 && s.phase==='live';tick++) {
      broadcast.update(s,1/60,0)
      const angle = (tick<=45 ? 48 : aim)*Math.PI/180
      const scale = tick>=19 && tick<=45 ? .85+.15/Math.hypot(.25,.4) : 0
      pad = {axes:[.25*scale,.4*scale,Math.cos(angle),Math.sin(angle)],buttons:[]}
      if (tick>=3 && tick<45) pad.buttons[3]={pressed:true}
      if (tick>=release-42 && tick<release) {
        if (placed) pad.buttons[5]={pressed:true}
        pad.buttons[1]={pressed:true}
      }
      const forward = camera.getWorldDirection(new THREE.Vector3())
      const command = input.sample({tick,matchId:s.matchId,attacking,forward})
      drill.step(command)
      record?.(command,s)
      if (tick%3===0) {
        const side = s.restart?.team ?? s.possession ?? s.lastTouch?.team
        if (side!=null) attacking = side===0
      }
      if (tick===release && s.lastTouch?.tick===tick && s.lastTouch.kind===(placed?'placed':'shot')) {
        shot = {tick,player:s.lastTouch.playerId,pos:{...s.ball.pos},vel:{...s.ball.vel},spinY:s.ball.spin.y}
      }
      if (!shot) continue
      if (save && tick>=save.tick+followTicks) break
      if (save) continue
      if (!dive && keeper.keeper?.mode==='dive') dive = tick
      if (s.lastTouch.tick>shot.tick) {
        if (!s.lastTouch.save) break
        save = structuredClone(s.lastTouch)
        if (!followTicks) break
        continue
      }
      // Signed distance to the horizontal launch line before another touch.
      const {x,z} = shot.vel
      bend = (x*(s.ball.pos.z-shot.pos.z)-z*(s.ball.pos.x-shot.pos.x))/Math.hypot(x,z)
    }
    return {shot,bend,dive,save,goals:s.events.filter(e=>e.type==='goal'),score:[...s.score]}
  } finally {
    input.dispose()
    broadcast.dispose()
  }
}
