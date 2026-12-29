import { clamp, smooth, wrap } from './legs.mjs'

/** After a missed save the frozen keeper can be left on the launch foot.
 * Complete the landing first, then recover the ordinary idle stance one
 * boot at a time. C16 and live may have arrived with different plants. */
export function createLanding(THREE, legs) {
  let steps, restart, elapsed, compression=0
  const swing = new THREE.Vector3()
  function plan(root) {
    const queue = []
    for (const leg of legs) {
      const start = new THREE.Vector3()
      const yaw = leg.anchor(start)
      if (yaw===undefined) return
      const x = leg.sign*(leg.reach*.116+.023)
      const end = new THREE.Vector3(x,leg.sole,0).applyQuaternion(root.quaternion).add(root.position)
      const turn = wrap(root.rotation.y+leg.sign*.085-yaw)
      const span = start.distanceTo(end)
      if (span>.02 || Math.abs(turn)>.18) queue.push({leg,start,end,yaw,turn,span})
    }
    return queue.sort((a,b)=>b.span-a.span)
  }
  function regroup(p,root,age,reset,s) {
    compression=0
    // At kickoff the original launch is still in the gait history.
    // Bound the re-planted leg's first release back into locomotion.
    if (!reset && steps?.length && s.phase==='live') {
      restart ??= s.tick
      // Both knees absorb the first landing, including the leg that
      // stayed on its mark through the keeper's recovery. The ankle
      // sockets can then settle without straightening the knee abruptly.
      elapsed=s.tick-restart
      compression=smooth(elapsed/8)*(1-smooth((elapsed-12)/12))
      if (elapsed<24) return 0
    }
    restart = undefined
    if (reset || age<.5 || p.keeper?.penaltySide ||
        (p.keeper?.mode!=='dive' && p.keeper?.mode!=='recover')) {
      steps = undefined
      return 0
    }
    if (age>1.36) return 0
    // A cold seek deep into the hold already starts at rest.
    if (!steps && age>.55) return 0
    steps ??= plan(root)
    if (!steps) return 0
    let shift = 0
    for (const [i,step] of steps.entries()) {
      const u = clamp((age-.5)/.4-i,0,1)
      if (!u) continue
      // Unload the heel before leaving the old anchor. Finish translating
      // before touchdown so the sole is stationary while accepting weight.
      const travel = smooth((u-.2)/.6)
      const lift = Math.sin(Math.PI*u)**2
      swing.lerpVectors(step.start,step.end,travel)
      swing.y += .055*lift
      step.leg.pose(swing,step.yaw+step.turn*travel,0,1)
      shift -= step.leg.sign*lift*clamp(step.span/.18,.35,1)
    }
    return shift
  }
  function releasing(leg) {
    return restart!==undefined && elapsed<12 && steps.some(step=>step.leg===leg)
  }
  return {regroup,releasing,get compression(){return compression}}
}
