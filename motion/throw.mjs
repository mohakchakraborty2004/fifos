import { clamp } from './legs.mjs'

// Only the Three.js operations used by the release solve. The runtime
// provides Three through the scene, without bundled TypeScript declarations.
/**
 * @typedef {import('../contracts/index.mjs').V3} V3
 * @typedef {import('../contracts/index.mjs').Ball} Ball
 * @typedef {'left'|'right'} Side
 * @typedef {V3 & {
 *   set(x:number,y:number,z:number):Vector, copy(v:V3):Vector,
 *   add(v:V3):Vector, multiplyScalar(scale:number):Vector, addScaledVector(v:V3,scale:number):Vector,
 *   subVectors(a:V3,b:V3):Vector, applyQuaternion(q:Rotation):Vector,
 *   distanceTo(v:V3):number, distanceToSquared(v:V3):number,
 *   cross(v:V3):Vector, dot(v:V3):number, lengthSq():number, length():number,
 *   normalize():Vector, clampLength(min:number,max:number):Vector, lerp(v:V3,t:number):Vector
 * }} Vector
 * @typedef {{
 *   copy(q:Rotation):Rotation, invert():Rotation, angleTo(q:Rotation):number,
 *   multiply(q:Rotation):Rotation, premultiply(q:Rotation):Rotation,
 *   slerpQuaternions(a:Rotation,b:Rotation,t:number):Rotation,
 *   setFromUnitVectors(a:Vector,b:Vector):Rotation, setFromAxisAngle(axis:Vector,a:number):Rotation,
 *   rotateTowards(q:Rotation,angle:number):Rotation
 * }} Rotation
 * @typedef {{
 *   quaternion:Rotation, parent:{getWorldQuaternion(q:Rotation):Rotation},
 *   getWorldQuaternion(q:Rotation):Rotation, getWorldPosition(v:Vector):Vector,
 *   localToWorld(v:Vector):Vector, worldToLocal(v:Vector):Vector
 * }} Joint
 * @typedef {{points:Vector[],cuff:{rest:Vector,weight:number,point:Vector}[]}} Pad
 * @typedef {{node:Joint,base:Rotation,shown:Rotation}} BonePose
 * @typedef {{tick:number,kind:string,fraction:number}} ContactTiming
 */

// A network release can arrive while the keeper still follows an older
// position cursor. Keep the displayed arm path continuous through the
// selection change. Never feed these rotations into the next IK solve.
/**
 * @param {{Vector3:new()=>Vector, Quaternion:new()=>Rotation}} THREE
 * @param {Record<string,Joint>} joints
 * @param {number} height
 * @param {(side:Side)=>Pad} pads
 */
