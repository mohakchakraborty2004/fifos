# FIFOS 1.0 integration board

The shared branch is `ao/1851dcb0`. Owner branches are `ao/` plus the suffix below. Each owner supplies the listed directory and `tests/ID.test.mjs`. Ready for integration means an owner revision is available for integrated checks, including those already in the tree. Verified applies only to the acceptance evidence listed. A module smoke alone does not qualify.

| ID | Owner / path | Branch | Depends on | State | Revision and evidence or blocker |
|---|---|---|---|---|---|
| A01 | reference | 61dda3c9 | — | blocked | d882e6a still and projection only, continuous video unavailable |
| A02 | runtime | 0966062b | — | verified | a12d486 real 60 Hz host and browser D01 |
| A03 | roster | 8c789e4e | — | verified | a6d9126 184 players, both opening XIs on D01 |
| A04 | rooms | d825f04e | — | verified | 4da2112 D01 invalid and simultaneous join, resume |
| B01 | pitch | 3834652f | — | verified | aee4e96 ball and referee geometry D02 |
| B02 | ball | 38c04db9 | B01 | verified | 39f50ab D02 travel, rebound and crossings |
| B03 | movement | 0ed8e0aa | A02 | verified | e980410 D02 strict and real slide recovery |
| B04 | input | d08ff89b | A02 | verified | 3b41230 11 rapid trials on 4b56b25, both J and K held times matched DOM timestamps |
| B05 | host | 4e7be986 | A02–04 C01–02 B12 | verified | 5c7a12a D01 journey and 4fb2fa4 latency runs |
| B06 | lobby | 10b11376 | A03 B05 | verified | 68895f6 D01 two real pages through kickoff |
| B07 | lighting | 53fb93e0 | B01 | ready for integration | ff34224 low lighting integrated, D04 comparison pending |
| B08 | stadium | c860cc09 | B01–02 | ready for integration | ab77616 low crowd culling integrated, D04 profile pending |
| B09 | identity | 93180a53 | A03 | ready for integration | a6213a6 shared surface wired, B10 material revision pending |
| B10 | athlete | f0f526a5 | A03 B09 | ready for integration | e611e23 live drill rendered, D03 pending |
| B11 | camera | 09dac2c5 | A01 B01 | ready for integration | 929294d D03 comparison pending |
| B12 | match | b8591aa0 | A03 C11 | verified | d528248 D02, official passes, fresh rematch stats and control-share audit |
| C01 | sync | a148b098 | B03 B05 | verified | b2f2d3d reloaded two-client game resumed after 2.65 s stall with no stale sends |
| C02 | recovery | 95f049b6 | A04 B05 | ready for integration | c98685e 45 s timeout passed on 4fb2fa4, reload follow-up open |
| C03 | dribble | 681cbc9b | B02–03 C04–05 | verified | 8c08492 reset gaps at tick 60 were 0.305 m and 1.203 m |
| C04 | strike | 2b559c51 | B02–04 | verified | 60ca6e1 D02 passing and D01 kick |
| C05 | duels | 33d1cb4e | B02–03 | verified | d94d082 live slide and interrupted strikes, D02 strict |
| C06 | motion | 1057dae0 | B03 B10 | ready for integration | b9eab16 D03 animation review pending |
| C07 | tactics | 9fc7342a | C13 B03 | ready for integration | 14d8040 AI kickoff, extended play pending |
| C08 | keeper | 5089bfa9 | B02–03 | verified | 4ec3e1f D02 keeper and rebound cases |
| C09 | offside | 875d05ba | B02 C12 | verified | e26a7b4 D02 timing and exemptions |
| C10 | discipline | 8ec83ee6 | C05 B02 | verified | 82ba626 D02 retake and delay |
| C11 | referee | 06f101cc | B01–02 C09–10 | verified | c64c329 D02 rulings |
| C12 | restarts | 5d515ce1 | B02 B12 C11 | verified | 3f91554 strict D02 including retake and delay, both keyboard kickoffs |
| C13 | selection | 9319ce03 | A03 B12 | verified | 2c1ff11 D01 controls on both seats |
| C14 | hud | f63ae291 | A03 B11 | ready for integration | f093ce5 D03 replay and ping accepted, compact rematch hit test passed |
| C15 | sound | bc450213 | B02 B12 | verified | 818c101 audio lifecycle verified on 0a6d17f |
| C16 | replay | e6a84264 | B12 C01 | ready for integration | 99b30b3 impact history and seek probe passed |
| C17 | lineup | 628d3d87 | A03 B12 B05 | ready for integration | 639d1ae live substitution and reload at 0a6d17f, halftime follow-up pending |
| D01 | online-qa | d0de3e67 | B04–06 C01–02 | verified | 49e08ae 1–0, rematch and owner latency runs at 50, 100 and 180 ms on fb09d7b |
| D02 | sim-qa | 3090021a | B02–03 B12 C03–13 | verified | 4e80465 all 57 strict tests passed including reset and complete cutback |
| D03 | visual-qa | ad0ee103 | A01 B07–11 C06 C14 | verified | 459881d second pass at fb09d7b verified retry notice, replay HUD and stands |
| D04 | perf | cbdc3a77 | A02 B05 D01 | ready for integration | b474f95 deferred and raw comparison pending |
| D05 | distribution | 49601609 | D01–04 | verified | 0e721b9 two release rehearsals 6/6 on 4b56b25 including virtual LAN |

