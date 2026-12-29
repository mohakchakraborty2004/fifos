import {supporterArt} from './supporter-art.mjs'

// A curved jersey, two legs, a head and articulated pairs of upper arms,
// forearms and hands. Limb endpoints are in seat space, with the narrow
// cross sections facing the viewer even at oblique angles.
export function supporterRig(T, uniforms, compact) {
  const pos = [], uv = [], indices = []
  function strip(part, side, count) {
    for (let i=0;i<=count;i++) {
      const u = i/count, x = 2*u-1
      const a = pos.length/3
      for (const v of [0,1]) {
        pos.push(x,part,side)
        uv.push(u,v)
      }
      if (i) indices.push(a-2,a-1,a,a,a-1,a+1)
    }
  }
  strip(0,0,compact ? 2 : 4)
  strip(1,0,1)
  for (const side of [-1,1]) strip(2,side,1)
  for (const side of [-1,1]) strip(3,side,1)
  const distantCount = indices.length
  if (!compact) for (const side of [-1,1]) {
    strip(4,side,1)
    strip(5,side,1)
  }
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position',new T.Float32BufferAttribute(pos,3))
  geometry.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
  geometry.setIndex(indices)
  geometry.boundingSphere = new T.Sphere(new T.Vector3(0,1,0),1.35)
  const atlas = supporterArt(T)
  const distant = {value:compact}
  const material = new T.ShaderMaterial({
    defines: compact ? {COMPACT:1} : {},
    uniforms: {...uniforms, distant, atlas:{value:atlas}}, side:T.DoubleSide,
    vertexShader: `
      uniform bool distant;
      uniform float seconds, opening, gaspAge, goalAge, scoringTeam;
      varying vec3 tint;
      varying vec2 coord;
      void main() {
        vec3 seat = instanceMatrix[3].xyz;
        // Seed by seat, never by packed instance index. Repacks, seeks and
        // repeated frames preserve the identity and pose of every person.
        float seed = fract(dot(seat, vec3(7.172,5.17,15.375)));
        vec4 traits = fract(seed * vec4(17.31,23.71,37.13,71.93));
        vec4 style = fract(seed * vec4(83.2,47.79,11.38,29.13));
        float phase = 6.283 * seed;
        float delay = .24 * traits.x + .12 * sin(.21*seat.x + .26*seat.z) + .13;
        float goal = goalAge - delay;
        float gasp = gaspAge - delay;
        float away = step(59.,seat.x);
        float win = 1. - abs(away-scoringTeam);
        float cheer = win * smoothstep(0.,.21,goal) * (1.-smoothstep(2.2,4.5,goal));
        float regret = (1.-win) * smoothstep(0.,.32,goal) * (1.-smoothstep(.45,1.3+traits.y,goal));
        float shock = max(smoothstep(0.,.16,gasp) * (1.-smoothstep(.16,.88,gasp)),regret);
        float beat = seconds*(6.2 + traits.w*5.) + phase;
        float sway = sin(seconds*(1.55 + style.z*1.6) + 2.*phase);
        float excitement = smoothstep(.1,.94,traits.y);
        float tension = max(opening,1.-smoothstep(-.1,.35,goal));
        float anticipation = smoothstep(.05,.9,tension*(.6 + traits.x));
        float standing = max(smoothstep(.78,.97,style.w),
          max(.83*anticipation*traits.w, max(.47*shock*style.x,cheer*(.5+.5*excitement))));
        float bounce = cheer*excitement*.14*max(0.,sin(beat));
        float hips = .48+.38*standing+bounce-.051*regret*traits.x;
        float bend = .035 + .105*anticipation + (.16*style.w-.07)*shock + .07*(traits.z-.5);
        vec3 top = vec3(.13*(traits.x-.5)+(.019+.039*cheer)*sway,
          hips+.53+.015*sin(beat*.41), bend);
        float width = .183+.034*style.z;

        mat4 pose = modelViewMatrix * instanceMatrix;
        vec3 eye = normalize(-pose[3].xyz);
        vec3 across = normalize(vec3(eye.z,0.,-eye.x));
        vec3 up = cross(eye,across);
        float scale = length(pose[0].xyz);
        float yaw = dot(pose[0].xyz,eye) / scale;
        float part = position.y, side = position.z, edge = position.x;
        vec3 cloth = instanceColor;
        vec3 skin = mix(vec3(.19,.132,.115),vec3(1.,1.,.99),style.y);
        float tile;
        vec2 st = uv;
        vec3 p;
        if (part == 0.) {
          // A shallow elliptical chest with rounded shoulder and waist.
          float a = edge*1.55;
          vec3 point = mix(top,vec3(0.,hips-.055,0.),uv.y);
          point.x += sin(a)*width*(1.1-.22*uv.y);
          point.z += cos(a)*.144;
          p = (pose*vec4(point,1.)).xyz;
          tile = 48. + floor(12.*traits.z);
          tint = cloth * (.98-.39*uv.y-.22*edge*edge);
        } else if (part == 1.) {
          float turn = yaw + .27*(traits.w-.5) + .12*sway;
          float profile = step(.36,abs(turn)) + step(.79,abs(turn));
          tile = floor(style.x*16.) + profile*16.;
          if (turn > 0.) st.x = 1.-st.x;
          vec3 head = top + vec3(.016*sway,.104-.055*regret*traits.z,.042+.47*bend);
          float tilt = .24*(style.w-.5) + .06*sway + regret*.15*(traits.z-.5);
          vec2 offset = vec2(edge,(1.-2.*uv.y));
          offset += tilt*vec2(-offset.y,offset.x);
          p = (pose*vec4(head,1.)).xyz + (across*offset.x + up*offset.y)*(.177*scale);
          tint = skin;
        } else if (part == 2.) {
          vec3 leg = vec3(.094*side,mix(hips+.08,.04,uv.y),.09+.13*(1.-standing));
          p = (pose*vec4(leg,1.)).xyz + across*edge*.102*scale;
          tile = 63.;
          tint = vec3(.034,.051,.075);
        }
        #ifdef COMPACT
        else {
        #else
        else if (distant) {
        #endif
          // A single foreshortened sleeve follows a shoulder arc in the
          // compact tier and when the hands are subpixel on broadcast.
          float arm = fract(style.w*8. + side*.21);
          float raise = max(cheer*(.37+.53*excitement+.17*arm),shock*step(.61,arm));
          float fold = smoothstep(.34,.98,arm);
          vec3 shoulder = top+vec3(side*(width-.025),-.045,.046);
          vec3 reach = mix(vec3(side*(.05-.29*fold),-.48+.36*fold,.11+.14*arm),
            vec3(side*(.12+.13*sway),.43,.2),raise);
          reach.y += .095*anticipation+.038*sway*side;
          vec3 axis = mat3(pose)*reach;
          vec3 normal = normalize(cross(axis,eye)+.0001*across);
          p = (pose*vec4(shoulder,1.)).xyz + axis*(1.12*uv.y-.1)
            + normal*edge*scale*mix(.09,.054,uv.y);
          tile = 60.;
          tint = mix(cloth,skin*vec3(.71,.46,.32),uv.y*uv.y*traits.w*.76);
        }
        #ifndef COMPACT
        else {
          // Some supporters chat, applaud, protect their heads or punch
          // the air. Separate arm phases keep gestures asymmetric.
          float arm = fract(style.w*8. + side*.21);
          float handsUp = shock*step(.67,fract(seed*66.2))*smoothstep(.17,.53,arm);
          float beatArm = beat + side*(1.-excitement)*1.57;
          float clap = (.61+.39*sin(beat)) * step(.58,fract(seed*53.1));
          float applause = max(cheer, max(.68*anticipation,step(.84,fract(seed*97.3))));
          float lift = clamp(cheer*(.12+excitement)*(.76+.30*arm+.12*sin(beatArm))
            + anticipation*.23*arm + handsUp*.82,0.,1.);
          float folded = max(step(.76,traits.z)*(1.-applause),regret*step(.65,traits.x));
          vec3 shoulder = top + vec3(side*(width-.017),-.078,.005);
          vec3 elbow = shoulder + vec3(side*(.052+.11*lift),
            -.258+.405*lift, .064+.117*arm+.045*lift);
          float together = applause*clap;
          vec3 wrist = elbow + vec3(-side*(.06+.075*arm+.18*folded),
            -.116+.125*arm+.18*folded+.11*applause, .191-.071*folded);
          wrist = mix(wrist, top+vec3(side*.035,.015,.327),together);
          wrist = mix(wrist, elbow+vec3(side*(.104*sway+.045),.28,.046), lift);
          wrist = mix(wrist, top+vec3(side*.114,.126,.147), handsUp);
          vec3 a = part==3. ? shoulder : elbow;
          vec3 b = part==3. ? elbow : wrist;
          vec3 start = (pose*vec4(a,1.)).xyz;
          vec3 end = (pose*vec4(b,1.)).xyz;
          vec3 axis = end-start;
          vec3 fibre = cross(axis,eye)+.0001*across;
          float radius = part==3. ? .079-.015*uv.y : .059-.014*uv.y;
          if (part==5.) {
            vec3 along = normalize(axis+.0001*up);
            p = end + scale*(.036*along+.026*eye+.071*(across*edge+up*(1.-2.*uv.y)));
            tile = 62.;
            tint = skin;
          } else {
            vec3 tangent = normalize(axis+.0001*up);
            float extension = part==3. ? .067 : .024;
            p = mix(start-.053*scale*tangent,end+extension*scale*tangent,uv.y)
              + normalize(fibre)*edge*radius*scale;
            bool sleeve = part==3. || traits.w<.47;
            tile = sleeve ? 60. : 61.;
            tint = sleeve ? cloth : skin*.88;
          }
        }
        #endif
        tint *= (.48 + .32*seed) * (1.-.68*smoothstep(1.5,10.5,seat.y));
        tint = tint*vec3(.94,1.,1.07) + vec3(.007,.009,.014);
        coord = (vec2(mod(tile,8.),floor(tile/8.)) + st) * .125;
        coord.y = 1.-coord.y;
        gl_Position = projectionMatrix * vec4(p,1.);
      }`,
    fragmentShader: `
      varying vec2 coord;
      varying vec3 tint;
      uniform sampler2D atlas;
      void main() {
        vec4 paint = texture2D(atlas,coord);
        if (paint.a < .36) discard;
        gl_FragColor = vec4(tint*paint.rgb*paint.rgb/max(.49,paint.a*paint.a),1.);
        #include <colorspace_fragment>
      }`
  })
  if (atlas) material.addEventListener('dispose',()=>atlas.dispose())
  function detail(eye) {
    // All supporters share the same index buffer. Stop before forearms
    // and hands when the high, distant broadcast lens is in use.
    if (compact) return
    distant.value = eye.y > 16 && Math.abs(eye.z) > 65
    geometry.setDrawRange(0,distant.value ? distantCount : indices.length)
  }
  return {geometry,material,detail}
}
