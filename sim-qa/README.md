# D02 match regression suite

Run in the integrated checkout with Node 22. Strict mode fails on missing dependencies.
Without strict mode the wrapper skips cases only while the simulation entry point
is absent. Skips provide no simulation evidence.

```sh
D02_STRICT=1 node --test tests/D02.test.mjs
D02_STRICT=1 node --test --test-name-pattern 'after-save' tests/D02.test.mjs
node --input-type=module -e "import {runCase} from './sim-qa/index.mjs'; console.log(await runCase('after-save',20260018))"
```

`listCases()` lists case IDs, seeds and scopes. `await runCase(id, seed?)` returns
`{id, seed, scope, actual}` or throws with the case, seed and failure context.
Assertions include expected and actual measurements or legal outcomes. Replay the
same ID and seed on the same revision. Keep a setup failure distinct from a
referee mismatch, for example when a pass is intercepted before the measurement.

## What runs

- **Integrated** uses production `create` and `step` with both seats connected
  for two-seat drills. These place the starting XIs around a clear lane.
  The pressure case gives the home seat to AI. One-seat practice cases use
  the production drill setup and reset. All commands carry simulation ticks.
  In `advantage-goal`, the two seats shoot and slide on the same tick.
  The reckless challenge must draw a single delayed yellow when the shot
  scores. The test follows the 1–0 score through the away kickoff.
- **Pipeline** starts from production `create`. It isolates ordered touches, paths
  or challenge evidence before production offside, discipline, referee and match
  updates. The crossing and return uses three path samples in one tick. Throw
  cases start after legal throw confirmation. Clean, missed and dangerous
  challenges use the duel planner and require actual ball physics to confirm
  contact or a miss. The other foul cases isolate classification and sanctions.
  The 8.1 s hold isolates keeper timing by withholding distribution contacts.
  The normal keeper planner forces release at five seconds.
- **Mixed** advances the clock to each period end in a tied knockout and runs
  integrated transitions. Each shootout kick starts after restart confirmation,
  just before a goal or miss. Ball, referee and lifecycle determine outcomes.
  Six alternating attempts must end 3–0 on kicks with a 0–0 match score.
  The retake probe injects confirmed encroachment. A separate integrated
  shootout probe uses real restart inputs and live keepers at the shared +X end.

## Measurement limits

The bounds are initial regression tolerances for a dry pitch. The manual
pass uses the provisional C04/A01 reference distance. The 30/60/120 FPS
schedule groups 120 fixed ticks into synthetic render intervals.
Recorded tick states must agree exactly within the
same JS runtime. This measures simulation replay, excluding GPU and wall time.

| Probe | Required result |
| --- | --- |
| 12 m/s ground pass | 5–11.999 m in one second, no acceleration above launch speed |
| Manual 0.7 s CBA-ban pass | One kick, identical paths after aim changes, 14.42 ±0.40 m in 54 ticks |
| 2 m drop | First bounce at 0.60–0.72 s, rebound 0.01–1.999 m above rest |
| Three seconds at rest | Drift ≤0.1 mm, speed ≤1 mm/s |
| ±45 rad/s around Y | Opposite bends of at least 2 cm at 0.7 s, mirror error ≤1 cm |
| Post and bar at 33 m/s | One frame impact, reversed X velocity, speed ≤33.01 m/s |
| Sprint reversal | Braking over at least two ticks, root motion residual ≤2 cm/tick |
| First-time shot | No outgoing ball before touch, kick on the touch tick within 1.3 m |

Inspect `(await runCase('turn')).actual.frames` and the corresponding
`first-time` trace for player position, velocity, stride, ball and touch per
tick. Root motion and contact reach are simulation checks. Visible planted-foot
sliding and exact boot alignment require animation poses or rendered frames.

## Opening practice

Run the opening cases with `D02_STRICT=1 node --test --test-name-pattern practice tests/D02.test.mjs`.
The observations below matched on integration `0a6d17f` and in a separate
diagnostic run replacing only `duels/` with C05 `c388287`.

`createPractice` owns the match. A virtual gamepad drives `createInput` at
60 Hz with assist 0.5. We fix the camera basis with right along +X and up
along −Z. Aim angles start at +X and increase toward +Z. Movement values
are after the stick dead zone. These are simulation timings, independent
of a particular camera or physical controller.

### Reception and passing window

Start stationary. From tick 19 move (0.25, 0.4). With no kick input, Sarlo
first touched the ball on tick 33 in both runs. Seed 20260052 changed only
sprint from tick 19. At tick 60 his horizontal distance to the ball was
0.305 m with control and 1.203 m sprinting with no possession. Oburu
(`VGR-obu`) played the loose ball on tick 67. The engine recorded a pass.
The regression checks the first opposing player and team, allowing two
ticks either way.

For the pass comparison leave sprint off, hold through for 42 ticks at
+60°, then release and stop moving on the following tick. For example,
press on tick 3 and release on tick 45. The defender line uses the
second-last opponent's X at the kick fraction. Blune (`VGR-blu`) set that
line in all 40 trials. Orlen stayed 2.70–4.42 m onside. The later passes
lost the lane to defenders even as the margin grew.

| Release range | Example tick | Orlen X / line X (m) | Next confirmed touch in the example |
| --- | ---: | ---: | --- |
| 43–56 | 45 | 29.874 / 32.645 | Orlen controls at 116 |
| 57–60 | 60 | 30.123 / 33.629 | Ventel passes at 123 |
| 61–82 | 81 | 30.835 / 35.232 | Kestan intercepts later in tick 81 |

The suite checks the three examples. To inspect each release before the
unassisted turnover, run this from the integrated checkout.

```sh
node --input-type=module -e "import {throughReleases} from './sim-qa/index.mjs'; console.log(await throughReleases(20260053, Array.from({length:40}, (_,i) => 43+i)))"
```

### Follow-ups from the tick 45 release

Keep movement neutral from tick 46 except for the carry below. Each action
is held from its press tick through the tick before release. Aim through
release. All three routes reached Orlen at tick 116 on `0a6d17f`.

