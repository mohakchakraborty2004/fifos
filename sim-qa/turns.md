# Turn and turf regression probes

Run from the assembled repository with its own dependencies. Reports are JSON lines.

```sh
D02_STRICT=1 node --test tests/D02.test.mjs
node sim-qa/turn-report.mjs turns
node sim-qa/turn-report.mjs turns '{"seed":42,"mode":"pad","angle":-90}'
node sim-qa/turn-report.mjs turns '{"mode":"lane","gear":"jog","angle":135,"approach":100,"fixedAim":false}'
node sim-qa/turn-report.mjs neighbors
node sim-qa/turn-report.mjs bounce
node sim-qa/turn-report.mjs bounce '{"seed":20260054,"route":"loft","weather":"rain"}'
node sim-qa/turn-report.mjs feet
node sim-qa/turn-report.mjs feet '{"mode":"practice","angle":90}'
node sim-qa/turn-report.mjs wire
node sim-qa/turn-report.mjs wire '{"mode":"practice","angle":90}'
```

## Input traces

Import named functions from `sim-qa/turn-inputs.mjs`. Each takes options and a synchronous
`record(state,command)` observer. Clone borrowed values before retaining them.
The initial callback has a null command. Times are 60 Hz simulation ticks.

- `playTurn` drives 11v11 practice. Receive at t19–45 with (.25,.4), through +60° or a high
  loft away from the runner. Run +X from t112, set approach speed at t166, change at t199.
  Angles start at +X and increase toward +Z. Signed reversals use one tick at ±135° then
  exact −X. Set cue false for an uncued reversal. Stop releases the stick for 75 ticks.
  Carrier means intended route. Check the actual initialPossession, ball distance and lastTouch.
  The original walking route can lose control before the cut.
- `playPad` uses B04 controls with fixed field axes. The sprint starts at t138 after +X
  from t111 and turns at t201. With loft true, use buttons 3+12 at t9–44 facing −X
  and release at t45. Subsequent challenges are live.
- `playBounce` uses a short manual 49° loft t43–45 and movement (.45,.2) from t119.
  Other routes include grazing power, spinning placed shot and high loft.
- `playLane` isolates the actual pad and movement/contact pipeline on one player.
  Supply approach zero to start at rest. The jockey variant isolates B03 on Ban,
  shield held with aim +X, first movement t80 and turn t201.
- Await `playWalk`, `playReception` and `playReversal` for 22-player controls with staged
  initial positions. Walk and reception accept seat 0 or 1. Reception starts with a
  spinning 4 m/s delivery, underside 2 m above the turf, player 4.5 m downfield.
  Reversal starts toward −X, switches to +X at t91 and ends t185.

## Reading the numbers

`measureTurn` in turns.mjs follows one selected player until a switch or stoppage.
A zero delay means the first requested tick. Hip and travel alignment mean within 10°.
Gap is signed travel-to-hip in degrees, undefined at rest. Peak gap uses speeds ≥1 m/s
before the first observed impact. Overshoot is forward X distance up to the first
nonpositive X velocity. Repeat counts elapsed ticks to an actual same-player touch.
Loose counts null possession. Nearby counts opponent centre distances below 1.5 m.
Use the full rows to distinguish collisions, early loss, a switched player and an
uncontested miss. The matrix runs seeds 42 and 20260054.

`reboundTrace` in rebounds.mjs uses the real B02 swept path. For gameplay only
recompute free substeps through the last matching position, velocity and spin before
a player touch or stoppage. Heights are metres above the turf at the ball underside.
Incidence, spin and velocities use the two authoritative ticks bracketing the hit.
Peaks use substep maxima. A truncated flight can end before the apex. Settlement
means continuous support after the final impact. RollTick also requires bottom
slip below 1e-6 m/s. A stationary drop comes to rest. The supplied 0.60–1.00 m
vertical rebound range is a calibration reference only.

`reboundDisplay` samples the B02 Three.js mesh. Compare visible minimum within two
ticks of impact, visible apex, height error at the displayed ball cursor and angular
step error against integrated spin (midpoint estimate split at impacts). MaxSpinFieldError
compares supplied spin vectors in rad/s. A missed impact between draws can have zero
height error at the actual draw time.

