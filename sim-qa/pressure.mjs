import {matchFactory} from './match.mjs'
import {launch,place,xy,xyz} from './support.mjs'

// Seed 42, one tick before each player-first tackle.
// Keep the two participants and any nearby human defender. The approach to
// these duels can change independently when an earlier pass goes elsewhere.
const duels = [
  {release:193,first:828,touch:823,press:'VGR-ves',shield:'CBA-sul',
    from:xy(3.527,1.394),at:xy(3.398,.797),ball:xy(3.389,.34),
    facing:xy(-.108,-.994),guard:xy(.244,.97),velocity:xy(1.071,-.571),
    rolling:xyz(-.215,0,.748),spin:xyz(6.804,0,1.958)},
  {release:200,first:636,touch:573,press:'VGR-nas',shield:'CBA-yul',
    from:xy(-5.375,-16.128),at:xy(-5.260,-15.193),ball:xy(-5.232,-14.791),
    facing:xy(.107,.994),guard:xy(-.383,-.924),velocity:xy(.077,.720)},
  {release:193,held:.180,first:480,touch:471,press:'VGR-kes',shield:'CBA-orl',
    from:xy(-.374,12.362),at:xy(-.919,12.495),ball:xy(-1.456,12.506),
    facing:xy(-.968,.251),guard:xy(-.387,.922),velocity:xy(-.318,.988),carrierVelocity:xy(-.510,.199),
    rolling:xyz(.185,0,.271),spin:xyz(2.465,0,-1.678)},
  {release:193,held:.187,first:744,touch:737,press:'CBA-orl',shield:'VGR-ven',
    from:xy(-6.773,-9.935),at:xy(-6.657,-9.387),ball:xy(-6.523,-8.827),
    facing:xy(.225,.974),guard:xy(.623,.782),velocity:xy(.6,1.228),carrierVelocity:xy(.304,1.290),reverse:true},
  {release:null,first:108,touch:32,press:'VGR-obu',shield:'CBA-sar',
    from:xy(18.54,.95),at:xy(17.98,1),ball:xy(17.25,1)},
  {release:195,first:1452,touch:1426,press:'VGR-mor',shield:'CBA-sul',
    from:xy(-18.17,6.25),at:xy(-18.47,5.78),ball:xy(-18.74,5.38),human:'VGR-ven',near:xy(-17.60,6.06)},
  {release:197,first:2088,touch:2082,press:'CBA-sar',shield:'VGR-obu',
    from:xy(-9.15,-4.61),at:xy(-9.35,-4.09),ball:xy(-9.80,-3.70),human:'CBA-kav',near:xy(-10.08,-3.41)}
]

// The simplified centimetre cases isolate the sidestep and tackle even
// when a small change of angle swaps a tackle for a dribble or a recall.
/** @param {{x:number,z:number}} p */
function rounded(p) {
  return xy(Number(p.x.toFixed(2)),Number(p.z.toFixed(2)))
}

/** @param {number|null} release Opening pass release tick, or null for the drill. */
export async function preDuel(release) {
  const duel = duels.find(d=>d.release===release && !d.held)
  if (!duel) throw new RangeError('Unknown pressure fixture')
  const {first,touch,press,shield,human,near} = duel
  const from=rounded(duel.from), at=rounded(duel.at), ball=rounded(duel.ball)
  const {s,tick} = (await matchFactory(42))()
  /** @param {string} id */
  function player(id) {
    const p = s.players.find(q=>q.id===id)
    if (!p) throw new Error('Missing '+id)
    return p
  }
  s.tick=first-1
  const offender=place(player(press),from.x,from.z)
  const carrier=place(player(shield),at.x,at.z)
  const dx=ball.x-from.x, dz=ball.z-from.z, len=Math.hypot(dx,dz)
  offender.facing=xy(dx/len,dz/len)
  carrier.facing=xy(-dx/len,-dz/len)
  if (human && near) place(player(human),near.x,near.z)
  s.selected[offender.team]=human??press
  s.selected[carrier.team]=shield
  s.nextSelected=[...s.selected]

  // Only the Ves case has a rolling ball. Sul settles it after the foul.
  if (release===193 && duel.velocity && duel.guard) {
    carrier.facing={...duel.guard}
    carrier.stride=.36
    offender.vel=rounded(duel.velocity)
  }
  launch(s,xyz(ball.x,.11,ball.z),{...(duel.rolling ?? xyz())})
  s.possession=carrier.team
  s.lastTouch={team:carrier.team,playerId:shield,tick:touch,kind:'dribble',pos:{...s.ball.pos},
    t:0,deliberate:true,save:false}
  return {s,tick,first,offender,carrier,connected:[true,!!human]}
}

// Preserve the original live exit and the three direct kicks. These
// depend on millimetre positions, approach velocities and facing at contact.
/** @param {number} first Tick of the initial foul in the offline opening. */
export async function openingDuel(first) {
  const duel = duels.find(d=>d.first===first)
  if (!duel?.facing || !duel.guard) throw new RangeError('Unknown opening duel')
  const {createPractice} = await import('../integration/practice.mjs')
  const clubs = duel.reverse ? ['VGR','CBA'] : ['CBA','VGR']
  const game = createPractice({mode:'offline',seed:42,clubs})
  /** @type {import('../contracts/index.mjs').State} */
  const s = game.getState()
  const {press,shield,from,at,ball} = duel
  const offender=s.players.find(p=>p.id===press)
  const carrier=s.players.find(p=>p.id===shield)
  if (!offender || !carrier) throw new Error('Missing opening players')
  s.players.forEach((p,i)=>place(p,(i%11-5)*7,p.team?-29:29))
  Object.assign(place(offender,from.x,from.z),{vel:{...duel.velocity},facing:{...duel.facing}})
  Object.assign(place(carrier,at.x,at.z),{vel:{...(duel.carrierVelocity ?? xy())},facing:{...duel.guard}})
  Object.assign(s,{phase:'live',tick:first-1,restart:null,possession:0,selected:[shield,press],nextSelected:[shield,press]})
  launch(s,xyz(ball.x,.11,ball.z),{...(duel.rolling ?? xyz())},{...(duel.spin ?? xyz())})
  s.lastTouch={team:0,playerId:shield,tick:duel.touch,kind:'dribble',pos:{...s.ball.pos},
    t:0,deliberate:true,save:false}
  return {game,s,offender,carrier}
}