| Seed | Inputs in press → release ticks | Observed outcome |
| --- | --- | --- |
| 20260054 | Move (1, 0) on 112–305. Cutback 263 → 305 at −135°. Shot 337 → 379 at −20°. | Ventel tackles at 132, Orlen recovers at 158. Sarlo receives at 376 and scores at 415. |
| 20260055 | Cross 102 → 120 at −98°. Header 145 → 173 at −12°. | Bando heads the cross at 173. VGR-rak plays it at 319, still 0–0. |
| 20260056 | Shot 78 → 120 at −36°. | Orlen scores at 189. |

The seed 42 reset test records the cutback inputs, calls `reset()`, checks
the initial state, and compares the entire serialized match after every
replayed command. On that revision both scoring routes ended 1–0 with
an away kickoff.

### Revised keeper and flight

The following measurements use a diagnostic assembly of `58f4808` with
C08 `3f13c36`, C04 `c9636d5` and B02 `08249af`. Combined acceptance is pending.

- Seed 20260056 still releases Orlen's shot at tick 120. Ave now parries
  at tick 170. The test interpolates the hand between ticks 169 and 170
  at the touch fraction, then checks the 125 mm glove spheres centred
  110 mm either side of the midpoint along Z. Clearance from the ball
  surface is zero within 1 mm. Horizontal velocity (X, Z) changes from
  (15.750, −10.779) to (−4.595, 6.283) m/s. The ball stays loose after
  contact. Play continues at 0–0 through tick 210 with one save.
  From tick 169, `predictFlight` without a keeper gives a ball centre of
  (52.781, 0.169, 2.744) m at tick 189, inside the goal.
- Seed 20260054 retains Sarlo's goal at tick 415. Seed 20260055 now
  reaches a body block by VGR-rak at tick 181 after the header.
- With seed 20260064 and the keeper at (51, 0), shots from (40, 1, ±1.5)
  at (27, 2, 0) m/s draw a dive at tick 9 and parry at 25. At ±3.25 the
  same launch scores at tick 31. The sweep checks collision geometry.
  Separate tests below check the visible gloves.

To record with the default 16:9 broadcast camera, call
`playCurvedShot(42, record)` or `playOpeningGoal(42, record)` from
`sim-qa/index.mjs`. Both use practice only. Read or clone the callback's
`(command, state)` immediately. Update the camera before each 60 Hz sample
and refresh attacking context every third tick. Aim with the full right
stick clockwise from screen right. Hold button 3 on ticks 3–44 and aim
+48° through 45. On 19–45 use left stick (0.25, 0.4) after the dead zone.
Leave movement neutral otherwise.

| Helper | Aim from tick 46 | Buttons held | Result |
| --- | --- | --- | --- |
| `playCurvedShot` | −54° | 5 and 1 on 80–121 | Placed at 122, Y spin −54.11 rad/s, bend +1.392 m from launch line, dive 173, parry 183 |
| `playOpeningGoal` | −58° | 1 on 82–123 | Shot at 124, dive 147, Orlen scores at 181 |

`weighted-kicks` checks increasing launch speed and X travel after 30 ticks
for pass, placed and power releases held 0.1, 0.4 and 0.7 seconds. The
isolated `impulse` case uses a tick-end contact to separate drag from
momentum. With boot speeds of 0 or 12 m/s, impulses of 4.3, 12.9 and 30 N·s
must yield 10, 30 and 60 m/s once each, including the 25.8 N·s cap.
`prediction` compares free flight with live simulation at ticks 15, 45
and 90 in wet and dry conditions with Y spin −45, 0 and +45 rad/s.
Position, velocity and spin each allow 1e−6 error in their own units.

## Contact and motion replay

Use the integrated project's locked Three.js 0.180.0 installation. Run all
law and scoring checks above, or isolate the new scenarios with

```sh
D02_STRICT=1 node --test --test-name-pattern 'contact-' tests/D02.test.mjs
D02_STRICT=1 node --test --test-name-pattern 'integrated contact-' tests/D02.test.mjs
node --input-type=module -e "import {inspectContact} from './sim-qa/motion.mjs'; console.dir((await inspectContact('contact-danger',20260060)).renders,{depth:null})"
```

Each scenario starts in a clear lane with CBA-orl and VGR-blu selected.
Only initial positions and velocities are arranged. Both seats use the
production command and simulation paths. Press on tick 1, release on 3,
press again on 4 during recovery and release on 8. Both seats challenge
in the contest. Otherwise only away challenges. Run until tick 150. The second
press must produce no extra tackle. Check the ball for acceleration until
the next distinct touch. Compare all serialized match ticks at 30, 60 and
120 render FPS, including ticks between draws and repeated renders of the
same tick. Motion must leave authoritative state unchanged.

| Case suffix | Seed | First tick on 4fb2fa4 | Recovery clears |
| --- | --- | --- | --- |
| clean | 20260057 | One tackle, ball travels at −5.257 m/s along X | Away tick 21 |
| miss | 20260058 | Missed slide, ball stationary, defender coasts at −5.825 m/s | Away tick 68 |
| glance | 20260059 | Ball first, runner loses balance but has zero velocity | Away tick 21 |
| danger | 20260060 | Ball first, away red, home direct free kick at (8.765, 5) | Home tick 82 |
| shoulder | 20260061 | Runner moves at +0.924 m/s along Z, marker at −0.788 m/s | Away tick 15 |
| contest | 20260062 | One touch each, residual −0.916 m/s along X | Both tick 21 |

Baseline observations are diagnostics. The checks use direction, bounded
speed, recovery, confirmed contacts and legal consequences. Combined squared
speed is an equal-mass energy proxy. Player masses are unavailable. The
stoppage in the red-card case freezes movement until restart preparation.
Dismissed models disappear as in the production scene.

The impact tests require a world unit vector, strength in [0,1],
a positive tick duration and a stable impact until age reaches duration.
An explicit restart reposition may clear the impact early.
The missed slide, glancing stumble, dangerous fall and shoulder pressure
are expected to fail on the original baseline, which has no impact field.
The clean and contested cases must avoid spurious falls.