`inspectTurn` in turn-display.mjs uses both skinned levels, heel and forefoot within
5 mm and ≤12° rotation for loaded windows. Drift measures fixed sole vertices in world
space. Longest counts consecutive displays with both boots over 20 mm. Duration uses
sample count divided by FPS. Short running flight and prolonged jockey clearance
should be reviewed separately. First 45 ticks measure rotation cadence. FullPeakDeg
uses 80 ticks. Switches includes pre-cut selection changes. Local 120 Hz repeats ticks.
Wire uses the real 20 Hz codec and client, with ideal delivery or paired 75/25 ms
delays. Only finite per-player cursors drive live motion. No network sockets, GPU
timing or video capture are involved. Inspect class outcomes as well as test counts.

## Boot placement at accepted turns

```sh
node sim-qa/turn-report.mjs contacts '{"gear":"walk","angle":0,"from":1,"to":100}'
node sim-qa/turn-report.mjs contacts '{"gear":"walk","angle":25,"from":133,"to":133}'
node sim-qa/turn-report.mjs contacts '{"mode":"practice","angle":180,"from":199,"to":255}'
node sim-qa/turn-report.mjs contacts '{"mode":"practice","angle":-45,"from":199,"to":255}'
D02_TURN_CONTACTS=1 node --test --test-name-pattern='D02 carrier surface' tests/D02.test.mjs
```

The opt-in test expects named dribble touches. Both impact and endpoint arrays use
`[[closeLeft,closeRight],[broadcastLeft,broadcastRight]]` in millimetres. Positive
values mean clearance. Negative values mean intersection with the ball. Each
impact uses a fresh motion history with identical prior visible endpoints and
a single final update at touch.t. Endpoint uses tickFraction 1, the actual
ball centre and the continuous display history. Adjacent rows give tick and
endpoint distances. Skipped ticks are marked drawn=false. The probe tests
the shared walking approach through tick 100, both ±25° walking arcs, and
live jog turns at −45°, ±90° and ±180°. The reversals use the one-tick
direction cue described above. It checks the named boot within
10 mm of the sphere at impact, the opposite boot for penetration over 10 mm
at impact, and both boots for penetration over 10 mm at the endpoint. Positive follow-through clearance
is expected. It does not impose a target contact tick or a fixed foot.

## Sprint contacts and release

```sh
node sim-qa/turn-report.mjs sprint-contacts
D02_SPRINT_CONTACTS=1 node --test --test-name-pattern='D02 sprint surface' tests/D02.test.mjs
node sim-qa/turn-report.mjs contacts '{"mode":"practice","gear":"sprint","cut":201,"angle":180,"from":201,"to":245}'
node sim-qa/turn-report.mjs feet '{"mode":"practice","gear":"sprint","cut":201,"angle":-135,"releaseSprint":189}'
node sim-qa/turn-report.mjs turns '{"mode":"practice","gear":"sprint","cut":201,"angle":0,"releaseSprint":195}'
```

The first command scans seed 42 at 60 Hz. It prints one line for each of the
72 live practice routes (cuts 195–203 at ±45°, ±90°, ±135° and ±180°) and
a final summary. Each window includes the cut tick through cut + 44. A route
renews on the first confirmed Orlen dribble in that window. Empty routes remain
in the denominator for renewal and supply no skin samples. Count each touch
once across meshes for total misses. Per mesh, gaps and penetrations refer to
the named boot at impact. Opposite and endpoint count excessive penetration
by the other boot at impact and by either boot at the displayed endpoint.
These categories can overlap. Adjacent counts touches with penetration over
10 mm on either boot one or two ticks before or after, separately from misses.

The sprint flag for the test runner enables eight selected routes across both
30 Hz phases, 60 and 120 Hz. Each must renew and touch again. The same 10 mm
limits apply as in the walking and jogging checks. For a separate withdrawal
comparison, practice `playTurn` accepts `releaseSprint`, the first tick with
the sprint button up. Omit it to keep sprint held from tick 166. Compare the
same cut at 201 with releases at 189, 195 and 201, including the straight
control at angle 0.

For the continuous draw history between contacts and through a whistle, use

```sh
node sim-qa/turn-report.mjs window '{"mode":"practice","gear":"jog","angle":-135,"from":232,"to":271}'
node sim-qa/turn-report.mjs window '{"mode":"practice","gear":"sprint","angle":45,"from":212,"to":232}'
```

Repeat the sprint with angle −45 for the other foot. Each line contains the
rate, confirmed hits and all draws within the inclusive state tick range.
`gapMm` measures each boot against the displayed ball and `floorMm` gives its
lowest vertex, using the same mesh and side order as the impact arrays.
`toes` contains the left and right joint positions in world metres. Local
120 Hz draws repeat the preceding tick at half steps. Separate stoppage from
live travel using phase and root displacement, since the whistle can freeze
position while the state still carries a velocity.
