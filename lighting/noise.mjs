// Fixed spatial noise. Turf stays identical across replays and graphics settings.
export function grain(x, z) {
  let n = Math.imul(x, 0x1f123bb5) ^ Math.imul(z, 0x5f356495)
  n ^= 0x48415242 // Harbour seed
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d)
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b)
  return ((n ^ (n >>> 16)) >>> 0) / 2147483648 - 1
}

function smooth(t) {
  return t * t * (3 - 2 * t)
}

export function patch(x, z) {
  const i = Math.floor(x), j = Math.floor(z)
  const u = smooth(x - i), v = smooth(z - j)
  return (1 - v) * ((1 - u) * grain(i, j) + u * grain(i + 1, j))
    + v * ((1 - u) * grain(i, j + 1) + u * grain(i + 1, j + 1))
}