The motion tests drive B10 and C06 directly. Measure thigh and shin lengths
at 0.24 and 0.235 of player height. Check local knee X in [0,2.60] and the
forearm quaternion angle up to 2.45 radians. Outside a fall or slide, compose
hips and upper leg in root space and check YZX pitch in [−2.18,0.86], yaw
within ±0.85 and roll within ±0.95 radians. Ankle angle is diagnostic.
Repeated draws of an identical state allow 0.01 mm of joint drift.

At 60 FPS the outfield players in these drills keep ordinary ankle pivots at
least 0.045 of player height above ground and toe pivots above ground. During
falls and slides omit those pivot checks. Instead report whole-mesh floor,
hips and head heights at the nearest tick to 46% of impact duration. C06's
controlled ground reference is within 1 mm of the turf with hips below 0.28 m
and head below 0.65 m. Record departures in match play separately.

At every frame measure both skinned boots. Allow up to 2 cm penetration,
require a grounded support boot at rest and allow a 44 mm receiving-foot lift
within 1.55 m of the ball. For a slide or fall, require the pelvis below 32%
of height for at least 80 ms and a rise of at least 12% of height. Minimum
pelvis height may differ by up to 5% of height across rendering schedules.
These are input replays with headless skeletal measurements. They do not
exercise video capture or the goal replay UI.

### Record a slide using ordinary practice controls

Use the default CBA–VGR opening drill, seed 42, default 16:9 broadcast camera.
Leave controls idle for ticks 1–58. Hold D and Left Shift on ticks 59–97,
tap L on tick 97 and release everything on tick 98. Allow play to continue
through tick 180. The camera basis matters. Use the actual camera direction
before sampling input and refresh attacking context every third tick.

```sh
D02_STRICT=1 node --test --test-name-pattern 'keyboard slide' tests/D02.test.mjs
```

`playPracticeSlide(42, (command, state) => {})` from `sim-qa/index.mjs`
drives this sequence with real keyboard events, camera and practice simulation.
Read the callback state immediately or clone it to retain a frame. The test
also sends production snapshots and deltas through both 20 Hz sync views in
memory and compares impact and recovery to the authoritative values.

### Optional slide penetration scan

Run in the integrated checkout with the candidate motion module installed.

```sh
node sim-qa/slide-report.mjs
node sim-qa/slide-report.mjs --json
```

The normal test suite never runs this scan. The CLI calls `await inspectSlide(42)`
from `sim-qa/index.mjs`. It replays the keyboard slide above, warms up both
players' motion from tick one and samples every 60 Hz tick from slide onset
through recovery. The JSON includes `hipsY` in metres, recovery in seconds,
overlapping broadcast pixel centres at 1920 × 1080 and two skinned mesh
measurements, `broadcast` and `close`.

Each level counts pairs of intersecting triangles using edge tests in both
directions. Bone labels follow dominant skin weights in slider/opponent
order. `deepest` records the world point and distance in mm from a sampled
interior vertex to the nearest opposing triangle. The vertex must see an
outward-facing first exit along all six axis directions. Layered clothing,
open surfaces and sparse vertices can hide penetration. A crossing with
no qualifying vertex is still reported. Coplanar or endpoint-only touches
can be missed. These samples estimate depth and do not measure volume.
Shared pixels measure projected silhouettes independently of 3D overlap.

On `4cb5116`, Sarlo slid at tick 97 with hips at 0.896 m. They rose to
0.911 m at 102 before the sustained descent. The broadcast meshes crossed
on ticks 103–114 and the close meshes on 102–114.

| Tick | Hips Y (m) | Deepest sample, broadcast / close (mm) | Observation |
| --- | ---: | ---: | --- |
| 104 | 0.882 | 38.69 / 51.27 | Sarlo left leg against Oburu right leg, hands also cross |
| 110 | 0.373 | 45.98 / 66.12 | Both left shins, maximum sampled depth |
| 114 | 0.209 | 23.44 / 32.54 | Only Sarlo left hand against Oburu right shin |
| 131 | 0.139 | — | Lowest hips, 32 shared pixels |
| 154 | 0.892 | — | Recovered |

After tick 114 the broadcast silhouettes still shared pixels through 140.
Neither mesh level showed further crossings through recovery.

### Optional dribble and cutback contact scan

```sh
node sim-qa/boot-report.mjs
node sim-qa/boot-report.mjs --json
```

The command runs `await inspectBootContacts(seed)` from `sim-qa/index.mjs`
for seeds 42 and 20260054. The full opening runs continuously at 60 Hz
through the tackle, recovery, cutback and shot. Both B10 detail levels
use the same C06 skeleton. Only confirmed B02 dribble and cutback events
produce rows. The JSON retains the event and both feet on both levels.
The text report uses the named foot when present and otherwise the boot
nearest the ball centre on the confirmation frame. A dash in the wire
column means the event supplied no anatomical side.

- `gap_mm` measures the shortest distance from the actual impact centre
  `hit.pos` to a skinned boot triangle on the confirmation frame, minus
  the 110 mm ball radius. Positive means clearance, negative means overlap.
- `estimated_mm` uses that same centre and linearly interpolates matching
  boot vertices from the preceding pose to the confirmed pose at fraction
  `hit.t`. The time is `(tick - 1 + t) / 60` seconds. No sub-tick skeleton
  is transmitted. At t = 0 the estimate uses the preceding frame.
- `point_mm` is the unsigned distance from the recorded ball surface point
  `hit.contactPoint` to the confirmed boot surface.
- `prior_ball_mm` and `end_ball_mm` compare the boot with the moving ball
  at the preceding and current tick boundaries. These give travel context.

With `4cb5116` plus C06 `de17429`, both seeds produced the same 13 contacts
and goal at tick 415. Selected Orlen observations in mm follow.

| Tick | Fraction | Foot | Confirmed gap close / broadcast | Estimated gap close / broadcast |
| --- | ---: | --- | ---: | ---: |
| 158 | 0.376899 | R nearest | 410.60 / 410.60 | 452.34 / 452.34 |
| 224 | 0.303892 | R nearest | 393.07 / 393.21 | 433.47 / 433.47 |
| 305 | 0.151190 | L named | 132.96 / 132.96 | 334.27 / 334.27 |

