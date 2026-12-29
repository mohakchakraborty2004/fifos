# FIFOS release checks

## Player geometry and kits

Tested integration `b41fb2e` with the athletes from `aff9041f` and the
release checks below on one Linux machine with loopback only. Two ZIPs
were identical. The unpacked game started after an offline install of
Three.js and ws from the npm cache. The geometry hash matched the
[original provenance](../athlete/MAKEHUMAN.md).

All six release checks and both integration rendering checks passed.
Both WebGL clients loaded geometry and surfaces locally. No external
requests or rejected inputs were observed. On SwiftShader some key
events took longer than requested. All transmitted holds matched browser
event intervals to the millisecond. The separate player and kit suites
passed all 13 checks, including both detail levels for all 184 players.

## Earlier multiplayer baseline

Tested a clean export of `4b56b2553eb73142235f84d96fe081e3c80e0c2b`
on Linux with Node 22.24.0, npm 10.9.9 and Chromium 159.0.8154.112
using SwiftShader. All tests ran on one machine. No public server was deployed.

All six release checks passed. In the first clean run both players sent
movement before direction keyup and returned to neutral afterward.
The server acknowledged the movement, neutral and J/K actions with zero
errors. In each row the transmitted hold durations matched the browser
event timestamps, rounded to milliseconds.

| Run | J home / away (ms) | K home / away (ms) |
| --- | --- | --- |
| Rapid WebGL | 151 / 151 | 252 / 257 |
| Spaced WebGL | 321 / 322 | 332 / 333 |
| Rapid overhead | 150 / 150 | 251 / 251 |
| Rapid WebGL on virtual LAN | 151 / 152 | 255 / 250 |

| Feature | Status | Evidence or limit |
| --- | --- | --- |
| Distribution and server | Working and tested | Two identical ZIPs. Fresh unpack installed only Three.js and ws. Started with normal settings on port 7315. |
| Eight saved squads | Working and tested | 184 players. All 13 roster tests passed, including regeneration in a second process. |
| Private rooms, lobby, team choice and kickoff | Working and tested | Manual code and copied invite both joined two seats. Guest code prefilled. Both players loaded the same match. |
| Rendering and HUD | Working and tested | Stadium, footballers, ball, score, clock and radar visible. WebGL 2 with 960 × 540 drawing buffers. With WebGL disabled both clients played on the 1280 × 720 overhead pitch. |
| Input and synchronization | Working and tested | Rapid and spaced J/K presses, holds and releases reached the server on both seats. |
| LAN | Partial | Manual join across Linux network namespaces on a virtual LAN. Rapid inputs acknowledged with matching score, players and ball at tick 477. No physical devices tested. |
| Lineups, practice, settings, gamepads, sound and replay | Implemented but unverified | No complete checks in this rehearsal. |
| AI, tackles, keepers, match rules and restarts | Implemented but unverified | Verified kickoff and live play only. |
| Recovery, full time and rematch | Implemented but unverified | No full match or disconnect journey in this rehearsal. |
| Internet hosting | Missing | Requires a reachable HTTPS/WSS endpoint or relay. No WAN, TLS or hardware performance validation here. |
| Career, collecting cards, shops and public matchmaking | Missing | Deferred. |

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
SHA-256 against the packaged provenance and compares the body and kit
surface modules with the source. Keep asset tools, private traces, caches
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
Both WebGL clients must load Three.js and the player and kit modules,
including the local anatomy and surface modules in the realism build.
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
