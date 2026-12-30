import {matchFactory} from './match.mjs'
import {launch,place,xy,xyz} from './support.mjs'

// Seed 42, rounded to centimetres one tick before each player-first tackle.
// Keep the two participants and any nearby human defender. The approach to
// these duels can change independently when an earlier pass goes elsewhere.
const duels = [
  {release:193,first:828,touch:823,press:'VGR-ves',shield:'CBA-sul',
    from:xy(3.53,1.39),at:xy(3.40,.80),ball:xy(3.39,.34)},
  {release:200,first:636,touch:573,press:'VGR-nas',shield:'CBA-yul',
    from:xy(-5.38,-16.13),at:xy(-5.26,-15.19),ball:xy(-5.23,-14.79)},
  {release:null,first:108,touch:32,press:'VGR-obu',shield:'CBA-sar',
    from:xy(18.54,.95),at:xy(17.98,1),ball:xy(17.25,1)},
  {release:195,first:1452,touch:1426,press:'VGR-mor',shield:'CBA-sul',
    from:xy(-18.17,6.25),at:xy(-18.47,5.78),ball:xy(-18.74,5.38),human:'VGR-ven',near:xy(-17.60,6.06)},
  {release:197,first:2088,touch:2082,press:'CBA-sar',shield:'VGR-obu',
    from:xy(-9.15,-4.61),at:xy(-9.35,-4.09),ball:xy(-9.80,-3.70),human:'CBA-kav',near:xy(-10.08,-3.41)}
]

/** @param {number|null} release Opening pass release tick, or null for the drill. */
export async function preDuel(release) {
  const duel = duels.find(d=>d.release===release)
  if (!duel) throw new RangeError('Unknown pressure fixture')
  const {first,touch,press,shield,from,at,ball,human,near} = duel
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
  if (release===193) {
    carrier.facing=xy(.244,.97)
    carrier.stride=.36
    offender.vel=xy(1.07,-.57)
  }
  launch(s,xyz(ball.x,.11,ball.z),release===193?xyz(-.215,0,.748):xyz())
  s.possession=carrier.team
  s.lastTouch={team:carrier.team,playerId:shield,tick:touch,kind:'dribble',pos:{...s.ball.pos},
    t:0,deliberate:true,save:false}
  return {s,tick,first,offender,carrier,connected:[true,!!human]}
}