These measurements are diagnostic. The regular regression suite does
not load the scan or apply a new tolerance.

### Optional Orlen ground clearance scan

```sh
node sim-qa/boot-report.mjs --carry
node sim-qa/boot-report.mjs --carry --json
```

The same cutback run measures both of Orlen's skinned boots at 60 Hz
from tick 135 through 305 inclusive. Use `inspectBootContacts(seed,{carry:true})`
to obtain the contact report plus `carry.frames` with each boot's lowest
world Y in mm. Each detail level reports every interval where both boots
are strictly above 20 mm. Duration counts consecutive samples divided by
60. Support means a boot reaches within 1 mm of the turf or below it.
This measures geometry only. It cannot determine weight on the foot.

On `f2af6d0` with motion `51baf52`, seeds 42 and 20260054 both had
21 consecutive samples (350 ms) above 20 mm on ticks 175–195 and
206–226. The broadcast mesh also reached 21 on 271–291. The lower boot
peaked at 95.66 mm close and 95.73 mm broadcast on tick 255.
Both meshes showed left support for three ticks (147–149) and right
support for 38 ticks (135–138, 164–170, 198–203, 229–235, 263–268,
294–299 and 304–305). These are diagnostic observations only.

#### Pitchside cutback at 30 FPS

The same `--carry` command also reports D03’s Pitchside cadence.
The JSON field `pitchside` holds a separate motion instance’s observations.
Start on tick 0 with a 1/60 s step and update every 11 ticks through 88.
Enable replay at 92, advance by two ticks through 108, then by one to 109
and by two through 265. After tick 0 the motion step equals the tick
difference divided by 60. The simulation still runs at 60 Hz.

For each of the 88 replay samples, measure the whole mesh’s lowest world Y
and each boot’s minimum independently. Group adjacent drawn samples above
20 mm and boot support samples at or below 1 mm. `elapsedSeconds` is the
time between the first and last sampled ticks. `displaySeconds` counts
each displayed sample as 1/30 s. The last sample at 265 is the end of the
observation window. There is no inference about the next pose.

On clean `f2af6d0` with seed 20260054 both detail levels stayed above
20 mm on 113–135 for 12 samples (366.7 ms elapsed, 400 ms at 30 FPS).
The highest clearance was 109.99 mm at 227. The close mesh also cleared
20 mm on 153–171, 185–193, 199–203, 217–235, 251–257 and 265.
The broadcast mesh began the 251–257 interval at 249. Both levels had
six left support samples on 96–106 and 16 right support samples on 111,
139–147, 173–179, 209–211 and 239–245. Seed 42 matched.

### Diagnostic comparison

The original `4fb2fa4` baseline passed 69/76 with the expanded harness.
Four impact cases and the practice slide lacked impact data. Neither the
missed slide nor the fouled runner went to ground. All previous law,
scoring and opening cases passed.

With `b41fb2e` and only C07 `736d8f7` overlaid, 73/76 passed. Sarlo won
a slide at tick 97 and recovered at tick 154. Glancing contact gave Orlen
a 16-tick stumble and the shoulder gave him nine ticks of pressure. After
the dangerous tackle, Orlen's fall cleared at restart placement on tick 32.
Dismissed Blune still carried an expired slide at tick 58. The old motion
controller missed the ground phase for both the slide and the fall. At the
46% checkpoint the measured hips/head heights were 0.682/1.293 m and
0.793/1.374 m respectively. On the later diagnostic assembly above,
both ground checks and the dismissed player's expiry passed. The runner
must retain the fall until tick 31 and clear it and recovery on the actual
free-kick reposition at tick 32.

### Contact detail and camera switching

Run `D02_STRICT=1 node --test --test-name-pattern 'pass skin|motion contact-(miss|danger)|impact contact-danger' tests/D02.test.mjs`.
Every pose is sampled with the default 16:9 broadcast camera and a camera
5 m away. On B10's LOD model the cameras must select different visible
meshes on one shared skeleton. The tests compare the joint matrices across
each switch and measure only the active mesh in each view. During a fall or
slide after onset, neither mesh may penetrate the pitch beyond 1 micrometre
of numerical tolerance. The lower surface must be within 1 mm of the turf.
The checkpoint uses the last whole tick at 46% of impact duration.

Seed 42 uses a stationary ball at (0.58, 0.11, ±0.13) or a ball arriving
at −8 m/s from (3.468, 0.11, ±0.13). Start Orlen at the origin facing +X.
For the moving pass hold (0.36, 0) from tick one. Release an unassisted
+X pass with 0.4 seconds of charge at tick 21 while moving or tick one
while stationary. Compare the nearest skinned vertex to the B02 contact
centre on both levels. Expect 110 ±5 mm and a fixed support foot for
five more ticks while moving or seven while stationary.


### Mirrored contact, stride and glove measurements

Run these in the same production tree as the strict suite.

```sh
D02_STRICT=1 node --test --test-name-pattern 'practice-shot|dive-range|glove surface|pass skin|ground slip' tests/D02.test.mjs
```

`inspectPass(42, moving, z, dir)` in `skins.mjs` mirrors the setup above for
dir ±1. At z = 0 Sarlo uses his named left foot. Compare the wire foot and
surface point on the kick and last touch. The point, when supplied, must be
110 mm from the ball centre toward the boot. Measure the named boot on
both meshes. Cap ankle travel through follow-through at 0.26 m/tick.

`inspectStride(42, sign)` in `stride.mjs` sprints along +X to tick 120,
cuts toward ±Z to 210 and brakes through 300. Classify the first 65 ticks
as startup. For each phase at 30, 60 and 120 FPS, count a plant only when
the same lower foot is flat at both ends of a distinct draw interval and
speed exceeds 1 m/s. Require a majority below 1 mm of slip and all below
1 cm. These are provisional bounds. Repeated 120 Hz draws add no samples.

