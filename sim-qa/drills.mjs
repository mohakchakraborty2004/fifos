import {check,command,launch,live,outcome,place,radius,same,xy,xyz} from './support.mjs'

/** Change only initial orientation and sprint. Both players get inputs each tick. */
function reception(make, sprint) {
  const m = make()
  const {s,teams,marker} = m
  const mid = place(teams[0].find(p => p.position === 'MF'),0,0)
  check(!mid.nextDribbleTick && !marker.nextDribbleTick,'fresh reception cooldowns',
    [mid.nextDribbleTick,marker.nextDribbleTick])
  mid.facing = sprint ? xy(1) : xy(-0.6,0.8)
  place(marker,1.05,0.82)
  s.selected[0] = mid.id
  launch(s,xyz(-1.05,radius,0.22),xyz(16),xyz(0,0,-16/radius))
  const touches = []
  for (let i = 0; i < 17; ++i) {
    m.tick({move:xy(0,1),aim:xy(0,1),sprint},{move:xy(),aim:xy()})
    same(live,outcome(s))
    if (s.lastTouch?.tick === s.tick) {
      touches.push({kind:s.lastTouch.kind,id:s.lastTouch.playerId,tick:s.tick,vel:{...s.ball.vel},possession:s.possession})
    }
  }
  return {mid:mid.id,marker:marker.id,touches,final:s.possession}
}

function opening(make) {
  const close = reception(make,false)
  const sprint = reception(make,true)
  same(close,reception(make,false))
  same(sprint,reception(make,true))
  const [a] = close.touches, [b] = sprint.touches
  check(a?.id === close.mid && a.vel.z > Math.abs(a.vel.x) && a.possession === 0 &&
    close.final === 0 && !close.touches.some(t => t.id === close.marker),
  'open stance retains possession through tick 17',close)
  check(b?.id === sprint.mid && b.possession === null &&
    sprint.touches.some(t => t.id === sprint.marker && t.tick > b.tick && t.possession === 1),
  'closed sprint leaves a loose ball and defender intercepts',sprint)
  for (const trace of [close,sprint]) {
    const seen = new Map()
    for (const t of trace.touches) {
      if (t.kind !== "dribble") continue
      check(!seen.has(t.id) || t.tick - seen.get(t.id) >= 11,
        'at least 11 ticks between controlled touches per player',trace)
      seen.set(t.id,t.tick)
    }
  }
  return {close,sprint}
}

function save(make, kind) {
  const m = make()
  const {s,teams} = m
  const keeper = place(teams[1].find(p => p.position === 'GK'),51,0)
  s.selected[1] = keeper.id
  const secure = kind === 'catch'
  launch(s,xyz(secure ? 43 : 40,1),secure ? xyz(16,2.3) : xyz(31,1.7))
  for (let i = 0; i < 60 && !s.lastTouch; ++i) m.tick()
  const touch = s.lastTouch
  same({id:keeper.id,kind,save:true,heldBy:secure ? keeper.id : null},
    {id:touch?.playerId,kind:touch?.kind,save:touch?.save,heldBy:s.ball.heldBy})
  same(live,outcome(s))
  same('live',s.phase)
  if (secure) {
    for (let i = 0; i < 5; ++i) {
      m.tick()
      same(keeper.id,s.ball.heldBy)
      const {x,z} = s.ball.pos
      check(Math.hypot(x-keeper.pos.x,z-keeper.pos.z) < 1.5,'ball within keeper reach',s.ball.pos)
    }
    m.tick({},{action:'pass',edge:'release',held:0.25,aim:xy(-1)})
    same({id:keeper.id,kind:'throw',heldBy:null,deliberate:true,save:false},
      {id:s.lastTouch?.playerId,kind:s.lastTouch?.kind,heldBy:s.ball.heldBy,
        deliberate:s.lastTouch?.deliberate,save:s.lastTouch?.save})
    check(s.ball.vel.x < 0,'released upfield',s.ball.vel)
  } else {
    check(s.ball.vel.x < 0 && Math.abs(s.ball.vel.z) > 1,'live lateral rebound',s.ball.vel)
  }
  return {touch,vel:s.ball.vel,lastTouch:s.lastTouch}
}

export const drills = {
  opening,
  'catch-throw':make => save(make,'catch'),
  parry:make => save(make,'parry')
}

/** Through a full goal hold. Award at crossing, let B02 keep running into the net. */
function powerNet(make) {
  const m = make()
  const {s} = m
  const p = place(s.players.find(p => p.id === 'CBA-ban'),35,0)
  s.selected[0] = p.id
  launch(s,xyz(35.6,radius))
  let crossing, net, speed
  const goals = new Set()
  for (let i = 0; i < 300; ++i) {
    m.tick(i ? {} : {action:'power',held:0.7,edge:'release'})
    if (!i) {
      speed = Math.hypot(s.ball.vel.x,s.ball.vel.y,s.ball.vel.z)
      same({player:p.id,kind:'power'},{player:s.lastTouch?.playerId,kind:s.lastTouch?.kind})
    }
    if (!crossing && s.ball.pos.x > m.pitch.halfLength + radius) crossing = s.tick
    for (const e of s.events) {
      if (e.type === 'goal') goals.add(e.id)
      if (e.type === 'net' && !net) net = e
    }
    same(crossing ? [1,0] : [0,0],s.score)
    if (s.phase === 'kickoff') break
  }
  same({goals:1,phase:'kickoff',team:1,pos:xy()},
    {goals:goals.size,phase:s.phase,team:s.restart?.team,pos:s.restart?.pos})
  check(net?.tick > crossing && net.tick < s.tick && net.pos.x > m.pitch.halfLength,
    'net impact after crossing and before kickoff',{crossing,net,tick:s.tick})
  return {speed,crossing,net:net.tick,kickoff:s.tick}
}

