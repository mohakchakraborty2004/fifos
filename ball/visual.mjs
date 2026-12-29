import { DT } from '../contracts/index.mjs'
import { pitch } from '../pitch/index.mjs'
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

function preceding(history, tick, nearest, confirmedOnly = false) {
  for (const sample of history.values()) {
    if (confirmedOnly && sample.interpolated) continue
    if (sample.tick < tick && (!nearest || sample.tick > nearest.tick)) nearest = sample
  }
  return nearest
}

// Snapshots omit turf events. For a short interval containing a vertical
// reversal, infer where to switch spin from the endpoint velocities and
// displacement under gravity. Never move the rendered centre off its sample.
function bounceTime(last, ball, seconds) {
  const vy = ball.vel?.y
  if (!(last.vy < 0 && vy >= 0) || seconds > 0.1) return
  const g = pitch.gravity
  const rise = ball.pos.y - last.position.y
  const time = ((vy + g * seconds / 2) * seconds - rise) / (vy - last.vy + g * seconds)
  if (time < 0 || time > seconds) return
  const height = last.position.y + (last.vy - g * time / 2) * time
  if (Math.abs(height - pitch.ballRadius) < 0.01) return time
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

  function rotateInterval(last, spin, seconds, split) {
    if (split !== undefined) rotate(last.spin, split)
    rotate(spin, seconds - (split ?? 0))
  }

  /**
   * @param {import('../contracts/index.mjs').State} s
   * @param {number} dt Render seconds, used only for unticked previews.
   * @param {{replay?:boolean, ballTick?:number, ballView?:import('../contracts/index.mjs').Ball}} [options]
   * C01 may display an earlier tick. C16 supplies a confirmed frame and
   * optionally a detached ball between that frame and the next one.
   */
  function update(s, dt, { replay = false, ballTick, ballView } = {}) {
    if (disposed) return
    updatePose(s, dt, replay, ballTick)
    if (replay && ballView && Number.isFinite(ballTick) && ballTick > s.tick) {
      // Reapply the offset from the confirmed pose on every draw. Only the
      // mesh changes, even when this is the first draw of the bracket.
      const last = playback.last
      const seconds = (ballTick - s.tick) * DT
      root.position.copy(ballView.pos)
      rotateInterval(last, ballView.spin, seconds, bounceTime(last, ballView, seconds))
    }
  }

  function updatePose(s, dt, replay, ballTick) {
    const { pos, spin = still, heldBy } = s.ball
    const stopped = !!heldBy || frozen.has(s.phase)
    root.position.copy(pos)
    const track = replay ? playback : live
    const tick = !replay && Number.isFinite(ballTick) ? Math.min(ballTick, s.tick) : s.tick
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
    const shared = source?.get(tick)
    const saved = track.last?.tick === tick ? track.last
      : history.get(tick) ?? (shared?.interpolated ? undefined : shared)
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
      if (source) last = preceding(source, tick, last, true)
    }
    const touch = s.lastTouch
    const impact = touch && Number.isFinite(touch.t) ? touch.tick - 1 + touch.t : -Infinity
    // A newer authoritative frame may already describe a strike that the
    // delayed ball has yet to reach. Keep the pre-contact spin until then.
    const shownSpin = impact > tick ? last?.spin ?? still : stopped ? still : spin
    // Catching up to the latest packet confirms the centre, but a rotation
    // integrated through delayed samples still depends on the live draw rate.
    let interpolated = tick !== s.tick
    if (!last || tick - last.tick > capacity || last.position.distanceTo(pos) > 18) {
      root.quaternion.identity()
    } else {
      interpolated ||= last.interpolated
      root.quaternion.copy(last.rotation)
      const seconds = (tick - last.tick) * DT
      const split = impact > last.tick && impact <= tick
        ? (impact - last.tick) * DT
        : !stopped && impact <= tick ? bounceTime(last, s.ball, seconds) : undefined
      rotateInterval(last, shownSpin, seconds, split)
    }
    track.last = { tick, interpolated, rotation: root.quaternion.clone(), position: root.position.clone(),
      vy: s.ball.vel?.y, spin: new THREE.Vector3().copy(shownSpin) }
    // A delayed sample is only a live cursor. Do not let it replace a
    // confirmed replay pose or shorten the history on high-refresh screens.
    if (tick !== s.tick) return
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