`inspectGloves(seed, z)` in `gloves.mjs` measures each vertex weighted to a
hand or its descendants, including fingers. Compare the nearest skinned
vertex with the ball surface at the confirmed touch, allowing 25 mm.
Check the peak vertex step within four ticks against 0.26 m/tick.
The 30 FPS schedule samples odd ticks to include these contacts. The
separate `low` case starts with measured ball and keeper motion from tick
120 of the earlier seed 42 curl on `1e030dc` with C08 `3f13c36`. It supplies
no save, contact or keeper command.

The diagnostic assembly passed 95/101. All eight wide passes and both
unreachable shots passed. The six remaining failures were visible at 60 FPS.

| Seed | Contact | Measured gap to ball surface |
| --- | --- | --- |
| 42 | Central stationary, ±X | +27.3 mm both directions, support foot drift 100.2 mm |
| 42 | Central moving, −X | Named left boot +96.7 mm, right toe nearer |
| 20260064 | Save at −1.5 / +1.5 m | +362.5 / +360.8 mm close, +362.8 / +360.9 mm broadcast |
| 42 | Low save at tick 179 | +403.5 mm both views |

### Joint keeper and motion check on 00dc71d

The strict suite passed 98/102 on joint `00dc71d` with this harness.
The earlier parry at tick 170 above is historical. With C08 `f6457a5`,
seed 20260056 now produces a dive at 153 and one Orlen goal at 189.
The minimum sampled clearance from the two glove colliders at 240 Hz
was +19.53 mm. The tick 189 position matched the free prediction from
tick 169 within 1 µm. Expect 1–0 and an away kickoff at centre.
The cutback at 415 and seed 42 broadcast goal at 181 remain independent
scoring checks. The slide at 97 recovers at 154.

For stationary passes, use the support foot's world pivot from tick 0.
For Sarlo's central left-foot pass this is the right foot at
(0.074 × dir, 0.08145, 0.107 × dir) m. Measure maximum displacement from
that anchor on ticks 1–8 inclusive. The shifted 30 FPS schedule draws
1, 3, 5 and 7. Both directions held until tick 6, then slipped 0.420 mm
at 7 and 3.153 mm at 8 against a 0.001 mm bound. The root stayed still.
Moving passes anchor at contact on tick 21 through 26. The diagnostic
assembly of `6611e8b` with C06 `1bd5aad` and C08 `f6457a5` passed both
stationary cases and reached 100/102.

The two remaining failures are glove displacement over 260 mm/tick.
Run `inspectGloves(42,'low')` and `inspectGloves(42,'curve')` from
`gloves.mjs`. The latter measures the live practice callback at 60 Hz
and replays its commands through tick 187 at all three render rates.
Every replayed simulation state must equal the recorded state. The live
pose starts after tick 1 and replay includes the initial tick 0 pose.
Positive gaps indicate separation. Negative gaps indicate overlap.

| Seed 42 save | Tick | Gap close / broadcast (mm) | Peak step close / broadcast (mm/tick) |
| --- | ---: | ---: | ---: |
| Historical low flight, 60 and 120 FPS | 179 | +3.202 / +2.851 | 267.681 / 267.494 |
| Broadcast curl, live 60 Hz | 183 | −3.275 / −3.316 | 261.950 / 261.861 |
| Broadcast curl, replay 60 and 120 FPS | 183 | −3.274 / −3.315 | 261.936 / 261.846 |

Both peaks occur on the save tick. At 30 FPS the two-tick intervals
average out the spike. The curl also checks a single non-deliberate parry,
glove collision within 1 mm and a slower, loose rebound away from goal.

## Seed 42 wing duels

Use Node 22 and the integrated Three.js lockfile. Run the same commands in
each comparison tree. The geometry scan is opt-in. The slip check returns
exit code 1 on the engineering control `afa2dc1`.

```sh
D02_STRICT=1 node --test tests/D02.test.mjs tests/C06.test.mjs
node sim-qa/duel-report.mjs --check-slip
node sim-qa/duel-report.mjs inside loss --hz 60 --geometry
node sim-qa/duel-report.mjs fall --hz 60
node sim-qa/duel-report.mjs outside --json
node sim-qa/slide-report.mjs
node sim-qa/boot-report.mjs --carry
```

Append `--json` to the geometry command to inspect `tracks[].crossings`
with tick, mesh, exact triangle pair counts by limb and deepest sampled
vertex. The generic triangle routine labels the attacker `slider` and the
defender `opponent`. The crossing check includes inter-player clothing
and runs when both players are visible and their roots are under 2 m apart.
A six-axis interior check on an open garment can miss penetrations. Depth
is a sampled distance to the nearest surface. Adjacent crossing counts
are affected by mesh density. Compare tick counts per detail level.

Use the same input trace on both builds. A recording observer must copy the
mutable practice state synchronously. To replay a saved trace, step a fresh
`createPractice({seed:42})` once per input with the same initial clubs.

```js
import {playDuel,inspectDuel} from './sim-qa/index.mjs'
const frames = []
const result = await playDuel(42,'inside',(input,state)=>{
  frames.push(structuredClone({input,state}))
})
const report = await inspectDuel(42,'inside',{rates:[60],geometry:true})
```

The drill runs 330 native ticks, full 11v11 with a human command stream on
seat 0 and AI on seat 1. No placement or ball writes after creation. All four
routes start with Sarlo's through ball, press 3 and release 45. Field axes
are +X attack and +Z near camera. Route inputs live in `duel-inputs.mjs`.
The camera and pose comparisons cover 90–204. Times below are simulation
ticks, independent of the source video's edit points.

| Route | CBA-orl | Opponent and phase markers |
| --- | --- | --- |
| inside | Receive 116, touch 129, pressure 134, cut 136, L shot 145 | VGR-ven misses 120, recovers 149. Keeper dives 187 and parries 197. Live throughout |
| loss | Receive 116, cut 124, stumble 132 | VGR-ven misses 120, stumbles 132, recovers 149, L pass 150. Live throughout |
| outside | Receive 117, opposite cut 128, regain 154, R shot 157 | VGR-hal passes 151, misses 156, recovers 185. Keeper dives 200. Goal 237, net 248 |
| fall | Sprint 98, receive 114, fall 120 | VGR-ven player-first tackle, red and stoppage 120. Direct restart 150 and taker placement 151 |

