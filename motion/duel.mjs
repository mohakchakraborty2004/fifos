import { clamp, smooth } from './legs.mjs'

const { abs, sin, cos, hypot, exp, sign } = Math

// Original additive poses over the distance-matched stride. Local +X is
// anatomical left. Mirror around the chosen lead side, including arm roles.
// Columns: phase, sink and transfer (m), forward lean, bank, pelvis yaw,
// ribcage yaw, gaze lead and downward glance, then lead and opposite arm
// triples (swing, spread, extra elbow flexion). All angles in radians.
const receipt = [
  [0,    0,    0,     0,    0,    0,    0,    0,   0,    0,   0,   0,    0,   0,   0],
  [.32, .032,-.025, .09,  .04,  .11, -.23,  .09, .11, .26, .24, .33, -.29, .33, .38], // open
  [.55, .067,-.047, .17,  .09,  .16, -.35,  .13, .22, .47, .36, .51, -.42, .47, .32], // cushion
  [.76, .043,-.014, .12, -.04, -.04,  .19, -.22, .08,-.13, .24, .30,  .22, .35, .39], // release
  [1,    0,    0,     0,    0,    0,    0,    0,   0,    0,   0,   0,    0,   0,   0]
]
const cut = [
  [0,    .01,  0,   .04,  .04, -.03,  .11, .22, .04,  .08, .11, .12, -.10, .09, .18],
  [.28, .094,-.067, .19,  .12, -.21,  .41, .32, .09,  .54, .38, .36, -.55, .52, .45], // outside plant
  [.52, .071, .018, .22, -.26,  .17, -.26, .25, .02,  .33, .20, .52, -.29, .67, .23], // redirect
  [.74, .027, .048, .11, -.17,  .13, -.34, .13,-.04, -.43, .14, .43,  .43, .29, .30], // toe-off
  [1,    0,    0,     0,    0,    0,    0,   0,   0,     0,   0,   0,    0,   0,   0]
]
const jockey = [
  [0,   .092, .039, .22, -.09, -.22, .32, -.05, .06, -.46, .54, .39, .24, .41, .36], // low stance
  [.46, .059,-.012, .15,  .02, -.09, .16,  .02, .04, -.16, .37, .49, .03, .57, .33], // shuffle
  [.76, .083,-.043, .20,  .11,  .17,-.29,  .10, .09,  .33, .46, .30,-.40, .49, .43], // drop step
  [1,   .092, .039, .22, -.09, -.22, .32, -.05, .06, -.46, .54, .39, .24, .41, .36]
]
const challenge = [
  [0,   .046, .01,  .13, -.04, .08,-.14,  .09, .08, .19, .23, .26,-.22, .38, .24],
  [.23, .119, .062, .37, -.23, .23,-.47,  .21, .19, .63, .54, .23,-.61, .57, .29], // reach
  [.47, .101, .025, .28, -.17, .11,-.27, -.10, .14, .34, .67, .30,-.32, .70, .25], // catch weight
  [.72, .038,-.038, .09,  .08,-.16, .32, -.23, .02,-.39, .21, .65, .42, .27, .32], // recover
  [1,    0,    0,     0,    0,    0,   0,    0,   0,   0,   0,   0,   0,   0,   0]
]

/** Per-athlete phase selection. Only observed world samples advance the curves.
 * Feet retain their world targets. The leg solver sees the displaced sockets. */
