import { clamp, smooth, wrap } from './legs.mjs'

/** Find the outward support vertex of the B10 boot in the ball normal.
 * At impact the foot is flat in its own yaw frame, including the toe bone.
 * This tangent plane keeps the entire toe box outside the ball. */
export function createStrike(THREE, root) {
  const mesh = root.children.find(child => child.isSkinnedMesh)
  const tip = new THREE.Vector3()
  const normal = new THREE.Vector3()
  const anchor = new THREE.Vector3()
  let yaw, direction, tangent, glancing
  const recoil = new THREE.Vector3()
  const prior = new THREE.Vector3()
  const local = new THREE.Vector3()
  const nearest = new THREE.Vector3()
  const sample = new THREE.Vector3()
  const faces = {}

  // Rigid boot and toe triangles share one transform at flat contact.
  // Cache only on demand for late changes of foot.
  function bootFaces(leg) {
    if (faces[leg.side]) return faces[leg.side]
    const {index,attributes:{position,skinIndex}} = mesh.geometry
    const points = new Map(), triangles = []
    const h = leg.toeLength/.09
    for (let i=0;i<position.count;i++) {
      const first = mesh.skeleton.bones[skinIndex.getX(i)].name
      const second = mesh.skeleton.bones[skinIndex.getY(i)].name
      if (first===leg.side+'Foot' && (second===first || second===leg.side+'Toe')) {
        points.set(i,new THREE.Vector3(position.getX(i)-leg.sign*.055*h,
          position.getY(i)-leg.sole,position.getZ(i)))
      }
    }
    for (let i=0;i<index.count;i+=3) {
      const a=points.get(index.getX(i)), b=points.get(index.getX(i+1)), c=points.get(index.getX(i+2))
      if (a && b && c) triangles.push(new THREE.Triangle(a,b,c))
    }
    return faces[leg.side] = triangles
  }

  // A last-moment pass can request the opposite side of the ball.
  // Keep the accepted leg and find the nearest reachable patch of its
  // instep instead of dragging the toe through the centre of the ball.
  function conform(leg,ball,surface,fraction,velocity) {
    if (!tangent || !mesh.geometry.index) return
    const start = leg.previous(prior)
    if (prior.distanceTo(anchor)<=.25) return
    const triangles = bootFaces(leg)
    if (!triangles.length) return
    const radius = ball.distanceTo(surface)
    const budget = fraction*.25
    yaw = start+clamp(wrap(yaw-start),-.38*fraction,.38*fraction)
    anchor.sub(prior).clampLength(0,budget*.27).add(prior)
    anchor.y = prior.y+budget*.92
    for (let i=0;i<7;i++) {
      local.subVectors(ball,anchor).applyAxisAngle(root.up,-yaw)
      let best = Infinity
      for (const tri of triangles) {
        tri.closestPointToPoint(local,sample)
        const d = local.distanceToSquared(sample)
        if (d<best) {
          best=d
          nearest.copy(sample)
        }
      }
      normal.subVectors(local,nearest).normalize().applyAxisAngle(root.up,yaw)
      anchor.addScaledVector(normal,Math.sqrt(best)-radius)
      anchor.sub(prior).clampLength(0,budget).add(prior)
      anchor.y = Math.max(anchor.y,leg.sole)
    }
    glancing = true
    // Carry the recoil into the swing instead of returning immediately
    // to the impact point. Keep it independent of sub-tick redraws.
    const speed = -normal.dot(velocity)
    recoil.set(0,0,0)
    if (speed>0) deflect(recoil,speed*(1-fraction)/60,(1-fraction)/60)
  }

  function place(leg, ball, surface, heading) {
    glancing = tangent = false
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

  function sweep(out, leg, amount, age) {
    const arc = leg.sign * .043 * Math.sin(Math.PI * amount)
    out.set(anchor.x + Math.sin(direction)*amount*.39 - Math.cos(direction)*arc,
      anchor.y + amount*.28,
      anchor.z + Math.cos(direction)*amount*.39 + Math.sin(direction)*arc)
    if (glancing && age>1/60) out.addScaledVector(recoil,1-smooth((age-.029)/.097))
    return yaw + clamp(wrap(direction-yaw),-.42,.42)*amount - leg.sign*.16*amount
  }
  function deflect(out,along,seconds) {
    out.copy(normal).setY(0).normalize().multiplyScalar(-Math.min(along,12*seconds))
    out.y = Math.min(9*seconds,along)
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
    if (glancing) {
      deflect(out,along,seconds)
      out.applyAxisAngle(root.up,-root.rotation.y)
      return
    }
    const travel = Math.min(along,6*seconds)
    out.copy(normal).multiplyScalar(-travel)
    out.y = Math.max(0,out.y)+travel*.13
    out.applyAxisAngle(root.up,-root.rotation.y)
  }

  return {place,conform,sweep,withdraw}
}
