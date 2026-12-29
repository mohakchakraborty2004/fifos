import {Vector3} from 'three'

// Compare consecutive displayed poses. Include the transition into an impact
// even when the previous draw lies just outside the detailed geometry scan.
export function jointSteps() {
  let previous, from
  return (joints,tick) => {
    const current = {}
    const step = {from,tick,angleRad:0,distanceMm:0}
    for (const [name,bone] of Object.entries(joints)) {
      const q = bone.quaternion.clone()
      const p = bone.getWorldPosition(new Vector3())
      current[name] = {q,p}
      if (!previous) continue
      const angle = q.angleTo(previous[name].q)
      const distance = 1000*p.distanceTo(previous[name].p)
      if (name==='hips') {
        step.hipMm = distance
        step.hipVerticalMm = Math.abs(p.y-previous[name].p.y)*1000
      }
      if (name.endsWith('Foot') && distance>=(step.ankleMm??0))
        Object.assign(step,{ankleMm:distance,ankle:name})
      if (angle>step.angleRad) Object.assign(step,{angleRad:angle,rotated:name})
      if (distance>step.distanceMm) Object.assign(step,{distanceMm:distance,moved:name})
    }
    previous = current
    from = tick
    return step
  }
}