export function createDuel(joints, legs) {
  const values = new Float64Array(14), goal = values.slice()
  let shield = 0, crowd = 0, nearSide = 0, front = 0
  let counter = 0, lunge = 0
  let compress = 0, catchStep = 0, recoil = 0, support = 0
  let total, cutStart, cutSide, depth, plant, readyUntil, foot, receiveAt, mark
  const { hips, spine, chest, neck, head } = joints

  function layer(keys, phase, side, weight) {
    if (!(weight > 0) || phase > 1) return
    let i = 1
    while (keys[i][0] < phase) i++
    const a = keys[i-1], b = keys[i]
    const f = smooth((phase-a[0])/(b[0]-a[0]))
    total += weight
    for (let k=0;k<14;k++) {
      const col = side < 0 && k>=8 ? (k<11 ? k+4 : k-2) : k+1
      const mirror = k===1 || (k>=3 && k<=6) ? side : 1
      goal[k] += weight*mirror*(a[col]+f*(b[col]-a[col]))
    }
  }

  function sample(p,s,yaw,dt,reset,forward,lateral,spin,phase,ahead,across,contact,age,signKick) {
    if (reset) {
      cutStart = readyUntil = receiveAt = -Infinity
      cutSide = mark = foot = 1
      shield = crowd = nearSide = front = 0
      counter = lunge = 0
      compress = catchStep = recoil = support = 0
      values.fill(0)
    }
    total = 0
    goal.fill(0)
    const tick = s.tick
    const speed = hypot(forward,lateral)
    const range = hypot(ahead,across)
    const ball = s.ball
    const closing = forward-ball.vel.x*sin(yaw)-ball.vel.z*cos(yaw)
    const crossing = ball.vel.x*cos(yaw)-ball.vel.z*sin(yaw)-lateral
    const eta = (ahead-.57)/Math.max(.1,closing)
    const offset = across + eta*crossing
    const miss = contact?.kind==='tackle' && contact.missed
    const contest = miss || contact?.kind==='tackle' || contact?.kind==='shoulder'
    const recovery = contest ? 1-smooth((age-.19)/.29) : 0
    if (contest) layer(challenge,age/(miss ? .49 : .36),contact.side,miss ? 1 : .68)
    // Open to an approaching pass. A ball rolling away cannot trigger the
    // impact or release keys. Only a dated touch advances through those.
    if (closing>3 && eta>=0 && eta<.29 && abs(offset)<.72 && ball.pos.y<.56) {
      foot = abs(offset)>.025 ? sign(offset) : legs[0].target.y>legs[1].target.y ? 1 : -1
      readyUntil = tick+5
      layer(receipt,.54*(1-eta/.29),foot,1-recovery)
    }
    if (tick===contact?.tick && tick<=readyUntil && (contact.kind==='dribble' || contact.kind==='control')) {
      receiveAt = tick
      foot = signKick
      readyUntil = -Infinity
    }
    layer(receipt,.55+.45*(tick-receiveAt)/16,foot,1-recovery)

    // Start the plant on the observed heading change. Hold the weight
    // acceptance key until the outside sole lands or the next half-step.
    const turning = abs(spin)>1.65 && speed>1.3
    if (turning && (tick-cutStart>26 || (cutSide*spin<0 && tick-cutStart>6))) {
      cutStart = tick
      cutSide = sign(spin)
      depth = .36
      plant = 0
    }
    const elapsed = tick-cutStart
    if (elapsed<30) {
      const outside = legs[Number(cutSide>0)]
      if (!plant && (outside.target.y<=outside.sole+.008 || elapsed>=10)) plant = tick
      const angle = abs(Math.atan2(lateral,forward))
      depth = Math.max(depth,.43+.57*smooth(angle/1.82))
      const u = plant ? .28+.72*(tick-plant)/18 : .28*smooth(elapsed/6)
      layer(cut,u,cutSide,depth*(1-recovery))
    }

    // Use possession and lateral/backward travel, without reading commands.
    // Keep the marking side through centre so the arms do not swap every tick.
    const defending = s.possession!=null && s.possession!==p.team
    const shuffle = smooth((abs(lateral)-.35)/1.65)+smooth((-forward-.3)/1.6)
    const guard = smooth((5.5-range)/2.4)*smooth((4.8-speed)/2.1)*smooth((ahead+.65)/1.4)
    if (abs(across)>.28) mark = sign(across)
    layer(jockey,(phase+(mark<0 ? .5 : 0))%1,mark,guard*(1-recovery)*
      (defending ? 1 : s.possession==null ? .58*clamp(shuffle,0,1) : 0))

    // Anticipate body contact from the closing velocity. Draw the near
    // elbow back against a frontal challenge, forward against a rear one.
    let risk = 0, lateralRisk = 0, frontalRisk = 0
    for (const q of s.players) {
      if (q.team===p.team || q.red) continue
      const x = q.pos.x-p.pos.x, z = q.pos.z-p.pos.z
      const range = hypot(x,z)
      if (range > 1.65) continue
      const path = hypot(x+.085*((q.vel?.x ?? 0)-p.vel.x),z+.085*((q.vel?.z ?? 0)-p.vel.z))
      const weight = smooth((1.65-range)/.62)*smooth((1.33-Math.min(path,range))/.61)
      if (weight <= risk) continue
      risk = weight
      lateralRisk = clamp((x*cos(yaw)-z*sin(yaw))/.35,-1,1)
      frontalRisk = clamp((x*sin(yaw)+z*cos(yaw))/.32,-1,1)
    }
    const fade = 1-exp(-22*dt)
    crowd += (risk-crowd)*fade
    nearSide += (lateralRisk-nearSide)*fade
    front += (frontalRisk-front)*fade
    shield += (smooth(-front)*smooth(1.5-speed)-shield)*fade
    // Loading depends on force relative to travel. Driving into a push
    // calls for a low brace, while being propelled from behind calls for
    // a catch step. Neither is evidence of a future tackle.
    const impact = p.impact
    const ageTicks = impact ? tick-impact.tick : -1
    let brace = 0, catchWeight = 0, resist = 0
    if (ageTicks>=0 && ageTicks<impact.durationTicks) {
      const fore = impact.dx*sin(yaw)+impact.dz*cos(yaw)
      const force = smooth(impact.strength/.37)*smooth((ageTicks+1)/3)
      const remaining = smooth((impact.durationTicks-ageTicks)/5)
      const owns = s.possession===p.team || s.lastTouch?.playerId===p.id
      if (impact.kind==='pressure') {
        brace = force*smooth(-fore)*smooth(forward/1.05)*remaining
      } else if (impact.kind==='stumble') {
        const recover = smooth((impact.durationTicks-ageTicks)/(5+6*p.balance))
        catchWeight = force*smooth(fore)*recover*(owns ? 1 : .68)
        resist = force*smooth(-fore)*remaining*(1-.42*p.balance)
      }
      const loaded = clamp((legs[1].target.y-legs[0].target.y)/.047,-1,1)
      support += (loaded-support)*fade
    }
    // Balance a running turn and a wide one-foot reach with bent elbows
    // and opposing shoulder roll. Fold the arms back in traffic.
    const span = legs[0].target.distanceTo(legs[1].target)
    const reaching = smooth((span-.48)/.39)*smooth((1.45-range)/.62)
    const running = smooth((speed-1.6)/2.8)
    counter += ((running*(.68+.32*smooth(abs(spin)/5)))*(1-crowd)-counter)*fade
    lunge += (reaching*(1-.28*crowd)-lunge)*fade
    compress += (brace-compress)*(1-exp(-28*dt))
    catchStep += (catchWeight-catchStep)*fade
    recoil += (resist-recoil)*fade
    const scale = 1/Math.max(1,total)
    for (let i=0;i<values.length;i++) values[i] += (goal[i]*scale-values[i])*fade
  }

  function body() {
    const [sink,shift,lean,bank,pelvis,ribs,lead,down] = values
    hips.position.y -= sink+.108*compress+.038*recoil-.035*catchStep
    hips.position.z -= .078*compress+.025*recoil
    hips.position.x += support*(.053*compress+.043*catchStep+.026*recoil)
    const pitch = .29*compress+.37*catchStep-.21*recoil+.19*lunge
    spine.rotation.x += .63*pitch
    chest.rotation.x += .37*pitch
    chest.rotation.z -= support*(.18*catchStep-.11*recoil)
    neck.rotation.x -= pitch*.45
    head.rotation.x += .17*recoil-.38*pitch
    hips.position.x += shift
    hips.rotation.y += pelvis
    spine.rotation.x += .57*lean - .19*front*crowd
    spine.rotation.z += .19*nearSide*crowd
    chest.rotation.x += .43*lean
    spine.rotation.z += .63*bank
    chest.rotation.z += .37*bank
    spine.rotation.y += .42*ribs
    chest.rotation.y += .58*ribs
    // Counter the ribs at the neck to keep the visual horizon steady.
    const track = lead-pelvis-ribs
    neck.rotation.y += .44*track
    head.rotation.y += .56*track
    neck.rotation.x -= .46*lean
    head.rotation.x += down-.48*lean
    neck.rotation.z -= .45*bank
    head.rotation.z -= .46*bank
  }

  function arm(side,sign) {
    const i = sign>0 ? 8 : 11
    const swing = values[i], open = values[i+1], curl = values[i+2]
    const shoulder = joints[side+'Shoulder'].rotation
    shoulder.y += sign*swing*.26
    shoulder.z += sign*open*.23
    const arm = joints[side+'Arm'].rotation
    arm.x += swing
    arm.z = sign*Math.min(1.48,arm.z*sign+open)
    arm.y -= sign*open*.28
    const elbow = joints[side+'ForeArm'].rotation
    elbow.x = Math.max(-2.28,elbow.x-curl)
    joints[side+'Hand'].rotation.x += .28*curl
    const fold = crowd*smooth(.75+sign*nearSide)
    arm.x += (.21+.66*front-arm.x)*fold
    arm.z += (sign*(.29+.48*shield)-arm.z)*fold
    elbow.x += (-1.32-elbow.x)*fold
    const free = .5-.5*support*sign
    arm.x += .16*compress - (.22+.38*free)*catchStep + .19*recoil
    arm.z = sign*Math.min(1.48,sign*arm.z+free*(.24*catchStep+.12*recoil)+.11*counter+.28*lunge*(1-fold))
    elbow.x = Math.max(-2.28,elbow.x-(.18*compress+.38*recoil+.23*catchStep)*free
      -.42*counter-.71*lunge*(1-fold))
  }
  // Keep the braced socket offsets while the slide takes over the legs.
  function transfer(u,reset) {
    if (reset) compress = 0
    const load = compress*(1-smooth(u/.15))
    hips.position.y -= .108*load
    hips.position.z -= .078*load
    hips.position.x += support*.053*load
    return load
  }
  return {sample,body,arm,transfer}
}

