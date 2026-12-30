import {between, check, command, goal, goalLine, launch, live, outcome, place, radius, restart,
  same, touchLine, xy, xyz} from './support.mjs'

// Controlled evidence at the B02 / duels boundary. All decisions, sanctions,
// restart positions and score changes come from the production pipeline.
function contact(m, p, kind, save = false) {
  const {s} = m
  const ctx = m.context()
  const pos = xyz(p.pos.x,radius,p.pos.z)
  const touch = {playerId:p.id,team:p.team,tick:s.tick,t:0.3,kind,pos,
    deliberate:true,save}
  ctx.touches.push(touch)
  s.lastTouch = touch
  s.possession = p.team
  launch(s,pos)
  ctx.prevBall = {...pos}
  if (kind === 'throw') {
    s.lastRestart = {kind,team:p.team,takerId:p.id,tick:s.tick,t:touch.t,
      pos:{...p.pos},otherTouched:false}
  }
  return m.adjudicate(ctx)
}

function forwardPass(make, variant) {
  const m = make()
  const {s,runner,marker,teams} = m
  const passer = teams[0].find(p => p.position === 'MF')
  const keeper = teams[1].find(p => p.position === 'GK')
  for (const [i,p] of s.players.entries()) place(p,-35 + i, p.team ? -25 : 25)
  place(passer,10,variant === 'throw' ? touchLine : 0)
  place(keeper,48,7)
  place(marker,20,-8)
  place(runner,variant === 'level' ? 20 : 30, variant === 'passive' ? 18 : 0)
  // Matching orientations at the snapshot avoid a forward-leaning body part.
  marker.facing = runner.facing = xy(0,1)
  const decision = contact(m,passer,variant === 'throw' ? 'throw' : 'pass')
  same(live,outcome(s,decision))
  return {m,keeper}
}

function involvement(make, variant) {
  const {m,keeper} = forwardPass(make,variant)
  const {s,runner,marker} = m
  if (variant === 'save' || variant === 'defender') {
    const save = variant === 'save'
    const p = save ? place(keeper,45,0) : place(marker,25,0)
    same(live,outcome(s,contact(m,p,save ? 'parry' : 'pass',save)))
  }
  const decision = contact(m,runner,'control')
  const result = outcome(s,decision)
  const offside = variant === 'save' || variant === 'active'
  same(offside ? restart('indirect',1,xy(30,0)) : live,result)
  if (!offside) same('live',s.phase)
  return result
}

function passive(make) {
  const {m} = forwardPass(make,'passive')
  // An uninvolved runner in the other channel must not cancel the goal.
  launch(m.s,xyz(goalLine - 0.15,1), xyz(30))
  const ctx = m.context()
  m.stepBall(m.s,ctx)
  const result = outcome(m.s,m.adjudicate(ctx))
  same(goal,result)
  return result
}

function throwGoal(make) {
  const {m} = forwardPass(make,'throw')
  launch(m.s,xyz(goalLine - 0.15,1,1), xyz(30))
  const ctx = m.context()
  m.stepBall(m.s,ctx)
  const result = outcome(m.s,m.adjudicate(ctx))
  same(restart('goalKick',1,m.restartPosition('goalKick',xy(goalLine,1))),result)
  return result
}

function challenge(m, pos, reckless, keepBall) {
  const {s,runner,marker} = m
  place(runner,pos.x,pos.z)
  place(marker,pos.x - 0.4,pos.z)
  s.possession = keepBall ? 0 : 1
  launch(s,xyz(pos.x + 0.4,radius,pos.z),xyz(keepBall ? 9 : -4))
  const ctx = m.context()
  ctx.evidence.push({type:'challenge',kind:'tackle',outcome:'playerFirst',
    playerId:marker.id,team:1,victimId:runner.id,ballT:null,playerT:0.35,behind:false,
    pos:{...pos},t:0.35,ballFirst:false,speed:reckless ? 7 : 4,
    force:reckless ? 0.72 : 0.45,reckless,dangerous:false})
  return m.adjudicate(ctx)
}

function advantage(make) {
  const m = make()
  const {s} = m
  const spot = xy(15,4)
  const initial = challenge(m,spot,false,true)
  check(initial?.type === 'advantage' && initial.team === 0 && s.advantage,
    'advantage for home pending', {initial,advantage:s.advantage})
  same([0,0],s.score)
  same(null,s.restart)
  s.possession = 1
  launch(s,xyz(18,radius,6),xyz(-5))
  const decision = m.adjudicate(m.context())
  const result = outcome(s,decision)
  same(restart('direct',0,spot),result)
  same(null,s.advantage)
  return result
}

