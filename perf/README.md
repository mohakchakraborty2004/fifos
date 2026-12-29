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
