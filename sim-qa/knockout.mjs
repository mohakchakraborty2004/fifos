import {check, goalLine, launch, outcome, restart, same, xy, xyz} from './support.mjs'

/** Jump only the uneventful time in each period. Let lifecycle own transitions. */
function endPeriod(m, period) {
  const {s} = m
  same(period,s.period)
  Object.assign(s,{phase:'live',restart:null,clock:(period <= 2 ? 2700 : 900) + s.added})
  launch(s,xyz(0,1))
  for (let i = 0; i < 1800; ++i) {
    m.tick()
    same([0,0],s.score)
    if (s.period !== period || s.phase === 'shootout' || s.phase === 'fulltime') break
  }
  check(period < 4 ? s.period === period + 1 && s.phase !== 'fulltime' : s.phase === 'shootout',
    period < 4 ? {period:period + 1} : {phase:'shootout'},
    {period:s.period,phase:s.phase,clock:s.clock})
}

/** Begin at the post-confirmation boundary. Send a real B02 path to C11 and B12. */
function take(m, attempt, scored) {
  const {s} = m
  const team = (attempt - 1) % 2
  const {takerId} = s.shootout
  const pos = m.restartPosition('penalty',xy(goalLine))
  same({attempt,team,turn:team,kind:'penalty',pos,takerId,eligible:true},
    {attempt:s.shootout.attempt,team:s.restart?.team,turn:s.shootout.team,kind:s.restart?.kind,pos:s.restart?.pos,
      takerId:s.restart?.takerId,eligible:s.players.some(p => p.id === takerId && p.team === team && !p.red)})
  s.lastRestart = {kind:'penalty',team,takerId,tick:s.tick,t:0,pos,otherTouched:false}
  s.lastTouch = {team,playerId:takerId,kind:'shot',tick:s.tick,t:0,
    pos:xyz(pos.x,m.pitch.ballRadius),deliberate:true,save:false}
  s.restart = null
  launch(s,xyz(goalLine - 0.2,1,scored ? 0 : 6),xyz(33))
  const ctx = m.context()
  m.stepBall(s,ctx)
  const d = m.adjudicate(ctx)
  same({type:scored ? 'goal' : 'miss',team,shootout:true,attempt,restart:null},
    {type:d?.type,team:d?.team,shootout:d?.shootout,attempt:d?.attempt,restart:d?.restart ?? null})
  same([0,0],s.score)
  same(attempt,s.shootout.kicks.length)
  return takerId
}

export function knockout(make) {
  const m = make({halfSeconds:15,knockout:true})
  const {s} = m
  for (let period = 1; period <= 4; ++period) endPeriod(m,period)
  const kickers = new Set()
  for (let attempt = 1; attempt <= 6; ++attempt) {
    same('shootout',s.phase)
    kickers.add(take(m,attempt,attempt % 2 === 1))
    same([Math.ceil(attempt/2),0],s.shootout.score)
  }
  same(6,kickers.size)
  same({phase:'fulltime',winner:0,restart:null},{phase:s.phase,winner:s.winner,restart:s.restart})
  return {phase:s.phase, score:s.score, shootout:s.shootout.score, attempts:s.shootout.kicks.length}
}

function shootout(make) {
  const m = make({halfSeconds:15,knockout:true})
  m.s.period = 4
  m.s.attack = [-1,1]
  endPeriod(m,4)
  return m
}

export function shootoutSaves(make) {
  const m = shootout(make)
  const {s,teams} = m
  for (const team of [0,1]) {
    const defending = 1-team
    const keeper = teams[defending].find(p => p.position === 'GK')
    const input = {action:'shot',edge:'release',held:0,aim:xy(1)}
    m.tick(team === 0 ? input : {},team === 1 ? input : {})
    same(null,s.restart)
    let save
    for (let i = 0; i < 180 && !s.restart; ++i) {
      m.tick()
      save ??= s.events.find(e => e.type === 'save' && e.playerId === keeper.id)
    }
    check(save?.pos.x > 0,'confirmed save at +X',{team,save,shot:s.shootout.kicks.at(-1)})
    for (let i = 0; i < 4; ++i) m.tick()
    same({kicks:team+1,attempt:team+2,turn:defending,score:[0,0],shootout:[0,0]},
      {kicks:s.shootout.kicks.length,attempt:s.shootout.attempt,turn:s.restart?.team,
        score:s.score,shootout:s.shootout.score})
  }
  return {kicks:s.shootout.kicks}
}

export function retake(make) {
  const m = shootout(make)
  const {s} = m
  const {takerId,team,pos} = s.restart
  s.lastRestart = {...s.restart,tick:s.tick,t:0,otherTouched:false}
  s.restart = null
  launch(s,xyz(52.3,1),xyz(30))
  const ctx = m.context()
  m.stepBall(s,ctx)
  ctx.evidence.push({type:'penaltyRetake',reason:'encroachment',t:0.1})
  const d = m.adjudicate(ctx)
  same(restart('penalty',team,pos),outcome(s,d))
  same({takerId,attempt:1,kicks:[],score:[0,0]},
    {takerId:s.restart?.takerId,attempt:s.shootout.attempt,kicks:s.shootout.kicks,score:s.shootout.score})
  return d
}
