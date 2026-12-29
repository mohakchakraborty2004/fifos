# Broadcast film

Use the local Three r180 instance. Create one film per renderer after B07
lighting, and keep the existing camera update, resize and projection logic.

```js
import { createFilm } from '../camera/film.mjs'
import { floodlights } from '../stadium/index.mjs'

const film = createFilm(THREE, renderer, { quality, floodlights })
// After selecting the displayed camera and updating lighting and stadium,
// use the displayed state s for both live play and replay.
scene.userData.weather = s.settings?.weather === 'rain' ? 'rain' : 'dry'
film.render(scene, camera, dt)
// At teardown, before disposing the renderer
film.dispose()
```

The named and default exports refer to the same factory. `floodlights` takes
precedence over the `emitters` alias. Supply one array of up to 16 B08 banks.
Each has a world-space `position` in metres and a `direction` from the bank
toward its target, both plain XYZ objects. Optional `color` uses linear RGB
fields r, g and b, defaulting to white. Relative `intensity` defaults to 1.
Zero disables a bank. Scattering uses these values directly and adds no
scene lights. Without banks there is no scattering. Set any of `grade`,
`bloom`, `volume` to false at creation for matched-frame comparisons.

## Renderer contract

Use a full-canvas PerspectiveCamera and the default sRGB drawing buffer.
Film sizes its targets from the drawing buffer and leaves pixel ratio,
camera transforms, exposure, output space and environment to the host.
Render the HUD separately. Both film paths render the scene once with
sampleable depth. Rain increases scattering. Missing weather defaults to dry.

### Low

With the stadium banks and default options, Low uses two render targets.
The full-size RGBA8 scene target has a depth texture. Three r180's local
`isXRRenderTarget` flag preserves each material's tone mapping choice and
the host's display encoding in that target. The final pass does not apply
another display transform.

The RGBA8 air target is 1/8 of each drawing-buffer dimension, rounded up
(120×68 at 960×540). The air pass takes four samples per intersecting beam.
RGB stores square-root radiance and alpha stores view depth in whole metres
up to 255 m. The full-size composite checks filtered depth against scene
depth, rejects background light at foreground edges and adds scattered
light using a gamma-2 approximation. Low skips bloom, grading and film
MSAA. It needs no floating-point colour attachment. At 960×540 the two
targets use about 4 MiB including four bytes per scene depth sample.

### High

High requires `EXT_color_buffer_float`. It renders to linear RGBA16F with
sampleable depth so pitch paint blends in scene light. Bloom thresholds
individual pixels at half resolution, excluding sky depth. Quarter and
eighth-size reductions form two glare radii. Very bright reflections can
also bloom. The quarter-size RGBA16F air pass takes 12 samples per
intersecting beam. The final pass upsamples air with depth weights, adds
air and bloom in linear light, grades the image and applies Three's Neutral
tone mapping and a single display encoding.

With all effects enabled, High adds up to five triangle draws. At 1920×1080
its targets use about 30 MiB assuming four bytes per depth sample. A context
with antialiasing and RGBA16F 4× support can add about 95 MiB for MSAA.
Film disables MSAA above 2.4 million pixels. Driver allocations vary.

## Limits and fallbacks

Both tiers cull beams against the frustum. Offscreen lamps can still light
visible air. Each ray stops at scene depth and integrates only inside the
beam's 42 m axial range. A screen-space probe checks for blockers between
the lamp and each sample. Hidden and offscreen blockers can be missed.
Reduced-resolution sampling can shimmer at moving silhouettes, especially
in close Pitchside views on Low. Film keeps no frame history.

Low renders directly with `volume: false` or an empty bank array. High can
still apply bloom and grading without banks. Film also bypasses processing
without WebGL2, on High without float target support, with logarithmic or
reversed depth, and for non-perspective cameras, active XR, scissored or
offscreen draws. Integration uses the separate 2D view for Overhead.

Film checks framebuffer completeness at allocation and resize. Low also
checks that the scene depth texture is attached. Target or post-processing
failures warn once, release film resources and switch that film instance
to direct rendering. Errors from the host scene propagate. Film restores
the renderer's target, tone mapping, shader error handler, debug check flag
and statistics reset policy even on errors.

**Online software rendering.** Integration can temporarily switch Low to
direct 3D rendering after sustained online stalls. This bypasses film,
including scattering, while keeping the selected graphics preference.
An explicit view change or leaving the room resets this fallback.
Integration owns the stall detection and reset. Film does no frame timing.

## Reproduction

Run in the integration tree with Node 22, local three@0.180.0, B01 pitch
and B07 lighting. The second command also runs real shader and pixel checks
in a local Chromium with SwiftShader.

```sh
node --test tests/B11-film.test.mjs tests/B11-volumes.test.mjs tests/B11.test.mjs
B11_CHROME=/path/to/chromium node --test tests/B11-film.test.mjs tests/B11-volumes.test.mjs
```

The volume test checks dry and rain scattering, thin foreground edges,
resize, disposal and Low fallback after losing a framebuffer attachment.
The film test uses B08’s roof and bank export when present. On the v1
base it uses equivalent plain descriptors and a diagnostic HDR panel.
It compares the two option names, effect toggles, an opaque foreground card,
a direct-rendered grey reference and linear render-target readings at three
paint opacities. Keep the camera and lighting fixed for comparisons. At
normal midfield zoom the roof can be above the frame. Use the existing
0.75× camera setting to inspect the lenses and confirm the pitch stays clear.
