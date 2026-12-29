import {clamp,smooth} from './legs.mjs'

const {abs,cos,sin,PI,exp,hypot} = Math
const mix = (a,b,t) => a+(b-a)*t

// One footfall: touch down, compress, push through the toe, float and
// reach for the next contact. Columns are load, reach, and elbow drive.
// The time origin is the *start* of stance, not the top of the knee lift.
const keys = [
  [0,   .46, .96, .67],
  [.21, 1,   .65, .96],
  [.45, .57, .08, .73],
  [.66, .08,-.63, .18],
  [.82, 0,  -.96,-.31],
  [1,   .46,-.96,-.67]
]

/** Additive gait over the matched ankle paths. A short shuffle and the
 * last braking step have their own targets, still subject to the same
 * world locks, contact priority, anatomical lengths and knee limits. */
export function createStride(THREE,joints,legs) {
  const {hips,spine,chest,neck,head} = joints
  const height = hips.position.y/.53
  const point = new THREE.Vector3()
  const stop = new THREE.Vector3()
  let room=0
  let offset=0, bias=0, rhythm=0, step=0, checking=0, settle=0, landing
  let weight=0, compression=0, drive=0, balance=0, steer=0, glance=0
  let swing=0, wrist=0, breath=0, effort=0, shuffle=0, brake=0, idle=0
  let shufflePhase=0, marking=0, free=0, twist=0, rear=0, flank=0, armWeight=0

  function cadence(p,phase,delta,dt,reset,range) {
    if (reset) {
      // Individual resting side and preferred step length. Height affects
      // cadence, never the displacement or direction of the player root.
      rhythm = (p.number*.618034 + p.team*.347)%1
      bias = clamp((1.80-height)*.72+.026*cos(2*PI*rhythm),-.077,.077)
      offset = step = checking = settle = weight = compression = drive = 0
      balance = steer = glance = swing = wrist = effort = shuffle = brake = 0
      landing = undefined
      shufflePhase = phase
      armWeight=0
    }
    const space = smooth((range-6)/5)*smooth(hypot(p.vel.x,p.vel.z)/2.4)
    const tempo = smooth((hypot(p.vel.x,p.vel.z)-.8)/2)
    step += Math.max(0,delta)*tempo
    const preferred = space*.16*smooth(step/2)*sin(step*bias/.16+2*PI*rhythm)
    offset += clamp(preferred-offset,-.54*dt,.54*dt)
    return space ? (phase+offset*space+1)%1 : phase
  }

  function sample(p,s,yaw,phase,dt,reset,activity,forward,lateral,turn,decel,range,age,contact) {
    const speed = hypot(forward,lateral)
    const fast = smooth((speed-1)/7)
    const noBall = smooth((range-1.08)/1.04)
    const carry = contact?.kind==='dribble'
    const hit = carry ? smooth(age/.17) : smooth((age-.11)/.34)
    const c = cos(yaw), z = sin(yaw)
    const tick = s.tick
    let clearance = 3
    let pass = 0, best = Infinity
    const scan = (tick/60*(.34+.1*rhythm)+rhythm)%1
    const look = smooth((scan-.42)/.10)*(1-smooth((scan-.69)/.13))
    for (const q of s.players) {
      if (q.red || q.id===p.id) continue
      const x=q.pos.x-p.pos.x, y=q.pos.z-p.pos.z
      const r2=x*x+y*y
      if (r2<9) clearance=Math.min(clearance,Math.sqrt(r2))
      if (q.team!==p.team || !look || r2<9 || r2>441) continue
      const f=x*z+y*c, side=x*c-y*z
      const score=r2-6*f
      if (f>0 && score<best) {
        best=score
        pass=clamp(Math.atan2(side,f),-1,1)
      }
    }
    room = smooth((clearance-.66)/.66)
    free = noBall*room*hit
    const blend = rate=>reset ? 1 : 1-exp(-rate*dt)
    const back = smooth((-forward-.3)/1.36)
    const side = smooth((abs(lateral)-.35)/1.25)
    const poised = (1-smooth((speed-3.25)/1.4))*(1-smooth((abs(turn)-1.5)/3))
    rear = back*poised
    flank = side*poised
    shuffle += (Math.max(rear,flank)-shuffle)*blend(18)
    const check = smooth((-decel-.12)/.55)*smooth((forward-.2)/1.7)
    brake += (check-brake)*blend(check>brake ? 16 : 6)
    steer += (clamp(turn*.17,-1,1)*smooth(speed/2)-steer)*blend(18)
    effort += (fast-effort)*blend(9)
    idle = 1-activity
    breath = sin(2*PI*(tick/60*(.29+rhythm*.05)+rhythm))
    glance += (look*pass-glance)*blend(11)

    // The leading leg steps out. The following foot closes the gap without
    // crossing. Use a short double-support transfer while travelling back.
    const orient = age<=1/60 ? 0 : smooth((clearance-.72)/.28)*(carry ? smooth(age/.088) : hit)*(1-smooth((abs(turn)-1)/2))
    if (shuffle<.06) shufflePhase=abs(lateral)>.42 ? (lateral>0 ? .43 : .93) : phase
    else shufflePhase=(shufflePhase+dt*speed/(1.59-.36*flank))%1
    marking = orient*(shuffle+flank*(smooth(shuffle/.80)-shuffle))
    if (marking>.001) {
      for (const leg of legs) {
        const u=(shufflePhase+(leg.sign<0 ? .5 : 0))%1
        const stance=.36-.15*flank
        const rise=clamp((u-stance)/(1-stance),0,1)
        const arc=sin(PI*rise)**2
        const t=(.5*stance-u+smooth(rise)) / Math.max(1.1,speed/(1.59-.36*flank))
        const lane=leg.sign*(.162+.09*flank+.02*arc)
        const across=lane+clamp(lateral*t,-.14,.14)
        const along=clamp(forward*t,-.22,.22)+leg.sign*.086*flank
        point.set(p.pos.x+c*across+z*along,leg.sole+(.079+.04*flank)*arc,p.pos.z-z*across+c*along)
        leg.pose(point,yaw+leg.sign*.18,.12*arc,marking)
      }
    }

    // Estimate stopping distance from the observed loss of speed. Catch
    // the weight on the forward foot, then bring the trailing foot under
    // the hip. Never chase a corrected stopping point with a loaded foot.
    if (!landing && check>.55 && abs(lateral)<.28 && speed<3.35 && free>.85 && abs(turn)<1 && shuffle<.1) {
      const lead = legs[0].target.y-legs[1].target.y
      landing = lead>0 ? legs[0] : legs[1]
      const distance = clamp(speed*speed/Math.max(8,-20*decel),.12,.65)
      stop.set(p.pos.x+z*distance,0,p.pos.z+c*distance)
      checking = tick
    }
    if (landing && (abs(lateral)>.42 || forward<-.1 || speed>3.6 || abs(turn)>2 || free<.4 || tick-checking>33)) landing=undefined
    settle += (Number(!!landing)-settle)*blend(14)
    if (landing) for (const leg of legs) {
      const first=leg===landing
      const t=clamp((tick-checking-(first ? 0 : 6))/(first ? 6 : 9),0,1)
      const lane=leg.sign*.145, along=first ? .10 : -.105
      point.set(stop.x+c*lane+z*along,leg.sole,stop.z-z*lane+c*along)
      leg.pose(point,yaw+leg.sign*.1,0,smooth(t))
      if (!first) leg.target.y+=.076*sin(PI*t)
    }

    const u=(phase*2)%1, sign=phase<.5 ? 1 : -1
    let i=1
    while (keys[i][0]<u) i++
    const a=keys[i-1], b=keys[i], f=smooth((u-a[0])/(b[0]-a[0]))
    const load=mix(a[1],b[1],f)
    const reach=sign*mix(a[2],b[2],f)
    const pump=sign*mix(a[3],b[3],f)
    const [left,right]=legs
    const support=clamp((right.target.y-left.target.y)/.077,-1,1)
    const split=clamp(((left.target.x-right.target.x)*z+(left.target.z-right.target.z)*c)/.46,-1,1)
    const moving = activity*(1-.59*settle)
    const aimed = clamp(forward/1.5,-1,1)
    const active = carry && age<.55 && forward>3
    const lead = mix(reach*aimed,split,active ? .91 : .38)
    const cycle = mix(pump*aimed,split,active ? .86 : .33)
    const force = mix(load,abs(support),active ? .72 : .16)
    drive += (moving*lead-drive)*blend(31)
    swing += (moving*cycle-swing)*blend(33)
    wrist += (swing-wrist)*blend(14)
    const acceptance = .68*support+.32*sign*load
    weight += (moving*acceptance-weight)*blend(26)
    compression += (moving*force-compression)*blend(24)
    balance = Math.max(room*free,smooth((clearance-.66)/.38)*shuffle*(carry ? 1 : hit))
    const steady = smooth((p.balance-.52)/.36)*(1-smooth(p.recovery/.14))
    const natural = carry ? .65+.35*hit : hit
    armWeight += (room*natural*steady-armWeight)*blend(18)
    armWeight = Math.min(armWeight,room,Math.max(noBall,shuffle,fast)* (carry ? 1 : hit))
    twist = .11*drive + .073*steer
  }

  function body() {
    const shift = .038*weight+.026*idle*breath
    const drop = .028*effort*abs(steer)+(.044+.044*brake)*compression+.087*shuffle+.046*settle
    const lean = .15*shuffle+.095*brake+.064*effort
    const roll = -.14*steer+.042*weight
    hips.position.x += balance*shift
    hips.position.z -= balance*(.061*brake+.028*settle)
    hips.position.y -= balance*drop
    hips.rotation.y += balance*(-twist+.21*steer)
    hips.rotation.z += balance*(.045*weight-.06*steer)
    spine.rotation.x += balance*(.57*lean+.018*breath)
    chest.rotation.x += balance*(.43*lean-.024*breath)
    spine.rotation.y += balance*(twist-.08*steer)
    chest.rotation.y += balance*(.71*twist-.04*steer)
    spine.rotation.z += balance*.64*roll
    chest.rotation.z += balance*.36*roll
    neck.rotation.z -= balance*(roll+.04*weight)
    head.rotation.x -= balance*.76*lean
    const track = balance*(glance*.68+.21*steer-.71*twist)
    neck.rotation.y += .4*track
    head.rotation.y += .6*track
  }

  function arm(side,sign) {
    const shoulder=joints[side+'Shoulder'].rotation
    const arm=joints[side+'Arm'].rotation
    const elbow=joints[side+'ForeArm'].rotation
    const hand=joints[side+'Hand'].rotation
    const timing=sign*swing
    const lag=sign*(swing-wrist)
    const offset=sign*(rhythm-.5)
    const counter=sign*(.26*steer+.24*weight*shuffle)
    const pump=timing*(.5+.32*effort+.09*offset)
    const flex=.46+.64*effort+.75*shuffle+.24*brake+.1*settle
    const pitch=.11-.23*shuffle-.10*brake+pump+counter+.056*offset+.045*breath*idle
    const open=.16+.08*effort+.23*shuffle+.19*brake+.14*abs(steer)
    const w=armWeight*.88
    shoulder.y=mix(shoulder.y,sign*(pump*.19+.08*lag),w)
    shoulder.z+=w*sign*(.022*breath+.086*shuffle)
    arm.x=mix(arm.x,pitch,w)
    arm.z=mix(arm.z,sign*(open+.086*timing+.036*offset*(1-idle)),w)
    arm.y=mix(arm.y,sign*(-.12-.13*effort+.1*timing),w)
    elbow.x=clamp(mix(elbow.x,-flex+.32*timing-.16*lag+.07*offset,w),-2.28,-.19)
    elbow.z+=w*sign*(-.17-.14*shuffle)
    hand.x+=w*(.27*lag-.08*timing+.04*breath)
    hand.z+=w*sign*(.14*lag-.095)
  }
  return {cadence,sample,body,arm,get room(){return room}, get marking(){return marking}, get stepping() {return (shuffle>.18 && (flank>.2 || rear>.2)) || settle>.035}}
}