/** A slide from behind as the shot leaves creates a real pending caution. */
export function advantageGoal(make) {
  const m = make()
  const {s,runner,marker} = m
  place(runner,34,0)
  place(marker,33,0).facing = xy(1)
  launch(s,xyz(34.6,radius))
  m.tick({action:'power',held:0.7,edge:'release'}, {action:'slide',edge:'press',aim:xy(1)})
  const delayed = s.advantage?.delayed
  same({team:0,offender:marker.id,color:'yellow',reason:'reckless challenge',yellow:0},
    {team:s.advantage?.team,offender:delayed?.playerId,color:delayed?.color,
      reason:delayed?.reason,yellow:marker.yellow})
  same(live,outcome(s))
  for (let i = 0; i < 90 && s.phase === 'live'; ++i) m.tick()
  const scored = s.events.find(e => e.type === 'goal')
  same('goal',s.phase)
  same(goal,outcome(s,scored))
  same(null,s.advantage)

  // Include the goal hold to catch a sanction applied twice at the restart.
  for (let i = 0; i < 200 && s.phase === 'goal'; ++i) m.tick()
  same('kickoff',s.phase)
  same(goal.score,s.score)
  same(goal.restart,outcome(s).restart)
  same(1,s.events.filter(e => e.type === 'goal').length)
  const cards = s.events.filter(e => e.type === 'card')
    .map(({playerId,color,tick}) => ({playerId,color,tick}))
  same({cards:[{playerId:marker.id,color:'yellow',tick:scored.tick}],yellow:1,red:false},
    {cards,yellow:marker.yellow,red:marker.red})
  return {goalTick:scored.tick,cards,score:s.score,kickoffTick:s.tick}
}

function boundary(make) {
  const m = make()
  const spot = xy(m.pitch.penaltyArea.frontX,6)
  const result = outcome(m.s,challenge(m,spot,false,false))
  same(restart('penalty',0,m.restartPosition('penalty',spot)),result)
  return result
}

function caution(make) {
  const m = make()
  const {s,marker} = m
  marker.yellow = 1
  s.personnel[1].cautions.push({playerId:marker.id,tick:s.tick,shootout:false})
  const spot = xy(12,6)
  const decision = challenge(m,spot,true,false)
  const result = outcome(s,decision)
  same(restart('direct',0,spot),result)
  const cards = decision?.cards?.filter(c => c.playerId === marker.id).map(c => c.color)
  same({cards:['yellow','red'],red:true,yellow:2}, {cards,red:marker.red,yellow:marker.yellow})
  same(cards,s.events.filter(e => e.type === 'card' && e.playerId === marker.id).map(e => e.color))
  return {...result,cards}
}

function keeperDelay(make, team = 1, side = 1) {
  const m = make()
  const {s,teams} = m
  const spot = xy(team ? 48 : -48,side * 6)
  const keeper = place(teams[team].find(p => p.position === 'GK'),spot.x,spot.z)
  launch(s,xyz(spot.x,1,spot.z))
  s.ball.heldBy = keeper.id
  s.selected[team] = keeper.id
  s.possession = team
  // C08 automatically throws by 5 s. Isolate the longer Law 12 timer
  // by withholding release contacts, while retaining actual B02 handling.
  let awarded, decision
  for (let i = 1; i <= 486; ++i) {
    const input = command(s,team)
    const ctx = m.context()
    ctx.commands[keeper.id] = input
    m.planKeepers(s,ctx)
    m.stepBall(s,ctx)
    decision = m.adjudicate(ctx)
    if (i >= 180 && i <= 480 && i % 60 === 0) {
      same({kind:'keeper',team,seconds:8-i/60},s.discipline?.countdown)
    }
    if (decision?.restart || s.restart) {
      awarded = i
      break
    }
    check(s.ball.heldBy === keeper.id || s.phase === 'stoppage',
      'keeper in control until whistle',{i,heldBy:s.ball.heldBy,phase:s.phase})
  }
  const result = outcome(s,decision)
  same(restart('corner',1-team,m.restartPosition('corner',spot)),result)
  between('corner tick',awarded,481,486)
  return {...result,awarded}
}

// Start with end-of-movement poses. Verify C05 timing against actual B02
// touches before accepting any disciplinary consequence.
function duel(make, variant) {
  const m = make()
  const {s,runner,marker} = m
  place(marker,10,5)
  const slide = variant === 'followThrough'
  if (slide) {
    place(runner,8.6,5).facing = xy(-1)
    marker.vel = xy(-8)
  }
  launch(s,xyz(variant === 'miss' ? 8 : slide ? 8.86 : 9.35,radius,5))
  const input = command(s,1,{action:slide ? 'slide' : 'tackle',edge:'press'})
  const ctx = m.context()
  ctx.commands[marker.id] = input
  m.planDuels(s,ctx)
  m.stepBall(s,ctx)
  m.confirmDuels(s,ctx)
  const [e] = ctx.evidence
  same({variant,ballFirst:variant !== 'miss',victim:slide ? runner.id : null,dangerous:slide},
    {variant:e?.outcome,ballFirst:e?.ballFirst,victim:e?.victimId,dangerous:e?.dangerous})
  const touches = ctx.touches.filter(t => t.playerId === marker.id)
  same(variant === 'miss' ? 0 : 1,touches.length)
  if (slide) check(touches[0].t < e.playerT,'ball before victim',{touch:touches[0],e})
  const decision = m.adjudicate(ctx)
  const result = outcome(s,decision)
  same(slide ? restart('direct',0,xy(e.pos.x,e.pos.z)) : live,result)
  if (slide) {
    check(marker.red && decision.cards?.some(c => c.playerId === marker.id && c.color === 'red'),
      'dismissal for dangerous follow-through', {decision,red:marker.red})
  } else {
    same({yellow:0,red:false},{yellow:marker.yellow,red:marker.red})
  }
  const tackles = s.events.filter(event => event.type === 'tackle' && event.playerId === marker.id)
  check(tackles.length === 1,'one tackle event',
    {tackles:tackles.length,ballT:touches[0]?.t,playerT:e.playerT,force:e.force,result,red:marker.red})
  return {...result,ballT:touches[0]?.t,playerT:e.playerT}
}

