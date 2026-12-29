# D03 · Gameplay comparison

**Integration pending.** Run `node --test tests/D03.test.mjs` to check arithmetic and capture guards. Only inspected gameplay from the integrated client counts as visual evidence.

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
