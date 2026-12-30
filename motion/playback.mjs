// C16 retains at most 150 approach ticks, the decision and 84 tail ticks.
const LIMIT = 235

// Keep only the inputs read by the motion graph. Copy by value because a
// practice match mutates its snapshots in place. The serialized input doubles
// as an exact key for same-tick corrections and a recipe for a changed branch.
function input(p, s, fraction) {
  const {id, team, number, position, pos, vel, facing, stride, balance, recovery, impact, keeper} = p
  const {matchId, tick, phase, possession, lastTouch, ball} = s
  const players = []
  for (const q of s.players) {
    // At most 1.8 m of motion can be reconstructed across a packet gap.
    // Shield and landing checks have a further reach of less than 1.7 m.
    if (!q.red && q.id !== id && Math.hypot(q.pos.x-pos.x,q.pos.z-pos.z) < 3.6) {
      players.push({team:q.team,pos:q.pos,vel:q.vel})
    } else if (q.team===team && !q.red && q.id!==id && Math.hypot(q.pos.x-pos.x,q.pos.z-pos.z)<=21) {
      // Teammate position is sufficient for an off-ball glance.
      players.push({team:q.team,pos:q.pos})
    }
  }
  return JSON.stringify([
    {id, team, number, position, pos, vel, facing, stride, balance, recovery, impact,
      keeper:keeper && {mode:keeper.mode,sign:keeper.sign,hand:keeper.hand,target:keeper.target,
        dive:keeper.dive,penaltySide:keeper.penaltySide,committed:keeper.committed}},
    {matchId, tick, phase, possession, lastTouch, players,
      restart:s.restart?.keeperId===id ? {keeperId:id,dive:s.restart.dive} : undefined,
      ball:{pos:ball.pos,vel:ball.vel,heldBy:ball.heldBy},
      events:s.events.filter(e => e.playerId === id || ((position==='GK' || keeper || s.restart?.keeperId===id) && e.type==='goal'))},fraction
  ])
}

/** A replay owns its own motion graph. While reading earlier poses the graph
 * remains at its last solved tick, including IK anchors and pendulum state.
 * Only a changed or inserted sample needs to rebuild the preceding inputs. */
export function createPlayback({root,joints}, createSolver) {
  const bones = Object.values(joints)
  const size = 7 + 4*bones.length
  function store() {
    const out = new Float64Array(size)
    root.position.toArray(out)
    // Keep unwrapped heading across multiple revolutions.
    out[3] = root.rotation.y
    joints.hips.position.toArray(out,4)
    for (let i=0; i<bones.length; i++) bones[i].quaternion.toArray(out,7+4*i)
    return out
  }
  function restore(data) {
    root.position.fromArray(data)
    root.rotation.set(0,data[3],0)
    joints.hips.position.fromArray(data,4)
    for (let i=0; i<bones.length; i++) bones[i].quaternion.fromArray(data,7+4*i)
  }

  const bind = store()
  const live = createSolver()
  const frames = []
  let savedLive, replay, shown, match, player, period, seed, disposed = false

  function begin() {
    restore(bind)
    replay = createSolver()
    shown = undefined
  }

  function leave() {
    restore(savedLive)
    frames.length = 0
    replay = shown = savedLive = undefined
  }

  /** @param {{replay?:boolean, tickFraction?:number, poseTick?:number, ballTick?:number,
   * splitTouch?:import('./split.mjs').SplitTouch}} [options]
   * tickFraction describes s.ball.pos in [0,1] of s.tick. Use 1 for a
   * confirmed endpoint. Unknown time retains the accepted impact pose.
   * Live sync may supply poseTick, the fractional simulation tick of
   * this player's displayed movement. Forward ballTick and splitTouch from
   * the same live sample only. Replay retains its confirmed tick clock. */
  function update(p,s,dt,options) {
    if (disposed) return
    const fraction = options?.tickFraction
    if (!options?.replay) {
      if (replay) leave()
      live.update(p,s,dt,fraction,options?.poseTick,options?.ballTick,options?.splitTouch)
      return
    }

    if (!replay || s.matchId !== match || p.id !== player || s.period !== period || s.seed !== seed ||
        (frames.length && (s.tick - frames[0].tick >= LIMIT ||
          (frames.length === LIMIT && s.tick > frames.at(-1).tick)))) {
      if (!replay) savedLive = store()
      match = s.matchId
      player = p.id
      period = s.period
      seed = s.seed
      frames.length = 0
      begin()
    }
    const key = input(p,s,fraction)
    const last = frames.at(-1)
    if (last && s.tick <= last.tick) {
      const i = frames.findIndex(f => f.tick >= s.tick)
      const found = frames[i]
      if (found.key === key) {
        if (shown !== found) restore(found.pose)
        shown = found
        return
      }
      // A corrected packet invalidates its downstream history. Start at
      // bind and replay only the immutable prefix, never the stale future.
      frames.length = i
      begin()
      for (const f of frames) {
        const [actor,state,time] = JSON.parse(f.key)
        replay.update(actor,state,dt,time)
      }
    } else if (last && shown !== last) {
      // Continue with the pose that belongs to the parked solver.
      restore(last.pose)
    }
    replay.update(p,s,dt,fraction)
    shown = {tick:s.tick,key,pose:store()}
    frames.push(shown)
  }

  function dispose() {
    if (disposed) return
    if (replay) leave()
    live.dispose()
    disposed = true
  }
  return {update,dispose}
}