## Reproduce

On Node 22 run `npm ci`, then `npm start` and open http://127.0.0.1:8080 in two independent browser contexts. Use separate sessions so each keeps its own recovery token. Use Practice for a fresh local drill or offline match. The Reset button restores the original state. See [practice controls and timing](../sim-qa/README.md#opening-practice), [the laws checklist](../match/laws.md) and [the visual reference notes](../reference/README.md).

Run `npm test` and `D02_STRICT=1 node --test tests/D02.test.mjs`. For D01 use `PORT=7315 FIFOS_TEST_MODE=1 npm start` on loopback. Run `env -u DISPLAY FIFOS_QA_URL=http://127.0.0.1:7315 FIFOS_QA_CHROMIUM=$(command -v chromium) node --test tests/D01.test.mjs` on headless Linux. The loopback test server accepts 15-second halves and exposes recent simulation durations in milliseconds at `/metrics`. See the QA directories for scenario limits.

Use the same loopback environment with `node --test tests/integration-reload.test.mjs` to check focus, recovery after a stall, both kickoffs, compact full time and rematch. The compact test requests nine-second halves and delivers one late input per page to exercise the real host rejection.

## Verified baseline and realism upgrade

`4fb2fa4` is the pre-upgrade comparison point. D01 reported 11/11 plus four repeat matches, with nine 1–0 results, matching stats, clean rematches, Chromium rapid input and real 45 s grace. With simulated 50/100/180 ms latency, ±20% jitter and 2% loss, worst p95 acknowledgement was 111/196/354 ms, correction at most 0.445 m and no rate, queue or stale tick errors. WAN testing remains open. D05 passed 6/6 locally. The strict combined run passed 546 with 18 opt-in skips.

| Owner / path | Dependencies | State | Upgrade acceptance |
|---|---|---|---|
| B01 pitch | B07 B11 | ready for integration | aee4e96 paint and lighting browser suites 14/14, film pending |
| B02 ball | B01 | active | Ball visual and world transform pending |
| B03 movement | C05 | verified | e980410 recovery through tick 67, no early kick |
| B07 lighting | B01 B08 B11 | active | HDR, turf and shadow integration pending |
| B08 stadium | B07 B11 | active | Reflection and 16 lamp directions pending |
| B09 identity | B10 | ready for integration | a6213a6 surface shared and retired by scene, B10 pending |
| B10 athlete | B09 C06 | active | Body geometry, asset credits and materials pending |
| B11 camera | B07 B08 | active | Film, resizing and high comparison pending |
| C05 duels | B03 C04 | verified | d94d082 strike timing, pressure and live slide passed |
| C06 motion | B10 C05 | active | Grounding and replay checks pending |
| C07 tactics | B03 | active | Bounded off-ball steering pending |
| C12 restarts | B03 C05 | verified | 3f91554 legal keeper and relocated outfielder clear impact and fall recovery |
| C14 hud | B12 | ready for integration | f093ce5 control share, combined summary check pending |
| D01–D05 QA | Combined upgrades | queued | Repeat integrated checks before release |

In Settings, Graphics quality selects Automatic, High, Low or Overhead. The first combined browser check of B01 aee4e96, B07 ff34224 and B08 ab77616 rendered 22 athletes from both seats, sought backwards and switched all views in a paused drill. Run `tests/integration-render.test.mjs` with the loopback variables above for this coverage. B03 and C05 generated a real slide in practice. Both seats, restore and a replay seek preserved the contact. No pass was struck before recovery. The first upgraded D01 socket match reached 1–0 at tick 387, restarted at 567 and rematched under the same code. Hardware GPU performance remains unverified.
