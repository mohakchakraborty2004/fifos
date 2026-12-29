import { DT } from '../contracts/index.mjs'
import { shell, finish } from './panels.mjs'

const frozen = new Set(['setup', 'countdown', 'stoppage', 'halftime', 'fulltime'])
const still = { x: 0, y: 0, z: 0 }
const capacity = 360 // C16's 150-tick lookback plus the live goal hold.

function timeline() {
  return { match: undefined, period: undefined, history: new Map(), last: undefined, preview: undefined }
}

function reset(track, state) {
  track.match = state?.matchId
  track.period = state?.period
  track.history.clear()
  track.last = track.preview = undefined
}

function matches(track, s) {
  return track.match === s.matchId && track.period === s.period
}

function preceding(history, tick, nearest) {
  for (const sample of history.values()) {
    if (sample.tick < tick && (!nearest || sample.tick > nearest.tick)) nearest = sample
  }
  return nearest
}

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

  // A replay can read live poses. Its seeks and extra samples must never
  // advance the live cursor or evict the pose we'll resume from.
  const live = timeline()
  const playback = timeline()
  const axis = new THREE.Vector3()
  const turn = new THREE.Quaternion()
  let disposed = false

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
   * @param {{replay?:boolean}} [options] Set replay for frames from C16.
   */
  function update(s, dt, { replay = false } = {}) {
    if (disposed) return
    const { pos, spin = still, heldBy } = s.ball
    const stopped = !!heldBy || frozen.has(s.phase)
    root.position.copy(pos)
    const track = replay ? playback : live
    const tick = s.tick
    if (!matches(track, s) || (!replay && tick === 0 && track.last?.tick > 0)) {
      reset(track, s)
      if (!replay) reset(playback)
    }
    if (!Number.isFinite(tick)) {
      const preview = track.preview ??= new THREE.Quaternion()
      root.quaternion.copy(preview)
      if (!stopped && dt > 0) rotate(spin, dt)
      preview.copy(root.quaternion)
      return
    }
    const { history } = track
    const source = replay && matches(live, s) ? live.history : undefined
    const saved = history.get(tick) ?? source?.get(tick)
    if (saved) {
      root.quaternion.copy(saved.rotation)
      track.last = saved
      return
    }

    // Fill a missing pose from the closest earlier sample, independent of
    // which pose the shared mesh displayed immediately before a seek.
    let last = track.last
    if (replay || last?.tick > tick) {
      last = preceding(history, tick)
      if (source) last = preceding(source, tick, last)
    }
    if (!last || tick - last.tick > capacity || last.position.distanceTo(pos) > 18) {
      root.quaternion.identity()
    } else {
      root.quaternion.copy(last.rotation)
      const touch = s.lastTouch
      if (touch && touch.tick > last.tick && touch.tick <= tick) {
        const impact = touch.tick - 1 + touch.t
        rotate(last.spin, (impact - last.tick) * DT)
        if (!stopped) rotate(spin, (tick - impact) * DT)
      } else if (!stopped) {
        rotate(spin, (tick - last.tick) * DT)
      }
    }
    track.last = { tick, rotation: root.quaternion.clone(), position: root.position.clone(),
      spin: new THREE.Vector3().copy(stopped ? still : spin) }
    history.set(tick, track.last)
    if (history.size > capacity) history.delete(history.keys().next().value)
  }

  function dispose() {
    if (disposed) return
    disposed = true
    root.removeFromParent()
    reset(live)
    reset(playback)
    root.geometry.dispose()
    const { material } = root
    material.map.dispose()
    material.normalMap.dispose()
    material.roughnessMap.dispose()
    material.dispose()
  }
  return { root, update, dispose }
}
