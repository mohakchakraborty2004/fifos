# D04 · FIFOS profiles

Use the integrated checkout with Node 22.15+ (synchronous module hooks), installed
dependencies and Playwright Chromium. Run `node --test tests/D04.test.mjs` to
check the measuring code. Those tests cannot establish game performance.

## One run

Use one fresh server and one match per capture. From the root in terminal A,
start the usual loopback test build. The preload only wraps the exported B05
`createHost` dependency boundary. Look for its printed PID.

```sh
PORT=8080 FIFOS_TEST_MODE=1 FIFOS_PERF_SERVER=/tmp/server.json \
  NODE_OPTIONS="--import=./perf/server.mjs" npm start
```

In terminal B, inject the integration install's Playwright into the browser
driver. Use the same port. In headless Linux with an inaccessible X display,
prefix the node command with `env -u DISPLAY`. Record any software renderer.

```sh
FIFOS_QA_URL=http://127.0.0.1:8080 node --input-type=module > /tmp/client.json <<'JS'
import { chromium } from 'playwright'
import { captureClient } from './perf/index.mjs'
const run = await captureClient(chromium, {
  url: process.env.FIFOS_QA_URL,
  durationMs: 60000
})
console.log(JSON.stringify(run))
JS
```

After the browser closes, run the exact `kill -USR2 <pid>` printed by the
server. This saves the in-memory tick log locally on POSIX. Wait for the
sample count before stopping npm. Then generate a report.

```sh
node perf/report.mjs /tmp/server.json /tmp/client.json > /tmp/before.json
# After the owner changes the build, repeat both captures with new filenames.
node perf/report.mjs /tmp/server2.json /tmp/client2.json /tmp/before.json
```

The default driver joins two separate browser contexts, chooses CBA and VGR,
readies both seats and observes without pressing gameplay keys. Both clients
and the server share the machine. Only Home is instrumented. Supply
`join: async (home, away) => { ... }` to reuse an integrated lobby script
and `drive: async (home, away) => { ... }` to run a recorded input sequence
using Playwright pages. The latter replaces the timed wait and starts once
Home has drawn and received state. Keep the sequence, settings, quality,
seed when available, browser flags and hardware alongside each capture.
Use normal controls to win a corner, crowd the box and break after a turnover.
Use separate runs if needed. No outcomes, seat checks or state are overridden.
15-second halves are optional in loopback QA and can truncate scenarios.

## Reading the evidence

- Match id and latest received snapshot/delta tick associate each frame with
  server state. This approximates the displayed scene when interpolation lags.
  The first 180 ticks after the initial sample are warm-up. Check unmatched
  frames, real 1920 × 1080 drawing buffers, 22 players and the hardware fields.
  A software GPU result describes only that environment.
- Client intervals use rAF timestamps for callbacks submitting WebGL2 draws
  on a connected canvas in a foreground document. FPS is 1000 / mean interval.
  Callback time includes JS and draw submission. Long preceding callbacks
  can explain late frames. GPU completion, compositor and scanout are unmeasured.
  Probes add draw wrappers and one extra JSON decode per received message.
- Server total covers synchronous work inside B05's A02 loop callback,
  including simulation via `options.onStepMs` and both C01 encodes when due.
  Other time includes dispatch, serialization outside the codec and send
  submission. Server Hz includes scheduling delays. Inspect which costs exceed
  half of each slow tick. Raw tick rows include calls, timing and scene evidence.
- `crowdedCorner` requires a corner restart or up to three subsequent seconds
  and at least eight active players in that penalty area. `fastCounter` requires
  a live turnover within five seconds, two teammates moving forward at least
  5 m/s and the ball travelling forward at least 6 m/s. These are detection
  heuristics. Check playback before attributing a bottleneck to a scenario.
- Report median, nearest-rank p95, counts and misses above 1000/60 ms for
  frames and ticks. Timestamp rounding can place 16.7 ms just above budget.
  Null metrics mean absent coverage. An idle run or a missing scene cannot
  satisfy §8. Review sample size before drawing conclusions. Baseline deltas
  are new minus old in ms. Check changed conditions and compare like scenes.
  For rendering pressure, ask owners to vary crowd, grass, reflections and
  shadows separately first. Preserve input sampling, physics and referee logic.

## 1080p quality comparison

Start the server above with `PORT=7315`. For a live run with one browser,
inject D01's WebSocket peer for Home. Away joins through the normal lobby
and uses the keyboard. Home aims a power kickoff back toward its own end
and chases the ball. Play continues through tick 1950. Repeat for each
preset with a fresh server or separate filenames. Use the same USR2 and
report commands as above. Inspect phases and error totals, since a stalled
kickoff or rejected inputs can skew timing. Online seeds vary by match.

