# D03 · Gameplay comparison

Run `node --test tests/D03.test.mjs` to check arithmetic and capture guards. Only inspected gameplay from the integrated client counts as visual evidence.

## Capture

Use the integrated checkout with Node 22, Playwright, Chromium and Playwright's FFmpeg installed. Start the game server. Use a new output directory outside the checkout for each build and view. This example starts a headed session from the repository root. Set `PLAY_URL` to the served client URL and join from a separate client. Press Enter in the terminal at the matching view during live play.

```sh
BUILD=$(git rev-parse HEAD) node --input-type=module -e '
import { chromium } from "playwright"
import { createInterface } from "node:readline/promises"
import { captureRun } from "./visual-qa/index.mjs"
const browser = await chromium.launch({ headless: false })
const input = createInterface({ input: process.stdin, output: process.stdout })
try {
  const run = await captureRun(browser, {
    directory: "/tmp/fifos-midfield-first", build: process.env.BUILD,
    scenario: "Midfield, default camera, seat 0", video: true
  }, async (page, capture) => {
    await page.goto(process.env.PLAY_URL)
    await input.question("Enter at midfield during live play ")
    await capture("midfield")
    await input.question("Enter to stop recording ")
  })
  console.log(run)
} finally {
  input.close()
  await browser.close()
}'
```

For repeatable inputs, drive the page in the callback with the integration scenario and await each `capture(label)` in sequence. Record controls, camera settings, graphics tier, seat and browser version with the scenario. Save the same labels on recheck. The default viewport is 1344 × 752 for midfield. Use `viewport: { width: 1920, height: 1080 }` for the left box. Keep HUD and canvas together. Check the image for letterboxing, overlays, replays and cuts before measuring.

Each successful run writes PNGs, `run.json` and optionally `run.webm`. The JSON gives UTC run start, elapsed screenshot request times in ms, PNG dimensions, build, scenario and the latest public match metadata received before and after each request. Network ticks cannot establish rendered frame times. Inspect actual video presentation timestamps and account for duplicate frames. Trim lobby and room details out of any shared clip. Keep working captures outside Git.

## Evidence and recheck

