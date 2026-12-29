# Broadcast film

Use the local Three r180 instance. Create one film per renderer after B07
lighting, and keep the existing camera update, resize and projection logic.

```js
import { createFilm } from '../camera/film.mjs'
import { floodlights } from '../stadium/index.mjs'

const film = createFilm(THREE, renderer, { quality, floodlights })
// After broadcast, stadium and lighting updates, once per frame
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
The pass reads the actual drawing buffer size on every frame. It never sets
pixel ratio, camera transforms, exposure, output space, environment or PMREM.
B07 supplies the environment and sets exposure to 1.07. Three renders the
scene once to a linear RGBA16F target with sampleable depth. This keeps
B01 paint blending in scene light. The final shader balances the warm key,
adds a small toe lift, pivots contrast at 18% grey and uses the r180 Neutral
curve for exposure and highlight roll-off. Hue-dependent saturation trims
turf while retaining warm skin colours. The only display encoding is Three's
final colorspace chunk. HUD rendering belongs outside this pass.

The output pass temporarily selects Neutral tone mapping. The renderer's
original tone mapping, shader error handler, debug check flag, statistics
reset policy and default target are restored even on errors. The material
link check runs on first use. Target completeness is checked after allocation
and resizing. Film failures warn once and revert to direct rendering. Errors
thrown by the host scene propagate. Low quality, unavailable float targets,
alternate depth conventions, XR, scissored or offscreen renders use the host
renderer directly. The low path allocates no targets.

## Cost and limits

High adds up to five triangle draws. A half-size bright pass thresholds
individual linear pixels before filtering and excludes sky depth. Quarter
and eighth-size reductions form the two glare radii. Luminance 1.65–2.45
is a soft emissive selection, so extremely hot reflections can also bloom.
The quarter-size air pass integrates up to 16 samples per intersecting beam
with inverse-square falloff, directional scattering and extinction. It culls
whole cones against the frustum and rejects nonintersecting ray segments.
Surface depth ends the ray. A screen-space probe checks light-path blockers
and the final full-size pass uses depth-weighted upsampling. Occlusion cannot
recover hidden or offscreen blockers. Offscreen lamps can still light the air.
No frame history or blur is applied to scene detail.

At 1920×1080 these targets use about 30 MiB assuming four bytes per depth
sample. A context with antialiasing and RGBA16F 4× support can add about
95 MiB for multisampling. Above 2.4 million pixels the pass disables MSAA
to bound the cost. Driver allocations vary. GPU frame time needs a hardware
check. Software rendering should use low.

## Reproduction

Run in the integration tree with Node 22, local three@0.180.0, B01 pitch
and B07 lighting. The second command also runs real shader and pixel checks
in a local Chromium with SwiftShader.

```sh
node --test tests/B11-film.test.mjs tests/B11.test.mjs
B11_CHROME=/path/to/chromium node --test tests/B11-film.test.mjs
```

The WebGL test uses B08’s roof and bank export when present. On the v1
base it uses equivalent plain descriptors and a diagnostic HDR panel.
It compares the two option names, effect toggles, an opaque foreground card,
a direct-rendered grey reference and linear render-target readings at three
paint opacities. Keep the camera and lighting fixed for comparisons. At
normal midfield zoom the roof can be above the frame. Use the existing
0.75× camera setting to inspect the lenses and confirm the pitch stays clear.
