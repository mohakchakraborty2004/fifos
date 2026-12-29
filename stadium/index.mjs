import {windscreens} from './glass.mjs'
import {bowl, finishes} from './grounds.mjs'
import {supporters} from './crowd.mjs'
import {hangNet} from './nets.mjs'
import {touchline} from './touchline.mjs'

export {floodlights} from './roof.mjs'

/**
 * Mount Harbour around the B01 pitch. The host supplies lighting and camera.
 * @param {typeof import('three')} THREE
 * @param {import('three').Object3D} scene
 * @param {{quality?: string|number, renderer?: import('three').WebGLRenderer}} [options]
 */
export function createStadium(THREE, scene, {quality, renderer} = {}) {
  const root = new THREE.Group()
  root.name = 'Harbour'
  const compact = quality === 'low' || quality === 0
  let seed = 0x5183
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296)
  const crowd = supporters(THREE, compact, random)
  const materials = finishes(THREE, compact)
  const {frame, north} = bowl(THREE, root, materials, crowd, compact, random)
  const technical = touchline(THREE, root, materials, random, compact)
  north.add(technical)
  const reflect = compact ? null : windscreens(THREE, scene, root, technical, renderer)
  const west = hangNet(THREE, root, -1, compact)
  const east = hangNet(THREE, root, 1, compact)
  scene.add(root)

  const recent = new Map()
  let match, lastTick, disposed = false
  /**
   * Match time drives presentation, so pause, slow motion and repeated
   * snapshots all give the same pose. Keep one-shot events across snapshots.
   * @param {import('../contracts/index.mjs').State} s
   * @param {number} dt Render interval, seconds
   * @param {import('three').Camera} camera
   */
  function update(s, dt, camera) {
    if (disposed) return
    frame(camera)
    if (match !== s.matchId || s.tick < lastTick) recent.clear()
    match = s.matchId
    lastTick = s.tick
    for (const e of s.events) {
      if (e.tick > s.tick || s.tick - e.tick > 300 || recent.has(e.id)) continue
      if (e.type === 'net' || e.type === 'goal' || e.type === 'save' || e.type === 'post' ||
          (e.type === 'restart' && (e.kind ?? e.restart?.kind) === 'goalKick')) {
        recent.set(e.id, e)
      }
    }
    const left = [], right = []
    let goal, gasp
    for (const [id, e] of recent) {
      const age = s.tick - e.tick
      if (age > 300) recent.delete(id)
      else if (e.type === 'net') {
        if (age < 90 && e.pos) (e.pos.x < 0 ? left : right).push(e)
      } else if (e.type === 'goal') {
        if (!goal || e.tick > goal.tick) goal = e
      } else if (!gasp || e.tick > gasp.tick) gasp = e
    }
    west(left, s.tick, s.ball.pos)
    east(right, s.tick, s.ball.pos)
    crowd.react(s, goal, gasp)
    reflect?.(camera)
  }

  function dispose() {
    if (disposed) return
    disposed = true
    root.removeFromParent()
    recent.clear()
    const resources = new Set()
    root.traverse(node => {
      if (node.isInstancedMesh) resources.add(node)
      if (!node.isMesh) return
      resources.add(node.geometry)
      resources.add(node.material)
      if (node.material.normalMap) resources.add(node.material.normalMap)
      if (node.material.map) resources.add(node.material.map)
    })
    for (const resource of resources) resource.dispose()
  }
  return {update, dispose}
}