The fall gives a pose comparison for an upright collision followed by a
backward fall. Ven is removed by the real red-card decision at 120.
At 151 a hard restart placement shifts Orlen 0.674 m and raises the hips
from 0.190 to 0.642 m in one tick. Keep this discontinuity separate from
the normal slide recovery. The shared seed 42 Sarlo slide starts at 97,
hips reach 0.549 m at 104 and return to 0.892 m at recovery 154.

### Sampling and interpretation

- Both B10 levels use the same pose. Live broadcast uses seat 0, 16:9,
  perspective near/far 0.2/300 m, height 25 m, zoom 1, speed 1, reduced
  motion off. The lens varies with play. The JSON includes FOV, eye and
  quaternion. Live 30 FPS samples even ticks. At 120 FPS repeated native
  ticks must preserve joint matrices and contribute only one observation.
- Only outside produces a goal replay. C16 records every third tick.
  The replay starts at 87, advances at double speed through 207 then
  normal speed through 321. Pitchside uses 42° vertical FOV. At 30/60/120
  FPS the real sampler returned 89/177/354 frames including holds and
  advanced 10/0/0 hidden states. `drawn` and `warmed` preserve both paths.
  Missing touches between snapshots have no measured sample.
- The heel and forefoot use fixed patches in the bottom 4 mm of each
  bind-pose boot. Require both patches within 5 mm of turf for at least
  two successive distinct draws. Exclude toe-only, heel-only, fall,
  slide and pivots over 12° from the first loaded yaw. Preserve single
  samples and pivots for audit. These height and yaw rules are a proxy
  for loading. No horizontal speed, stride label or IK lock selects it.
- Slip is the greatest horizontal displacement of either patch centroid
  from its own initial position in that stance. Use nearest-rank p95
  per rate and level, with each window counted once. `--check-slip`
  requires a measured p95 at most 20 mm. Air windows record both boots
  over 20 mm and require inspection in context.
- Pelvis yaw is relative to root, chest twist relative to pelvis. Lean
  uses the hips-to-chest axis in root space. Joint steps report maximum
  local rotation and maximum world translation separately, including
  transitions into fall and slide. A tilt near horizontal makes projected
  yaw a poor indicator during a fall.
- Distances are sampled from skinned boot triangles. Use the named foot
  when supplied, otherwise the nearer foot with a tilde. A negative gap
  indicates overlap. The confirmed sphere centre, contact surface point
  and later tick-end ball position are separate. No pose gets fed back
  into the simulation.

### Engineering control and upper-body comparison

At `afa2dc1`, across all four routes, pooled loaded stance measurements
in millimetres were as follows. The existing 13 cutback-drill impacts on
each seed remained within 8.30 mm. New duel samples expose larger gaps.

| Mode | Samples per mesh | Close p95 / max | Broadcast p95 / max |
| --- | ---: | ---: | ---: |
| Live 30 | 38 | 36.22 / 67.09 | 38.04 / 67.09 |
| Live 60 and repeated 120, each | 43 | 64.99 / 128.14 | 66.94 / 128.14 |
| Outside replay, each rate | 12 | 45.42 / 45.42 | 45.42 / 45.42 |

At 60 Hz check the loss route's Ven R plant 135–159 and L pass 150
(+384.71 mm close, +391.9 mm broadcast). Orlen's inside L shot 145
has +155.06 mm error. Outside, check the later ball overlap at tick 122
(106 mm) and Hal's L pass 151 (+30.71 mm). The longest live two-boot
clearance run is Ven 161–168 after the loss, eight samples peaking at
48.34 mm. A sustained clearance alone does not establish a jump.

On the same base with C06 `b1481ed`, at 60 Hz both meshes cleared all
upper-body crossings. Inside fell from eight crossing ticks to five,
retaining right boot against right boot 133–135, right leg against left
leg 135–136 and right foot against left foot 138. Loss fell from eight
to two, right boots at 132–133. Outside, fall and the shared slide had
zero detected crossings. At slide onset the largest joint rotation
increased from 0.384 to 1.008 rad. At fall onset it rose from 0.249 to
0.752 rad. The new peaks warrant a transition fix. These headless pose
checks do not measure shader quality, visual readability or GPU speed.

### Live draw phase and delayed cuts

Use seed 42. The original routes and the default even draw phase stay
unchanged. Select either phase with `--phase odd` or `--phase even`.
The two phases have independent pose histories. C16 retains its own clock
and runs once per requested rate when there is a goal.

```sh
node sim-qa/duel-report.mjs loss --hz 30 --phase both --check-slip
node sim-qa/duel-report.mjs loss-late --hz 60
node sim-qa/duel-report.mjs outside-late --phase both --geometry
node --test --test-name-pattern 'D02 duel ' tests/D02.test.mjs
```

The same options work in JS, e.g.
`await inspectDuel(42,'loss-late',{rates:[30,60],phase:'both'})`.
`playDuel` accepts both delayed names. The cut and its sprint start two
ticks later. This copies only move and sprint from t−2 during 124–146
for loss or 128–150 for outside. All remaining fields, including strike
timing, stay identical. The tests verify those inputs, the named foot,
the samples included in each window and the presence of measurements.
They print diagnostic values for each revision. Use the slip gate on
the individual route to check the target. A pooled p95 can hide one bad
window. Inspect the reported worst sample as well.

Flat counts include each upright draw with both heel and forefoot at
most 5 mm above ground, separately per foot. Loaded counts retain only
multi-sample non-pivot windows. `vertexMm` tracks the greatest horizontal
motion of any fixed patch vertex from the start. `stepMm` compares the
same vertex on consecutive samples and identifies the worst tick pair.
The original centroid p95 gate is unchanged. For the per-frame positions,
joint steps, air windows and contact gaps add `--json`. A 30 Hz draw spans
two ticks. A skipped strike has no measured impact on that draw phase.

