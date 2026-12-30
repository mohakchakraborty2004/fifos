import {check, command, dt, launch, place, radius, same, xyz} from './support.mjs'

/**
 * Isolate the integration entry points here. No alternate physics or referee.
 * @param {number} seed
 */
export async function matchFactory(seed) {
  const {create,step} = await import('../integration/simulation.mjs')
  const {pitch,restartPosition} = await import('../pitch/index.mjs')
  const {clubs} = await import('../roster/index.mjs')
  const {planKeepers} = await import('../keeper/index.mjs')
  const {planDuels,confirmDuels} = await import('../duels/index.mjs')
  const {stepBall} = await import('../ball/index.mjs')
  const {evaluateOffside} = await import('../offside/index.mjs')
  const {advantageExpiry,evaluateFouls,finalizeSanctions} = await import('../discipline/index.mjs')
  const {stepMatch} = await import('../match/index.mjs')
  const {decide} = await import('../referee/index.mjs')

  return function make(settings = {}) {
    const matchId = 'd02-' + seed
    /** @type {import('../contracts/index.mjs').State} */
    const s = create({matchId, seed, clubs:['CBA','VGR'],
      settings:{halfSeconds:360,knockout:false,weather:'dry',stadium:'Harbour',...settings}})
    same({matchId, seed, players:22}, {matchId:s.matchId, seed:s.seed, players:s.players.length})
    // Keep both starting XIs away from the test lane.
    const teams = [0,1].map(t => s.players.filter(p => p.team === t))
    for (const [t,team] of teams.entries()) {
      same(11,team.length)
      team.forEach((p,i) => place(p, (i-5)*7, t ? -29 : 29))
    }
    const runner = teams[0].find(p => p.position === 'FW')
    const marker = teams[1].find(p => p.position === 'DF')
    place(runner,-20,16)
    place(marker,-20,-16)
    s.selected = [runner.id,marker.id]
    s.nextSelected = [...s.selected]
    Object.assign(s,{phase:'live',restart:null,possession:null,lastTouch:null})
    launch(s,xyz(0,radius))

    function tick(home,away,connected = [true,true]) {
      const before = s.tick
      const inputs = [home,away].map((c,t) => connected[t] ? command(s,t,c) : null)
      step(s,inputs,connected)
      check(s.tick === before + 1, {tick:before+1}, {tick:s.tick})
    }

    // Only for focused pipeline probes that need sub-tick paths or touch history.
    let serial = 0, random = seed
    function context() {
      s.tick++
      const emit = (type,data = {}) => {
        const event = {...data,type,tick:s.tick,id:matchId + ':qa:' + ++serial}
        s.events.push(event)
        return event
      }
      const rng = () => {
        random = (Math.imul(random,1664525) + 1013904223) >>> 0
        return random / 2**32
      }
      const ctx = {tick:s.tick,dt,rng,emit,disciplineEnabled:true,commands:{},contacts:[],touches:[],evidence:[],
        prevPossession:s.possession,prevLastTouch:structuredClone(s.lastTouch ?? null),
        prevBall:{...s.ball.pos},path:[],clubs}
      const expiry = advantageExpiry(s,ctx)
      return expiry === undefined ? ctx : {...ctx,ballSampleAt:expiry}
    }
    let lastDecision
    function adjudicate(ctx) {
      if (!ctx.path.length) {
        ctx.path = [{pos:ctx.prevBall,t:0},{pos:{...s.ball.pos},t:1}]
      }
      const score = [...s.score]
      const offside = evaluateOffside(s,ctx)
      const foul = evaluateFouls(s,ctx)
      const ruling = decide(s,ctx,offside,foul)
      // b29b286 passes C11 directly to lifecycle. Newer C10 adds a final
      // sanctions stage. Use that export whenever it ships in the checkout.
      const decision = finalizeSanctions ? finalizeSanctions(s,ruling,ctx) : ruling
      same(score,s.score)
      lastDecision = structuredClone(decision)
      // At the period whistle, the match can promote a still-pending
      // penalty. All other calls keep the referee's pre-settlement copy.
      const promoted = stepMatch(s,decision,ctx)
      if (promoted) lastDecision = structuredClone(promoted)
      return lastDecision
    }
    function details() {
      return {tick:s.tick,phase:s.phase,score:s.score,restart:s.restart,decision:lastDecision,
        events:s.events.slice(-3)}
    }
    return {s,runner,marker,teams,tick,context,adjudicate,planKeepers,planDuels,stepBall,confirmDuels,
      pitch,restartPosition,details}
  }
}
