# FIFOS release checks

**Blocked by input rate limits** on integrated commit
`2989ef430b102671f012e55bc7c19af9b5fd0ebf` with release files overlaid.
Linux, Node 22.24.0, npm 10.9.9 and Chromium 159.0.8154.112 with
SwiftShader. All tests ran on one machine. No public server was deployed.

Three of four release checks passed with zero skips. The two-process invite
test saw 60 shared live ticks and failed because the server returned
`RATE_LIMITED` 66 times to one player and 75 times to the other.

| Feature | Status | Evidence or limit |
| --- | --- | --- |
| Distribution and server | Working and tested | Two identical ZIPs. Fresh unpack installed only Three.js and ws. Started with normal settings on port 7315. |
| Eight saved squads | Working and tested | 184 players. All 13 roster tests passed, including regeneration in a second process. |
| Private rooms, lobby, team choice and kickoff | Working and tested | Manual code and copied invite both joined two seats. Guest code prefilled. Both players loaded the same match. |
| Rendering and HUD | Working and tested | Stadium, footballers, ball, score, clock and radar visible. WebGL 2 with 960 × 540 drawing buffers. |
| Input and synchronization | Partial | Movement and J/K actions acknowledged. Both seats saw matching players, ball and score at tick 891, but the server also rejected inputs. |
| LAN | Partial | Manual join across Linux network namespaces on a virtual LAN. Matching state at tick 876 with the same rate-limit issue. No physical devices tested. |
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

Require all four checks with zero skips. They check the locked dependency
notices and squads, a live two-seat server match, then two isolated browser
profiles using the real Create Room and Join Room screens. The browser
check requires the same match ID on both pages and server acknowledgements
of movement and J/K inputs.

The fourth check uses two separate Chromium processes at 1280 × 720.
One copies the invite, the other opens it. Both ready up and press D or A
with J for 320 ms. The check requires live WebGL contexts, at least 60
common live ticks and zero server errors. The test uses the browser
clipboard. It reports counts without recording invites or seat credentials.

Without `FIFOS_RELEASE_URL` the online checks
skip and release acceptance is incomplete. Keep the server in normal mode.
The [extended network suite](../online-qa/README.md) runs separately.
