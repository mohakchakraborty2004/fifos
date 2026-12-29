/**
 * Keep a complete seating plan and pack just the visible runs into the same
 * instanced draw. Reject a run only when its whole animated envelope is
 * outside the camera frustum. The static seat data also restores panned rows.
 */
function rowCuller(T, mesh, seats) {
  const matrices = mesh.instanceMatrix.array.slice()
  const colours = mesh.instanceColor.array.slice()
  const runs = []
  const point = new T.Vector3()
  const padding = new T.Vector3(.65, 0, .65)
  for (let start = 0; start < seats.length;) {
    const bounds = new T.Box3()
    let end = start
    while (end < seats.length && end - start < 6 && seats[end][1] === seats[start][1]) {
      bounds.expandByPoint(point.fromArray(seats[end++]))
    }
    // Local to the bank. Include shoulder width, sway, scale and jump height.
    bounds.expandByVector(padding)
    bounds.max.y += 2.3
    runs.push({
      bounds, visible: true, count: end - start,
      matrices: matrices.subarray(start * 16, end * 16),
      colours: colours.subarray(start * 3, end * 3)
    })
    start = end
  }
  // Automatic bounds must cover the entire bank even on the first frame.
  mesh.computeBoundingSphere()
  mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
  mesh.instanceColor.setUsage(T.DynamicDrawUsage)

  return frustum => {
    if (!mesh.parent.visible) return
    let changed = false
    for (const run of runs) {
      const visible = frustum.intersectsBox(run.bounds)
      if (visible !== run.visible) changed = true
      run.visible = visible
    }
    if (!changed) return

    let count = 0
    for (const run of runs) {
      if (!run.visible) continue
      mesh.instanceMatrix.array.set(run.matrices, count * 16)
      mesh.instanceColor.array.set(run.colours, count * 3)
      count += run.count
    }
    mesh.visible = count > 0
    mesh.count = count
    mesh.instanceMatrix.needsUpdate = true
    mesh.instanceColor.needsUpdate = true
  }
}

