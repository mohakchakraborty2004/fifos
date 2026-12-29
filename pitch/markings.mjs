/**
 * Build a single triangle list in world coordinates. Paint has a real width
 * in metres, independent of the camera or the GPU's line-width support.
 * @param {typeof import('./index.mjs').pitch} pitch
 * @returns {number[]} XYZ triples, counterclockwise from above
 */
export function markingVertices(pitch) {
  const { halfLength: X, halfWidth: Z, lineWidth: w, circleRadius, markRadius,
    penaltyArea, goalArea, cornerRadius, restartAnchors } = pitch
  const vertices = []

  // Preserve upward winding when reflecting an end or a touchline.
  function triangle([x, z], [u, v], [s, t]) {
    const up = (v - z) * (s - x) - (u - x) * (t - z)
    if (up > 0) vertices.push(x, 0, z, u, 0, v, s, 0, t)
    else if (up < 0) vertices.push(x, 0, z, s, 0, t, u, 0, v)
  }

  function quad(a, b, c, d) {
    triangle(a, b, c)
    triangle(a, c, d)
  }

  function stripe(x0, x1, z0, z1) {
    quad([x0, z0], [x0, z1], [x1, z1], [x1, z0])
  }

  // Draw from the local +X axis towards +Z. Clip both edges of the D
  // independently so the full thickness meets the front of the penalty area.
  function arc({ x, z }, dx, dz, radius, thickness, clip = 0) {
    const steps = Math.ceil(16 * Math.sqrt(radius))
    function edge(r) {
      const angle = clip ? Math.acos(clip / r) : Math.PI / 2
      return i => {
        const a = angle * i / steps
        return [x + dx * (i === steps ? clip : r * Math.cos(a)), z + dz * r * Math.sin(a)]
      }
    }
    const outer = edge(radius)
    const inner = edge(radius - thickness)
    for (let i = 0; i < steps; i++) {
      quad(outer(i), outer(i + 1), inner(i + 1), inner(i))
    }
  }

  stripe(-w / 2, w / 2, -Z, Z)
  for (const sign of [-1, 1]) {
    stripe(sign * X, sign * (X - w), -Z, Z)
    stripe(-X, X, sign * Z, sign * (Z - w))
    for (const { frontX, halfWidth } of [goalArea, penaltyArea]) {
      stripe(sign * frontX, sign * (frontX + w), -halfWidth, halfWidth)
      for (const side of [-1, 1]) {
        stripe(sign * frontX, sign * X, side * halfWidth, side * (halfWidth - w))
      }
    }
    for (const side of [-1, 1]) {
      arc(restartAnchors.kickoff, sign, side, circleRadius, w)
      for (const spot of [restartAnchors.kickoff, ...restartAnchors.penalty]) {
        arc(spot, sign, side, markRadius, markRadius)
      }
    }
  }
  for (const spot of restartAnchors.penalty) {
    const clip = Math.abs(spot.x) - penaltyArea.frontX
    for (const side of [-1, 1]) {
      arc(spot, -Math.sign(spot.x), side, circleRadius, w, clip)
    }
  }
  for (const corner of pitch.corners) {
    arc(corner, -Math.sign(corner.x), -Math.sign(corner.z), cornerRadius, w)
  }
  return vertices
}
