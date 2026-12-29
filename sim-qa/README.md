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
  for two-seat drills. The pressure case gives the home seat to AI. The
  separate practice case uses the one-seat practice entry point and its reset.
  It places the starting XIs around a clear lane and sets the specified live ball.
  All commands carry simulation ticks. This includes the opening drill, catch, throw and parry.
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