// Retain the upper chain's incoming angular velocity for the first part of
// the weight transfer. Ground bends and hand bracing are applied afterwards,
// so the challenge still starts at the authoritative tick.
export function createRelease(THREE,joints) {
  const links = ['spine','chest','neck','head']
  for (const side of ['left','right']) {
    for (const bone of ['Shoulder','Arm','ForeArm','Hand']) links.push(side+bone)
  }
  const chain = links.map(name=>({
    pose:joints[name].quaternion, last:new THREE.Quaternion(), delta:new THREE.Quaternion()
  }))
  const q = new THREE.Quaternion()
  let armed = false
  return function release(impact,tick,reset) {
    if (reset) armed = false
    const down = impact?.kind==='slide' || impact?.kind==='fall'
    if (!down) {
      for (const {pose,last,delta} of chain) {
        if (armed) delta.copy(last).invert().multiply(pose)
        else delta.identity()
        last.copy(pose)
      }
      armed = true
    } else if (armed) {
      const elapsed = tick-impact.tick+1
      const u = clamp(elapsed/7,0,1)
      if (u===1) { armed = false; return }
      for (const {pose,last,delta} of chain) {
        q.identity().slerp(delta,elapsed/(1+2*u)).premultiply(last)
        pose.slerp(q,1-smooth(u))
      }
    }
  }
}
