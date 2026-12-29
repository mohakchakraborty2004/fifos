# FIFOS release checks

**Blocked by missed rapid inputs** on integrated commit
`0a6d17f0a54dff96a999b2371a3f528386a7e03b` with release files overlaid.
Linux, Node 22.24.0, npm 10.9.9 and Chromium 159.0.8154.112 with
SwiftShader. All tests ran on one machine. No public server was deployed.

Four of six checks passed. The shared lobby test and the separate rapid
WebGL test failed. Both seats transmitted movement before direction keyup
and returned to neutral afterward. The server acknowledged these inputs
and rejected zero packets in the two-process runs.

| Run | J / K DOM durations in ms | J / K transmitted holds in ms |
| --- | --- | --- |
| Rapid WebGL | 374–376 / 480–483 | 100 / K absent on both seats |
| Spaced WebGL | 531 / 402–413 | 100 / 100 |
| Rapid overhead | 151 / 250–251 | 153 / 221–230 |

These are single-run observations. Slow rendering increased actual browser
intervals beyond the requested delays. In the rapid WebGL run the K down
and up events reached both pages but no K action reached either socket.

| Feature | Status | Evidence or limit |
| --- | --- | --- |
| Distribution and server | Working and tested | Two identical ZIPs. Fresh unpack installed only Three.js and ws. Started with normal settings on port 7315. |
| Eight saved squads | Working and tested | 184 players. All 13 roster tests passed, including regeneration in a second process. |
| Private rooms, lobby, team choice and kickoff | Working and tested | Manual code and copied invite both joined two seats. Guest code prefilled. Both players loaded the same match. |
| Rendering and HUD | Working and tested | Stadium, footballers, ball, score, clock and radar visible. WebGL 2 with 960 × 540 drawing buffers. With WebGL disabled both clients played on the 1280 × 720 overhead pitch. |
| Input and synchronization | Partial | With spaced J/K both seats had acknowledged presses and releases and matching players, ball and score at tick 828. Rapid actions failed in 3D. |
| LAN | Partial | Manual join across Linux network namespaces on a virtual LAN. Both seats acknowledged spaced J/K with matching state at tick 873. Both missed rapid K. No physical devices tested. |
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

```sh
set -eu
build=$(mktemp -d)
mkdir "$build/source" "$build/clean"
git archive HEAD | tar -xf - -C "$build/source"
cd "$build/source"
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
lobby journey. Three additional checks each start two independent Chromium
processes at 1280 × 720. The driver holds D for home and A for away
while sending the following keys.

| Check | Join method | Input sequence |
| --- | --- | --- |
| Rapid WebGL | Manual room code | J for 150 ms immediately followed by K for 250 ms |
| Spaced WebGL | Copy Invite Link with code prefilled | J for 320 ms, wait 600 ms, K for 320 ms |
| Overhead | Manual room code with WebGL disabled | Same rapid sequence |

These checks require the expected canvas context, at least 60 common
live ticks and zero server errors. Both players must send movement before
direction keyup, return to neutral afterward, and have movement, neutral
and both action keys' press and release sequences acknowledged.

Diagnostics include each input edge's first sequence number, the highest
cumulative acknowledgment and server error counts. Compare the requested
delays above with the DOM event timestamp interval (`domMs`), time between
event handlers (`dispatchMs`) and the hold sent on release (`heldMs`).
Missing press and release numbers indicate the action never went out.
Durations are diagnostic only. The invite test uses the clipboard.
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