- **Midfield** · A01 `d882e6a`, [chapter preview around 12:09.900](https://youtu.be/cgDlmvU2sA4?t=729) by filename. The 336 × 188 still supports composition only. Its centre-circle span is about 129 ± 4 px, or 38.4% of width. Estimated coverage through the spot is about 48 m assuming negligible yaw. Near and far figures stand 14–18 and 8–12 px tall. The bright fleck is ambiguous.
- **Left box** · [Static thumbnail](https://i.ytimg.com/vi/cgDlmvU2sA4/hqdefault.jpg), time unknown. Active 480 × 270 area begins at y = 45. Approximate ball position is 38% across and 43% down. Its point estimate has no measured tolerance. Compare turf, contact shadows, far stand, silhouettes and HUD clearance visually.
- **Held out** · [12:30–12:40](https://youtu.be/cgDlmvU2sA4?t=750) remains unseen. Lock the build settings before inspection. If inaccessible or unsuitable, record that limitation and keep both still comparisons separate. There is no temporal reference from either still or the proposed drill.

Call `compareFrame("midfield", run.frames[0], marks)` or use `"leftBox"`. Read native PNG pixels from the top left. Use `spot` and `ball` as [x, y], `circleX` as [left, right] at spot height, `circleY` as [far, near] on halfway and `grassY` at halfway. For `near` and `far` use [head y, planted sole y] at comparable depths, excluding markers and shadows. For midfield match boots around preview rows 154 and 79. Omit unmatched cues. Report signed deltas in preview pixels with reading uncertainty. Bands describe approximate observations.

Use `measureSequence({ pass, turn, ball })` on each continuous matched sequence. Log endpoint timestamps in seconds, frame uncertainty and event definitions from the module. Sample the ball at equal time intervals, recording visible, lost and unjudged counts. Keep engine-only values separate until equivalent footage is verified.

Rank three observed differences by impact on reading play at normal speed, then by persistence. For each retain the reference locator, PNG label, clip time, measured gap or visible symptom and responsible owner. After corrections repeat the same scenario and compare both captures against the same reference. Report the two build IDs, signed changes, residual differences and any unmatched conditions. Leave unavailable comparisons open.

## Matched realism inspection

Use a clean checkout of the build under study with the D03 harness overlaid. Keep the unmodified game server on loopback. Start it with `PORT=7315 node server.mjs`. In another shell run the following from the same directory, setting BUILD to the full SHA of the served game. Playwright and Chromium are required here.

```sh
BUILD=4fb2fa4f2b894f92d6bcc135fa506d2441ce57d1
env -u DISPLAY BUILD="$BUILD" D03_DIR="$(mktemp -d)" node --input-type=module <<'JS'
import { chromium } from 'playwright'
import { captureBaseline } from './visual-qa/index.mjs'
import assert from 'node:assert/strict'
const browser = await chromium.launch({
  executablePath: '/usr/local/bin/chromium', args: ['--enable-unsafe-swiftshader']
})
try {
  for (const mode of ['offline', 'drill', 'recovery']) {
    const runs = []
    for (const tier of ['high', 'default']) {
      const directory = process.env.D03_DIR + '/' + mode + '-' + tier
      const frames = await captureBaseline(browser, {
        url: 'http://127.0.0.1:7315/', build: process.env.BUILD, directory, mode, tier
      })
      console.log(directory, frames[0].graphics, frames.at(-1).score)
      runs.push(frames.flatMap(frame => frame.events))
    }
    assert.deepEqual(runs[0], runs[1])
  }
} finally {
  await browser.close()
}
JS
```

The Playwright document drives the production input, practice, simulation and Three scene modules directly. It bypasses the lobby, HUD and replay. A tick-stamped virtual pad uses the default input basis (+X right and −Z up) to keep commands independent of broadcast camera changes. All events, player positions and outcomes come from the game. The camera clones only render extra angles after a normal draw. Stadium culling still follows the broadcast camera. These are inspection views, separate from gameplay recordings.

On the exact original SHA above an isolated route instruments the scene module in memory for quality selection and render observation. Forced high lifts the software pixel cap. Default leaves the normal selection and cap in place. Subsequent builds need `createScene(canvas, {quality, onFrame})` with `quality` set to `'high'` or undefined and a synchronous callback receiving `{renderer, scene, camera, models, ball}` after draw. Each models entry should provide `athlete.root` and `athlete.joints`. The usual one-argument app path needs no callback. Check the observed tier, dimensions, tone mapping and lights in each manifest.

The baseline uses Harbour, dry conditions, CBA v VGR and seat 0. Review the following moments on both tiers. Tick numbers describe the first build only.

| Mode | Seed | First-build landmarks |
| --- | --- | --- |
| offline | 42 | Kickoff at 185 with kit, grass, reverse grazing angle and stands. Cross at 245, catch at 420 and a player-first slide at 594. The dismissal removes the tackler immediately. |
| drill | 20260054 | D02 opening route. First control at 33, through ball at 45, tackle at 132, control at 158, cutback at 305, shot at 379, goal at 415 and net at 420. |
| recovery | 20260052 | Sprint through the opening, change direction at 68 and slide at 79. Both players stay on after the yellow. The restart moves the players at 110. Use the second camera position after this cut. |

`run.json` holds the input schedule, fixed views, actual broadcast camera, exposure, materials, lights, events and score. Each numbered pose file covers the interval up to that sample since the last file. It records world joint positions, local quaternions, motion state and ball state. The simulation always steps at 60 Hz. Draw every tick in the listed contact windows and at most six ticks apart outside them. This preserves a repeatable motion history without making a real-time performance claim.

On recheck, compare actual events first. If outcomes diverge, keep the same inputs and note the first changed event. Do not equate different impacts at the same tick. Inspect toe positions against the event's 3D contact point, preserving the sub-tick fraction. The toe pivot is inside the boot and the stored pose is at tick end. Their separation alone cannot establish a miss. For player-first challenges with 2D contact positions inspect both skeletons and recovery times. Avoid measuring a restart relocation as foot sliding.

### First run · 4fb2fa4

Chromium 159 with SwiftShader rendered 61 PNGs per tier. Across the three routes all 359 pose samples per tier and all events matched between tiers. Default selected low at 960 × 537. Forced high rendered at 1344 × 752 with a 2048² directional shadow map and normal-mapped turf. Both used neutral tone mapping, exposure 1.07 and no multisample antialiasing. Neither scene had an environment map. The original ball had no texture and roughness 0.65. The two ground-level kickoff views show its response with the same lighting from opposite sides.

For comparison, Sarlo’s planted left toe stayed at (38.829, 0.036, 7.502) m to the nearest millimetre on ticks 379–384. At the shot tick the right toe pivot was 0.130 m from the logged contact centre. Ventel’s left toe was 0.156 m from the tackle centre at tick 132. On the yellow-card route Sarlo’s hips dropped from 0.927 m to 0.746 m on ticks 78–79, then rose to 0.842 m by tick 109. Both players stayed upright. His recovery timer reached zero by 166. The restart relocation at 110 prevents an uninterrupted follow shot.
