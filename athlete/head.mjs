/** Roster proportions control the underlying face, independent of hair style. */
export function addHead({ loft, oval }, face = {}) {
  const {
    skin = '#B57350', hair = '#352922', eyes = '#34231D',
    jawScale = 1, browScale = 1, noseScale = 1, style = 'crop', beard = 'none'
  } = face
  const head = 'head'
  const jaw = .039 * jawScale
  loft(0, [
    [.82, .038, .034], [.853, .029, .03, -.004], [.894, .032, .034, -.007]
  ], skin, y => y < .85 ? ['chest', 'neck', .35] : ['neck', head, y > .88 ? .7 : .1])

  loft(0, [
    [.868, .019, .025, .023], [.88, jaw, .044, .014], [.902, .045, .052, .006],
    [.922, .05, .057], [.945, .049, .058, -.002], [.971, .045, .052, -.004],
    [.99, .029, .036, -.004], [1, .01, .012, -.005]
  ], skin, head, { sides: 16 })
  for (const sign of [-1, 1]) {
    oval(head, skin, sign * .048, .918, -.003, .008, .015, .009)
    oval(head, eyes, sign * .019, .923, .052, .007, .003, .003)
    oval(head, hair, sign * .019, .933, .052, .012 * browScale, .0028, .004)
  }
  loft(0, [
    [.901, .008 * noseScale, .006, .058], [.907, .007 * noseScale, .01 * noseScale, .059],
    [.93, .004, .004, .055]
  ], skin, head, { sides: 6 })
  oval(head, '#713F37', 0, .892, .057, .013, .002, .002)

  if (beard === 'goatee') {
    oval(head, hair, 0, .876, .048, .017, .011, .011)
  } else if (beard !== 'none') {
    const length = beard === 'short' ? .007 : .001
    loft(0, [
      [.868 - length, .02, .026, .024], [.88, jaw + .002, .046, .014],
      [.886, jaw + .002, .044, .014]
    ], hair, head, {
      sides: 16,
      shape(p, dx, dz, j) {
        if (j === 2) p.y += .028 * dx ** 2
        if (dz < 0) p.z *= .65
      }
    })
  }
  if (style === 'shaved') return
  const volume = { buzz: .002, fade: .006, waves: .01, part: .012, coils: .014, twists: .009 }[style] ?? .008
  const width = .05 + volume * .35
  loft(0, [
    [.958, .052, .06, -.002], [.965, .052, .061, -.003], [.974, width, .057 + volume * .35, -.003],
    [.991 + volume, .036, .043, -.004], [1.001 + volume, .014, .016, -.004]
  ], hair, head, {
    sides: 16,
    shape(p, dx, dz, j) {
      if (!j) {
        const drop = style === 'fade' ? .01 : .029
        p.y -= (1 - dz) * drop + .006 * dx ** 2
        if (dz < 0) p.z -= .002
        if (style === 'part') p.y += dx * .008
      }
      if (j === 1) p.y -= (1 - dz) * (style === 'fade' ? .007 : .014)
      if (style === 'part' && j >= 2) p.x -= .005 * (j - 1)
      if (style === 'waves' && j === 2) p.y += .005 * Math.cos(dx * 9)
    }
  })
  if (style === 'bun') oval(head, hair, 0, .985, -.056, .027, .026, .026, 10)
  if (style === 'coils' || style === 'twists') {
    const twist = style === 'twists'
    for (let i = 0; i < 10; i++) {
      const t = i * .2 * Math.PI
      oval(head, hair, .043 * Math.sin(t), .979 + .009 * Math.cos(t),
        .05 * Math.cos(t) - .003, .016, twist ? .031 : .018, .017, 6)
    }
  }
}
