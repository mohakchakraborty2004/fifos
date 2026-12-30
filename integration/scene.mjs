import { createOverview } from './overview.mjs'
import * as THREE from 'three'
import { createPitch } from '../pitch/index.mjs'
import { createBallVisual } from '../ball/visual.mjs'
import { createStadium, floodlights } from '../stadium/index.mjs'
import { createLighting } from '../lighting/index.mjs'
import { createFilm } from '../camera/film.mjs'
import { createPitchside } from '../camera/pitchside.mjs'
import { createCamera } from '../camera/index.mjs'
import { chooseKits, kitTexture, kitSurface } from '../identity/index.mjs'
import { createAthlete } from '../athlete/index.mjs'
import { createMotion } from '../motion/index.mjs'
import { effectiveKeeper } from '../contracts/keeper.mjs'
import { clubs } from '../roster/index.mjs'

const replayOptions = Object.freeze({replay:true})

/** One shared scene for the lobby, both seats, offline games and practice. */
export function createScene(canvas,{quality:requested='auto',onFrame}={}) {
  if (requested === 'overhead') return createOverview(canvas)
  const context = canvas.getContext('webgl2',{antialias:requested !== 'low' && navigator.hardwareConcurrency>4,alpha:true})
  if (!context) return createOverview(canvas)
  const renderer = new THREE.WebGLRenderer({canvas,context})
  const gl = renderer.getContext()
  const debug = gl.getExtension('WEBGL_debug_renderer_info')
  const software = debug && /swiftshader|llvmpipe/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL))
  const quality = requested === 'auto' ? (software || innerWidth < 800 ? 'low' : 'high') : requested
  const capped = software && requested !== 'high'
  const softwareLow = Boolean(software && quality === 'low')
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x27405a)
  // The replay lens never changes the coordinate system for live controls.
  const liveCamera = new THREE.PerspectiveCamera(20,1,0.2,300)
  const replayCamera = liveCamera.clone()
  const broadcast = createCamera(THREE,liveCamera)
  const pitchside = createPitchside(THREE,replayCamera)
  let camera = liveCamera
  let replayAngle = 'broadcast', reducedMotion = false
  function configure(options) {
    broadcast.configure(options)
    replayAngle = options.replayAngle ?? replayAngle
    reducedMotion = options.reducedMotion ?? reducedMotion
  }
  const field = createPitch(THREE,scene)
  const stadium = createStadium(THREE,scene,{quality,renderer})
  const lights = createLighting(THREE,scene,{renderer,grass:field.grass,quality,floodlights})
  const film = createFilm(THREE,renderer,{quality,floodlights})
  const ball = createBallVisual(THREE,{quality})
  scene.add(ball.root)
  const models = new Map()
  let matchup, teams, kits, surface
  function remove(id) {
    const {motion,athlete,texture} = models.get(id)
    motion.dispose()
    athlete.dispose()
    texture.dispose()
    models.delete(id)
  }
  function prepare(ids) {
    if (matchup === ids.join('/')) return
    for (const id of models.keys()) remove(id)
    matchup = ids.join('/')
    teams = ids.map(id => clubs.find(c => c.id === id))
    kits = chooseKits(...teams)
  }
  function add(p,keeper=false) {
    const club = teams[p.team]
    const roster = club.players.find(q => q.id === p.id)
    // The shirt pattern and glove geometry both read the display profile.
    const player = keeper && roster.position !== 'GK' ? {...roster,position:'GK'} : roster
    const kit = kits[(p.team ? 'away':'home')+(keeper ? 'Keeper':'')]
    const texture = kitTexture(THREE,club,kit,player)
    const athlete = createAthlete(THREE,{player,club,kit,texture,surface})
    scene.add(athlete.root)
    models.set(p.id,{keeper,texture,athlete,motion:createMotion(THREE,athlete)})
  }
  // Leave time for input callbacks between expensive software frames.
  let nextFrame = 0, submitted = 0, pace = capped
  function ready() {
    const now = performance.now()
    if (submitted && now-submitted > 100) nextFrame = now+60
    submitted = 0
    return now >= nextFrame
  }
  // Ordinary C16 seeks restore cached samples. Only discard cloth inertia
  // when the game explicitly replaces its entire presentation history.
  function resetHistory() {
    for (const {athlete} of models.values()) athlete.resetKit?.()
  }
  function updateModels(s,dt,options,ballTick,playerTicks,ballView) {
    const touch = s.lastTouch
    const fraction = options?.replay ? 1 : ballTick - (s.tick - 1)
    const timed = touch?.tick === s.tick && Number.isFinite(touch.t) &&
      touch.t >= 0 && touch.t <= 1 && Number.isFinite(ballTick) &&
      fraction >= touch.t && fraction <= 1
    const contactOptions = timed ? {...options,tickFraction:fraction} : options
    prepare(s.clubs)
    if (s.players.length) surface ??= kitSurface(THREE)
    for (const id of models.keys()) if (!s.players.some(p => p.id === id && !p.red)) remove(id)
    const keepers = [effectiveKeeper(s,0),effectiveKeeper(s,1)]
    for (const p of s.players) {
      if (p.red) continue
      const keeper = p === keepers[p.team]
      const existing = models.get(p.id)
      if (existing && existing.keeper !== keeper) remove(p.id)
      if (!models.has(p.id)) add(p,keeper)
      const {motion,athlete} = models.get(p.id)
      const contact = p.id===touch?.playerId ? contactOptions : options
      const poseTick = playerTicks?.[p.id]
      const sampleOptions = Number.isFinite(poseTick) ? {...contact,poseTick} : contact
      motion.update(p,s,dt,sampleOptions)
      athlete.updateKit?.(p,s,dt,sampleOptions)
    }
    // Keep confirmed player contacts and the ball cache independent of the
    // transient mesh shown between two recorded free-flight endpoints.
    const ballOptions = Number.isFinite(ballTick) ? {...options,ballTick} : options
    ball.update(s,dt,ballView ? {...ballOptions,ballView} : ballOptions)
  }

  // C16 keys its confirmed-frame cursor by this closure. Replacement scenes
  // have empty histories and need their own cursor, including on a rewind.
  function advanceReplay(s,dt) {
    if (!disposed) updateModels(s,dt,replayOptions,s.tick)
  }

  function draw(s,dt,seat,replayActive = false,ballTick = replayActive ? s.tick : undefined,directLow = false,playerTicks,replayBall) {
    const ballView = replayActive && Number.isFinite(ballTick) && ballTick > s.tick ? replayBall : undefined
    updateModels(s,dt,replayActive ? replayOptions : undefined,ballTick,replayActive ? undefined : playerTicks,ballView)
    broadcast.update(s,dt,seat)
    const close = replayActive && replayAngle === 'pitchside' && !reducedMotion
    if (close) {
      // B11 also detects rewinds, forward seeks and match changes.
      if (camera !== replayCamera) pitchside.reset()
      pitchside.update(s,dt)
      camera = replayCamera
    } else {
      camera = liveCamera
    }
    scene.userData.weather = s.settings?.weather === 'rain' ? 'rain' : 'dry'
    lights.update(ballView ? {...s,ball:{...s.ball,...ballView}} : s,dt,camera)
    stadium.update(s,dt,camera)
    if (softwareLow && directLow && !replayActive) renderer.render(scene,camera)
    else film.render(scene,camera,dt)
    onFrame?.({renderer,scene,camera,models,ball:ball.root})
    if (pace) submitted = performance.now()
  }
  function project({x,y,z}) {
    const point = new THREE.Vector3(x,y,z).project(camera)
    if (Math.max(Math.abs(point.x),Math.abs(point.y),Math.abs(point.z)) > 1) return null
    return {x:(1+point.x)*canvas.clientWidth/2,y:(1-point.y)*canvas.clientHeight/2}
  }
  function forward() {
    const d = liveCamera.getWorldDirection(new THREE.Vector3())
    const length = Math.hypot(d.x,d.z) || 1
    return {x:d.x/length,z:d.z/length}
  }
  function resize(maxWidth = Infinity) {
    pace = capped || (quality === 'low' && Number.isFinite(maxWidth))
    const ratio = capped ? Math.min(1,960/innerWidth) : Math.min(devicePixelRatio,quality === 'low' ? 1 : 1.5)
    renderer.setPixelRatio(Math.min(ratio,maxWidth/innerWidth))
    renderer.setSize(innerWidth,innerHeight,false)
    for (const lens of [liveCamera,replayCamera]) {
      lens.aspect = innerWidth/innerHeight
      lens.updateProjectionMatrix()
    }
  }
  let disposed = false
  function dispose() {
    if (disposed) return
    disposed = true
    for (const id of models.keys()) remove(id)
    surface?.dispose()
    broadcast.dispose()
    ball.dispose()
    film.dispose()
    lights.dispose()
    stadium.dispose()
    field.dispose()
    renderer.dispose()
    renderer.forceContextLoss()
  }
  resize()
  return {quality,softwareLow,ready,draw,advanceReplay,resetHistory,forward,project,resize,configure,dispose}
}
