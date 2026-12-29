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
Other patterns include `timeout`, `network`, `100 ms` and `Playwright`.
Allow several minutes for full matches, the 45-second grace and browser starts.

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
- `testJourney({url, log, transport, createSync, rtt, skipReplay, power})` uses
  15-second halves. Only url is required. The driver sends real commands from
  both clients. At first load and rematch it compares 60 samples through tick
  180, checking the frozen match clock, player positions and kickoff restart.
  The home side charges a curling kickoff shot for 0.9 seconds. The away
  side covers the flank and calls its keeper out. A deflection can beat the
  dive. To try the alternate power shot set `FIFOS_QA_POWER=1`. The home
  side holds shield, moves toward +Z and charges for 0.85 seconds with
  aim proportional to (1, 0.20800395216). Both sides then chase possession and aim open-play shots at the far
  post. A blocked or saved shot can produce a scoreless run on a healthy
  server. Inspect `shot.path` (ball XYZ and keeper XZ), `shot.contacts`,
  `openPlayAttempts` and `openPlayShots` to distinguish these outcomes.
  It cannot set scores or arrange player positions. A run missing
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

## Reading evidence

All traffic stays on this machine. The 50, 100 and 180 ms profiles simulate
delay with seeded jitter of ±20% per leg. Each message has a 2% simulated
loss probability. Lost disposable movements are omitted. For reliable frames
an extra RTT stalls the ordered queue, preserving delta dependencies.
Frames that become due together are delivered as a burst. There is no
post-loss pacing or modification of the host limiter.
The traffic summary compares peak command creation and dispatch over one
second and reports the largest group dispatched in a single 60 Hz interval,
including relative send times and any server queue or rate errors. This is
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
