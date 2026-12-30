/**
 * Build a single triangle list in world coordinates. Paint has a real width
 * in metres, independent of the camera or the GPU's line-width support.
 * @param {typeof import('./index.mjs').pitch} pitch
 * @param {number[]} [edges] Optional output for the WebGL filter. Each vertex
 * gets the XZ vector from its opposite edge and a signed side, or zero for spots.
 * @returns {number[]} XYZ triples, counterclockwise from above
 */
export function markingVertices(pitch, edges) {
  const { halfLength: X, halfWidth: Z, lineWidth: w, circleRadius, markRadius,
    penaltyArea, goalArea, cornerRadius, restartAnchors } = pitch
  const vertices = []

  function vertex([x, z], [ox, oz], side) {
    vertices.push(x, 0, z)
    if (edges) edges.push(x - ox, z - oz, side)
  }

  // A and B run along one edge, D and C along the other. Pairing points
  // across the stripe also preserves the clipped ends of the penalty arcs.
  function quad(a, b, c, d, spot = false) {
    const up = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1])
    if (up < 0) {
      // Reverse both edges so the triangles face up after reflection.
      [a, b, c, d] = [b, a, d, c]
    }
    if (spot) {
      for (const point of [a, b, c]) vertex(point, point, 0)
      return
    }
    vertex(a, d, 1)
    vertex(b, c, 1)
    vertex(c, b, -1)
    vertex(a, d, 1)
    vertex(c, b, -1)
    vertex(d, a, -1)
  }

  function stripe(x0, x1, z0, z1) {
    if (Math.abs(x1 - x0) < Math.abs(z1 - z0)) {
      quad([x0, z0], [x0, z1], [x1, z1], [x1, z0])
    } else {
      quad([x0, z0], [x1, z0], [x1, z1], [x0, z1])
    }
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
      quad(outer(i), outer(i + 1), inner(i + 1), inner(i), radius === thickness)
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

/**
 * Rasterize a margin around each stripe so even pixels whose centres miss
 * the paint can receive partial coverage. Distances are in line widths, with
 * the physical edges at ±0.5. The CPU mesh stays exact for the 2D overview.
 */
export function filterMarkings(shader) {
  shader.vertexShader = `
    attribute vec3 paintEdge;
    varying float vAcross;
  ` + shader.vertexShader.replace('#include <begin_vertex>', `
    #include <begin_vertex>
    // Half a pixel of support even for a line just 1/6 pixel wide.
    const float margin = 3.0;
    transformed.xz += margin * paintEdge.xy;
    vAcross = (0.5 + margin) * paintEdge.z;
  `)
  shader.fragmentShader = `
    varying float vAcross;
  ` + shader.fragmentShader.replace('#include <alphatest_fragment>', `
    // Intersect a one-pixel footprint with the stripe. A subpixel stripe
    // can cover at most its projected width, even on a pixel centre.
    float pixel = max(length(vec2(dFdx(vAcross), dFdy(vAcross))), 0.0001);
    float coverage = min(0.5 + (0.5 - abs(vAcross)) / pixel, 1.0 / pixel);
    if (coverage <= 0.0) discard;
    diffuseColor.a *= min(coverage, 1.0);
    #include <alphatest_fragment>
  `)
}
