import {supporterRig} from './supporter-rig.mjs'

/**
 * Keep a complete seating plan and pack just the visible runs into the same
 * instanced draw. Reject a run only when its whole animated envelope is
 * outside the camera frustum. The static seat data also restores panned rows.
 */
function rowCuller(T, mesh, seats, compact) {
  const matrices = mesh.instanceMatrix.array.slice()
  const colours = mesh.instanceColor.array.slice()
  const runs = []
  const point = new T.Vector3()
  // Include jumping supporters with outstretched arms on both tiers.
  const extent = compact ? .7 : .85
  const padding = new T.Vector3(extent, 0, extent)
  for (let start = 0; start < seats.length;) {
    const bounds = new T.Box3()
    let end = start
    while (end < seats.length && end - start < 6 && seats[end][1] === seats[start][1]) {
      bounds.expandByPoint(point.fromArray(seats[end++]))
    }
    // Local to the bank. Include shoulder width, sway, scale and jump height.
    bounds.expandByVector(padding)
    bounds.max.y += compact ? 2.3 : 2.5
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
  const uniforms = {
    seconds: {value: 0}, opening: {value: 0}, gaspAge: {value: 10},
    goalAge: {value: 10}, scoringTeam: {value: 0}
  }
  const {geometry, material, detail} = supporterRig(T, uniforms, compact)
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
  function cull(frustum, eye) {
    detail(eye)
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
    cullers.push(rowCuller(T, mesh, seats, compact))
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
