import { DT } from '../contracts/index.mjs'
import { shell, finish } from './panels.mjs'

const frozen = new Set(['setup', 'countdown', 'stoppage', 'halftime', 'fulltime'])
const still = { x: 0, y: 0, z: 0 }

/**
 * Read-only presentation. The scene's contact shadow, landing cue and HUD
 * continue to project the same world centre as this mesh.
 * @param {typeof import('three')} THREE
 * @param {{quality?:'high'|'low'}} [options]
 */
export function createBallVisual(THREE, { quality = 'high' } = {}) {
  const low = quality === 'low'
  const root = new THREE.Mesh(shell(THREE, low), finish(THREE, low))
  root.name = 'FIFOS match ball'
  root.castShadow = true
  root.receiveShadow = true

  // Keep the 150-tick goal replay plus room for the live goal hold.
  // Cache only presentation values, never references to mutable snapshots.
  const history = new Map()
  const axis = new THREE.Vector3()
  const turn = new THREE.Quaternion()
  let match, period, last, disposed = false

  function rotate(spin, seconds) {
    axis.copy(spin)
    const speed = axis.length()
    if (!speed || seconds <= 0) return
    turn.setFromAxisAngle(axis.divideScalar(speed), speed * seconds)
    // Solver angular velocity is in world space, including after a deflection.
    root.quaternion.premultiply(turn).normalize()
  }

  /**
   * @param {import('../contracts/index.mjs').State} s
   * @param {number} dt Render seconds, used only for unticked previews.
   */
  function update(s, dt) {
    if (disposed) return
    const { pos, spin = still, heldBy } = s.ball
    const stopped = !!heldBy || frozen.has(s.phase)
    root.position.copy(pos)
    if (match !== s.matchId || period !== s.period || (s.tick === 0 && last?.tick > 0)) {
      match = s.matchId
      period = s.period
      history.clear()
      last = undefined
      root.quaternion.identity()
    }
    if (!Number.isFinite(s.tick)) {
      if (!stopped && dt > 0) rotate(spin, dt)
      return
    }
    const tick = s.tick
    const saved = history.get(tick)
    if (saved) {
      root.quaternion.copy(saved.rotation)
      last = saved
      return
    }
    // A replay can include a snapshot the renderer skipped in live play.
    if (last && tick < last.tick) {
      last = undefined
      for (const sample of history.values()) {
        if (sample.tick < tick && (!last || sample.tick > last.tick)) last = sample
      }
      if (last) root.quaternion.copy(last.rotation)
    }
    if (!last || tick - last.tick > 360 || last.position.distanceTo(pos) > 18) {
      root.quaternion.identity()
    } else {
      const touch = s.lastTouch
      if (touch && touch.tick > last.tick && touch.tick <= tick) {
        const impact = touch.tick - 1 + touch.t
        rotate(last.spin, (impact - last.tick) * DT)
        if (!stopped) rotate(spin, (tick - impact) * DT)
      } else if (!stopped) {
        rotate(spin, (tick - last.tick) * DT)
      }
    }
    last = { tick, rotation: root.quaternion.clone(), position: root.position.clone(),
      spin: new THREE.Vector3().copy(stopped ? still : spin) }
    history.set(tick, last)
    if (history.size > 360) history.delete(history.keys().next().value)
  }

  function dispose() {
    if (disposed) return
    disposed = true
    root.removeFromParent()
    history.clear()
    root.geometry.dispose()
    const { material } = root
    material.map.dispose()
    material.normalMap.dispose()
    material.roughnessMap.dispose()
    material.dispose()
  }
  return { root, update, dispose }
}
