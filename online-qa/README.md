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
- `testJourney({url, log, transport, createSync, rtt, skipReplay})` uses
  15-second halves. Only url is required. The driver sends real commands from
  both clients. At first load and rematch it compares 60 samples through tick
  180, checking the frozen match clock, player positions and kickoff restart.
  It cannot set scores or arrange player positions. A run missing
  a contested tackle or goal fails its coverage check even if rematch worked.
  Compare diagnostics by match ID, server seed, action sequence and event tick.
  These identify a run. Repeating the CLI can produce a different seed.
- `testLobby({url,browser})` uses two independent app pages, forms and B04
  keyboard bindings through acknowledged movement and actions. Separately,
  `playwrightTransport(browser)` runs the full protocol journey through native
  Chromium sockets in independent contexts with application scripts blocked.
  That check exercises rematch messages without clicking the Rematch button.
- Set `FIFOS_QA_SKIP_REPLAY=1` to send two staggered skip votes during the
  first goal hold. The normal run requires a kickoff event 180 ticks after
  the goal. The skip run requires both votes and an earlier kickoff.

## Reading evidence

All traffic stays on this machine. The 50, 100 and 180 ms profiles simulate
delay with seeded jitter of ±20% per leg. Each message has a 2% simulated
loss probability. Lost disposable movements are omitted. For reliable frames
an extra RTT stalls the ordered queue, preserving delta dependencies. This is
application-level impairment. It does not measure TCP packet loss, WAN
reachability, separate hardware or public hosting.

Per-connection diagnostics report JSON payload bytes excluding framing and
compression, cumulative command-to-ack latency, and C01 correction distances
reported by onCorrection before visual smoothing. Input-to-photon timing
requires separate instrumentation. Null means no samples. Server clock
ms/tick measures replicated cadence. To measure simulation cost, use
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
