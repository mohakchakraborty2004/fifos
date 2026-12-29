// A03 registers each line from the team's right to its left, keeper first.
export const formations = ['4-3-3', '4-4-2', '3-5-2', '4-2-3-1', '5-3-2', '4-1-4-1', '3-4-3']
export const widths = { narrow: 17, compact: 20, balanced: 23, wide: 27 }

/**
 * Shared by the preview and authoritative home anchors. The first entry in
 * each line plays on the right (+Z for a team facing +X). Retain empty slots
 * for dismissed players. All anchors remain in the team's own half.
 * @param {string} formation
 * @param {string} width
 * @param {number} attack
 * @returns {{x:number,z:number}[][]}
 */
export function shape(formation, width, attack) {
  const lines = formation.split('-').map(Number)
  return [[{ x: -49 * attack, z: 0 }], ...lines.map((size, i) => {
    const x = -32 + 28 * i / (lines.length - 1)
    const span = widths[width] * (size === 2 ? 0.45 : size === 3 ? 0.8 : 1)
    return Array.from({ length: size }, (_, j) => ({
      x: x * attack,
      z: size === 1 ? 0 : (1 - 2 * j / (size - 1)) * span * attack
    }))
  })]
}