On `afa2dc1` with C06 `a429d0d`, the first command exits 1. In loss,
Ven's right sole shifts 199.14 mm between odd draws 139 and 141 while
both patches stay loaded. The even phase misses that shift. In loss-late
the left ankle moves 774.06 mm at 151–152 and the L pass at 169 misses
by 47.54 / 49.12 mm close / broadcast. In outside-late, the R shot at
157 misses by 203.59 / 203.61 mm at 60 Hz. In the original outside
route the 117 impact is within 5.04 mm on both meshes, while the ball
at tick end overlaps by 68.28 / 67.31 mm.

### Ordinary locomotion control

Use the integrated game with its lockfile dependencies. Run from the repository root.
The default seed is 42. Every route starts in a fresh 22-player practice session.
The input module has no rendering dependency.

```sh
node sim-qa/locomotion-report.mjs stride jockey near far --hz 60
node sim-qa/locomotion-report.mjs idle pass jockey --impacts
node sim-qa/locomotion-report.mjs stride --hz 30 --phase both --player CBA-ban --player CBA-rim
node sim-qa/locomotion-report.mjs cutback --hz 60 --player CBA-sar --frames
node sim-qa/locomotion-report.mjs --json --impacts
D02_STRICT=1 node --test tests/D02.test.mjs tests/C06.test.mjs
```

```js
import {playLocomotion,inspectLocomotion} from './sim-qa/index.mjs'
const frames = []
await playLocomotion(42,'stride',(command,state)=>{
  frames.push(structuredClone({command,state}))
})
const report = await inspectLocomotion(42,'stride',{
  rates:[30,60,120],phase:'both',frames:true,measureImpacts:true
})
```

The observer sees the mutable state immediately after each command. Copy it before
returning. Commands use world axes. +X attacks, +Z goes toward the camera. Tick
ranges below are inclusive. No forced positioning or AI overrides are involved.

| Route | Representative ticks |
|---|---|
| idle | No stick input through 150. Sarlo receives at 32, settles at 60–80, then takes pressure. |
| jockey | Sarlo aims +X with contain from 39. Watch the stationary turn through 59, backpedal 60–115, lateral shuffle 116–180. |
| pass | Sarlo receives 33, releases a right-foot ground pass 38. |
| stride | Sarlo receives 33 and 44, left through ball 45. Orlen selected 79, jog input 111–170, reception 116, sprint 171–205, brake 206–270. |
| near / far | Same approach through 164. Change from +X to (−0.6, ±0.8) at 165 through 230 without sprint. |
| cutback | Existing gamepad sequence. Orlen left cutback 305, Sarlo right shot 379, goal 415. Continue idle through 501 for C16. |

**Comparing takes.** Preserve the route, seed, camera, rates, lighting and settings.
Control measurements use the default dry Harbour drill. The broadcast perspective
starts at 20° vertical FOV, 16:9, near 0.2 m, far 300 m, seat 0. Use the actual
camera controller from tick 1. Replay uses the production Pitchside lens. Each
rate gets a fresh history. At 30 Hz draw odd or even ticks. At 60 draw each tick.
At 120 start at 1 and repeat each complete tick until the final tick, checking
the duplicate skeleton. Draw the confirmed ball at the tick endpoint and pass
`tickFraction:1` only to the same-tick last toucher with valid time. C16 receives
every third tick, samples its own clock and advances skipped snapshots through
its callback. Replay only exists on the goal route. The C16 recording skips
379 and presents the snapshots at 378 and 381. No interpolation fills the gap.

**Reading results.** `--json` emits one JSON object per route per line.
`--frames` adds commands, camera poses per draw and distinct-tick observations
including world-space sole vertices. Limit large dumps by rate and player.
Repeated `--player` arguments override the actor list. The stride and cutback
defaults include Sarlo, Orlen and three AI runners, Bando, Rimel and Ventel.
`drawn` includes repeated ticks. `warmed` holds invisible C16 advances.
Segment names refer to the seat's input timeline. Check actor selection, speed
and direction to identify the actual movement during that interval.

- Duty counts distinct draws where the lowest boot vertex is at most 5 mm
  above ground, separately per foot. `at6` repeats the measurement at 6 mm.
  A loaded stance requires both heel and forefoot within the selected height
  for at least two consecutive samples and yaw within 12° of its start.
  Drift measures the greatest horizontal displacement of a fixed vertex from
  that anchor. Each stance contributes once. Span uses elapsed simulation time.
- `common` compares identical heel or forefoot vertices within 5 mm at both
  draws, including toe roll, pivots, strikes and state changes. `flat` also
  requires both patches low at both draws. `boundary` and `transitions` cover
  command, phase, impact, action and selection changes. Inspect the yaw and
  intervening 60 Hz samples before calling a large step skating. `air` records
  consecutive draws with both boots above 20 mm. These are geometry proxies
  for load and flight. They do not measure pressure.
- Contact cadence counts alternating turf entries per simulation minute
  between the first and last observed entry. Simultaneous landings are excluded.
  `anklePasses` separately counts changes in the leading ankle in root space.
  Fewer than three observations yields null. Brief windows, toe taps and
  direction changes can produce extreme rates. Check raw `plants` and span.
- Heights and lateral offsets are millimetres. Joint steps are radians between
  consecutive visible local quaternions. Excursions are degrees. Hip and
  shoulder yaw come from the lines between paired sockets relative to root.
  Arm swing uses the upper arm in the sagittal plane. Head yaw is a scanning
  proxy. `overFoot` measures lateral pelvis offset from the single supporting
  ankle, positive toward anatomical left.
- Correlations use simultaneous observed poses. `hipShoulderR` below zero
  indicates opposing rotation. Each off-ball pair must be unselected, moving
  above 1 m/s, over 1 m from the ball and without a confirmed touch. Compare
  signed ankle lead and left-minus-right arm swing over all eligible draws and
  in the 60-tick window with the highest leg correlation. An isolated peak
  does not establish synchronized animation.
