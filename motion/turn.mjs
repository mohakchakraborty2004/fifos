import { clamp, smooth, wrap } from './legs.mjs'

const {abs,exp,hypot,sin,cos} = Math

/** A change of heading and a change of travel can arrive independently.
 * Read both from B03. The support leg takes the weight while the gaze
 * leads the pivot. As the exit opens the arms drive off the outside leg. */
export function createTurn(joints,legs) {
  const height=joints.hips.position.y/.53
  const {hips,spine,chest,neck,head} = joints
  let vx=0,vz=0, look=0, ribs=0, load=0, bank=0, push=0, foot=0, spring=0
  const pressure=[0,0]
  let room=0, reaching=0, direction=0, stance=0
  function sample(p,yaw,spin,dt,reset,enabled,space,range,age,contact) {
    const {x,z}=p.vel
    const speed=hypot(x,z)
    const previous=hypot(vx,vz)
    if (reset || !enabled) {
      look=ribs=load=bank=push=foot=spring=room=reaching=direction=stance=0
      pressure.fill(0)
      vx=x
      vz=z
      return
    }
    const blend=rate=>1-exp(-rate*dt)
    const braking=dt ? clamp((previous-speed)/dt/8,0,1) : 0
    const side=dt && previous>.2 ? (x*vz-z*vx)/(dt*previous) : 0
    const across=x*cos(yaw)-z*sin(yaw)
    const forward=x*sin(yaw)+z*cos(yaw)
    const curve=clamp(side/8,-1,1)*smooth(speed/1.7)
    const intent=clamp(spin/5.5,-1,1)
    const swivel=smooth((abs(spin)-.48)/2.4)
    const strength=Math.max(swivel,abs(curve))
    // A jockey can accelerate sideways without looking away from the ball.
    const gaze=intent*.86+curve*.14
    look+=(gaze-look)*blend(31)
    ribs+=(look-ribs)*blend(16)
    spring+=(strength-spring)*blend(strength>spring ? 20 : 6)
    if (abs(intent)>.22) direction=Math.sign(intent)
    else if (abs(curve)>.32 && abs(look)<.13) direction=Math.sign(curve)
    const accepting=spring*(.34+.44*braking+.22*(1-smooth(speed/3)))
    load+=(accepting-load)*blend(accepting>load ? 23 : 8)
    const outside=legs[Number(direction>0)]
    const weight=outside.loaded ? 1 : 1-smooth((outside.target.y-outside.sole)/.065)
    foot+=(-direction*weight*load-foot)*blend(17)
    const drive=direction*spring*(1-braking)*smooth((forward+.25)/2.1)
    push+=(drive-push)*blend(14)
    bank+=(curve-bank)*blend(16)
    const hit=contact?.kind==='dribble' ? .64+.36*smooth(age/.18) : smooth(age/.25)
    room=space*hit
    reaching=space*smooth((range-1.65)/1.8)*smooth(age/.32)
    stance = spring*reaching
    // Close the step under the lower ankle. In a braking shuffle a
    // blended pair of flight poses must not suspend both boots.
    const short = 1-smooth((speed-2.6)/1.6)
    const catchStep = smooth((Math.max(spring,abs(curve))-.07)/.32)*short
    const lateral = smooth((abs(across)-.7)/1.25)
    const pivot = smooth((abs(spin)-2)/4)*(1-smooth(speed/2))
    const guide = Math.max(lateral,pivot)*reaching*(1-smooth((speed-4.1)/1.8))
    const c=cos(yaw), zFacing=sin(yaw)
    const diff=legs[1].target.y-legs[0].target.y
    for (let i=0;i<legs.length;i++) {
      const leg = legs[i]
      // Preserve locked supports. Only guide the pending swing target
      // into its lane. The leg solver owns release, travel and toe-off.
      if (guide>0) {
        const goal = leg.sign*((leg.target.x-p.pos.x)*c-(leg.target.z-p.pos.z)*zFacing)
        const move = leg.sign*guide*Math.max(0,.122+.05*pivot-goal)
        leg.target.x+=move*c
        leg.target.z-=move*zFacing
      }
      const lower = leg.sign*diff
      const sole = leg.target.y-leg.sole
      const outsideLoad = leg.sign*across>0 ? 1-lateral : 1-lateral*(1-braking)
      const plant = outsideLoad*catchStep*smooth((lower+.042)/.048)*(1-smooth((sole-.046)/.066))
      pressure[i]+=(plant-pressure[i])*blend(plant>pressure[i]?42:30)
      const w = reaching*smooth((speed-1.45)/.55)*smooth(pressure[i]/.64)
      if (w>0) {
        leg.target.y-=sole*w
        leg.pose(leg.target,leg.yaw,0,w)
      }
    }
    vx=x
    vz=z
  }

  function body() {
    // Keep the head aimed through a change in direction even when the
    // old ball position or the off-ball scan lies behind the near shoulder.
    const weight=room*smooth(spring/.72)
    const target=.72*look+.22*ribs
    const lead=wrap(target-hips.rotation.y-spine.rotation.y-chest.rotation.y-
      neck.rotation.y-head.rotation.y)
    neck.rotation.y+=weight*.39*clamp(lead,-.95,.95)
    head.rotation.y+=weight*.61*clamp(lead,-.95,.95)
    const preload=foot*.047+.019*push
    hips.position.x+=preload*reaching
    hips.position.y-=reaching*(.048*load+.012*spring)*smooth((hips.position.y-.42*height)/.15)
    hips.position.z-=reaching*.041*load
    hips.rotation.y+=reaching*(.10*push-.13*ribs)
    hips.rotation.z+=reaching*.068*foot
    spine.rotation.y+=room*.105*ribs
    chest.rotation.y+=room*.108*ribs
    const lean=room*(.13*load+.07*abs(push))
    spine.rotation.x+=lean*.6
    chest.rotation.x+=lean*.4
    neck.rotation.x-=lean*.7
    spine.rotation.z-=reaching*.118*bank
    neck.rotation.z+=reaching*.09*bank
  }

  function arm(side,sign) {
    const outside=clamp(-sign*ribs,0,1)
    const counter=room*sign*(.39*ribs-.29*push)
    const arm=joints[side+'Arm'].rotation
    const elbow=joints[side+'ForeArm'].rotation
    arm.x+=counter
    arm.z+=room*sign*(.16*load+.19*outside)
    elbow.x-=room*(.34*load+.18*outside)
    joints[side+'Shoulder'].rotation.y+=counter*.22
  }
  return {sample,body,arm,get stance(){return stance}}
}