```sh
env -u DISPLAY QUALITY=low node --input-type=module > /tmp/client.json <<'JS'
import { chromium } from 'playwright'
import { openClient, until } from './online-qa/client.mjs'
import { captureWithPeer } from './perf/index.mjs'
const url = 'http://127.0.0.1:7315'
const launch = { executablePath: '/usr/local/bin/chromium' }
console.log(JSON.stringify(await captureWithPeer(chromium, {
  url, launch, quality: process.env.QUALITY, openClient, until
})))
JS
```

All drivers support `auto`, `low` and `high`. Auto preserves the game's
renderer detection (SwiftShader caps the buffer at 960 × 540 in this build).
For the two forced presets the probe withholds the optional WebGL debug
extension from the app so it takes its normal device-pixel-ratio path.
It queries the original extension to report the real renderer. Low creates
the scene at width 768 to engage the game's narrow-screen preset, then
resizes to 1920 × 1080 before sampling. High starts at 1920 × 1080.
Inspect actual buffers and triangle counts when this selection logic changes.
The two-browser driver's unmeasured opponent always uses auto.

## Matched sequences

Run the following separately from live play. It measures the production
`createScene().draw` path at fixed game ticks, including shadows, stadium,
players, ball and camera. Each run renders the same snapshots from a seeded
11v11 game driven through `integration/simulation.mjs` using v1 commands.
There are no fixture states. Capture searches up to 180 game seconds and
fails if the scenarios cannot be found. Save the original clips when
comparing renderers across simulation changes. Use the same recorded states
for both renderers and label their source revision. Regenerate clips separately
to validate the current simulation. On a slow software renderer, bound a high
preset diagnostic by passing the first 22 rows of each clip (10 warm-up and
12 measured). For 12 samples nearest-rank p95 equals the maximum.
For each scenario the harness feeds every third tick through the scene,
one per rAF with dt 0.05, discards 10 lead-in draws and measures 40.
This isolates rendering from live networking, HUD updates and prediction.
`stepOnlyMs` measures Node simulation work at those sampled ticks. Live
server totals including replication come from the separate online runs.

```sh
env -u DISPLAY node --input-type=module > /tmp/sequences.json <<'JS'
import { chromium } from 'playwright'
import * as simulation from './integration/simulation.mjs'
import { scenarioClips, replayScenarios } from './perf/index.mjs'
const clips = scenarioClips(simulation)
const results = {}
for (const quality of ['low', 'high', 'auto']) {
  results[quality] = await replayScenarios(chromium, {
    url: 'http://127.0.0.1:7315', launch: { executablePath: '/usr/local/bin/chromium' },
    quality, clips
  })
}
console.log(JSON.stringify(results))
JS
```

Triangle totals count submitted WebGL TRIANGLES across all passes, multiplied
by instance count before clipping. Instanced triangles include all instanced
geometry. Compare individual settings in follow-up tests before assigning a
specific cost to crowd, grass or shadow quality.

## Software frame pacing

Run the same clips with `quality: 'auto'` twice. The default measures
successive draws without asking for permission to render. Add
`bounded: true` to the second `replayScenarios` call to respect
`scene.ready()` as the game does. Both runs submit all the same ticks.
The second run retains each tick until the renderer accepts it, so its
intervals include the browser callbacks skipped by the game's pacing rule.
The live game may advance the displayed state while drawing is deferred.

For example, reuse `clips` from the matched-sequence example in one browser
launch per run. Optional screenshots are taken after measurement finishes.

```js
for (const [quality, bounded] of [['low', false], ['auto', false], ['auto', true]]) {
  const id = quality + (bounded ? '-bounded' : '-raw')
  results[id] = await replayScenarios(chromium, {
    url: 'http://127.0.0.1:7315', launch: { executablePath: '/usr/local/bin/chromium' },
    clips, quality, bounded,
    afterCapture: (page, name) => page.screenshot({path: '/tmp/' + id + '-' + name + '.png'})
  })
}
```

Each `pacing` row corresponds to one measured frame. `skips` counts
declined animation callbacks and `deferredMs` measures wall time from
the first decline to acceptance, zero if accepted immediately.
`metrics.deferredFrames` counts affected draws. This delay includes browser
scheduling and may overlap outstanding GPU work. Use the raw replay to
assess throughput. Subtracting percentiles cannot isolate GPU time.

At checkpoint 4b56b25, SwiftShader uses a 960 × 540 buffer at a 1080p
viewport. Its readiness check can defer rendering for another 60 ms
when more than 100 ms elapsed since the previous submission. The forced
1080p presets also bypass this software pacing rule. Compare matched
ticks and buffer dimensions before attributing changes to quality.
The seed-42 baseline measures counter ticks 852–969 and corner ticks
2601–2718 at three-tick intervals.

For live captures, `emptyCallbacks` counts invocations of the same recurring
animation callback between draws that submitted no WebGL work. `afterEmptyMs`
is the interval from the first such callback to the next draw callback.
These are observational proxies for the live render gate. Other early returns
can also contribute. Both fields are absent if the callback identity changed.
Only the bounded replay counts explicit declines from `scene.ready()`.
