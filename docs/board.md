# FIFOS 1.0 integration board

**Release held for review.** See [period expiry and advantage recall](#period-expiry-and-advantage-recall) for the corrections after `2466128`. See the [current gameplay and rendering checks](#live-motion-and-rendering) and [seat rotation](#seat-rotation-and-penalty-controls). See [penalties and restarts](#penalty-choices-throw-entry-and-late-goal-kicks) and [duel and contact timing](#duel-and-contact-timing) for the corrections after `eb5ccfb`. Earlier evidence includes the [clock and restart corrections](#clock-and-restart-corrections) following `c6e3fd9`. The [heartbeat and local play corrections](#heartbeat-and-local-play) follow the [room recovery update](#room-recovery-update) at `d6816a5`. D03 delivered the support comparison on `1ed76f1`. The earlier MP4 reference remains [f2af6d0](#joint-visual-candidate). The gameplay and transport comparison pin is `4cb51169734c9bd5c5c79dc9c2a150b2600a916b`. See the [final checks and limitations](#candidate-checks-and-limitations) for the scope of each result.

The shared branch is `ao/1851dcb0`. Owner branches are `ao/` plus the suffix below. Each owner supplies the listed directory and `tests/ID.test.mjs`. Ready for integration means an owner revision is available for integrated checks, including those already in the tree. Verified applies only to the acceptance evidence listed. A module smoke alone does not qualify.

| ID | Owner / path | Branch | Depends on | State | Revision and evidence or blocker |
|---|---|---|---|---|---|
| A01 | reference | 61dda3c9 | — | blocked | d882e6a still and projection only, continuous video unavailable |
| A02 | runtime | 0966062b | — | verified | a12d486 real 60 Hz host and browser D01 |
| A03 | roster | 8c789e4e | — | verified | a6d9126 184 players, both opening XIs on D01 |
| A04 | rooms | d825f04e | — | verified | 4da2112 D01 invalid and simultaneous join, resume |
| B01 | pitch | 3834652f | — | verified | 5878120 close grass variation, d8f681a grouped Low stems, aee4e96 ball and referee geometry D02 |
| B02 | ball | 38c04db9 | B01 | verified | 743dcf7 panel rotation and 08249af shared flight, D02 strict and seek checks |
| B03 | movement | 0ed8e0aa | A02 | verified | e980410 D02 strict and real slide recovery |
| B04 | input | d08ff89b | A02 | verified | 92ee43f keyboard penalty diagonals, bdfe068 resume after stale frames, interrupted charges canceled in two browsers |
| B05 | host | 4e7be986 | A02–04 C01–02 B12 | verified | c3cc335 private receipt retries over dde75d7 swap and rematch, 484d01a provisional resume rotation, 5fffc81 monotonic budgets, 395d011 Harbour, 0e31428 bounded movement, f9d4187 accepted tactics only, 030c00b heartbeat, 1cf9f44 overlapping resume and paired history |
| B06 | lobby | 10b11376 | A03 B05 | verified | 833caa0 partial settings, 35bcc3a test receipt, 257f754 compact recovery, d0ef9b6 reconnect labels, 703db3e Harbour, 95f6ec6 with d072e4f tests, restored survivor and fresh invite through rematch |
| B07 | lighting | 53fb93e0 | B01 | verified | 86b908c grouped turf and 2bf1abb contacts, 9179db7 High athlete occlusion, 0458537 Pitchside shadows on both tiers, 4 m transition and Broadcast projection checked |
| B08 | stadium | c860cc09 | B01–02 | verified | dfb229b goal mesh, 6aa1582 supporter groups and reactions, connected nets, real goal tail seeks and kickoff reset |
| B09 | identity | 93180a53 | A03 | verified | 42865dd bindings and seams, 22 players shared fabric maps, one disposal per map |
| B10 | athlete | f0f526a5 | A03 B09 | verified | 29ccdda jersey and shorts motion, d6984ae faces, sleeves and boots after 1509ffc, cc9bac9 close hair over 46f4e9d, 184 roster entries and near/far transitions checked |
| B11 | camera | cc1f5feb | A01 B01 B07 B08 | verified | 2c3ed9e volume on both tiers and becd5f5 documentation. Prior 09dac2c5 framing and Pitchside verified at 3654c3d |
| B12 | match | b8591aa0 | A03 C10 C11 | verified | d469ee2 penalty expiry, 6940bca period-end cards, eligibility and stats, d528248 control-share audit |
| C01 | sync | a148b098 | B03 B05 | verified | fdc87ea private penalty projection, d6c56b8 displayed ball timing, a520e92 restart placement, fd5072e bounded presentation, delayed replay and predicted impacts |
| C02 | recovery | 95f049b6 | A04 B05 | verified | 15091f2 bounded retries over 2c02c7a owner rotation, 656bdbc save then confirm resume, c98685e real retries through heartbeat detection, old tab and expiry isolated from local play |
| C03 | dribble | 681cbc9b | B02–03 C04–05 | verified | 8c08492 reset gaps at tick 60 were 0.305 m and 1.203 m |
| C04 | strike | 2b559c51 | B02–04 | verified | e4f0ae8 shared charge transfer and linear chip, both seats checked |
| C05 | duels | 33d1cb4e | B02–03 | verified | a7c2a9d live slide and interrupted strikes, D02 strict |
| C06 | motion | 1057dae0 | B03 B10 | verified | b7b879b post-goal replant and 2fedf8e penalty recovery, d7be274 stride, transfers and keeper landings, ae4e477 over 1efa546. Confirmed contact timing, dual-level slide, stance and replay checks. Glove contact and rebound distances are reported separately below |
| C07 | tactics | 9fc7342a | C13 B03 C12 | verified | ab9b255 AI penalty preparation, 7ca6749 live Q runs, nominated keeper included, AI shootout complete |
| C08 | keeper | 5089bfa9 | B02–03 | verified | 5a889d6 shootout order, 643bcd8 penalty direction through contact, 0285072 tests on 2ca5090 receding rebound and real penalty checks |
| C09 | offside | 875d05ba | B02 C12 | verified | e26a7b4 D02 timing and exemptions |
| C10 | discipline | 8ec83ee6 | C05 B02 | verified | a9e7185 recall misconduct, 7519fb0 header advantage, 81588cb outstanding sanctions at period end, 82ba626 D02 retake and delay |
| C11 | referee | 06f101cc | B01–02 C09–10 | verified | 916a446 penalty settlement, 3e526a7 touch at first crossing, 3e2d8f2 slide and shot tests across period boundaries |
| C12 | restarts | 5d515ce1 | B02 B12 C11 | verified | e666672 latched dive, 1684fad swept throw entry, 87e8898 delayed goal kick and d6b1b0f docs, b7908b0 shorter charge on both seats, consumed-command cases pass alongside 9e313a9 |
| C13 | selection | 9319ce03 | A03 B12 | verified | 2c1ff11 D01 controls on both seats |
| C14 | hud | f63ae291 | A03 B11 | verified | cdcc15d live and final penalties on both seats, f093ce5 D03 replay and ping accepted, compact rematch hit test passed |
| C15 | sound | bc450213 | B02 B12 | verified | 818c101 audio lifecycle verified on 0a6d17f |
| C16 | replay | e6a84264 | B12 C01 | verified | 44571e5 confirmed poses through missed frames, 22 rigs and ball matched |
| C17 | lineup | 628d3d87 | A03 B12 B05 | verified | 639d1ae live substitution and reload at 0a6d17f, HT Escape and kickoff checked at 628540b |
| D01 | online-qa | d0de3e67 | B04–06 C01–02 | verified | 737e2ee seat rotation, 8f47d4a resumed QA socket, 93114b9 evidence, all five open-play profiles passed at 4cb5116 |
| D02 | sim-qa | 3090021a | B02–03 B12 C03–13 | verified | 5432974 adds live duels, delayed inputs and Pitchside support diagnostics, verified on both seeds and detail levels |
| D03 | visual-qa | ad0ee103 | A01 B07–11 C06 C14 | verified | 0d44373 matched capture driver, support comparison delivered at 1ed76f1 |
| D04 | perf | cbdc3a77 | A02 B05 D01 | verified | 3cf6c51 profiling harness, paired High and Auto on software, hardware unverified |
| D05 | distribution | 49601609 | D01–04 | verified | e453fab performance notes, deterministic 221-file unpack and both browser seats checked on 41b4a8a |

## Reproduce

On Node 22 run `npm ci`, then `npm start` and open http://127.0.0.1:8080 in two independent browser contexts. Use separate sessions so each keeps its own recovery token. Use Practice for a fresh local drill or offline match. The Reset button restores the original state. See [practice controls and timing](../sim-qa/README.md#opening-practice), [the laws checklist](../match/laws.md) and [the visual reference notes](../reference/README.md).

Run `npm test` and `D02_STRICT=1 node --test tests/D02.test.mjs`. For D01 use `PORT=7315 FIFOS_TEST_MODE=1 npm start` on loopback. Run `env -u DISPLAY FIFOS_QA_URL=http://127.0.0.1:7315 FIFOS_QA_CHROMIUM=$(command -v chromium) node --test tests/D01.test.mjs` on headless Linux. The loopback test server accepts 15-second halves and exposes recent simulation durations in milliseconds at `/metrics`. See the QA directories for scenario limits.

Use the same loopback environment with `node --test tests/integration-reload.test.mjs` to check focus, recovery after a stall, both kickoffs, compact full time and rematch. The compact test requests nine-second halves, takes any incidental free kick via the selected seat and delivers one late input per page to exercise the real host rejection.

## Verified baseline and realism upgrade

`4fb2fa4` is the pre-upgrade comparison point. D01 reported 11/11 plus four repeat matches, with nine 1–0 results, matching stats, clean rematches, Chromium rapid input and real 45 s grace. With simulated 50/100/180 ms latency, ±20% jitter and 2% loss, worst p95 acknowledgement was 111/196/354 ms, correction at most 0.445 m and no rate, queue or stale tick errors. WAN testing remains open. D05 passed 6/6 locally. The strict combined run passed 546 with 18 opt-in skips.

| Owner / path | Dependencies | State | Upgrade acceptance |
|---|---|---|---|
| B01 pitch | B07 B11 | verified | aee4e96 paint and lighting 14/14, film paint contrast passed |
| B02 ball | B01 | verified | 413a7ab world centre, spin and replay passed with HDR and tests/B02-visual.test.mjs |
| B03 movement | C05 | verified | e980410 recovery through tick 67, no early kick |
| B07 lighting | B01 B08 B11 | verified | 22eebea indirect lighting, blade culling and animated shadow checks passed |
| B08 stadium | B07 B11 | verified | 1ec1694 net reaction and seeks, camera and LOD intact after reflections |
| B09 identity | B10 | verified | a6213a6 shared with both B10 levels and retired exactly once |
| B10 athlete | B09 C06 | verified | aff9041 22 models, two levels and athlete/MAKEHUMAN.md |
| B11 camera | B07 B08 | verified | 3501949 tests/B11-film.test.mjs passed including shader and paint checks |
| C05 duels | B03 C04 | verified | a7c2a9d strike timing, pressure and live slide passed |
| C06 motion | B10 C05 | verified | 9625c44 repeated replay poses match, including return to live |
| C07 tactics | B03 | verified | 82be763 AI shootout, keeper taker and strict opening checks |
| C12 restarts | B03 C05 | verified | 469f0cf unplaced keeper, legal keeper and relocated outfielder clear impact and fall recovery |
| C14 hud | B12 | verified | f093ce5 two-client summary and compact rematch |
| D01–D05 QA | Combined upgrades | active | Repeat integrated checks before release |

In Settings, Graphics quality selects Automatic, High, Low or Overhead. The first combined browser check of B01 aee4e96, B07 ff34224 and B08 ab77616 rendered 22 athletes from both seats, sought backwards and switched all views in a paused drill. Run `tests/integration-render.test.mjs` with the loopback variables above for this coverage. B03 and C05 generated a real slide in practice. Both seats, restore and a replay seek preserved the contact. No pass was struck before recovery. The first upgraded D01 socket match reached 1–0 at tick 387, restarted at 567 and rematched under the same code. After C07 steering, the socket power-shot run scored once at tick 388, restarted at 568, resumed at 615, then rematched with reset stats. The 1080p software stress run recovered movement after a 4.7 s frame gap with no protocol errors. Hardware GPU performance remains unverified.

The combined rendering smoke used the actual high and low scenes. It verified the ball centre, reverse seek, the final camera LOD, shared shirt maps across 22 players and both detail levels, one atlas replacement and view switching. The separate D02 f86cf29 validation overlay passed 76/76 with impact expiry at tick 58 on dismissal. The current tree uses the later 1a5704b suite.


## Interim measurement before the next realism pass

Use `1e030dc` as the comparison build. The combined suite passed 611 tests with 20 opt-in skips. At reload the host had consumed sequence 13 but had already validated 18. The first new input was 19. A second run resumed at 21 after 15 consumed and 20 validated. Both passed focus and stall checks. In a separate two-client check at 480 × 270 both rematch votes arrived within 1,649 ms of full time despite late inputs.

The subsequent assembly included the C06 dual-LOD floor and mirrored kick corrections, D02 d09f450 and B07 999b97f. The strict suite passed 80/80. Real Chromium switching and seek checks passed for 22 models with player IDs and both detail levels. D01 power-shot play recorded one goal at 387, kickoff at 567 and reconnect at 612. Both clients agreed on 793 comparisons and rematched under the same code with new IDs and zeroed stats. D05 passed six production checks, including rapid J/K in WebGL and fallback, with no rate or queue rejections.

The integration contact checks use live simulation to measure a confirmed power shot, a crossing at tick 37 and a back-net impact at tick 41. The net normal speed was 22.73 m/s. A separate storage stress test sends 100 hits behind five important events. The newest 59 hits and all five decisions survive in order. A restore sees exactly those 64 entries. In normal traffic recent net hits are protected through age 90. At higher density the oldest cloth hits may be lost. C01 accepts each envelope once and the integration forwards only accepted envelopes to the optional C16 cache. Sound uses confirmed states only.

### Visual acceptance history

| Owner / path | Dependencies | State | Required combined check |
|---|---|---|---|
| B02 ball | C04 | verified | 08249af exports predictFlight. Confirmed centre and boot surface survive C01 and C16 |
| B07 lighting | B10 C06 | verified | 86c3b6e blade culling, animated torso and ball shadow on both settings |
| B08 stadium | B02 C16 | verified | 1ec1694 real cloth response matches after seeking backward then forward, clears on kickoff |
| C04 strike | B02 C06 | verified | c9636d5 weighted strike, restored chip, Sarlo central pass and both mirrored approaches |
| C06 motion | B10 C04 C08 | verified | 9625c44 motion, boot and keeper contact, replay checks |
| C08 keeper | B02 | verified | 2ca5090 real targets through both seats and replay, low and curling saves |
| C16 replay | B02 B05 C01 | verified | 3e4a4b0 confirmed goal tail inside 180-tick hold, backward seek and accepted-event filtering |
| D02 sim-qa | C06 C08 | verified | Seed 20260064 currently gives mirrored parries at tick 25, wide goals at 31. Earlier hand gaps resolved, repeated poses now match |

The keeper target round trip uses real C08 predictions on both seats. The boot metadata checks use actual B02 contacts. The continuous capture and later rewind checks are listed below.


## Contact and rules checkpoint

The integrated run of B02 08249af, C04 c9636d5, C06 83c9778 and D02 d09f450 passed all 80 strict simulation checks. Sarlo's central pass confirmed foot L, centre x=0.58 m, boot contact x=0.47 m and tick fraction 0.15. Mirrored moving passes retained foot, contactPoint, centre, t and spin through both seats and seek. C16 3e4a4b0 consumed only accepted envelopes. The real net hit reappeared once on forward seek and disappeared before the hit on reverse seek. B05 899d3be caps terminal forfeit history too.

A real dangerous slide in the area produced one penalty kick at tick 32 and one goal at 60. With seed 42, both manual shootout takers used the common +X goal and finished 3–0 on tick 2293. Regulation remained 0–0. An earlier AI-only regression reached the test guard at tick 18000 with 52 attempts and no winner. Four earlier C08 cases called the live-only C04 planner directly during shootouts. The production route uses C12. Run `node --test tests/integration-penalties.test.mjs tests/C08.test.mjs` to check the current resolution.

C08 3f13c36 and D02 d5f39ec remain isolated overlays. Seven of nine glove, dive-range and boot tests passed in the joint overlay. Both 1.5 m shots reached the current glove collider but missed the visible mesh by about 0.36 m. Both 3.25 m controls and all four mirrored boot cases passed. These overlays predate the corrected glove poses below.


## Turf and cloth checkpoint

The comparison run on 893a348 passed all six D05 production checks. D01 confirmed a legal 1–0 match, 806 state comparisons, goal at tick 387, restart at 567, reconnect at 615, same room code and reset stats on rematch. The package check included all 17 laws, reference notes and MakeHuman geometry with provenance.

B07 22eebea and B08 1ec1694 were then integrated with their owner tests. The browser check traversed 22 athletes from both seats, replacement, a slide, backward seek and quality changes. It found instanced ground shadows at the grounded torso and a ball shadow at ground level. Grass blade patches are culled beyond 4 m on high and 3 m on low. Broadcast eye height is 18–36 m, so broadcast uses the directional turf material. Close views use the stems. On a real B02 power shot, the connected east net moved after impact. C16 rewind restored the rest geometry, a repeated seek reconstructed identical positions and the kickoff cleared all deformation.

Provisional overlays remain separate from this branch. C07 834f803 completed the AI shootout 3–4 at tick 2469 with the current keeper, then 5–4 at 1809 with C08 3f13c36. The respective manual checks finished 3–0 at tick 2293. With C06 7c38732, C07 834f803 and C08 3f13c36, D02 e2bf780 passed 98/101. All five glove cases, both moving central passes and the placed and broadcast shots passed. Both stationary central L directions measured 0.420 mm support-foot drift at 30 Hz. The prior straight shot on seed 20260056 was parried at tick 170. The later checks below replace these results.


## Current gameplay and replay angle

The combined run on C06 fb05626, C07 82be763, C08 2ca5090, C16 3e4a4b0 and D02 1a5704b passed 226/226 including all 102 D02 tests. Run `D02_STRICT=1 node --test tests/{C06,C07,C08,C16,D02,integration-contacts,integration-simulation,integration-penalties}.test.mjs` in Bash. Seed 42 finished 5–3 after nine AI penalties at tick 1882. The manual shootout finished 3–0 at tick 2293. The shot and cutback scored at 189 and 415, the curl was saved at 183 and the camera-relative shot scored at 181. The two older D01 journeys on 00dc71d ended 0–0 with saves, recovery and rematch. Separate open-play results follow below.

In Settings choose Replay angle → Pitchside. Broadcast is the default and always supplies input directions. Reduced motion and Overhead suspend the close angle. With B11 a372068 and B07 86c3b6e the Chromium high replay check showed twelve nearby detailed models and 620 stems within a metre of the ball. Motion and ball updates receive the replay flag independently of camera selection. This was the first camera check. See the final framing check below.


## Continuous Pitchside playback

B11 01f144c with B07 86c3b6e passed the seed 20260054 cutback at 30, 60 and 120 Hz. The camera tracked the 305 cutback, Sarlo’s goal at 415 and the real back-net impact at 421. The ball remained inside the frame for every sampled pose. A high-quality Chromium check of seed 42 showed 620 stems within 1 m of the ball, 12 close models and the 1.44 m eye. Use `node --test tests/integration-pitchside.test.mjs` for the continuous check. This was the uninterrupted recording baseline at dfbd73e. See the later visibility and seek checks below.

## Replay, controls and transport checks

- B11’s goal sightline test on 01f144c found VGR-yel between the lens and the ball at tick 471. Revision c3559a2 passed at 20, 30, 60 and 120 Hz. The camera, Pitchside and seek suite passed 14/14. Broadcast remains the default.
- In the seed 42 drill, a real slide at tick 135 preceded the goal at 181 and net impact at 187. Repeating 180 → 165 → 180 twice and returning to live at 357 through 362 gave zero hand or toe displacement and zero ball rotation error. Both B02 743dcf7 and C06 9625c44 receive the same replay flag. Run `node --test tests/integration-seek.test.mjs`.
- At 628540b two real Chromium clients exercised 1.75 s renderer stalls. Holding J through the probe gave one kickoff after a fresh release. Releasing during the stale gap or losing the restart during recovery gave one cancel each. No input went out during the probe. Run `node --test tests/integration-reload.test.mjs` with the loopback variables above.
- With D04 3cf6c51 on this CPU, one forced High browser paired with Auto registered all six J/K presses and releases on each seat plus movement, reached live and had no reported server errors. High reduced buffer width from 1920 to 960 then 640. One probe occurred during the observed inputs. The longest observed frame was 6283 ms. This result is for software rendering and does not establish hardware GPU performance. Use Automatic for normal play.
- D01 8fc42e2 on the dfbd73e server passed four checks. The restored seat had ack 5 and inputSeq 8 and resumed at 9. VGR-ave parried the dedicated power shot at tick 343. Direct sockets finished 3–1 with 5313 comparisons. Independent Chromium contexts finished 4–0 with 5388 comparisons. Both recovered, held goals for 180 ticks, retained the room code and reset stats at rematch.
- Separate D01 simulated 180 ms diagnostics finished 0–0 with eight shots. There were 24 raw input rejections. The through release and tackle press rejections followed the last shot. This result supplies no goal coverage or causal attribution. B05 9e313a9 now prioritizes validated actions. See the separate D01 recheck below. There is no WAN evidence.
- C12 b7908b0 includes a transport-independent test for both seats. A shorter charge following the accepted sequence 19 → 23 → 25 replaces the earlier charge. This protects the measured duration even if host rejection policy changes.

## Runtime acceptance

The only changes from 3ad750e to 4cb5116 are `host/match.mjs` (+29, −4) and `tests/B05.test.mjs` (+75, −3) from 9e313a9. After coalescing held samples, B05 can advance at most two validated action edges against future refills. The queue stays at eight, with 60 samples per second, the existing match and seat validation and consumed-only acknowledgements. C12 b7908b0 independently tests the exact sequence the earlier host delivered. The combined B05, C01, C12, controls and simulation check passed 102/102. Real WebSocket bursts of 21 and 26 frames delivered each through release and tackle press once per seat.

Run the broad checks under Node 22 on Linux with Chromium installed.

```sh
browser=$(command -v chromium)
env -u DISPLAY D02_STRICT=1 C05_STRICT=1 C02_REALTIME=1 \
  B01_CHROMIUM="$browser" B07_CHROMIUM="$browser" B08_CHROMIUM="$browser" \
  B09_CHROMIUM="$browser" B10_CHROMIUM="$browser" B11_CHROME="$browser" \
  npm test -- --test-concurrency=2
```

D05 18423d7 adds the earlier transport results to [distribution checks](../distribution/TESTS.md). The 180 ms goal criterion failed on seed 2678397023. Preserve that finding separately from the bounded edge tests. The two-client software test on 628540b used a High home seat and an Automatic away seat. The adaptive resolution means it cannot certify sustained native 1080p High. WAN play, a physical GPU and a continuous A01 reference clip remain unverified. No public release or deployment.

The broad strict run at 4cb5116 passed 764 tests with zero failures. Its 24 opt-in skips comprised 13 D01 network scenarios, six integration browser checks and five production-server checks. In a separate loopback run all six room, loading, same-tick quit, reload, save and grace checks passed. Reload resumed at sequence 9 after ack 5 and validated floor 8.

All 24 opt-ins for that pin passed separately. The integration checks covered two lobby and input paths, six browser integration checks, and five additional production host checks against a fresh offline install. Production checks included two Chromium processes, rapid and spaced J/K, and WebGL-disabled fallback. The full D05 suite had six checks including one already in the broad run. The two identical package builds contained 209 files before later QA additions.

D01 ran the other five profiles on this pin. Direct sockets finished 5–0, Chromium sockets 0–3 and simulated 50/100/180 ms profiles 2–0, 4–0 and 2–0. On the new 180 ms seed 2112702111 the first open-play goal was at 9942 and the restart at 10122. The limiter rejected 57 movement or hold samples at 180 ms, with no press, release or cancel rejections. These runs used different seeds from the earlier scoreless result. They do not establish that rate limits caused the earlier result. The deliberate keeper own throw in D01 710f37b is a separate cooperative check and counts toward none of the five. See [D01 evidence](../online-qa/evidence.md).

## Matched Broadcast comparison

From a Git checkout with 4cb5116 available, run `env -u DISPLAY FIFOS_QA_CHROMIUM=$(command -v chromium) node tests/integration-broadcast.mjs <candidate-commit>`. Omitting the argument captures just the baseline. This QA tool reads clean Git archives and writes full-frame PNGs and a manifest to a temporary directory. It does not modify either checkout. It requires the Git history and is separate from the distributable game.

The driver generates each timeline once using 4cb5116. It supplies both renderers with identical 20 Hz snapshots and full-size 1920 × 1080 High, seat 0, default Broadcast height 25 m, zoom 1, speed 1 and reduced motion off. Both receive the same live clock and HUD. The manifest records actual lens, pose, ball, state hash and image hash. The baseline uses normal offline kickoff into midfield at ticks 336 and 360, the seed 42 slide at 97 and 115, and the parry and rebound at 183 and 198. No Pitchside camera is used. A same-runtime dry run against 3991d18 had identical midfield and slide PNGs. Save frames differed by 72 and 24 pixels respectively out of 2,073,600, despite identical game states. This measures rendering noise only. This baseline check predates the new live framing.

Set `FIFOS_BROADCAST_CONTROL=d57ee2b` for the pre-visual control renderer. All game states still come from 4cb5116. The manifest includes head-to-root distances in screen pixels and distinguishes the input camera settings from the resulting camera pose and field of view.

D02 bb7cbc3 adds `node sim-qa/slide-report.mjs` for the combined motion and athlete update. D02 measured baseline broadcast and close shin depths of 45.98 and 66.12 mm at 110 and hand depths of 23.44 and 32.54 mm at 114. The existing strict suite remained 102/102.

## Visual and replay integration after the freeze

- D05 16331b1 and D01 93114b9 were packaged together. A fresh export of d57ee2b produced two byte-identical 215-file ZIPs. The extracted evidence link resolves and the offline production install passed. The two packaging tests passed.
- At 8dca87c slow online High steps down first to a 960-pixel buffer, then temporarily to Low for sustained frame gaps. A notice and Settings indicate the change. The choice remains intact. Four of eight intervals above 200 ms or two of four above 650 ms trigger each step. Practice and direct capture are outside this policy. In a separate 30 s SwiftShader J/K/K check the High side sent 15 releases on 19 keys with two cancellations and three probes. The Auto side sent 32 on 34. Both reached live with focus on the field and zero transport errors. Some inputs still did not reach release. Use Automatic for software play.
- d57ee2b is the pre-visual control. The C16 44571e5 browser test covered a forward seek from 204 to 264 on a previously unseen timeline. All 22 rigs and the ball matched sequential playback with zero error. There were no extra draws. In eight Chromium measurements the hidden steps for a one-second jump took 42.6–67 ms on the fast approach and 19.2–30.4 ms on the goal tail. This is a material cost on a slow client.
- B11 ef1a13b was first tested alone against d57ee2b. All 133 checks passed. It changes live framing and its own tests. The default 720p kickoff projected Bando at 56.8 pixels tall. The earlier midfield span is available at zoom 0.85. Pitchside remains unchanged.
- 16e3733 combines that camera with C06 d6a70cb over de17429. The combined run passed 177/177, including the 102 strict D02 checks. The D02 slide scan reported zero crossing ticks on both levels of detail between 97 and 154 with B10 aff9041. Hip height at 104 was 0.5500 m. The new mesh and carrier checks follow below.

## Joint visual candidate

The earlier MP4 used `f2af6d0f42bd569e9e9c4e35251346fd193e32ce`. Over `fa4ade2` this adds C06 ef81d7d in `motion/carry.mjs`, `motion/index.mjs` and `tests/C06.test.mjs`, plus D05 d4d9939 in the README and [distribution test notes](../distribution/TESTS.md). The host, simulation and authoritative rules remain at the 4cb5116 comparison version. No new wire fields or control changes were required.

**Matched images.** The six High frames at fa4ade2 and d57ee2b share identical game state hashes, clock, 22 models and 1920 × 1080 viewport. Median projected head-centre to root distance for shared visible players increased by 17.7–18.1% across frames. At midfield tick 336 the tighter lens included 14 projected heads versus 16 previously. Zoom 0.85 is available for wider coverage. Boot shadows, varied turf wear and the kit silhouettes are visible. Fabric and faces remain small. The ball was distinguishable in midfield, during the slide and at the pink keeper's gloves. No obvious shadow streaks or repeated wear patches appeared. No pixels in rows 330–879 exceeded 250 on all RGB channels in any of the twelve frames. These are still-frame observations before the carrier change. Motion review is separate.

**Carrier and slide.** On f2af6d0 run `node sim-qa/slide-report.mjs` and `node sim-qa/boot-report.mjs --json`. The seed 42 slide at 97 recovered at 154. Neither detail level had a detected crossing in the scan. Hip height was 0.5490 m at 104 and reached 0.1869 m at 122. The scan covers one encounter. C06 is checking other residuals.

Both seeds 42 and 20260054 had 13 confirmed dribble or cutback contacts and a goal at 415. On the confirmation pose the worst boot gap to the impact sphere was 8.30 mm, the worst surface-point distance 8.42 mm. Orlen's broadcast gaps at 158, 224 and 305 were 0, 0 and 3.71 mm rounded. The largest linear sub-tick estimate was 28.07 mm. The ball travels during a tick. At 44 Sarlo's boot matched the impact point but overlapped the moving ball by 49.46 mm at tick end on both levels. C06 is also investigating a separately reported 23 mm overlap at 335.

**Software performance.** D04's longer SwiftShader checks at 8dca87c recorded 43 of 54 releases after the switch from High against Automatic, and 49 of 53 and 48 of 53 when both clients switched. The change itself stalled for up to 1.4 seconds. No host input errors occurred. Use Automatic or Overhead on slow devices. Hardware GPU performance and WAN play remain unverified.

## Realism feature status

The checks below use the 3D client and shared simulation. Overhead draws a separate 2D view. The camera, lighting, animation and cloth leave the official result unchanged.

| Area | Implementation and limits | Evidence and scope |
|---|---|---|
| PBR, normals and anatomy | [Body and kit materials](../athlete/index.mjs) share normal and roughness maps. [MakeHuman 1.3](../athlete/MAKEHUMAN.md) supplies adult head, arm and knee regions at two detail levels. Hair, clothing and kit markings are generated locally. | B09 and B10 checked 22 torsos, two levels and texture contrast. Close hair results follow under release verification. |
| Turf and anisotropy | [Seeded value noise](../lighting/noise.mjs) drives wear. [Blades](../lighting/blades.mjs) are instanced near the camera and focus area. [Turf](../lighting/turf.mjs) approximates directional sheen with a view-dependent tint. High adds up to 8× texture filtering, normals and 7 mm displacement. Low uses flat mapped turf. | B07 checked relief below field markings and stable patches. A Pitchside replay showed 15,631 blades. |
| HDR, indirect light and shadows | High uses a generated [HDR environment](../lighting/environment.mjs), Three prefiltering, [static one-bounce estimate](../lighting/bounce.mjs), turf lightmap and directional shadow map. Both tiers project [contact masks](../lighting/contacts.mjs) for boots, legs, torso and ball. | B07 checked terrace colour transfer, light removal, rain, falls and ball contrast. Close lighting results follow under release verification. |
| Stands and glass | [Crowd](../stadium/crowd.mjs), roof trusses and lamps use instances. Low culls more detail. High renders one clipped [planar reflection](../stadium/glass.mjs) for visible dugout glazing only. | B08 verified both tiers, the reflection pass and state restoration. The 6aa1582 supporter rig adds distinct silhouettes and replayable reactions within the draw budget. |
| Light shafts, bloom and grade | [High film](../camera/film.md) samples bank cones with depth, filters bright pixels and applies a single graded display transform. Occlusion has screen-space limits. Low uses reduced-resolution scattering. Unsupported targets use direct rendering. | B11 Chromium checked shader output, occlusion, paint and fallback. |
| Off-ball boids | [Tactics](../tactics/index.mjs) biases AI commands with bounded separation, line alignment and cohesion while respecting tactical roles. | C07 checked closing speed, cover, offside limits and roster order. |
| Motion matching and IK | [Generated movement profiles](../motion/matching.mjs), [stance locks and two-bone IK](../motion/legs.mjs), glove and [carrier warping](../motion/carry.mjs) guide the shared skeleton. | C06 and D02 checked support plants, mirrored strikes and parries. Carrier support improved on both playback paths. |
| Pendulum, impacts and falls | [Damped trunk and arm pendulums](../motion/dynamics.mjs) respond to velocity changes. [Contact](../duels/impact.mjs) applies onset once. Movement controls recovery and [grounding](../motion/ground.mjs) reads both skinned levels. | B03 and C05 checked pressure through falls, C06 and D02 checked the slide and recovery. |
| Impulses, Magnus and keeping | [Ball physics](../ball/index.mjs) applies bounded changes of momentum and spin with 240 Hz substeps and capped lift. [Keeper forecasts](../keeper/forecast.mjs) predict travel and bounces. Saves still require glove contact. | B02 checked spin sign, saturation and bounce. C08 and D02 checked mirrored saves, missed reaches and live rebounds. |
| Cloth nets | [Net constraints](../stadium/cloth.mjs) animate a damped mesh from confirmed impacts on both tiers. The ball collides with fixed net geometry. | B08 checked repeated events, sparse frames, seeking and resets. |

## Motion review after the MP4 pin

Keep `f2af6d0` for the MP4. `bd1ba45` adds C06 51baf52 and preserves a comparison point before the airborne-stride correction. D02 measured Orlen with both boots more than 20 mm up for 21 ticks in each of 175–195 and 206–226, compared with six previously. These observations belong to the earlier motion baseline. See release verification for later work.

On bd1ba45 the targeted C06, C16, strict D02, contacts, Pitchside and replay run passed 157 with one opt-in deferred replay check. The two scans still showed no slide crossings and 13 accepted boot contacts per seed. The C06 owner reported improved Rimel clearance at 334–336 and a cold 30 Hz slide entry. The separate Sarlo end-of-tick intersection at 44 persists. No change was made to the carrier outcome or the authoritative simulation.

The serial strict run on f2af6d0 passed 782 checks with 26 opt-ins. These comprise 14 D01 scenarios, seven integration browser checks and five production-host checks. The D01 network histories remain attributed to 4cb5116. The seven browser checks passed across the main run and one targeted rerun. The earlier test expected at most three projected masks per player, so dba0181 checks the five possible B07 masks, buffer capacity and opacity. The 22-player deferred seek matched sequential poses and ball rotation exactly, without extra draws.

The deferred replay check passed separately on the bd1ba45 runtime. Both browser seek cases reported zero measured limb and panel rotation error. No full browser rerun was made for this motion-only follow-up.

**Packaging rehearsal.** Two local f2af6d0 ZIPs were byte-identical with 219 files, including `athlete/jersey.mjs`, MakeHuman source notes, `motion/carry.mjs`, the online evidence, reference notes and laws 1–17. The offline production install and both Python packaging tests passed. D05 passed five tests on the first run. Its byte comparison caught the newer `motion/ground.mjs` in the working tree against the older f2af6d0 ZIP. Repeating the comparison and two-profile join from the matching Git archive passed. The two WebGL processes, rapid and spaced keys and WebGL-disabled fallback all passed on this pin. This was a temporary local check. Release remains on hold.

### Support diagnostic before the correction

Run `node sim-qa/boot-report.mjs --carry --json` with D02 4bd04cd. The scan records the lowest boot vertices at 60 Hz for 171 consecutive ticks. On bd1ba45 motion, seeds 42 and 20260054 both reproduced 350 ms with both boots above 20 mm. At tick 255 the lower boot reached 95.66 mm on Close and 95.73 mm on Broadcast. Across the scan the left boot came within 1 mm of the turf for three ticks and the right for 38. The original contact report remained byte-identical, including 13 contacts and a goal at 415 for each seed. The scan measures geometry. The separate Pitchside measurements follow below.

D05 e453fab adds [D04 paired and matched timings](../distribution/TESTS.md#performance-comparison-on-fa4ade2) for fa4ade2. These are historical SwiftShader measurements. Automatic rendered two live seats at 13.34 and 13.50 fps in the pooled runs. High showed different results for the corner and counterattack. The local D02 strict, D04 and D05 test run passed 109 checks with five production-host opt-ins skipped. Both Python packaging tests passed. This intake changed only QA tools and documentation.

**Pitchside baseline only.** D02 e405682 adds a separate 30 fps replay probe to the same `--carry` command. On bd1ba45 motion, both seeds and both detail levels reproduced 88 replay samples from ticks 92–265. The whole mesh cleared 20 mm for 12 consecutive samples on 113–135. This spans 366.7 ms between the first and last samples and 400 ms of screen time. Peak clearance was 109.99 mm at 227. Left support occurred only at 96–106, six samples. Right support occurred on 16 samples. The original 60 Hz results and all contact rows were unchanged. The C06 and strict D02 suites passed 127/127 while this defect remained visible in the diagnostic.

## Release verification

The delivered D03 comparison uses `1ed76f12697223037c6ef3394d09be01e908fcd0`. That pin combines C06 9fa66c5 with D02 e405682. The subsequent build `5a39092e3bbf56ff843b8dd6c0143098a9644913` adds B07 0458537, B10 cc9bac9 and C06 71f2ae8 then 4a09a4a in separate commits. Its motion tree matches the last C06 handoff. The visual candidate `41b4a8a83b3e1efd1f498f0bfc3294cea89dcb8a` adds only B08 6aa1582 and its tests to that build. The simulation, practice rules and host are unchanged. The earlier video and comparison do not show these final changes.

### Live and replay support

Run `node sim-qa/boot-report.mjs --carry --json` and `node sim-qa/slide-report.mjs`. Seeds 42 and 20260054 agreed on the results below for both detail levels. Support counts are samples within 1 mm of the turf. Live measures both boots at 60 Hz. Pitchside measures the whole mesh for clearance and individual boots for support at D03's 30 fps cadence.

| Runtime | Longest live clearance above 20 mm | Longest Pitchside clearance above 20 mm | Live support L / R | Pitchside support L / R |
|---|---|---|---|---|
| bd1ba45 baseline | 21 ticks, 350 ms | 12 samples, 400 ms | 3 / 38 | 6 / 16 |
| 1ed76f1 comparison | 5 ticks, 83 ms | 3 samples, 100 ms | 31 / 38 | 16 / 22 |
| 5a39092 candidate | 5 ticks, 83 ms | 3 samples, 100 ms | 31 / 38 | 16 / 22 |

The candidate retained all 13 confirmed dribble and cutback events per seed, a goal at 415 and no detected slide crossings on 97–154. D02 independently reported 129/129 on the comparison tree plus 4a09a4a and less than 0.001 mm adjacent support drift. The joint candidate also includes close hair and lighting changes.

**Contact measurements.** The worst measured gap between the sampled boot surface and the sphere at the confirmed impact centre was 8.30 mm. The largest distance to the recorded surface point was 8.42 mm. A separate estimate interpolates boot vertices linearly at the fractional impact time. At 158 the sampled gap was zero on both pins while the estimate changed from +115.03 mm on the comparison to +23.89 mm on the candidate. The largest absolute estimate on the candidate was 28.07 mm at 305.

At 44 Sarlo's right boot met the recorded impact centre at exactly one radius. At the end of that tick the moving ball intersected the boot by 49.46 mm. The dribble carried no foot label. At 45 the through pass explicitly named the left boot and the sampled sphere gaps were 0 mm Close and 8.13 mm Broadcast. This measurement predates the [endpoint correction](#duel-and-contact-timing). D02 reported no remaining motion blocker.

### Close view checks

- The opening 22 near models increased from 138,368 to 146,448 triangles. Both builds used 44 athlete draw calls. Broadcast retained 44,036 triangles and 44 calls. The far meshes and the reindexed non-hair geometry matched the comparison on all 184 roster entries. A near-to-far and return sweep checked one active level at a time with hysteresis.
- The close visual pass at `5a762b6` used 53 draws per tier across moving slide, carry and parry sequences including returns to Broadcast. At 141 and 236 the hair showed a clearer crown and swept ridges. Hair still reads as a shaped surface. The ball and boots stayed distinguishable, including at the keeper's gloves at 183. No obvious double shadows appeared. Each scene had a single ball mask and a single player mask batch. Low softened the turf and boot shadows. Crowd silhouettes still look repetitive in the closest angles.
- For poses at 141, 158 and 236, moving the eye through 3.80–4.20 m in 1 cm steps changed summed player-mask opacity by at most 0.0058 per step. The steps touching 4 m changed it by less than 0.00002. Both tiers reproduced the previous transforms and opacity at eight sampled heights from 4 to 35 m. The existing five-projection browser assertion remains enabled.

### Candidate checks and limitations

**Strict suite at 41b4a8a with the compact driver update.** The [broad command](#runtime-acceptance) passed 784 checks with zero failures and 26 opt-ins. These opt-ins comprise seven loopback browser checks, five production checks and 14 D01 network scenarios. The network results above remain scoped to `4cb5116`. The long profiles were not repeated for this presentation change. In the reset drill the measured player-to-ball separation at tick 60 was 0.305 m for an angled reception and 1.203 m when sprinting back to goal.

**Separate browser run.** With the loopback server running, `node --test --test-concurrency=1 tests/integration-{reload,render,seek}.test.mjs` under the same Chromium and QA URL settings passed 8/8. This covers the seven opt-ins plus the seek check also in the broad run. The ordinary random-seed server accepted both compact votes within 1,715 ms. Reload resumed above the validated input floor. The deferred replay matched all 22 poses and panel rotation with zero measured error and only the target draw.

**Crowd and nets.** All 16 B08 checks passed on the candidate. At most 16 instanced supporter blocks share the geometry and material. The per-supporter budget is 14 triangles on Low, 18 for High Broadcast and 26 for High close views. The Chromium check counted 87,800 changed pixels during the celebration and reproduced the same reaction after a seek. Both net meshes moved, with 22,025 and 20,721 changed pixels. The reflection pass restored the camera and renderer. A further 13 High draws covered the slide, carry, parry and return to Broadcast. Individual head and sleeve silhouettes were visible in the near stand behind the goal. The net remained distinct against the stands, and the ball was readable at the gloves. Crowd figures remain stylized and share poses.

**Production unpack at 41b4a8a.** D05 independently verified a deterministic 221-file package of the exact candidate runtime. The package checks passed 2/2, roster 13/13, distribution 6/6 and stadium plus render 19/19. Manual and invite joins loaded all 47 browser modules on each WebGL client, including both new supporter modules. The fallback reached live play, movement and J/K were acknowledged and a virtual LAN pair reached tick 504. These checks cover Linux software graphics and virtual networking. Physical LAN, WAN and hardware GPU performance remain unverified.

**Human restarts.** At a direct free kick, the connected human controlling the selected taker must deliver the ball, for example by pressing and releasing J. While the taker waits, the clock and added time advance together. Full time waits for play to resume. Rematch appears at full time.

The compact test previously took only the two opening kickoffs. Its 30-second wait for the Rematch button expired on seed 788386522 after a direct award at tick 1428 and restart at 1458. Both clients were still waiting at 2700. The test now uses the awarded seat's keyboard only after that seat has control of the taker. It preserves the separate kickoff and focus checks, the 60-second test limit, the 2-second click timeout and the 3.5-second voting limit. No runtime rule or input changed.

In isolated cold and warmed Chromium pairs the temporary loopback harness fixed only the seed to 788386522. Real key timings varied. The cold match awarded a direct free kick at 1620. Seat 0 controlled CBA-osk and pressed J at 1683. Release sequence 340 was acknowledged at 1703, with both clients identifying CBA-osk as the taker and last touch. Both reached full time at 1714 and voted within 974 ms. The warmed pair reached full time at 1634 without a foul and voted within 867 ms. Both pairs loaded a new match with fresh statistics.

## Room recovery update

All three browser regressions failed on the original PR head `e04d743`. After the joint changes all three passed against the real loopback host. Use the same loopback URL and Chromium settings as above with `node --test tests/integration-recovery.test.mjs`.

| Case | Correction and observed behavior |
|---|---|
| Reload while the first socket is connected | B05 1cf9f44 returns `ALREADY_CONNECTED` for the live credential. C02 retained it until the original tab closed, resumed the same seat and stored the rotated token. The host rejected reuse of the previous token. |
| Last dial fails just before expiry | The browser resumes ordinary lobby connection attempts when grace expires on a closed socket. With Chromium's clock advanced to 44.9 s, a failed dial closed before the 45 s deadline. The page cleared its credential, reconnected after the outage and created a new room without reloading. |
| Guest leaves before kickoff | The public v1 room includes `paired`. B06 95f6ec6 restores Change Teams when the survivor reloads. The old invite remained sealed and the guest joined using the new code. B06 d072e4f adds a separate browser regression. |

A further two-context WebGL run continued through both kickoffs after that departure, reload, rejected old invite and fresh pairing. Both seats reached full time at tick 1636, submitted compact rematch votes within 2,125 ms and loaded the same new match with fresh statistics. This correction changes room recovery, lobby presentation and the public room projection. The earlier D01 network profiles and D05 production unpack remain attributed to their original builds.

The review rerun under Node 22 used `D02_STRICT=1 C05_STRICT=1 C02_REALTIME=1 CHROMIUM_PATH=$(command -v chromium) node --test --test-concurrency=2` with DISPLAY unset. It passed 782 checks with zero failures and 33 opt-ins skipped, including all 30 B05 and 10 B06 checks among the passes. A separate browser run passed all three new recovery checks and the existing live reload and input recovery check, 4/4. The earlier full visual and network profiles were not repeated.

## Heartbeat and local play

On `d6816a5`, an unresponsive lobby socket stayed reserved past the diagnostic's 24-second bound. Chromium also reproduced a copied session displacing a running drill, the expired retry clearing its players, a delayed welcome replacing local play, and a missed player switch after a dialog.

**Silent loss.** B05 030c00b uses WebSocket control frames without changing the JSON protocol. A ping is due after 10 seconds. A missing matching pong for another 10 seconds closes the dead socket and starts the server's 45-second grace period. A late write or delayed event loop can add time. The client separately retries for 45 seconds from its own detection of the interruption.

Run `C02_REALTIME=1 node --test tests/integration-heartbeat.test.mjs` for two real loopback pairs. Each has a responsive idle peer and a socket that neither replies to pings nor sends a close frame. Both clients recovered the same seat with a rotated credential before their own deadline. The paused match stayed at tick 181 on the last replicated frame, resumed at 182 on disconnect and restored the seat at 342.

| Case | Disconnect observed | Seat restored | Server grace remaining on receipt |
|---|---:|---:|---:|
| Paired lobby | 20.003 s | 23.568 s | 44.999 s |
| Paused match | 20.012 s | 22.658 s | 44.989 s |

**Local isolation.** Starting Practice or Offline cancels recovery in that tab and closes its socket. Leave match opens a fresh lobby connection. Chromium verified that the original tab could still change clubs. Closing it during practice, advancing beyond the inherited deadline and delivering an already received welcome late all left the local drill intact.

**Offline switching.** The seed-42 offline browser check advances the real loop with two-second test halves. At halftime it replaces CBA-dem with CBA-fel. On the old build a Q press at tick 646 carried sequence 321, then the Menu reset it to 1 at 650 and CBA-ban stayed selected. Local commands now use the next simulation tick. Q switched between CBA-yul and CBA-ban at 646, 650, 654, 658 and 662 across repeated Menu and Lineup exits. Reset and a new match each started at 1. Online sequence and ACK handling are unchanged.

**Joint verification.** The [strict command](#runtime-acceptance) passed 795 checks with zero failures and 33 opt-ins. The added coverage since the matched 789/29 run consists of five B05 passes, one real heartbeat pass and four browser opt-ins. With the loopback QA URL and Chromium configured, `node --test --test-concurrency=1 tests/integration-{recovery,reload,render,seek}.test.mjs` passed 15/15, including all 14 integration opt-ins. Compact rematch votes took 1,138 ms. Live reload restored with consumed ACK 12 and validated input sequence 16, followed by sequence 17. The five D01 room, loading, same-tick quit, reload and real grace checks passed separately. The D01 reload accepted sequence 9 after ACK 5 and validated sequence 8. Prior production and long network measurements remain scoped to their earlier revisions.

## Lineup and period-end review

**Online tactics.** On `a57256e` the host rejected a live edit but recorded its sequence. Reloading then submitting the first legal halftime change produced `STALE_SEQ`. With B05 `f9d4187`, the resumed seat and match both retained −1 after the rejection. Sequence 1 succeeded at halftime, and two independent Chromium contexts saw the new width. The host tests also cover both seats, duplicate rejection and a clean rematch.

**Offline lineup.** On the same baseline the substitution succeeded but the open editor still displayed 0/5. It now refreshes from the changed match immediately. At halftime Chromium saw 1/5 substitutions and 0/3 windows used, CBA-fel on the pitch and off the bench, CBA-dem off the pitch and the repeat action disabled, all before the dialog closed. No simulation tick elapsed.

**Deferred cards.** On `a57256e` a reckless challenge with one tick left lost its pending caution. With 180 ticks left, the caution was still queued at the whistle. Both paths failed at halftime and full time. B12 `6940bca` now calls C10 `81588cb` at the period boundary before updating personnel and statistics. The static imports from match through discipline and pitch are acyclic. C11 continues to decide goals and restarts.

Run `node --test tests/integration-sanctions.test.mjs` to exercise the four cases with 13 added game seconds, plus last-tick goal and penalty controls. The tests supply challenge evidence and ball paths to the real referee pipeline. Each booking preceded the half or full-time event, counted once in personnel and stats and caused no restart. A second reckless challenge after the break dismissed the player. A goal stood through the hold and a penalty extended the period. B12 also checks extra time, shootout eligibility, retakes and live rebounds.

C11 `3e2d8f2` repeats the four timings with power-shot and slide commands through the full simulation, then checks a previously booked defender and a goal after advantage. These tests use `sim-qa/match.mjs` and `sim-qa/support.mjs`. The joint B05, B12, C10, C11, C17, sanctions, penalties and simulation run passed 173/173.

**Verification.** The [strict command](#runtime-acceptance) passed 816 checks with zero failures. Its 34 opt-ins comprised 15 integration, 14 D01 and 5 D05 tests. The first Chromium run passed 15/16 with one timeout. Reproducing the retry order showed that the late-welcome test itself held back `ALREADY_CONNECTED`, preventing the retry. Its observer now waits for that response to reach recovery and holds the successful welcome. The recovery file passed 8/8 on rerun with the original deadlines. Reload, rendering and replay passed 8/8, including both compact rematch votes within 1,291 ms. The separate D01 rooms, loading, quit, reload and grace checks passed 5/5 on the B05 correction. The longer network profiles were not rerun.

The production-only install from the test ZIP contained both sim-qa helpers and passed 43/43 C11 and integration sanctions checks. The production server served the new import and its dependencies byte-for-byte. D05 passed 6/6 against this unpack, including manual and invite joins, two WebGL processes and the fallback with WebGL disabled.

## Movement and referee review

On `738f0ec`, pairs of samples caused a neutral braking tick between deliveries. A confirmed touch beyond the line could reverse a throw, and a headed shot followed by a turnover could recall advantage. The combined check passed 206/206 with `node --test tests/{integration-contacts,integration-movement,integration-sanctions,integration-penalties,integration-simulation,B05,B12,C10,C11,C13,C17}.test.mjs`.

| Case | Check and result |
|---|---|
| Paired sprint | After seed 42's diagonal backward kickoff, VGR-ves covered 11.8645 m in 120 ticks with steady inputs. Paired delivery improved from 0.1134 m to 11.8645 m. The two-seat open-space test produced identical final states, with CBA-orl covering 13.1909 m and VGR-blu 12.6045 m. These are fixed-clock measurements. |
| Control changes | B05 `0e31428` carries only movement and sprint for at most six missing ticks or 100 ms. Neutral, pause, disconnect and changed control clear it. Integration checks the selected player again after C13. Tests cover both seats, same-tick automatic changes, explicit switches, expiry, no repeated edges, wire rejection of invented fields and ACKs for consumed inputs only. |
| Ball out | C11 `3e526a7` uses the last eligible touch at the first whole-ball exit. With a prior pass at 16 m/s toward either touchline from 34.04 m, the later receiver touched at 34.1498 m and tick fraction 0.4125. Both teams received the correct throw in all four cases. A separate real strike test compared both lines with and without a reachable defender. |
| Header advantage | C10 `7519fb0` treats a confirmed header as a shot. The header test counted one shot, kept play live on the defender's recovery and issued one delayed caution at the throw. Same-tick and pending cases also check the beneficiary, contact order and recall when the attempt misses. |

## Browser liveness, opponent grace, controls and event history

On `afa2dc1`, suppressing traffic in Chromium while leaving the WebSocket OPEN did not start recovery. The opponent’s interruption appeared only in the hidden lobby. A real Q press in possession had no effect on a teammate’s route.

- **Silent transport.** The browser times out a dial or an unanswered ping after ten seconds. Normal pings follow replies by five seconds. The input freshness probe has the same response deadline. With both traffic directions blackholed and the eventual close event withheld, Chromium retired the OPEN socket, retried with the saved token and recovered the same seat with a rotated token. The live, paused and paired lobby checks all passed. The responsive peer stayed on its original socket. Browser timer throttling or a suspended tab can delay detection.
- **Opponent interruption.** The active HUD showed “Opponent offline · AI 45s” and then 44s. It cleared on resume. A separate two-browser test allowed the real 45-second grace to expire, checked that the warning cleared and claimed the forfeit. These are loopback checks with WebGL disabled.
- **Live runs.** C07 `7ca6749` uses the existing press edge. In two separate fixed-clock WebSocket rooms initialized from the seed-42 drill at tick 32, no-aim Q produced identical player states through tick 122. Rimel reached (19.060, −8.535) m. In a third neutral room he reached (11.174, −2.488) m. Sarlo retained selection, his movement and the ball matched the control, and each stream acknowledged sequence 2. Chromium measured 9.942 m displacement from neutral versus 0.000 m before. Five defensive Q switches still worked after a substitution and repeated panel exits.
- **Event history.** C01 `fd5072e` keeps 64 official events and allows 128 additional recent events. Seed 42 generated 1,331 events across 43,740 ticks in a full-length AI match. In a separate stream of 14,585 snapshots and deltas plus event envelopes, the full-time sample fell from 1,331 events to 64. No duplicate IDs appeared in 739 sample checks. Median Node sampling time over 60 full-time draws fell from 5.03 ms to 0.31 ms in these runs. This measures client state sampling only. The timing excludes rendering and varies with CPU load.

**Joint verification.** The Node 22 strict run with two test workers, real heartbeat timers and no per-module WebGL overrides passed 838 checks, with zero failures and 43 opt-in skips. Separate Chromium integration runs passed 13/13 recovery and controls checks plus 8/8 reload, rendering and replay checks. The deferred replay reached tick 264 with 22 poses and zero measured pose or ball rotation difference. The full-length C01 test also passed with `FIFOS_C01_MATCH=1 node --expose-gc --test --test-name-pattern=seed-42 tests/C01.test.mjs`. Its final 64 events occupied 18,426 bytes. These runs do not repeat the earlier simulated latency profiles or establish hardware GPU performance.

## Clock and restart corrections

- **Timing.** Moving the real loopback host clock back three seconds originally left both Chromium clients waiting after their pongs. Relearning the offset restored drawing, but input budgets based on wall time rejected 122 and 128 samples in the first rerun. B05 now measures elapsed time with a monotonic clock. In a second stress case the browser stalled for 2.4 seconds at the first pong. The queued frame had already aged beyond the 1.3-second limit. The client now repeats the probe before accepting a new clock offset. In Chromium the steady seat drew tick 222 then 405, advancing from sequence 32 to 163 with ACK 162. The other seat batched three samples, stalled, completed a second probe and drew tick 411 with ACK 63 on sequence 64. Both stayed on their original sockets. Neither sent input while awaiting freshness or received errors.
- **Recovery.** The recovering browser hides Lineup and Menu, closes an open dialog and stops sending inputs. It labels its own seat as reconnecting and the other as unknown. The connected peer keeps controls and sees the declining AI grace timer. Checks cover 1280×720 and 480×270, then restored field focus and acknowledged input.
- **Goal kicks.** A disconnected keeper used to wait until the other side received a corner at tick 781. For each seat a six-tick connected gap retained the pass charge. On handoff the AI took one loft at tick 61 and reconnecting produced no second kick.
- **Restart placement.** In the seed 42 fall scenario, placement occurred at tick 151. Both clients previously showed up to 16.188 m of position error for other players at tick 153 or 8.094 m on the tick 156 keyframe after a dropped update. The first prepared frame now had zero measured error for the wall and ball in all four cases. Control sequences progressed, and the stoppage triggered no replay.
- **Venue.** Harbour is the only playable ground. Online, Offline and Practice show a fixed stadium. The host rejects other IDs and invalid types. The local entry point also rejects unsupported stadiums. Club ground names remain available as roster details.
- **Shootout.** In the live seed 42 knockout, both HUDs showed a VGR miss at tick 1696 and a CBA goal at tick 1828 with penalties 4–2. The final kick at tick 1882 gave CBA a 5–3 shootout win. The match score remained 0–0. Chromium checked these states for both seats at 1280×720 and 480×270. Both manual and AI integration tests compare the HUD to the ruling on every kick, including the final one.

**Verification.** Node 22 passed 856 checks with zero failures using two test workers, strict C05 and D02, real C02 timing and Chromium for the lobby. The 44 opt-ins were 21 integration browser checks, 14 D01 profiles, five D05 release checks and four module graphics checks. A separate B05, B06, C01, integration movement and simulation run with the full-length C01 stream passed 103/103. It generated 1,331 events and showed the authoritative 64 at full time. The HUD and integrated penalty run passed 20/20. Older D01 results retain their original scope. These checks do not establish WAN or hardware GPU performance.

## Penalty choices, throw entry and late goal kicks

Six integration checks reproduced the three review failures on both sides of `eb5ccfb`. The joint checks use C08 `643bcd8`, C12 `87e8898` and B06 `257f754`.

- With a rush at tick 11 and shot at 16, an incorrect choice previously led to a dive the other way. Both keepers now follow the selected world Z direction. A shot aimed at ±0.45 produced a parry at tick 41 for a correct read or automatic tracking and a goal on a wrong guess. The wide ±0.8 misdirection also scored. The choice survived the tick 27 delta, tick 30 full frame and a replay seek back to 27. Rebound and retake tests check the choice clears.
- Throws from 52.4 m and 52.499 m entered the field before leaving over the goal line. The official awarded one goal kick or corner according to direction. An outward throw from the exact corner never entered and was retaken.
- A connected keeper retained the charge through a delay signal at 481. Either side could hand off to AI at 482 or 780 for one loft. A human pass at 780 also worked. The original deadline at 781 still awarded the opposing corner.
- A guest who scrolled to Ready at 480×270 previously saw the reconnect timer 128 pixels above the viewport. The timer appeared at y=93 after the fix. Screenshots of the wordmark matched with or without the underlying HUD. Live, paused and paired lobby blackouts recovered without a socket close event. The active peer retained its controls and countdown. Field focus and acknowledged input returned after resume.

## Duel and contact timing

The presentation comparison keeps B03 movement, C05 impacts, B02 flight and the camera settings fixed. The visual changes use B10 `d6984ae` for boot shape, hair, faces and clothing, B09 `42865dd` for fabric detail, B07 `9179db7` for High self-occlusion, C06 `ae4e477` for pose and contact timing, C01 `d6c56b8` for the displayed ball time and D02 `5432974` for diagnostics. The shirt surface is shared across the scene. The rig still has 21 joints. Automatic selects Low on software rendering and narrow screens. The separate experimental turf shader and alternate movement physics are excluded.

**State parity.** With identical commands, all 2,294 serialized match states across eight runs matched the corrected gameplay commit `2fc68a1` byte for byte before and after the visual changes. The runs were inside, loss, outside, fall, slide, cutback, goal and parry. The earlier capture control used `c6e3fd9`. Compared with that control, 2,114 states gained only the inactive `keeper.penaltySide` value of zero. The trajectories, decisions, events and scores in these traces did not change.

**Checks and scope.**

- The [D02 commands](../sim-qa/README.md) exercise all 22 players. Inside included reception at 116, a miss at 120, shot at 145 and parry at 197. Outside reached goal at 237 and net at 248. The practice slide had no detected mesh crossings from 97 through recovery at 154. The separate free-kick placement is an authoritative reset.
- Across the default duel scans at 30, 60 and 120 Hz, loaded stance slip was below 0.001 mm at p95 with a worst measured 9.28 mm. These figures apply to the diagnostic's loaded, non-pivot windows. The cutback drill on seeds 42 and 20260054 recorded 13 contacts apiece and goal at 415. The largest sampled impact gap was below 0.001 mm at both detail levels. Longest measured airborne intervals in the carry were 83 ms live and 100 ms in the 30 Hz Pitchside sequence.
- Impact and tick-end measurements use different times. In actual Low and High WebGL draws, the nearest boot triangle cleared the moving ball by 0.55 mm at tick 44 and 2.34 mm at 117. Both detail levels agreed. Seeking from 117 to 120 and back restored the same pose. Hidden advances update each rig once without drawing. C01 passes the displayed time separately so a delayed ball does not take a newer touch's endpoint correction.
- **Known visual limitation.** In a seed 42 manually committed penalty save, the nearest weighted glove vertex can miss the displayed ball. A 20 Hz snapshot stream drawn at 60 Hz in Low Chromium gave both seats the same result. For a shot with aim Z of +0.8 toward the home keeper, the measured gap at tick 42 was 530 mm to the recorded impact sphere and 616 mm to the displayed ball. This is a skinning and timing discrepancy. The server adjudicates the actual goalkeeper contact and the client never moves the ball to match a pose.

**Joint verification.** The Node 22 run with two workers, strict C05 and D02, real C02 timing and Chromium for the lobby passed 899 tests with no failures. The 45 opt-ins were 22 browser integration checks, 14 D01 profiles, five distribution checks and four module graphics checks. A separate Chromium loopback run passed 23/23 including the 22 integration opt-ins and the ordinary replay seek check. The compact rematch votes took 826 ms, and the 22-player deferred replay had zero measured pose and spin differences. These software tests do not establish hardware frame rates or internet performance.

## Penalty preparation, kick order and lobby edits

- C07 `ab9b255` gives the keeper 48 ticks (0.8 seconds) after preparation before an AI penalty. In the seed 42 offline Chromium test, CBA-nal took control at tick 1344. Arrow Up and I at tick 1368 produced a rush command and a dive toward negative Z. The local input and confirmation rates are unchanged.
- C08 `5a889d6` follows the scheduled kicking team. Both opening orders passed a human dive, a referee-ordered retake with the old choice cleared, and saves of both subsequent central kicks. The retake ruling is injected in the test. The kicks and saves use the match simulation. With AI on both sides, seed 5 starting away finished 9–10 in 20 kicks. Seed 42 starting home finished 4–1 in seven. The longer preparation changes strike timing and seeded outcomes from earlier revisions.
- B06 `833caa0` sends only the changed field. Two Chromium seats retained 180-second halves and rain in either edit order with both host replies delayed. The previous full-settings messages restored 360-second halves when rain was chosen second.

The Node 22 strict run with two workers, real C02 timing and Chromium for the lobby passed 908 checks with 46 opt-ins skipped and zero failures. A separate loopback run passed four targeted checks including the real offline keyboard path, panel switching and both shootout orders. The browser test advances the fixed clock manually and uses one-second test halves. The visual experiments remain separate.

## Seat rotation and penalty controls

At `6ed7af0`, two lost resume welcomes and a failed receipt send retained one deadline. The next socket recovered control, a late packet from a retired socket had no effect and stale credentials failed. The real-time browser suite passed 16/16. One D01 test dropped a receipt *after* a successful local send. The local timer moved by 1.836 seconds, while the host enforced the original 45 seconds.

At `fe8fef0`, a resume, swap or rematch keeps one predecessor for the same owner until confirmation or expiry. Chromium dropped the creator’s swap welcome and the guest’s rematch welcome. Both owners returned to the correct seats and the same new match. Old credentials failed after confirmation. A delayed welcome and queued lobby arriving on an expired socket could no longer reopen the room. Creating and leaving a new room worked immediately.

The browser persists the seat and token before acknowledging a rotation. A private echo clears the local deadline. Missing echoes trigger retries at 500 and 1,500 ms. A loopback run dropped the swap welcome and then the first echo. Another disconnect 751 ms past the original deadline received a fresh 45 seconds and recovered seat 1. Dropping outbound receipts before reload preserved the original deadline. Losing every echo leaves an active connection usable, but the client cannot infer a new grace period without confirmation. The server enforces expiry even if storage is unavailable or the tab missed the first close.

Both the rush press and its release reached the keeper on adjacent ticks. Releasing both keys formerly reset the choice to zero. The first nonzero choice now persists through the kick unless explicitly cancelled. Both ends and shootout orders passed, including a clean retake.

At `9865439`, only the selected human penalty taker gets equal-width keyboard diagonals in the chosen quadrant. Chromium used the real broadcast camera transform with a lightweight pitch, two loopback seats and up to 160 ms of added inbound delay. The aim returned to ordinary camera-relative values on leaving the penalty. The seed-42 regression used the input sampler and released K after 30 ticks. Both ends and both directions gave equal lateral aim magnitude in Broadcast and Overhead. Digital placement changes shot outcomes. It does not force a goal or save.

## Live motion and rendering

The preview and comparison reference remains `feea11b`. The comparison uses identical gameplay on both sides at `9865439`. The presentation changes use C06 `d7be274`, B10 `29ccdda`, B01 `d8f681a`, the B07 blades and contacts through `86b908c`, B08 `dfb229b` and B11 `2c3ed9e`. No alternative movement, collision, turf or lens changes are included.

- Seed 42 commands, complete match states and camera tracks matched across 1,987 simulation ticks of idle, pass, jockey, stride, near and far cuts, cutback and outside. Camera checks used both 30 Hz phases, 60 and 120 Hz. Both seats retained confirmed net contacts after goals at ticks 237 and 415, including backward and repeated replay seeks.
- Pose, animated kit and ball advance once per sample. Hidden replay steps do not draw. A chip goal at 487 now allows the diving keeper to land during the hold and return through kickoff at 668. The landing test checks both field directions, corrected history and repeated seeks.
- The separate D02 `6899679` diagnostic overlay with kit and transfer checks passed 223/223 across B04, B10, C06 and D02. Right-foot impacts at releases 40–42 and the left-foot impact at 43 measured within 0.01 mm at 60 Hz. An extreme cross-body L43 case still has sub-tick overlap. Independent inspection found no clipping in sampled 30/60/120 Hz frames. A glove aligned with the impact can differ from a displayed rebound. The nearest sampled glove vertex on the two-seat penalty sweep was within 4.52 mm of the contact surface, while a later displayed ball could be 165 mm away.
- B01/B07 draw one instanced grass mesh on either tier. Low groups eight stems per instance. Shadow masks follow the presented ball and posed limbs. A goal-line stress shot at either end displaced the net by 0.477 m at peak with fixed edges. Net deformation uses confirmed events and does not change ball physics.
- Chromium on SwiftShader passed 53/53 pitch, lighting, stadium and film checks plus 8/8 volume and integration checks. Rain, resizing, fallback, disposal, one scene draw and replay restoration passed. Persistent slow online software Low rendering can switch off haze for the room. Frame timing on a physical GPU remains unverified.
- The preview tree passed 944 strict checks with 53 optional checks skipped. Browser runs and diagnostic overlays above are separate. New D02 diagnostics are excluded from the shipping tree.

### Changes since the preview

- The isolated penalty keeper adjustment preserved all 22 players’ joint positions across the eight recorded routes. The post-goal replant changed only the recovering keeper, starting at ticks 446 and 268 after the cutback and outside goals. The other six routes remained identical. The chip replay finished within 0.263 mm of the live stance in the motion test. A forced close camera can still reveal the cut to midfield at kickoff when a 30 Hz sample skips that transition.
- B01 varied the height and curl of close stems. Default Broadcast instance matrices, colors and fades were identical for 88 camera samples per tier across both seats. The isolated pitch and lighting suite passed 30/30 including Chromium. This update retains the existing blade shader and turf materials.

## Period expiry and advantage recall

- On `2466128`, the seed-20260060 dangerous slide left six live ticks. Halftime stopped the shot at tick 37. With the correction, the shot scores at tick 60 and halftime follows at 240 without a kickoff. The clean catch ends the period at 69. A moving parry at 57 remains live until an outfield touch at 206. The checks include both halves, extra time, retakes and ordinary play after a catch before expiry.
- A recall preserves the original direct free kick at (1, 2). A separate serious slide at (−3, 1) at the whistle sends off CBA-orl and preserves VGR-blu’s caution. Personnel, statistics and events record both once. Moving the second slide past the whistle leaves only the original caution.
- An authoritative clone matched tick by tick from release through the goal. Both seats received full restores, deltas and a single goal event without the tracker or completion signal. The seed-42 one-second-half AI knockout matched the prior public state on all 2,374 ticks through a 4–1 shootout.
- Node 22 passed 985 checks with 59 optional checks skipped. The focused set passed 317/317. Separate loopback checks covered offline keeper input, reload and a lost swap welcome (3/3).

## Goals during advantage and reserve keepers

- In the seed-42 failed advantage on `543724b`, a slide at tick 1 left the ball rolling into the fouled side’s goal at tick 3. Both seats now get the original direct free kick at (−52.08, 0), 0–0 and one caution. Neither seat gets a goal event or replay. The crossing checks include earlier and later shots, a same-tick foul, expiry and goals for the benefiting team. A catch or foul after the crossing cannot erase a goal or add a caution for denying the scoring chance.
- A reserve entering before or after penalty preparation takes over from the outfield stand-in. Both seats show only the reserve on the line at tick 6, 25 ms later and at tick 9. The original preparation tick and charge survive. In a separate live loopback test with two WebSockets, VGR-cor and CBA-nor each caught the tick-16 kick at 53. At that revision an outfield stand-in could not defend the released kick. The next section covers the correction.
- Node 22 passed 1,007 checks with 59 opt-in skips. The focused set passed 349/349. Chromium and loopback checks for keeper input, reload and swap recovery passed 3/3. These results exclude the experimental turning, dribbling and bounce changes.

## Emergency goalkeepers and advantage timing

- Both shootout orders now give the defending role to an eligible teammate after a dismissal with no substitutions left. In seed 42, CBA-dem and VGR-blu each parry a central shot at tick 53. A matching dive parries at 41 and the opposite choice concedes at 43. The ball remains live until the official settles the attempt. The natural goalkeeper still catches the central shot. Stand-ins keep their own ratings and kicking turns.
- The one-second-half knockout probe injured the keeper at tick 1221. At 1241 each side had ten eligible players and the assigned defender was on the line. An immediate reserve substitution restored the correct keeper to both clients before another step, including when the outgoing player was the selection preview. The editor continues to reject a direct goalkeeper-to-outfielder swap. The lower-level substitution API can make that change, and the role survives eviction of the substitution event.
- A reckless slide at tick 1, fraction 0.4, left the ball loose until tick 121. A shot at 0.241908 or 0.4 counted. At 0.508092 the original free kick and one caution stood, with no official shot. In the four-tick crossing probe the loss of possession at 0.348620 came before the goal line at 0.601840. A later slide could not change the recalled free kick into a goal. Moving the slide before the loss produced the penalty and two cautions.
- A default-length seed-42 control matched the previous authority for the first 3,000 ticks. The short knockout reached the same 4–1 shootout result at tick 2374. Only the next-player preview differed in that comparison.
- Node 22 passed 1,073 checks with 59 optional checks skipped. The focused set passed 505/505. Separate Chromium and loopback checks passed 3/3 for offline keeper input, reload and swap recovery. This revision excludes the experimental movement, dribbling, bounce, camera and motion changes.

## Extended penalties and free-kick walls

- On `feab795` both emergency keepers parried at tick 41 and the half ended with the ball moving at 9.59 m/s. The corrected seed-42 trials stayed live until an outfield touch at tick 224 or 264. Both natural-keeper catch controls ended at tick 53. Both seats saw one save and a 0–0 score.
- With free kicks at either end, the stand-in remains at 51 m from midfield while three outfield teammates form the wall. Replacing the stand-in, a wall member or another defender during the wind-up preserves the charge. Tests cover a rejected edit, both immediate restores at tick 6, ticks 7 and 9, a sample between snapshots and a single delivery.
- The focused Node 22 suite passed 552 checks. The gameplay experiments remain separate.
