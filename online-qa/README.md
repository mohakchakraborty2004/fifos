# FIFOS online acceptance

Use an integrated checkout with Node 22, server dependencies, C01, Playwright
Core and Chromium. Run the server in one terminal and the tests in a second.
Use a dedicated loopback instance with no other matches.

```sh
PORT=7315 FIFOS_TEST_MODE=1 npm start
```

```sh
export FIFOS_QA_URL=http://127.0.0.1:7315
export FIFOS_QA_CHROMIUM="$(command -v chromium)"
node --test tests/D01.test.mjs
```

On headless Linux with Chromium and no working X display, run the last
command under `xvfb-run -a` so WebGL can initialize before the app connects.
If Playwright manages Chromium, omit FIFOS_QA_CHROMIUM. With no QA URL the
suite skips every integration test. A missing host at a configured URL fails.
For targeted runs use e.g. `node --test --test-name-pattern='rooms|journey' tests/D01.test.mjs`.
Other patterns include `save`, `reload`, `timeout`, `network`, `100 ms` and `Playwright`.
Allow about five minutes per open-play match. The full suite runs five of
these, two UI scenarios, a 45-second grace period and shorter room tests.
Each profile plays one match to completion plus the start of its rematch.
Keep the diagnostic output from every run, including scoreless matches.

- `testRooms({url})` races two guests and checks refusal, leave and expiry.
- `testLoading({url,createSync})` withholds one load acknowledgement for the
  30-second server timeout and checks settings lock, lobby recovery and stale load.
- `testQuit({url,createSync})` sends the second load acknowledgement and
  intentional leave back-to-back. Both snapshots must have the same tick.
  The first client must display full time, then reject the repeated final
  snapshot and the stale opening snapshot without changing its sample.
  Run with `--test-name-pattern=quit`.
- `testTimeout({url})` keeps the standard six-minute halves so grace expires
  before full time. The survivor claims a forfeit after the server offers it.
  The winner comes from the full-time event, independent of goals scored.
- `testReload({url})` closes a live guest socket after sending three
  consecutive action edges. The new connection initializes its first input
  from the snapshot's `inputSeq`. The processed `ack` may be lower if the
  disconnect discarded queued actions.
- `testSave({url,log})` isolates the long kickoff strike. Home moves +Z,
  holds shield and charges power for 0.85 s, aiming parallel to
  (1, 0.20800395216). Away covers the flank and calls its keeper out.
  Both sockets must see the same kick and subsequent save with an official
  save credit and a score of 0–0. A goal or miss fails this check.
- `testOpenPlay({url,log,transport,createSync,rtt,skipReplay})` is the
  default journey, network and Chromium protocol test. Only url is required.
  Each side plays 120-second halves with its own client and a 60 Hz
  manual-aim driver. At first load and rematch the test compares 60 samples
  through tick 180, checking the frozen match clock, positions and restart.

  Both players loft the kickoff forward (0.69 s), sprint to intercept, look
  for space and play through balls or cutbacks. After releasing either,
  the passer can request a switch if control has yet to transfer. In defense
  each side presses for tackles and calls a keeper rush near its box. The
  driver extrapolates from its own received positions and velocities over
  the configured RTT. A central approach inside the last 23.5 m prompts a
  power shot aimed roughly 2.8 m off center, away from the keeper, adjusted
  for lateral drift. Charge time is 0.24 s on approach or 0.10 s in close.
  A rushing keeper can prompt a 0.40 s chip.

  A qualifying goal needs a manual open-play release preceded by a press
  and hold. The last kick before the goal must match that release by side,
  player, action and tick window, with no intervening restart. The release sequence cannot
  exceed the ack on the shooting seat's first frame containing that kick. The JSON
  diagnostics include `presses` by side, `openPlayAttempts`, confirmed
  `openPlayShots` with release controls and subsequent contact, and
  `goals[].finish` for qualifying goals. Inspect `shot.path` (ball XYZ and
  keeper XZ) and `shot.contacts` for the first shot.
- `testJourney({url,log,transport,createSync,rtt,skipReplay,power})` retains
  the earlier 15-second-half diagnostic. Set `FIFOS_QA_LEGACY=1` to run it
  with a curling kickoff or add `FIFOS_QA_POWER=1` for a shielded kickoff
  shot. A saved or blocked strike can leave this short match scoreless.

  Both journeys use ordinary inputs and server-selected seeds.
  Neither can set scores or arrange player positions. A run missing
  a pair of tackle outcomes, a goal, or nonempty statistics for both sides
  fails its coverage check even if rematch worked. Official goals must match
  the final score. The team responsible for each observed shot, pass and
  tackle must have a positive count for that action. Rematch must start with
  zero statistics and no old events or bookings. For simultaneous tackles
  the two drivers press on a common observed tick while both selected players
  are close to the ball. Other controls continue between attempts. The report
  gives both outcome ticks because the links can deliver presses at different
  times. A null outcome means the original player's event was unconfirmed.
  Compare diagnostics by match ID, server seed, action sequence and event tick.
  These identify a run. Repeating the CLI can produce a different seed.
