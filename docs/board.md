# FIFOS 1.0 integration board

The shared branch is `ao/1851dcb0`. Owner branches are `ao/` plus the suffix below. Each owner supplies the listed directory and `tests/ID.test.mjs`. Ready for integration means an owner revision is available for integrated checks, including those already in the tree. Verified applies only to the acceptance evidence listed. A module smoke alone does not qualify.

| ID | Owner / path | Branch | Depends on | State | Revision and evidence or blocker |
|---|---|---|---|---|---|
| A01 | reference | 61dda3c9 | — | blocked | d882e6a still and projection only, continuous video unavailable |
| A02 | runtime | 0966062b | — | verified | a12d486 real 60 Hz host and browser D01 |
| A03 | roster | 8c789e4e | — | verified | a6d9126 184 players, both opening XIs on D01 |
| A04 | rooms | d825f04e | — | verified | 4da2112 D01 invalid and simultaneous join, resume |
| B01 | pitch | 3834652f | — | verified | ff48bea ball and referee geometry D02 |
| B02 | ball | 38c04db9 | B01 | verified | 39f50ab D02 travel, rebound and crossings |
| B03 | movement | 0ed8e0aa | A02 | verified | c6f0359 D01 opposite movement and D02 |
| B04 | input | d08ff89b | A02 | verified | 3b41230 opposite rapid J and K at fb09d7b, timestamp recheck pending |
| B05 | host | 4e7be986 | A02–04 C01–02 B12 | verified | d89d8b1 D01 full journey and same-tick quit |
| B06 | lobby | 10b11376 | A03 B05 | verified | 68895f6 D01 two real pages through kickoff |
| B07 | lighting | 53fb93e0 | B01 | ready for integration | e2b886c drill inspected, D03 views pending |
| B08 | stadium | c860cc09 | B01–02 | ready for integration | e65b73f crowd visible, end views pending |
| B09 | identity | 93180a53 | A03 | ready for integration | 2abea7c D03 kit review pending |
| B10 | athlete | f0f526a5 | A03 B09 | ready for integration | e611e23 live drill rendered, D03 pending |
| B11 | camera | 09dac2c5 | A01 B01 | ready for integration | 929294d D03 comparison pending |
| B12 | match | b8591aa0 | A03 C11 | verified | 22b12a1 D02, official passes and reset stats |
| C01 | sync | a148b098 | B03 B05 | ready for integration | 1fea91c same-tick quit passes, latency runs pending |
| C02 | recovery | 95f049b6 | A04 B05 | ready for integration | c98685e D01 resume passed, timeout pending |
| C03 | dribble | 681cbc9b | B02–03 C04–05 | verified | 8c08492 reset gaps at tick 60 were 0.305 m and 1.203 m |
| C04 | strike | 2b559c51 | B02–04 | verified | 60ca6e1 D02 passing and D01 kick |
| C05 | duels | 33d1cb4e | B02–03 | verified | c388287 D02 tackle and D01 events |
| C06 | motion | 1057dae0 | B03 B10 | ready for integration | b9eab16 D03 animation review pending |
| C07 | tactics | 9fc7342a | C13 B03 | ready for integration | 14d8040 AI kickoff, extended play pending |
| C08 | keeper | 5089bfa9 | B02–03 | verified | 4ec3e1f D02 keeper and rebound cases |
| C09 | offside | 875d05ba | B02 C12 | verified | e26a7b4 D02 timing and exemptions |
| C10 | discipline | 8ec83ee6 | C05 B02 | verified | 82ba626 D02 retake and delay |
| C11 | referee | 06f101cc | B01–02 C09–10 | verified | c64c329 D02 rulings |
| C12 | restarts | 5d515ce1 | B02 B12 C11 | verified | a08f62e D02 including retake and delay |
| C13 | selection | 9319ce03 | A03 B12 | verified | 2c1ff11 D01 controls on both seats |
| C14 | hud | f63ae291 | A03 B11 | ready for integration | 9d9dc8a fulltime slot connected, D03 pending |
| C15 | sound | bc450213 | B02 B12 | verified | 818c101 audio lifecycle verified on 0a6d17f |
| C16 | replay | e6a84264 | B12 C01 | ready for integration | 11ba54e replay and mutual skip passed owner overlay |
| C17 | lineup | 628d3d87 | A03 B12 B05 | ready for integration | 639d1ae live substitution pending |
| D01 | online-qa | d0de3e67 | B04–06 C01–02 | verified | a2f23da 4 real checks at fb09d7b including 1–0 and two browser tests |
| D02 | sim-qa | 3090021a | B02–03 B12 C03–13 | verified | 4e80465 all 57 strict tests passed including reset and complete cutback |
| D03 | visual-qa | ad0ee103 | A01 B07–11 C06 C14 | ready for integration | 459881d full captures pending |
| D04 | perf | cbdc3a77 | A02 B05 D01 | ready for integration | b7b01ed profile pending |
| D05 | distribution | 49601609 | D01–04 | ready for integration | 0fa39bef expanded rapid and spaced input checks pending |

## Reproduce

On Node 22 run `npm ci`, then `npm start` and open http://127.0.0.1:8080 in two independent browser contexts. Use separate sessions so each keeps its own recovery token. Use Practice for a fresh local drill or offline match. The Reset button restores the original state.

Run `npm test` and `D02_STRICT=1 node --test tests/D02.test.mjs`. For D01 use `PORT=7315 FIFOS_TEST_MODE=1 npm start` on loopback. Run `env -u DISPLAY FIFOS_QA_URL=http://127.0.0.1:7315 FIFOS_QA_CHROMIUM=$(command -v chromium) node --test tests/D01.test.mjs` on headless Linux. The loopback test server accepts 15-second halves and exposes recent simulation durations in milliseconds at `/metrics`. See the QA directories for scenario limits.