export function createThrowGuide(THREE,joints,height,pads) {
  /** @typedef {ReturnType<typeof capture>} Arm */
  /** @type {Arm[]|undefined} */
  let arms
  const lastBall = new THREE.Vector3()
  const palm = new THREE.Vector3(), local = new THREE.Vector3()
  const armOrigin = new THREE.Vector3(), axis = new THREE.Vector3()
  const sweep = new THREE.Vector3(), normal = new THREE.Vector3(), offset = new THREE.Vector3()
  const inverse = new THREE.Quaternion(), turn = new THREE.Quaternion()
  const basis = new THREE.Quaternion(), identity = new THREE.Quaternion()

  /** @param {Side} side */
  function capture(side) {
    return {side,hand:joints[side+'Hand'],center:new THREE.Vector3(),
      pivot:new THREE.Vector3(),basis:new THREE.Quaternion(),
      bones:['Arm','ForeArm','Hand'].map(part=>({
        node:joints[side+part],base:new THREE.Quaternion(),shown:new THREE.Quaternion()
      }))}
  }

  function restore() {
    if (arms) for (const {bones} of arms) for (const bone of bones)
      bone.node.quaternion.copy(bone.base)
  }

  /** @param {BonePose[]} bones @param {number} weight */
  function blend(bones,weight) {
    for (const {node,shown,base} of bones) node.quaternion.slerpQuaternions(shown,base,weight)
  }

  // Keeping the previous local arm angles during a large torso correction
  // can swing the palm far across the field. Measure that displacement first,
  // then carry the old reach direction into the new shoulder frame. The
  // elbow and wrist remain local, and the IK solution itself stays intact.
  /** @param {Arm} arm */
  function transport(arm) {
    offset.subVectors(arm.center,arm.pivot)
      .applyQuaternion(inverse.copy(arm.basis).invert()).applyQuaternion(basis).add(armOrigin)
    const weight=clamp((offset.distanceTo(arm.center)-.18)/.19,0,1)
    if (!weight) return
    normal.subVectors(arm.center,arm.pivot).normalize()
    offset.subVectors(arm.center,armOrigin).normalize()
    turn.setFromUnitVectors(normal,offset)
    inverse.copy(basis).invert().multiply(turn).multiply(arm.basis)
    arm.bones[0].shown.premultiply(turn.slerpQuaternions(identity,inverse,weight))
  }

  // Prefer a short path back to IK. Reject a shorter path that would
  // pass through the ball as the predicted and confirmed poses meet.
  /** @param {Arm} arm @param {Pad} pad @param {Ball} ball @param {number} elapsed */
  function follow({hand,bones,center},{points,cuff},ball,elapsed) {
    let cost=Infinity, weight=1
    let maxTurn=0
    for (const {shown,base} of bones) maxTurn=Math.max(maxTurn,shown.angleTo(base))
    const limit=Math.min(1,.50*elapsed/Math.max(.001,maxTurn))
    const slices=16
    for (let i=elapsed ? slices : 0;i>=0;i--) {
      const w=i*limit/slices
      blend(bones,w)
      hand.localToWorld(palm.set(0,-height*.046,0))
      const excess = Math.max(0,center.distanceTo(palm)-.143*elapsed)
      let gap=.116
      if (palm.distanceTo(ball.pos)<.38) {
        hand.worldToLocal(local.copy(ball.pos))
        for (const pt of points) gap=Math.min(gap,pt.distanceTo(local))
      }
      const error = excess + Math.max(0,.110-gap)*2 + .025*(1-w)
      if (error<cost) { cost=error; weight=w }
      if (!error) break
    }
    // Beyond the throw lane, always make some progress. A large
    // shoulder difference at a high refresh rate can exceed one grid
    // interval even in a slow step, otherwise stranding the old pose.
    if (center.distanceTo(ball.pos)>.6) weight=Math.max(weight,Math.min(limit,.02*elapsed))
    blend(bones,weight)
    hand.localToWorld(palm.set(0,-height*.046,0))
    if (palm.distanceTo(ball.pos)>=.38 || (!elapsed && center.distanceToSquared(palm)<=1e-10)) return

    // Open the arm about the shoulder if the ball still crosses a pad.
    // Include up to 83 mm along the observed exit velocity for a ball
    // advancing between held player samples. This only tests clearance.
    const arm = bones[0].node
    for (let n=0;n<5;n++) {
      hand.worldToLocal(local.copy(ball.pos))
      hand.getWorldQuaternion(inverse).invert()
      sweep.copy(ball.vel).applyQuaternion(inverse).clampLength(0,5).multiplyScalar(1/60)
      const lengthSq=sweep.lengthSq() || 1
      let distance=.121, closest
      for (const pt of points) {
        offset.subVectors(pt,local)
        const u=clamp(offset.dot(sweep)/lengthSq,0,1)
        const d=offset.addScaledVector(sweep,-u).length()
        if (d<distance) { distance=d; closest=pt; normal.copy(offset) }
      }
      // The seam between forearm and glove follows both bones. Test it
      // against the displayed ball in wrist space with B10's skin weights.
      turn.copy(hand.quaternion).invert()
      for (const {rest,weight,point} of cuff) {
        point.copy(rest).applyQuaternion(turn).lerp(rest,weight)
        const d=offset.subVectors(point,local).length()
        if (d<distance) { distance=d; closest=point; normal.copy(offset) }
      }
      if (!closest) break
      normal.applyQuaternion(inverse.invert()).normalize()
      hand.localToWorld(offset.copy(closest))
      axis.subVectors(offset,armOrigin).normalize().cross(normal)
      const leverage=axis.length()
      if (leverage<.001) break
      axis.normalize().applyQuaternion(arm.parent.getWorldQuaternion(inverse).invert())
      const angle=Math.min(.10,(.124-distance)/(.48*leverage))
      arm.quaternion.premultiply(turn.setFromAxisAngle(axis,angle))
    }
  }

  /**
   * @param {boolean} active
   * @param {boolean} linked
   * @param {ContactTiming|null|undefined} contact
   * @param {Pick<import('../contracts/index.mjs').State,'tick'|'ball'>} s
   * @param {number|undefined} fraction
   * @param {number} elapsed
   */
  function update(active,linked,contact,s,fraction,elapsed) {
    const {tick,ball}=s
    const release=contact?.kind==='throw' && tick-contact.tick<30
    if (!active || !(release || ball.heldBy)) {
      arms=undefined
      return
    }
    const after=release && (tick!==contact.tick || (fraction!==undefined && fraction>contact.fraction))
    const continuous=arms && linked && after
    arms ??= [capture('left'),capture('right')]
    // A held player can still see the ball move. Use only its displayed
    // travel and never consume this interval twice on a repeated draw.
    const speed=Math.hypot(ball.vel.x,ball.vel.y,ball.vel.z)
    const travel=lastBall.distanceTo(ball.pos)*60/Math.max(speed,8)
    lastBall.copy(ball.pos)
    for (const arm of arms) {
      for (const bone of arm.bones) bone.base.copy(bone.node.quaternion)
      const shoulder=arm.bones[0].node
      shoulder.parent.getWorldQuaternion(basis)
      shoulder.getWorldPosition(armOrigin)
      if (continuous) transport(arm)
      arm.pivot.copy(armOrigin)
      arm.basis.copy(basis)
      if (continuous) follow(arm,pads(arm.side),ball,Math.max(elapsed,Math.min(1,travel)))
      arm.hand.localToWorld(arm.center.set(0,-height*.046,0))
      for (const bone of arm.bones) bone.shown.copy(bone.node.quaternion)
    }
  }

  return {update,restore}
}