- `contacts` and `overlaps` use the displayed endpoint. Negative gaps indicate
  penetration. `--impacts` separately rebuilds a fresh 60 Hz pose history
  from the same authoritative frames for each timed last touch with a
  contact point. It samples the touch fraction against the real hit centre
  and reports both boots and meshes. The text view labels inferred feet.
  This diagnostic never writes back into play. All scans are headless
  geometry measurements. Camera visibility and human readability still
  require watching the matched takes.

**Control evidence on 3654c3d, seed 42, 60 Hz.** In stride Orlen reaches
9.37 m/s, then stops by 270. Left/right ground duty across the trace is
29% / 25%, hip-to-shoulder correlation −0.68. Sprint has four alternating
entries spanning 26 ticks and four ankle passes spanning 27 ticks. Bando and
Rimel correlate at 0.82 legs and 0.83 arms during 144–203, versus 0.23 and
0.28 across 218 eligible samples. Check Bando's right forefoot at 176–177
(123 mm low-vertex travel) and Orlen's right forefoot on far at 213–214
(124 mm). Sarlo's jockey has both boots above 20 mm at 83–93, peaking at
57 mm. At 74 and 94 the nearer boot misses the dribble by 68 and 250 mm
at impact. The named right pass at 38 penetrates by 88 mm at impact and
92 mm at the endpoint. Stride at 127 has about 54 mm impact penetration
and 12 mm endpoint penetration on broadcast. Tests check the traces and measurement
method. The measured defects can improve without invalidating the tests.

### Optional B10 cloth comparisons

Use the athlete revision with `updateKit` and `resetKit` (29ccdda or later).
Default locomotion runs keep secondary garment motion off. For a paired
comparison, run each command on the same assembly and seed.

```sh
node sim-qa/locomotion-report.mjs --json --impacts
node sim-qa/locomotion-report.mjs --json --impacts --kit
node sim-qa/kit-report.mjs seeks
node sim-qa/kit-report.mjs slide inside outside loss fall loss-late outside-late
node sim-qa/kit-report.mjs slide inside fall --hz 30 --odd
D02_KIT=1 D02_STRICT=1 node --test tests/D02.test.mjs tests/B10.test.mjs tests/C06.test.mjs
```

`inspectLocomotion(seed,route,{kitMotion:true})` and
`inspectGloves(seed,z,{kitMotion:true})` in `gloves.mjs` use the same
motion-then-kit order on every draw. Locomotion includes hidden C16 steps.
`kit.mjs` exports `inspectKitSeeks(seed)` and
`inspectKit(seed,route,{hz:60,odd:false})`. The latter runs full triangle
scans. Use 30 without `--odd` for the even draw phase. Every route emits
one JSON line. Replay seeks compare both skinned XYZ and local normal
buffers for Sarlo and Ventel on both levels. After an explicit kit reset
the test supplies a new C16 callback so history is replayed from the start.

For slide 92–154 and duels 105–167, `control` and `kit` count inter-player
crossings. Each player's `hands` isolates hand versus same-side thigh,
including shorts. Labels use the largest bone weight. `deepest` requires
a vertex with six outward exits, so open surfaces can cross without a depth
estimate. `added` and `removed` count self-intersecting face pairs involving
at least one displaced vertex. This includes intentional overlaps at seams,
hems and trims. Shared vertices, coplanar faces and endpoint-only touches
are excluded. `floorMm` is the minimum Y of displaced vertices only.
Visibility requires a separate camera review.

On 3654c3d with B10 29ccdda and seed 42, seven locomotion traces reproduced
the motion-only results. No opposing mesh crossings occurred in slide or
the five standing duels at 60 Hz and both 30 Hz phases. Fall already had
crossings. Broadcast at 152 changed from 29 to 46 face pairs, mostly
forearm against sleeve, with unchanged deepest sampled penetration.
Inside at 141 added seven broadcast face pairs between Ventel's left hand
and shorts at 60 Hz. Loss-late at 163 had pre-existing left hand contact
on Orlen, with close depth changing from 17.18 to 17.61 mm.

### Sarlo pass timing and foot change

Seed 42, production practice, home seat, field axes. Press pass at tick 3,
aim (0.8, 0.6), assist 0.5. Move (0.25, 0.4) from tick 19 through release
inclusive. Release at R with held = (R − 3)/60, then idle for six ticks.
Use `playPassTransfer(42,R,record,aim)` for the live command and state
callback. Clone inside the callback to retain a frame. Use
`inspectPassTransfer(42,R,{kitMotion:true,aim:{x:.8,z:.6}})` from
`sim-qa/index.mjs` for both 30 Hz phases, 60 and 120 Hz.

```sh
node sim-qa/pass-report.mjs --kit 40 41 42 43
node sim-qa/pass-report.mjs --kit --aim=0.6,-0.8 --json 38
D02_KIT=1 D02_TRANSFER=1 D02_STRICT=1 node --test --test-name-pattern='carrier pass|diagonal pass' tests/D02.test.mjs
```

Omit `--kit` and `D02_KIT` on a motion-only control. The ordinary trace test
checks commands and the R→L change. `D02_TRANSFER=1` runs the separate
geometry regressions. These remain red on the carrier candidate. Each
release uses one simulation, independent motion histories for impact
and visible endpoints, both boots and both skinned levels. Skipped
contacts at 30 Hz have null impact. Check named surface gap and point
error within 10 mm, the other boot clear, both endpoint gaps nonnegative
through follow-through (0.001 mm numerical allowance), and each visible
ankle displacement within 260 mm per elapsed tick. The report lists raw
displacement per draw. Negative gaps mean penetration. A lifted ankle
can jump without a flat-foot slip.

On 3eb8c12 with C06 ccf186d and B10 29ccdda, the six failing variants are
releases 40–42 and three alternative aims. At 60 Hz release 42 has a right
impact gap of −106.33 mm, left ankle travel of 840.26 mm from tick 41,
and left endpoint gap of −68.7 mm at 44. The left boot starts 46 mm above
ground, lands at 42 and remains planted. Release 43 strikes with the left
foot and clears. Release 38 at (1, 0) clears at impact but catches the left
boot at 39. Release 38 at (0.6, −0.8) and 40 at (0.6, 0.8) penetrate on
the right at impact. These observations describe the candidate only.