export const rules = {
  'passive-offside':passive,
  'active-offside':make => involvement(make,'active'),
  'level-runner':make => involvement(make,'level'),
  'after-save':make => involvement(make,'save'),
  'deliberate-play':make => involvement(make,'defender'),
  'direct-throw':make => involvement(make,'throw'),
  'throw-into-goal':throwGoal,
  'advantage-recall':advantage,
  'penalty-boundary':boundary,
  'second-yellow':caution,
  'keeper-8.1s':make => keeperDelay(make)
}

export const duels = {
  'clean-win':make => duel(make,'win'),
  'missed-challenge':make => duel(make,'miss'),
  'dangerous-slide':make => duel(make,'followThrough')
}

/** Early offside touch and later crossing in one ordered path. */
export function priorOffence(make) {
  const {m} = forwardPass(make,'active')
  const {s,runner} = m
  place(runner,52.3,0)
  const ctx = m.context()
  const touch = {team:0,playerId:runner.id,tick:s.tick,t:0.1,pos:xyz(52.3,1),
    kind:'volley',deliberate:true,save:false}
  s.lastTouch = touch
  ctx.touches.push(touch)
  ctx.prevBall = xyz(52.25,1)
  ctx.path = [{pos:ctx.prevBall,t:0},{pos:touch.pos,t:touch.t},{pos:xyz(52.75,1),t:1}]
  launch(s,ctx.path.at(-1).pos,xyz(30))
  const result = outcome(s,m.adjudicate(ctx))
  same(restart('indirect',1,xy(52.3,0)),result)
  same(0,s.events.filter(e => e.type === 'goal').length)
  return result
}

function delay(make, kind) {
  const m = make()
  const {s} = m
  const pos = m.restartPosition(kind,xy(15,10))
  s.phase = 'restart'
  s.restart = {kind,team:1,pos:{...pos},delaySignalled:true}
  const expected = kind === 'throw' ? restart('throw',0,pos) :
    restart('corner',0,m.restartPosition('corner',pos))
  let awarded
  const awards = new Set()
  for (let i = 1; i <= 320; ++i) {
    m.tick()
    for (const e of s.events) {
      if (e.type === 'restart' && e.team === 0 && e.reason !== 'ready') awards.add(e.id)
    }
    if (s.restart?.team === 0) awarded ??= i
    if (awarded) same(expected,outcome(s))
  }
  between('delay expiry tick',awarded,300,301)
  same(1,awards.size)
  return {awarded,...outcome(s)}
}

function keeperThrow(make) {
  const m = make()
  const {s,teams} = m
  const keeper = place(teams[0].find(p => p.position === 'GK'),-40,1)
  s.lastTouch = {playerId:keeper.id,team:0,kind:'throw',tick:s.tick,t:0,
    pos:xyz(-40,1,1),deliberate:true,save:false}
  launch(s,xyz(52.3,1,1),xyz(25))
  const ctx = m.context()
  m.stepBall(s,ctx)
  const result = outcome(s,m.adjudicate(ctx))
  same(restart('goalKick',1,m.restartPosition('goalKick',xy(goalLine,1))),result)
  return result
}

export const delays = {
  'throw-delay':make => delay(make,'throw'),
  'goal-kick-delay':make => delay(make,'goalKick'),
  'keeper-throw':keeperThrow
}

export const otherCorners = {
  'away-keeper-far':make => keeperDelay(make,1,-1),
  'home-keeper-near':make => keeperDelay(make,0,1),
  'home-keeper-far':make => keeperDelay(make,0,-1)
}

function onLine(make,kind) {
  const m = make()
  const {s,teams} = m
  const p = place(teams[1].find(p => p.position === 'GK'),52.45,0)
  launch(s,xyz(52.4,1),xyz(24))
  const ctx = m.context()
  ctx.contacts.push({playerId:p.id,team:1,kind,t:0,pos:xyz(52.8,1),
    radius:0.1,vel:xyz(),id:'glove',save:true,deliberate:false})
  m.stepBall(s,ctx)
  const [touch] = ctx.touches
  same(kind,touch?.kind)
  between('glove contact X',touch.pos.x,52.58,52.60)
  const result = outcome(s,m.adjudicate(ctx))
  same(live,result)
  return {result,touch}
}
export const lineSaves = {
  'line-catch':make => onLine(make,'catch'),
  'line-parry':make => onLine(make,'parry')
}
