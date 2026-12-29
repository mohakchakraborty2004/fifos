import {playLane,playTurn,playPad} from './turn-inputs.mjs'

const degrees = 180/Math.PI
const norm = v=>Math.hypot(v.x,v.z)
const heading = v=>Math.atan2(v.z,v.x)*degrees
const delta = (a,b)=>Math.atan2(a.x*b.z-a.z*b.x,a.x*b.x+a.z*b.z)*degrees
const distance = (a,b)=>Math.hypot(a.x-b.x,a.z-b.z)
const peak = rows=>rows.reduce((a,b)=>a && Math.abs(a.gap)>=Math.abs(b.gap)?a:b,null)

/** Response and possession use uninterrupted control of the same player.
 * The sign of gap is travel to hip, +X towards +Z. Never score a heading at rest. */
export function measureTurn(options={}) {
  const {mode='practice',angle=90,stop=false,jockey=false,gear=mode==='pad'?'sprint':'jog',carrier=!jockey,seed=42} = options
  const run = {practice:playTurn,lane:playLane,pad:playPad}[mode]
  const cut = mode==='lane' ? jockey?201:(options.approach??100)+1 : mode==='pad'?201:options.cut??199
  const exit = cut+(stop?75:0)
  const target = {x:Math.cos(angle/degrees),z:Math.sin(angle/degrees)}
  const rows = []
  let id, end, origin, previous, yaw=0, response=null, repeat=null, lastTouch
  run({...options,angle},(s,c)=>{
    if (s.tick<cut-1 || end) return
    id ??= s.selected[0]
    const p = s.players.find(q=>q.id===id)
    if (!p || s.selected[0]!==id || s.phase!=='live' || p.red) {
      end = {tick:s.tick,phase:s.phase,selected:s.selected[0]}
      return
    }
    origin ??= structuredClone(p)
    const speed = norm(p.vel)
    const contact = s.lastTouch?.tick===s.tick ? s.lastTouch : null
    if (s.tick===cut-1) lastTouch = s.lastTouch?.tick
    if (previous) yaw += delta(previous.facing,p.facing)
    const df = previous ? delta(previous.facing,p.facing) : 0
    const dv = previous ? distance(previous.vel,p.vel) : 0
    if (s.tick>=exit && response===null && (Math.abs(df)>1e-6 || dv>1e-6)) response = s.tick-exit
    if (s.tick>=cut && contact?.playerId===id && repeat===null) repeat = s.tick-cut
    const rival = s.players.filter(q=>q.team!==p.team && !q.red).map(q=>distance(q.pos,p.pos))
    const row = {tick:s.tick,speed,hip:heading(p.facing),travel:speed>1e-5?heading(p.vel):null,
      gap:speed>1e-5?delta(p.vel,p.facing):null,yaw,df,dv,command:c && norm(c.move)?heading(c.move):null,
      aligned:s.tick>=exit && Math.abs(delta(p.facing,target))<=10,
      travelAligned:s.tick>=exit && speed>.1 && Math.abs(delta(p.vel,target))<=10,
      vx:p.vel.x,impact:p.impact?.kind,forward:p.pos.x-origin.pos.x,ball:distance(s.ball.pos,p.pos),possession:s.possession,
      rival:rival.length?Math.min(...rival):null,contact:contact?.playerId,team:contact?.team,kind:contact?.kind,
      contactDirection:contact && norm(s.ball.vel)>1e-5 ? heading(s.ball.vel) : null,
      ballSpeed:contact?Math.hypot(s.ball.vel.x,s.ball.vel.y,s.ball.vel.z):null}
    rows.push(row)
    previous = {vel:{...p.vel},facing:{...p.facing}}
  })
  const [, ...active] = rows
  const valid = active.filter(r=>r.tick>=exit)
  const delay = fn=>{const r=valid.find(fn); return r?r.tick-exit:null}
  const braking = active.slice(0,active.findIndex(r=>r.vx<=0)+1 || active.length)
  const collision = valid.findIndex(r=>r.impact)
  const worst = peak(valid.slice(0,collision<0?valid.length:collision).filter(r=>r.speed>=1))
  const contacts = active.filter(r=>r.contact)
  const summary = {seed,mode,id,gear,angle,carrier,jockey,stop,cut,exit,samples:active.length,end,
    initialSpeed:rows[0]?.speed,initialDistance:rows[0]?.ball,initialPossession:rows[0]?.possession,lastTouch,
    inputDelay:active.find(r=>Math.abs(r.df)>1e-6 || r.dv>1e-6)?.tick-cut,
    response,hipTicks:delay(r=>r.aligned),travelTicks:delay(r=>r.travelAligned),
    side:Math.sign(valid.find(r=>Math.abs(r.df)>1e-5)?.df??0),
    stopTick:active.find(r=>r.speed<.1)?.tick??null,
    peakGap:worst?.gap,peakTick:worst?.tick,gap24:rows.find(r=>r.tick===exit+23)?.gap,
    overshoot:active.length && (Math.abs(angle)>=90 || stop)?Math.max(0,...braking.map(r=>r.forward)):null,
    impact:valid[collision]?.tick,repeat,touches:contacts.filter(r=>r.contact===id).length,loose:active.filter(r=>r.possession==null).length,
    opponentTouch:contacts.find(r=>r.team===1)?.tick,nearby:active.filter(r=>r.rival!==null && r.rival<1.5).length}
  return {summary,rows}
}

export function* turnMatrix(seeds=[42,20260054]) {
  for (const seed of seeds) for (const mode of ['practice','lane']) {
    for (const gear of ['walk','jog','sprint']) for (const carrier of [true,false]) {
      for (const angle of [-180,-135,-90,-45,45,90,135,180]) {
        yield {seed,mode,gear,carrier,angle,cue:true}
      }
      yield {seed,mode,gear,carrier,stop:true,angle:180,cue:false}
    }
    if (mode==='lane') {
      for (const angle of [-90,90]) yield {seed,mode,angle,carrier:false,jockey:true}
      yield {seed,mode,angle:180,cue:false,fixedAim:false}
    } else for (const angle of [-90,180]) yield {seed,mode:'pad',gear:'sprint',angle}
  }
}
