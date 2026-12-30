# FIFOS release checks

## Verified runtime 4cb5116

The broad suite passed **764 tests** with zero failures. All **24 opt-in
checks** passed in separate runs, covering 13 network scenarios, six
browser integration checks and five production-server checks.

D01 ran each long match once. **All five met the original open-play
scoring criterion.** The separate cooperative own goal is excluded.

| Local connection | Score (home–away) |
| --- | --- |
| Direct WebSockets | 5–0 |
| Chromium WebSockets | 0–3 |
| Simulated 50 ms round trip | 2–0 |
| Simulated 100 ms round trip | 4–0 |
| Simulated 180 ms round trip | 2–0 |

At 180 ms, seed `2112702111` produced an open-play goal at tick 9942
and a restart at tick 10122. The rate limiter and input queue rejected
no presses, releases or cancels across the five runs. At 180 ms, the
limiter rejected 57 hold or movement samples.

All connections stayed on one machine. The delay profiles used ±20%
jitter per direction and 2% simulated message loss. WAN play remains
untested. See [D01's per-run measurements](../online-qa/evidence.md)
and the [test procedure](../online-qa/README.md).

## Earlier network baseline

D01 used test revision `8fc42e2` with game revision `e5aa312` plus
`2ca5090`. Two local WebSocket clients finished 3–1. The Chromium socket
run finished 1–2. These measurements describe that earlier build only.

The following runs simulated round-trip delay with ±20% jitter per
direction and 2% message loss. The simulator dropped disposable movement
updates and delayed reliable messages. Paired values show home / away.
The timing and position columns report the 95th percentile.

| Simulated round trip | Score | Input to acknowledgment (ms) | Position correction (m) | Server step (ms) |
| --- | --- | --- | --- | --- |
| 50 ms | 4–1 | 109.559 / 110.156 | 0.178 / 0.173 | 0.494 |
| 100 ms | 1–2 | 186.803 / 187.441 | 0.297 / 0.302 | 0.495 |
| 180 ms | 0–0 | 345.907 / 346.355 | 0.453 / 0.447 | 0.489 |

Mean JSON payload per seat was about 295–307 kB/s downstream and
16–17 kB/s upstream, excluding WebSocket framing.

**The earlier 180 ms run failed the goal criterion** on seed `2678397023`.
The server rejected 24 inputs for exceeding its rate limit, including
two action transitions after the last shot. The data do not establish
why the match ended scoreless.

## Performance comparison on fa4ade2

**Use Automatic for normal play.** D04 compared clean builds of `8dca87c`
and `fa4ade2` on four AMD EPYC cores using Chrome 159 and SwiftShader
at 1920 × 1080 with a device pixel ratio of 1. Both builds missed the
60 fps rendering target. No physical GPU was tested.

### Two clients in live play

Automatic selected Low at 960 × 540. D04 reversed the build order for
the second 30-second run and pooled the samples after warm-up.

| Build and seat | Frames/s | Median frame interval (ms) | 95th percentile (ms) |
| --- | ---: | ---: | ---: |
| `8dca87c` home | 12.32 | 66.7 | 200 |
| `fa4ade2` home | 13.34 | 66.6 | 183.4 |
| `fa4ade2` away | 13.50 | 66.6 | 183.3 |

Home frame rates on `fa4ade2` ranged from 9.63 to 17.09 fps across runs.
That variation limits confidence in the pooled increase. Live play
recorded no input rejections or stale-state probes.

**Server simulation** on `fa4ade2` stayed within the 16.67 ms budget
for all 3,785 steps. The 95th percentile step time was 5.474 ms.

### Matched scenes

Both builds rendered identical 22-player states from seed 42. Each cell
shows the median / 95th percentile frame interval in milliseconds.
Lower values are faster. Automatic used three runs of 40 frames per
scene. Isolated High used 40 frames per scene at native 1920 × 1080.

| Quality and scene | `8dca87c` (ms) | `fa4ade2` (ms) |
| --- | ---: | ---: |
| Automatic, counterattack | 50 / 83.4 | 50 / 83.3 |
| Automatic, corner | 49.9 / 50.1 | 50 / 50.1 |
| High, counterattack | 858.3 / 966.6 | 891.65 / 1049.9 |
| High, corner | 774.95 / 866.6 | 700 / 766.6 |

Automatic timings were nearly unchanged. On High, `fa4ade2` rendered
the counterattack more slowly and the corner faster.

## Performance on ba1e068

D04 reported two separate measurements for `ba1e068`. These results
apply to that revision and test environment only.

**Browser rendering** missed the 60 fps target. Two Chromium 159 clients
ran with tracing off on four AMD EPYC cores using SwiftShader and
Automatic quality. At 960 × 540, the measured rate was **13.37 fps**.
The median frame interval was 66.7 ms and the 95th percentile was 100 ms.
Hardware GPU performance and sustained 60 fps on a 60 Hz display remain
untested.

**Server simulation** averaged **60.015 Hz** in isolation. Over 1,200
ticks, median processing time was 0.434 ms and the 95th percentile was
2.001 ms. No tick exceeded the [server's](../host/match.mjs) fixed
1/60-second time budget.

## Sustained software rendering on 8dca87c

**Use Automatic for normal play.** Switch to **Overhead · 2D** if input
feels slow. D04 ran 30-second J, K, K sequences with two SwiftShader
clients. During slow online play, High first reduces resolution and can
then switch temporarily to Low at 960 × 540. A notice appears and the
game restores the selected High setting on leaving the room.

| Starting settings | Measured client | Frames/s | Frame interval, median / p95 (ms) | Releases recorded after switch |
| --- | --- | ---: | --- | --- |
| High / Automatic | High switched to Low | 14.08 | 66.7 / 99.9 | 43 of 54 |
| Automatic / Automatic | Automatic | 13.374 | 66.7 / 100 | No switch |
| High / High | First client switched to Low | 8.259 | 83.4 / 216.7 | 49 of 53 |
| High / High | Second client switched to Low | 8.517 | 83.4 / 216.7 | 48 of 53 |

Initial frame intervals ranged from 2.60 to 2.92 seconds. Switching to
Low stalled rendering for up to 1.4 seconds. The fallback improved
release delivery over the earlier High runs, but some releases were
still missed. These tests do not establish hardware GPU performance.

**Server timing** was measured separately from browser frame intervals.
The host rejected no inputs. Three of 6,172 simulation steps exceeded
the 1/60-second budget. The longest took 19.57 ms.

## Earlier software rendering and kickoff input

In two 30-second SwiftShader runs on `628540b`, D04 measured
about 3 fps on High even at 540p. High missed most key releases.

| Sustained run | High releases recorded | Automatic peer releases recorded |
| --- | --- | --- |
| 1 | 8 of 31 | 28 of 31 |
| 2 | 5 of 30 | 24 of 30 |

Integration also reported these earlier results for two SwiftShader
clients on `328164b`.

| Graphics quality | Drawing buffer | Result |
| --- | --- | --- |
| Automatic | 960 × 540 | All six release checks passed. |
| Forced High · 3D | 1920 × 1080 | Rendering dropped below 1 fps and kickoff input was missed. |

In a separate short check on `628540b`, the home client used **High** and
the away client used **Automatic**, both on SwiftShader. Both reached live play and registered
movement and all six J/K press and release pairs per seat. The clients
made one check for fresh server state during the inputs. No server errors
were reported.

The High client's drawing buffer narrowed from 1920 to 960 and then
640 pixels. The longest observed frame took **6,283 ms**. This revision
predated the temporary switch to Low.

## Replay coverage

The unpacked `4cb5116` build included the [Pitchside camera](../camera/pitchside.mjs)
from `c3559a2`, the [replay module](../replay/index.mjs) and the seek
corrections from `af6cd81`. All 30 focused camera, replay and seek checks
passed. A separate Chromium test against the unpacked server confirmed
that a goal replay used the close view, retained live control directions
and returned to Broadcast. This check used a practice goal. End-to-end
Pitchside playback in a two-player room remains unverified.

## Earlier multiplayer and graphics rehearsal

Tested integration `00dc71d47a18c642e834e7ecbaedc23dd062c8ee` on one
Linux machine with Node 22.24.0, npm 10.9.9 and Chromium 159.0.8154.112
using SwiftShader. The original export and a second export with updated
release files both passed all six multiplayer checks and both integration
rendering checks. The separate roster and graphics suites passed 77 tests
with no skips. No public server was deployed.

| Feature | Status | Evidence or limit |
| --- | --- | --- |
| Distribution and server | Working and tested | Repeated ZIPs matched. A fresh unpack installed only Three.js and ws from the npm cache. Normal server on port 7315 with loopback only. |
| Saved squads and kits | Working and tested | Eight clubs, 184 players, regeneration in a second process and kit checks for all 64 pairings. |
| Private rooms and kickoff | Working and tested | Manual code and copied invite with prefilled code. Two Chromium processes reached live play in the same match. |
| Input and synchronization | Working and tested | Both seats sent movement before keyup and returned to neutral. The server acknowledged J and K presses, holds and releases with zero errors. |
| Stadium, lighting and ball | Working and tested | WebGL checks covered both goal nets, turf, contact shadows, glass reflections, ball panels and spin, floodlights and high-quality film effects. |
| Players and kits | Working and tested | Two detail levels for all players, shared fabric maps in the match and a geometry hash matching the [source notes](../athlete/MAKEHUMAN.md). |
| Practice and graphics settings | Working and tested | Switched between High, Low, Automatic and Overhead during practice. With WebGL disabled both online players used the overhead view. |
| LAN | Partial | Two browser processes on a virtual guest network joined the host at 192.168.1.23 on port 8080. Both agreed on phase, score, players and ball at tick 522. No physical devices tested. |
| Replay, lineups and rematch | Partial | Checked rendering on replay seeks, a changed lineup and a rematch. No complete end-to-end journey for these features. |
| Gamepads, sound, recovery, full time, AI, keepers, rules and restarts | Implemented but unverified | Outside the scope of this release rehearsal. |
| Internet hosting | Missing | Requires a reachable HTTPS/WSS endpoint or relay. No WAN or TLS test. |
| Career, card collecting, shops and public matchmaking | Missing | Deferred. |

## Input timing

Observed holds from the updated export are below. Software rendering
sometimes delayed automated key events. Every transmitted hold matched
the interval between the browser's key events to the nearest millisecond.

| Run | J home / away (ms) | K home / away (ms) |
| --- | --- | --- |
| Rapid WebGL | 153 / 227 | 327 / 334 |
| Spaced WebGL | 406 / 385 | 389 / 328 |
| Rapid overhead | 150 / 150 | 250 / 250 |
| Rapid WebGL on virtual LAN | 218 / 223 | 306 / 304 |

## Build and verify

For a release engineer with Git, Python 3 and a POSIX shell, run from
the integrated checkout at the reviewed commit. Review changes to assets
and source directories against the packer's allowlist first. The ZIP
contains the source and lockfile. npm supplies dependencies after extraction.

Keep browser code and generated geometry in flat `.mjs` modules inside
the listed runtime directories. When the MakeHuman geometry is present,
the packer requires `athlete/anatomy.mjs`, `athlete/surface.mjs` and
`athlete/MAKEHUMAN.md` together. It preserves the original provenance and
listed license notices verbatim. The export test checks the geometry's
SHA-256 against the packaged provenance and compares all visual modules with
the source. The film pass ships with its shaders and [notes](../camera/film.md).
Keep asset tools, private traces, caches
and raw media outside the release. Review the export for embedded
credentials before packaging. Filename filters cannot detect secrets in code.

```sh
set -eu
build=$(mktemp -d)
mkdir "$build/source" "$build/clean"
git archive HEAD | tar -xf - -C "$build/source"
cd "$build/source"
python3 -B distribution/test_package.py
python3 distribution/package.py "$build/FIFOS.zip"
python3 distribution/package.py "$build/repeat.zip"
cmp "$build/FIFOS.zip" "$build/repeat.zip"
python3 -m zipfile -e "$build/FIFOS.zip" "$build/clean"
cd "$build/clean/FIFOS"
npm ci --omit=dev
PORT=7315 npm start
```

Leave this production server on loopback. In a second terminal at the
same integrated checkout install the test tools separately. With an
existing Chromium executable, export `FIFOS_QA_CHROMIUM` with its absolute
path and omit the browser installation command.

```sh
npm ci
npx playwright install chromium
env -u DISPLAY FIFOS_RELEASE_URL=http://127.0.0.1:7315 node --test tests/D05.test.mjs
```

Require all six checks with zero skips. They check the locked dependency
notices and squads, a live two-seat server match and the shared browser
lobby journey. The browser test compares served visual modules with the
source export and checks that private and tool paths return HTTP 404.
Three additional checks each start two independent Chromium
processes at 1280 × 720. The driver holds D for home and A for away
while sending the following keys.

| Check | Join method | Input sequence |
| --- | --- | --- |
| Rapid WebGL | Manual room code | J for 150 ms immediately followed by K for 250 ms |
| Spaced WebGL | Copy Invite Link with code prefilled | J for 320 ms, wait 600 ms, K for 320 ms |
| Overhead | Manual room code with WebGL disabled | Same rapid sequence |

Each process must use only the game server for HTTP and WebSocket traffic.
Both WebGL clients must load Three.js and every visual module in the
export. These include the anatomy, kits, motion, pitch, lighting,
stadium, goal nets, ball, Pitchside camera and broadcast effects.
These checks require the expected canvas context, at least 60 common
live ticks and zero server errors. Both players must send movement before
direction keyup, return to neutral afterward, and have movement, neutral
and both action keys’ press, hold and release sequences acknowledged.

Diagnostics include each input edge's first sequence number, the highest
cumulative acknowledgment and server error counts. Compare the requested
delays above with the DOM event timestamp interval (`domMs`), time between
event handlers (`dispatchMs`) and the hold sent on release (`heldMs`).
Missing press and release numbers indicate the action never went out.
The release hold must match the browser event interval within 1 ms
to allow for rounding. The invite test uses the clipboard.
No invites or seat credentials are recorded.

To repeat just these three checks with a system Chromium on Linux, run

```sh
env -u DISPLAY FIFOS_QA_CHROMIUM=/usr/local/bin/chromium \
  FIFOS_RELEASE_URL=http://127.0.0.1:7315 \
  node --test --test-name-pattern='rapid manual|spaced keys' tests/D05.test.mjs
```

Without `FIFOS_RELEASE_URL` the online checks skip and release acceptance
is incomplete. Keep the server in normal mode. The
[extended network suite](../online-qa/README.md) runs separately.

## Graphics and squad checks

Use the same production server and the separate test checkout. On Linux
with system Chromium, run the following commands. Adjust the executable
path if necessary.

```sh
c=/usr/local/bin/chromium
node --test tests/B11.test.mjs tests/C16.test.mjs \
  tests/integration-pitchside.test.mjs tests/integration-seek.test.mjs
env -u DISPLAY FIFOS_QA_CHROMIUM="$c" FIFOS_QA_URL=http://127.0.0.1:7315 \
  node --test tests/integration-render.test.mjs
env -u DISPLAY B07_CHROMIUM="$c" B08_CHROMIUM="$c" B09_CHROMIUM="$c" \
  B10_CHROMIUM="$c" B11_CHROME="$c" node --test --test-concurrency=1 \
  tests/A03.test.mjs tests/B02-visual.test.mjs tests/B07.test.mjs \
  tests/B08.test.mjs tests/B09.test.mjs tests/B10.test.mjs \
  tests/B11-film.test.mjs
```
