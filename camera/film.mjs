import { vertex, bright, reduce, composite, lowOutput } from './film-shaders.mjs'
import { createVolume } from './volume.mjs'

/** @typedef {{x:number,y:number,z:number}} XYZ */
/** @typedef {{position:XYZ,direction:XYZ,color?:{r:number,g:number,b:number},intensity?:number}} Bank */

/**
 * Full-canvas broadcast output. Leaves exposure, output space and camera to
 * the host. Pass B08's floodlights array (world metres, axis into field).
 * @param {typeof import('three')} T
 * @param {import('three').WebGLRenderer} renderer
 * @param {{quality?:string|number,floodlights?:Bank[],emitters?:Bank[],bloom?:boolean,volume?:boolean,grade?:boolean}} [options]
 */
export function createFilm(T, renderer, {
  quality = 'high', floodlights, emitters, bloom = true, volume = true, grade = true
} = {}) {
  const banks = floodlights ?? emitters ?? []
  let pipeline, disposed = false
  const low = quality === 'low' || quality === 0
  let direct = (low && (!volume || !banks.length)) || quality === 'overhead' ||
    !renderer.capabilities?.isWebGL2 ||
    (!low && !renderer.extensions.has('EXT_color_buffer_float')) || renderer.capabilities.logarithmicDepthBuffer ||
    renderer.capabilities.reversedDepthBuffer

  /** @param {import('three').Scene} scene
   * @param {import('three').Camera} camera
   * @param {number} dt No temporal feedback, including replay seeks.
   */
  function render(scene, camera, dt) {
    if (disposed) return
    if (direct || !camera.isPerspectiveCamera || renderer.getRenderTarget() ||
        renderer.getScissorTest() || renderer.xr.isPresenting) {
      renderer.render(scene, camera)
      return
    }
    const tone = renderer.toneMapping
    const onError = renderer.debug.onShaderError
    const check = renderer.debug.checkShaderErrors
    const autoReset = renderer.info.autoReset
    let drawingScene = false
    try {
      pipeline ??= createPipeline(T, renderer, banks, bloom && !low, volume, grade && !low, low)
      pipeline.resize()
      renderer.setRenderTarget(pipeline.hdr)
      drawingScene = true
      renderer.render(scene, camera)
      drawingScene = false
      renderer.info.autoReset = false
      let failure
      renderer.debug.checkShaderErrors = true
      renderer.debug.onShaderError = (gl, program, vs, fs) => {
        failure = new Error([gl.getProgramInfoLog(program), gl.getShaderInfoLog(vs),
          gl.getShaderInfoLog(fs)].join('\n'))
        onError?.(gl, program, vs, fs)
      }
      if (!low) renderer.toneMapping = T.NeutralToneMapping
      pipeline.finish(camera, scene.userData?.weather === 'rain')
      if (failure) throw failure
    } catch (error) {
      if (drawingScene) throw error
      direct = true
      console.warn('Broadcast film unavailable, using direct rendering.', error)
    } finally {
      renderer.setRenderTarget(null)
      renderer.info.autoReset = autoReset
      renderer.toneMapping = tone
      renderer.debug.onShaderError = onError
      renderer.debug.checkShaderErrors = check
    }
    if (direct) {
      pipeline?.dispose()
      pipeline = undefined
      renderer.render(scene, camera)
    }
  }

  return { render, dispose() {
    if (!disposed) pipeline?.dispose()
    disposed = true
  } }
}

export default createFilm