/** A shared articulated supporter model. +Z faces the field. */
export function supporters(T, compact, random) {
  const pos = [], parts = [], indices = []
  // Open-bottomed rings taper at the neck and hairline. A negative part
  // denotes a sleeve, positive parts denote skin, hair and trousers.
  function ring(x, y, z, width, depth, part, join) {
    for (const [a, b, shade] of [[-1, 1, .83], [1, 1, 1], [1, -1, .56], [-1, -1, .44]]) {
      pos.push(x + a * width, y, z + b * depth)
      parts.push(part, shade)
    }
    const base = pos.length / 3 - 4
    if (join) for (const i of [0, 1, 3]) {
      const a = base + i, b = base + (i + 1) % 4
      indices.push(a - 4, b - 4, b, a - 4, b, a)
    }
  }
  ring(0, .04, .13, .15, .12, 3)
  ring(0, .51, .04, .16, .15, 3, true)
  ring(0, .55, 0, compact ? .18 : .16, .14, 0, true)
  ring(0, .98, .04, compact ? .25 : .20, .11, 0, true)
  ring(0, 1.06, .04, .086, .08, 1, true)
  ring(0, 1.23, .05, .095, .1, 1, true)
  ring(0, 1.30, .04, .075, .08, 2, true)
  const cap = pos.length / 3 - 4
  indices.push(cap, cap + 1, cap + 2, cap, cap + 2, cap + 3)
  if (!compact) for (const side of [-1, 1]) {
    ring(.19 * side, .99, .037, .055, .061, -1)
    ring(.23 * side, .75, .12, .048, .052, -1, true)
    ring(.2 * side, .64, .29, .039, .043, -2, true)
  }
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  geometry.setAttribute('part', new T.Float32BufferAttribute(parts, 2))
  geometry.setIndex(indices)
  // Include jumping supporters with raised arms in the culling volume.
  geometry.boundingSphere = new T.Sphere(new T.Vector3(0, 1, 0), 1.22)
  const uniforms = {
    seconds: {value: 0}, opening: {value: 0}, gaspAge: {value: 10},
    goalAge: {value: 10}, scoringTeam: {value: 0}
  }
  const material = new T.ShaderMaterial({
    uniforms, side: T.DoubleSide,
    vertexShader: `
      uniform float seconds, opening, gaspAge, goalAge, scoringTeam;
      attribute vec2 part;
      varying vec3 tint;
      void main() {
        vec3 seat = instanceMatrix[3].xyz;
        float seed = fract(dot(seat, vec3(7.172, 5.17, 15.375)));
        float phase = 6.283 * seed;
        float delay = .25 * seed + .12 * sin(.21 * seat.x + .26 * seat.z) + .13;
        float goal = goalAge - delay;
        float gasp = gaspAge - delay;
        float away = step(59., seat.x);
        float backing = 1. - .76 * abs(away - scoringTeam);
        float cheer = backing * smoothstep(0., .18, goal) * (1. - smoothstep(2.2, 4.5, goal));
        float shock = smoothstep(0., .16, gasp) * (1. - smoothstep(.16, .88, gasp));
        float beat = seconds * (7.5 + seed * 3.) + phase;
        float energy = .52 + .48 * smoothstep(.05, .49, fract(13. * seed));
        float rise = max(energy * cheer, max(shock * .76, opening * (.26 + .45 * seed)));
        vec3 p = position;
        float torso = smoothstep(.08, .53, p.y);
        float lean = fract(seed * 23.) - .5;
        p.x += lean * .19 * p.y;
        p.y += torso * (.24 * smoothstep(.76, 1., seed) * (1. - rise) - .07);
        p.y += torso * (.42 * rise + .031 * sin(.47 * beat) + .21 * cheer * abs(sin(beat * .55)));
        p.x += torso * (.026 + .045 * cheer) * sin(phase + seconds * 2.8);
        p.z += torso * (.12 * opening - .13 * shock);
        if (part.x < 0.) {
          float hand = seed * 31. + position.x * phase;
          float lift = clamp(cheer * energy * (1.1 + .21 * sin(hand + beat))
            + shock * .77 + .07 * (1. + sin(beat)), 0., 1.);
          float reach = (.99 - position.y) * lift;
          p.y += 2.3 * reach;
          p.z -= .56 * reach;
          p.x += sign(position.x) * reach * (.21 + .39 * sin(hand + .7 * beat));
        }
        vec3 skin = mix(vec3(.18,.074,.043), vec3(.82,.5,.31), fract(17. * seed));
        tint = instanceColor;
        if (part.x == 1. || part.x == -2.) tint = skin;
        if (part.x == 2.) tint = mix(vec3(.017,.011,.009), vec3(.34,.21,.08), pow(seed, 5.));
        if (part.x == 3.) tint = vec3(.023,.036,.055);
        tint *= part.y * (.39 + .35 * seed) * (1. - .68 * smoothstep(1.5, 10.5, seat.y));
        tint *= .5 + .5 * smoothstep(.39, 1.3, position.y);
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(p,1.);
      }`,
    fragmentShader: `
      varying vec3 tint;
      void main() {
        gl_FragColor = vec4(tint,1.);
        #include <colorspace_fragment>
      }`
  })
  const common = [0x273945, 0x182535, 0x706662, 0x645343, 0x83939b, 0xbfc4c0, 0x304866, 0x444555, 0x484035]
  const home = [0x184b5a, 0x326875, 0x23505f, 0x105066, 0xc57d4a, 0xe5a16f]
  const away = [0xfff0d7, 0x902d5e, 0x761f4f, 0xe1d7bc]
  // Neighbours share a lighting level, a tendency to wear club colours
  // and a slight turn in the same direction. Motion still varies per fan.
  function party() {
    return {
      size: 1 + Math.floor(5 * random()),
      depth: .23 + .20 * random(),
      turn: (random() - .5) * .55,
      shade: .61 + .39 * random(),
      colours: .12 + .74 * random()
    }
  }
  const cullers = []
  const frustum = new T.Frustum()
  const projection = new T.Matrix4()
  function cull(camera) {
    if (!compact || !camera) return
    projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    frustum.setFromProjectionMatrix(projection)
    for (const update of cullers) update(frustum)
  }
  function fill(parent, seats) {
    const mesh = new T.InstancedMesh(geometry, material, seats.length)
    mesh.name = 'Supporters'
    const person = new T.Object3D()
    seats.forEach(([x, y, z, angle, group], i) => {
      const palette = random() > group.colours ? common : x >= 59 ? away : home
      const scale = random() * .22 + .87
      person.position.set(x, y, z)
      person.rotation.y = angle + group.turn + (random() - .5) * .71
      person.scale.set(scale, .85 + .31 * random(), scale)
      person.updateMatrix()
      mesh.setMatrixAt(i, person.matrix)
      mesh.setColorAt(i, new T.Color(palette[Math.floor(random() * palette.length)]).multiplyScalar(group.shade))
    })
    parent.add(mesh)
    if (compact) cullers.push(rowCuller(T, mesh, seats))
  }
  function react(s, goal, gasp) {
    uniforms.seconds.value = s.tick / 60
    uniforms.goalAge.value = goal ? (s.tick - goal.tick) / 60 : 10
    uniforms.scoringTeam.value = goal?.team ?? 0
    uniforms.gaspAge.value = gasp ? (s.tick - gasp.tick) / 60 : 10
    const {x, z} = s.ball.pos
    const threat = 1 - Math.hypot(52.5 - Math.abs(x), z * .7) / 25
    uniforms.opening.value = s.phase === 'live' ? Math.max(0, threat) : 0
  }
  return {party, fill, cull, react}
}
