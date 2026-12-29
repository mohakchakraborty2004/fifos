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
release. All three routes reached Orlen at tick 116.

| Seed | Inputs in press → release ticks | Observed outcome |
| --- | --- | --- |
| 20260054 | Move (1, 0) on 112–305. Cutback 263 → 305 at −135°. Shot 337 → 379 at −20°. | Ventel tackles at 132, Orlen recovers at 158. Sarlo receives at 376 and scores at 415. |
| 20260055 | Cross 102 → 120 at −98°. Header 145 → 173 at −12°. | Bando heads the cross at 173. VGR-rak plays it at 319, still 0–0. |
| 20260056 | Shot 78 → 120 at −36°. | Orlen scores at 189. |

The seed 42 reset test records the cutback inputs, calls `reset()`, checks
the initial state, and compares the entire serialized match after every
replayed command. Both scoring routes end 1–0 with an away kickoff.