function createPipeline(T, renderer, emitters, bloom, volume, grade, low) {
  const gl = renderer.getContext()
  const size = new T.Vector2()
  const planes = new T.Vector2()
  const targets = []
  function target(scale, name, extra = {}) {
    const rt = new T.WebGLRenderTarget(1, 1, {
      type: T.HalfFloatType, colorSpace: T.LinearSRGBColorSpace, depthBuffer: false, ...extra
    })
    rt.texture.name = 'Film ' + name
    targets.push({ rt, scale })
    return rt
  }

  const aa = !low && gl.getContextAttributes()?.antialias &&
    gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES).includes(4)
  const hdr = target(1, low ? 'Low' : 'HDR', {
    depthBuffer: true, depthTexture: new T.DepthTexture(1, 1)
  })
  // In r180 this local target flag enables per-material tone mapping
  // offscreen. Low turf opts out, while kits and ball use the host curve.
  // Store the host's encoded output verbatim in RGBA8, without an
  // automatic sRGB transfer on write or decode on read.
  if (low) {
    hdr.isXRRenderTarget = true
    hdr.texture.type = T.UnsignedByteType
    hdr.texture.colorSpace = renderer.outputColorSpace
    hdr.texture.internalFormat = 'RGBA8'
  }
  const seed = bloom ? target(2, 'bright') : null
  const core = bloom ? target(4, 'core') : null
  const halo = bloom ? target(8, 'halo') : null
  const mist = volume && emitters.length ? target(low ? 8 : 4, 'air', {
    type: low ? T.UnsignedByteType : T.HalfFloatType
  }) : null

  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.Float32BufferAttribute([-1,-1,0, 3,-1,0, -1,3,0], 3))
  const screen = new T.OrthographicCamera()
  const passes = []
  function pass(name, fragmentShader, values, toneMapped = false) {
    const uniforms = {}
    for (const [key, value] of Object.entries(values)) uniforms[key] = { value }
    const material = new T.ShaderMaterial({
      name, vertexShader: vertex, fragmentShader, uniforms, toneMapped,
      depthTest: false, depthWrite: false, blending: T.NoBlending
    })
    const mesh = new T.Mesh(geometry, material)
    mesh.frustumCulled = false
    passes.push(material)
    return mesh
  }
  const input = { source: hdr.texture, zBuffer: hdr.depthTexture }
  const extract = bloom && pass('FilmBright', bright, input)
  const down = bloom && pass('FilmReduce', reduce, { source: seed.texture })
  const fog = mist && createVolume(T, pass, emitters, hdr.depthTexture, planes, low)
  const output = pass('FilmOutput', low ? lowOutput : composite, {
    ...input, planes, bloom, grade, volume: false,
    core: core?.texture ?? null, halo: halo?.texture ?? null, mist: mist?.texture ?? null
  }, !low)

  let width, height
  function resize() {
    renderer.getDrawingBufferSize(size)
    if (size.x === width && size.y === height) return
    width = size.x
    height = size.y
    if (Math.max(width, height) > renderer.capabilities.maxTextureSize)
      throw new Error('Film target exceeds GPU limit')
    // Bound the extra multisample colour/depth storage to about 110 MiB.
    hdr.samples = aa && width * height <= 2400000 ? 4 : 0
    for (const { rt, scale } of targets) {
      rt.setSize(Math.max(1, Math.ceil(width / scale)), Math.max(1, Math.ceil(height / scale)))
      renderer.setRenderTarget(rt)
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
        throw new Error(rt.texture.name + ' framebuffer incomplete')
      // A color-only framebuffer can be complete even if depth allocation
      // failed. Check once per size before sampling the Low scene depth.
      if (low && rt === hdr && gl.getFramebufferAttachmentParameter(gl.FRAMEBUFFER,
          gl.DEPTH_ATTACHMENT, gl.FRAMEBUFFER_ATTACHMENT_OBJECT_TYPE) !== gl.TEXTURE)
        throw new Error('Film scene depth texture unavailable')
    }
  }

  function draw(mesh, target) {
    renderer.setRenderTarget(target)
    renderer.render(mesh, screen)
  }

  function finish(camera, rain) {
    planes.set(camera.near, camera.far)
    if (bloom) {
      draw(extract, seed)
      down.material.uniforms.source.value = seed.texture
      draw(down, core)
      down.material.uniforms.source.value = core.texture
      draw(down, halo)
    }
    const visible = fog && fog.update(camera, rain)
    if (visible) draw(fog.mesh, mist)
    output.material.uniforms.volume.value = !!visible
    draw(output, null)
  }

  function dispose() {
    for (const { rt } of targets) rt.dispose()
    for (const material of passes) material.dispose()
    geometry.dispose()
  }
  return { hdr, resize, finish, dispose }
}
