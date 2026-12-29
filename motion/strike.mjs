import { clamp, wrap } from './legs.mjs'

/** Find the outward support vertex of the B10 boot in the ball normal.
 * At impact the foot is flat in its own yaw frame, including the toe bone.
 * This tangent plane keeps the entire toe box outside the ball. */
export function createStrike(THREE, root) {
  const mesh = root.children.find(child => child.isSkinnedMesh)
  const tip = new THREE.Vector3()
  const normal = new THREE.Vector3()
  const anchor = new THREE.Vector3()
  let yaw, direction, tangent

  function place(leg, ball, surface, heading) {
    tangent = false
    yaw = direction = heading
    const h = leg.toeLength / .09
    if (surface && mesh) {
      normal.subVectors(ball,surface).normalize()
      direction = Math.atan2(normal.x,normal.z)
      // Turn the instep towards the intended release but keep the knee
      // facing generally down the line of approach.
      yaw += clamp(wrap(direction-heading),-.24,.24) * .4
      const x = normal.x*Math.cos(yaw)-normal.z*Math.sin(yaw)
      const z = normal.z*Math.cos(yaw)+normal.x*Math.sin(yaw)
      const vertices = mesh.geometry.attributes.position
      let best = -Infinity
      for (let i = 0; i < vertices.count; i++) {
        const y = vertices.getY(i)
        if (y > h*.06 || vertices.getX(i)*leg.sign <= 0) continue
        const across = vertices.getX(i)-leg.sign*.055*h
        const forward = vertices.getZ(i)
        const support = x*across+normal.y*y+z*forward
        if (support > best || (support === best && y > tip.y+leg.sole)) {
          best = support
          tip.set(across,y-leg.sole,forward)
        }
      }
      if (best > -Infinity) {
        tangent = true
        anchor.set(surface.x - Math.cos(yaw)*tip.x - Math.sin(yaw)*tip.z,
          Math.max(leg.sole,surface.y-tip.y),
          surface.z + Math.sin(yaw)*tip.x - Math.cos(yaw)*tip.z)
        return
      }
    }
    // Legacy centre-only touches, including slide and dribble contacts.
    const setback = h*.117 + .105
    anchor.set(ball.x-Math.sin(yaw)*setback, Math.max(leg.sole,ball.y-leg.toeHeight-.05),
      ball.z-Math.cos(yaw)*setback)
  }

  function sweep(out, leg, amount) {
    const arc = leg.sign * .043 * Math.sin(Math.PI * amount)
    out.set(anchor.x + Math.sin(direction)*amount*.39 - Math.cos(direction)*arc,
      anchor.y + amount*.28,
      anchor.z + Math.cos(direction)*amount*.39 + Math.sin(direction)*arc)
    return yaw + clamp(wrap(direction-yaw),-.42,.42)*amount - leg.sign*.16*amount
  }
  // Sample the remaining part of this tick against the displayed ball.
  // The tangent normal points from the boot into the ball. If the ball
  // comes back through that plane, yield along the normal, unloading the
  // ankle. No estimate from outgoing velocity or unobserved frames.
  function withdraw(out,centre,ball,seconds) {
    out.set(0,0,0)
    if (!tangent || !(seconds>0)) return
    const along = (centre.x-ball.x)*normal.x+(centre.y-ball.y)*normal.y+
      (centre.z-ball.z)*normal.z
    if (along<=0) return
    const travel = Math.min(along,6*seconds)
    out.copy(normal).multiplyScalar(-travel)
    out.y = Math.max(0,out.y)+travel*.13
    out.applyAxisAngle(root.up,-root.rotation.y)
  }

  return {place,sweep,withdraw}
}