/** Four ticks from release to reach for the right-footed receiver. */
function early(make, mode) {
  const m = make()
  const {s,marker} = m
  const p = place(s.players.find(p => p.id === 'CBA-ban'),0,0)
  s.selected[0] = p.id
  launch(s,xyz(1.6,radius),xyz(-9),xyz(0,0,9/radius))
  if (mode === 'turnover') place(marker,2.25,0)
  const release = s.tick + 1
  const hits = new Map()
  for (let i = 0; i < 12; ++i) {
    const home = i === 0 ? {action:'placed',edge:'release',held:1/60} :
      mode === 'cancel' && i === 1 ? {action:'cancel',edge:'press'} : {}
    const away = mode === 'turnover' && !i ? {action:'tackle',edge:'press'} : {}
    m.tick(home,away)
    if (!i && mode === 'turnover') same(marker.id,s.lastTouch?.playerId)
    if (!i && mode !== 'turnover') check(p.pendingStrike,'queued receiving tap',p.pendingStrike)
    for (const e of s.events) {
      if (e.playerId === p.id && (e.type === 'tackle' || e.kind === 'placed')) {
        hits.set(e.id,{tick:e.tick,type:e.type,kind:e.kind})
      }
    }
  }
  same(mode === 'receive' ? [{tick:release + 4,type:'kick',kind:'placed'}] : [],[...hits.values()])
  check(!p.pendingStrike,'cleared intent',p.pendingStrike)
  return {mode,hits:[...hits.values()]}
}

export const additionalDrills = {
  'power-net':powerNet,
  'early-tap':make => early(make,'receive'),
  'tap-turnover':make => early(make,'turnover'),
  'tap-cancel':make => early(make,'cancel')
}

/** Leave home input vacant. A confirmed AI shot must not be re-applied. */
export function pressure(make) {
  const m = make()
  const {s,teams,marker} = m
  const p = place(s.players.find(p => p.id === 'CBA-ban'),41.6,0)
  place(marker,41,-1.6)
  place(teams[1].find(q => q.position === 'GK'),51,0)
  launch(s,xyz(42,radius))
  s.possession = 0
  const hits = new Map()
  for (let i = 0; i < 12; ++i) {
    m.tick(null,{},[false,true])
    for (const e of s.events) {
      if (e.type === 'kick' && e.playerId === p.id) hits.set(e.id,{tick:e.tick,kind:e.kind})
    }
  }
  same([{tick:s.tick - 11,kind:'shot'}],[...hits.values()])
  return {kicks:[...hits.values()]}
}

/** Verify reset with the actual one-seat drill and its AI opponent. */
export async function practice(_make,seed) {
  const {createPractice} = await import('../integration/practice.mjs')
  const drill = createPractice({mode:'drill',seed})
  function play(sprint) {
    const s = drill.reset()
    same({tick:0,cooldowns:0}, {tick:s.tick,cooldowns:s.players.filter(p => p.nextDribbleTick).length})
    const receiver = s.selected[0]
    const frames = []
    for (let i = 0; i < 50; ++i) {
      drill.step(command(s,0,{move:xy(1),sprint}))
      frames.push(structuredClone({tick:s.tick,pos:s.ball.pos,vel:s.ball.vel,
        possession:s.possession,touch:s.lastTouch,selected:s.selected}))
    }
    const first = frames.find(f => f.touch?.tick === f.tick)
    same({id:receiver,control:sprint ? null : 0},
      {id:first?.touch?.playerId,control:first?.possession})
    return {tick:first.tick,receiver,control:first.possession,frames}
  }
  const close = play(false), sprint = play(true)
  same(close,play(false))
  same(sprint,play(true))
  return {receiver:close.receiver,close:close.tick,sprint:sprint.tick}
}

/** After release, changing aim must not steer a ball in free flight. */
export function groundPass(make) {
  function run(aim) {
    const m = make()
    const {s} = m
    const p = place(s.players.find(p => p.id === 'CBA-ban'),-7,0)
    s.selected[0] = p.id
    launch(s,xyz(-6.4,radius))
    const path = []
    for (let i = 0; i < 54; ++i) {
      m.tick(i ? {aim} : {action:'pass',edge:'release',held:42/60})
      same({player:p.id,kind:'pass',tick:1},
        {player:s.lastTouch?.playerId,kind:s.lastTouch?.kind,tick:s.lastTouch?.tick})
      path.push({...s.ball.pos})
    }
    same(1,s.events.filter(e => e.type === 'kick' && e.playerId === p.id).length)
    return path
  }
  const path = run(xy(0,1))
  same(path,run(xy(0,-1)))
  const metres = path.at(-1).x + 6.4
  // Provisional C04/A01 reference distance, independent of the solver output.
  check(Math.abs(metres - 14.42) <= 0.40,'14.42 ± 0.40 m in 54 ticks',{metres})
  return {metres}
}