- `testLobby({url,browser})` uses two independent app pages, forms and B04
  keyboard bindings through acknowledged movement and actions. The
  `real lobby` test uses two Chromium processes. It holds D/A, taps J for
  150 ms then immediately K for 250 ms, and requires one press and release
  per key on each socket. Separately,
  `playwrightTransport(browser)` runs the full protocol journey through native
  Chromium sockets in independent contexts using the server's own
  `/contracts/index.mjs` as a same-origin document.
  That check exercises rematch messages without clicking the Rematch button.
- The `direct browser` test uses two independent 1280×720 Chromium processes
  on the real UI. It holds D/A and J for 320 ms then observes ten seconds of
  normal gameplay. CDP measures outgoing input bursts and gaps. No network
  impairment or intentional retry is active. Each player must release once,
  see one identical kickoff pass, and receive no input rejections. Queue
  rejections are counted separately from other RATE_LIMITED errors.
- Set `FIFOS_QA_SKIP_REPLAY=1` to send two staggered skip votes during the
  first goal hold. The normal run requires a kickoff event 180 ticks after
  the goal. The skip run requires both votes and an earlier kickoff.

## Cooperative own goal at 180 ms

Run this one case against a fresh loopback server. Use separate terminals
for the server and client. The passive server trace identifies each rejected
action and edge, since a cumulative ack can advance past a rejected command.

```sh
PORT=7315 FIFOS_TEST_MODE=1 FIFOS_QA_TRACE=1 node --import ./online-qa/trace.mjs server.mjs
```

```sh
FIFOS_QA_URL=http://127.0.0.1:7315 node --test --test-name-pattern=cooperative tests/D01.test.mjs
```

`testCooperativeGoal({url,createSync,log})` fixes RTT at 180 ms. Two manual
seats use one scripted sequence with the normal jitter and loss model.
Home takes a straight shot toward +X after 54 input intervals. Away covers
+Z and stops. Once the away keeper is selected with the ball in hand, away
holds pass toward +X for 12 intervals to throw into its own goal. The only
duplicate is a stale home shot release sent to verify rejection. No fresh
attempt is issued on a miss. After the three-second goal hold, away takes
the kickoff with a six-interval pass toward −X. Both press tackle once on
the same observed tick at least 42 ticks after the pass. The test records
both decisions, including misses, and checks event IDs, score and stats.

The controls and transition conditions are fixed. Seeds, arrival ticks and
physical outcomes can vary. This case is independent of the required
open-play goal and the separate power-shot save. See
[measured results and the retained scoreless run](evidence.md).

## Reading evidence

All traffic stays on this machine. The 50, 100 and 180 ms profiles simulate
delay with seeded jitter of ±20% per leg. Each message has a 2% simulated
loss probability. Lost disposable movements are omitted. For reliable frames
an extra RTT stalls the ordered queue, preserving delta dependencies.
Frames that become due together are delivered as a burst. There is no
post-loss pacing or modification of the host limiter.
The traffic summary compares peak command creation and dispatch over one
second and reports the largest group dispatched in a single 60 Hz interval,
including relative send times and any server queue or rate errors.
`errorCounts` covers the connection through full time. `errors` lists the
last five codes on that connection. This is
application-level impairment. It does not measure TCP packet loss, WAN
reachability, separate hardware or public hosting.

For per-command rejection evidence, start a separate instrumented server
from the integration root, then run the same network tests against it.

```sh
PORT=7315 FIFOS_TEST_MODE=1 FIFOS_QA_TRACE=1 node --import ./online-qa/trace.mjs server.mjs
```

This optional preload observes ws sends on loopback and pairs B05's
synchronous errors with the incoming request. It sends nothing and leaves
the limiter and queues intact. Compare each `D01` record's seat, match ID,
sequence, action, edge and reason with the client trace. Keep intentional
STALE_SEQ and STALE_MATCH retries and post-fulltime NOT_PLAYING separate
from queue and rate errors. Check the totals against client rateErrors.
Use an uninstrumented server for baseline timings. A cumulative ack alone
cannot identify which individual inputs were accepted.

Per-connection diagnostics report JSON payload bytes excluding framing and
compression, cumulative command-to-ack latency, and C01 correction distances
reported by onCorrection before visual smoothing. Input-to-photon timing
requires separate instrumentation. Null means no samples. Server clock
ms/tick measures replicated cadence. Check the test server's `/metrics`
stepMs after an isolated run for CPU-side simulation durations. For direct
instrumentation use
`const probe = measureSimulation()` in loopback server instrumentation, pass
`options.onStepMs = probe.onStepMs` to B05, then log `probe.summary()` with the
run. No step cost can be inferred from WebSocket arrival times.

The public v1 event schema has no required command sequence field. Evidence
correlates accepted commands with player IDs, action metadata when present,
event types and tick windows. The equal-tick state checks include both teams,
player identities, bookings, ball, restart, score and statistics. The test
checks distinct goal IDs against the score and observes a quiet window after a
delayed shot retry. A timeout or missing event is evidence to investigate,
not by itself a diagnosis of a server defect.
