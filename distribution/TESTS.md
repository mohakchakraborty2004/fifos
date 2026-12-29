# FIFOS release checks

Initial server checkpoint `b29b286179704b40d70dc4b73486480490b644d1`.
Linux, Node 22.24.0, npm 10.9.9 and Chromium 159.0.8154.112.
All observations were local to one machine. Two temporary server-only
archives were byte-identical. The clean unpack installed only Three.js
and ws. Two of three release checks passed. The release packer requires
the missing browser entry and refused to create a game ZIP.

| Feature | Status | Evidence or limit |
| --- | --- | --- |
| Install, server, configurable address | Working and tested | Production-only npm install, default start, explicit env file and private IPv4 bind. |
| Eight saved squads | Working and tested | 184 players. All 13 roster tests passed, including regeneration in a second process. |
| Private rooms, match creation and sync | Working and tested | Server accepted two seats, rejected an extra join and expired an abandoned room. Both seats saw 22 players and matching state. |
| Browser multiplayer | Partial | Two independent Chromium contexts reached kickoff through native sockets on loopback and across a virtual LAN. Both matched at tick 213 with input 1 acknowledged. These were protocol clients only. |
| Game entry | Missing | GET / returned 404. The browser acceptance check failed before the lobby. |
| Lobby, lineup, practice, controls, rendering, HUD, sound and replay | Implemented but unverified | Components present. No integrated playthrough on this checkpoint. |
| Movement, AI, ball, tackles, keepers, match rules and restarts | Implemented but unverified | Rehearsal stopped after kickoff. |
| Recovery, full time and rematch | Implemented but unverified | No full match or disconnect journey in this rehearsal. |
| Physical LAN, WAN, TLS and performance | Partial | Separate Linux network namespaces on one machine only. No external host, devices, relay or frame-rate result. |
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
npm start
```

Leave this production server on loopback. In a second terminal at the
same integrated checkout install the test tools separately. With an
existing Chromium executable, export `FIFOS_QA_CHROMIUM` with its absolute
path and omit the browser installation command.

```sh
npm ci
npx playwright install chromium
FIFOS_RELEASE_URL=http://127.0.0.1:8080 node --test tests/D05.test.mjs
```

Require all three checks with zero skips. They check the locked dependency
notices and squads, a live two-seat server match, then two isolated browser
profiles using the real Create Room and Join Room screens. The browser
check requires the same match ID on both pages and server acknowledgements
of movement and J/K inputs. Without `FIFOS_RELEASE_URL` the online checks
skip and release acceptance is incomplete. Keep the server in normal mode.
The [extended network suite](../online-qa/README.md) runs separately.
