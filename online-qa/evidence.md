# D01 online match evidence

## Open play on the previous build

D01 `8fc42e2` ran once per profile on `e5aa312` with C08 `2ca5090` in
separate concurrent loopback servers. The gameplay and keeper files match
`ba1e068`. Both sides used the same 60 Hz manual-aim strategy. Halves lasted
120 seconds. Server seeds identify runs. Browser contexts used Chromium
WebSockets with a Node driver. The independent UI keyboard tests on clean
`ba1e068` also passed with zero rejections.

Pairs below are home / away. ACK is command creation to the first cumulative
acknowledgement covering its sequence. Correction is C01's displacement before
smoothing, collected only on the impaired profiles. Bandwidth is mean JSON
payload bytes per second per connection. The direct and browser away columns
describe the reconnected socket. Server step timings use the host's local
duration measurements, including countdown and rematch. The 180 ms server had
the passive rejection trace enabled. Replicated server clock p95 was
21.333 ms per tick for each seat across all profiles.

| Profile | Seed | Score | ACK p95 ms | Correction p95 m | Down B/s | Up B/s | Step median / p95 / max ms | Steps |
| --- | ---: | --- | --- | --- | --- | --- | --- | ---: |
| Direct WS | 4264817234 | 3–1 | 49.411 / 50.563 | unmeasured | 301946 / 306490 | 16291 / 16591 | 0.270 / 0.505 / 20.629 | 16486 |
| Chromium | 2186277246 | 1–2 | 55.531 / 57.475 | unmeasured | 311931 / 317073 | 16635 / 16926 | 0.271 / 0.481 / 10.503 | 16066 |
| 50 ms | 3227832220 | 4–1 | 109.559 / 110.156 | 0.178 / 0.173 | 294790 / 294892 | 16138 / 16082 | 0.268 / 0.494 / 9.497 | 16391 |
| 100 ms | 293692407 | 1–2 | 186.803 / 187.441 | 0.297 / 0.302 | 305671 / 305826 | 16407 / 16381 | 0.267 / 0.495 / 16.370 | 16188 |
| **180 ms failed goal coverage** | 2678397023 | 0–0 | 345.907 / 346.355 | 0.453 / 0.447 | 306269 / 306554 | 16939 / 16936 | 0.280 / 0.489 / 14.753 | 15453 |

The first four runs earned open-play goals and passed the restart, stats and
rematch checks. The Chromium replay votes at ticks 2038 and 2055 shortened the
hold to 18 ticks. The others used the 180-tick deadline. All runs used local
sockets. The three delays used seeded ±20% jitter per leg with 2% simulated
loss. No WAN or public server was involved.

### 180 ms open-play failure, seed 2678397023

Both clients agreed on 4,433 shared ticks, the 0–0 final score at tick 15225,
5 / 3 shots, 69 / 67 passes and 23 / 28 tackles. Rematch reset passed.
The sole run failed the required goal and could not demonstrate a post-goal
restart. Eight confirmed manual power kicks had the following next events.

| Kick tick | Player | Next event |
| ---: | --- | --- |
| 2079 | CBA-sul | Catch 2130 |
| 4910 | VGR-kes | Parry 4939 |
| 5015 | VGR-yel | Dribble 5033 |
| 7379 | CBA-yul | Catch 7406 |
| 8210 | VGR-mor | Dribble 8211 |
| 9452 | CBA-ban | Catch 9529 |
| 9870 | CBA-pav | Catch 9953 |
| 10553 | CBA-pav | Catch 10642 |

The unpaced link peaked at 62 / 62 commands issued per second and 79 / 83
dispatched per second. Peaks in a single 16.7 ms window were 21 / 26. The
ordered delivery model adds another RTT to the outstanding deadline for a
lost reliable message. For example, with 90 ms legs and consecutive losses,
samples at 0 and 16.7 ms become due at 270 and 450 ms. Subsequent samples up
to 350 ms can share the second deadline even with ideal timers. The JS timer
drains all due messages in order. Scheduler delay can add further bunching.
The trace cannot apportion the observed peak between these effects.

B05 rejected 11 home and 13 away inputs at the limiter, zero at the queue.
Those 24 included 18 holds, four movements and two home action edges.

| Command tick | Sequence | Action | Edge |
| ---: | ---: | --- | --- |
| 11109 | 10628 | through | release |
| 12432 | 11952 | tackle | press |

No cancel or shot edge was rate-limited. Both rejected edges followed the last
confirmed shot. Their effect on later chances is unknown. The trace also
identified 23 late movement inputs rejected as NOT_PLAYING after full time.
The two intentional probes produced STALE_SEQ for power release 1883 and
STALE_MATCH for sequence 10000 in the rematch. No duplicate goal or kick
was observed.

## Separate cooperative own goal on 628540b

One scripted 180 ms loopback run used the same jitter, loss model, 60 Hz
input sampling, C01 sync and host limiter. Both seats were connected and
manual throughout. The traced run took 14.30 seconds, seed 2388279777.
The referee awarded a deliberate keeper own goal. This verifies goal delivery
and restart under impairment. The 0–0 open-play failure above remains open.

| Event | Authoritative tick | Evidence |
| --- | ---: | --- |
| Shot | 260 | CBA-ban released sequence 58 |
| Catch | 396 | VGR-ave caught the shot |
| Keeper distribution | 422 | Away pass release 230 produced a throw toward +X |
| Own goal | 448 | VGR-ave, home 1–0, crossing at (52.61, 1.86, 0) m |
| Restart | 628 | Away kickoff after the scheduled 180 ticks |
| Pass | 649 | VGR-ves released sequence 456 |
| Tackles | 704 / 705 | Both pressed sequence 512 on observed tick 693. Both missed |

The home socket intentionally resent sequence 58 after the catch. STALE_SEQ
was the sole rejection in the server trace. There was one shot and one goal.
No press or original release was rejected. No cancel was sent. The model
dropped 11 / 13 movement updates and stalled 6 / 8 reliable deliveries. Peak
dispatch reached 11 / 3 inputs per 16.7 ms, below the earlier open-play burst.

| Seat | ACK p95 ms | Correction p95 m | Down B/s | Up B/s |
| --- | ---: | ---: | ---: | ---: |
| Home | 266.405 | 0.463 | 129846 | 8788 |
| Away | 295.822 | 0.255 | 131859 | 8848 |

Server step median / p95 / max was 0.180 / 0.727 / 4.960 ms over 753 steps.
This short case ends after the tackle observations and confirmed leave.
Full-time and rematch coverage remains in the open-play tests.

## Final verification on 4cb5116

**All five open-play journeys passed on their first and only attempt.**
Revision `4cb51169734c9bd5c5c79dc9c2a150b2600a916b` matched the host
tree from B05 `9e313a9`, restarts from C12 `b7908b0` and the original
open-play harness from D01 `8fc42e2`. The historical 0–0 failure at seed
2678397023 above is a different build and seed. It remains a failed trial.
The final 180 ms run used a new server-selected seed. One successful trial
cannot establish a success rate or isolate the effect of either fix.

Node 22.24.0 ran concurrent, dedicated loopback servers with passive
rejection tracing. Each journey used two independent clients, 120-second
halves and 60 Hz manual controls. The Chromium case used two browser
contexts and a Node protocol driver. Each simulated link used seeded ±20%
jitter per leg and 2% application-level loss. Disposable movements could
drop. A lost reliable message added an RTT to the ordered queue. There was
no pacing after a stall. These tests did not use a WAN or separate devices.

### Match results

Pairs are home / away. Paired outcomes count same-tick tackle attempts for
which both players had authoritative events, including misses. Official
tackle totals count all tackles. The clients agreed on final state and
statistics in every run.

| Profile | Seed | Score | Shots | Passes | Tackles | Saves | Paired outcomes | Shared ticks checked |
| --- | ---: | --- | --- | --- | --- | --- | --- | ---: |
| Direct WS | 2005476414 | 5–0 | 10 / 0 | 94 / 74 | 29 / 27 | 6 / 4 | 8 of 8 | 5369 |
| Chromium | 3010890241 | 0–3 | 7 / 4 | 90 / 109 | 31 / 33 | 2 / 6 | 8 of 8 | 5243 |
| 50 ms | 2270954852 | 2–0 | 3 / 1 | 108 / 100 | 31 / 38 | 5 / 1 | 8 of 8 | 5061 |
| 100 ms | 2525593385 | 4–0 | 16 / 1 | 86 / 73 | 24 / 29 | 4 / 5 | 6 of 8 | 5092 |
| 180 ms | 2112702111 | 2–0 | 5 / 2 | 69 / 67 | 27 / 26 | 4 / 5 | 6 of 8 | 4611 |

Of 16 distinct legal goals, 12 matched manual releases under the original
player, kick, tick and acknowledgement checks. Each match had at least one.
The table shows the first qualifying kick, its goal and the next kickoff.
The direct and Chromium away seats resumed at ticks 375 and 411 respectively.
Chromium replay votes at 2719 and 2736 shortened the hold to 18 ticks.
The other four matches had a 180-tick hold after the first qualifying goal.

| Profile | Scorer | Release seq | Kick | Goal | Restart | Halftime | Full time | Duplicate seq |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Direct WS | CBA-sar | 2270 | 2515 | 2601 | 2781 | 8178 | 16258 | 327 |
| Chromium | VGR-ves | 2396 | 2672 | 2719 | 2737 | 7890 | 15884 | 802 |
| 50 ms | CBA-sar | 14259 | 15147 | 15177 | 15357 | 7581 | 15773 | 9838 |
| 100 ms | CBA-ban | 7357 | 7949 | 7995 | 8175 | 8257 | 16427 | 944 |
| 180 ms | CBA-orl | 9068 | 9899 | 9942 | 10122 | 7920 | 15824 | 2644 |

All five servers rejected one intentional duplicate shot release with
`STALE_SEQ` and one prior-match release (sequence 10000) with `STALE_MATCH`.
There was no repeated kick in the observation window. One vote left the
finished game intact. Two votes retained the room code, rotated credentials,
changed the match ID and reset scores, stats, bookings and event history.
Fresh rematch input was acknowledged.

### Timing and payload

ACK measures input creation to cumulative acknowledgement. Correction is
C01 displacement before smoothing. Payload is mean JSON bytes per second
per connection through full time, excluding WebSocket framing. Away values
in the two direct cases cover the resumed connection. Server steps use
`/metrics`, including countdown and rematch. Percentiles use nearest rank.
For every long journey, replicated live server clock intervals per tick
had median 16.000 ms and p95 21.333 ms on both seats. The step budget was
16.667 ms.

| Profile | ACK p95 ms | Correction p95 m | Down B/s | Up B/s | Step median / p95 / max ms | Steps | Over budget |
| --- | --- | --- | --- | --- | --- | ---: | ---: |
| Direct WS | 49.570 / 50.705 | unmeasured | 304375 / 308949 | 16239 / 16504 | 0.273 / 0.484 / 8.634 | 16441 | 0 |
| Chromium | 52.902 / 54.062 | unmeasured | 309761 / 314998 | 16553 / 16908 | 0.277 / 0.492 / 8.580 | 16068 | 0 |
| 50 ms | 111.619 / 111.485 | 0.176 / 0.188 | 313183 / 313303 | 16529 / 16505 | 0.276 / 0.466 / 21.445 | 15966 | 1 |
| 100 ms | 182.137 / 187.486 | 0.303 / 0.276 | 299484 / 299649 | 16041 / 16088 | 0.268 / 0.479 / 16.333 | 16631 | 0 |
| 180 ms | 343.473 / 356.161 | 0.464 / 0.462 | 303753 / 304040 | 16486 / 16550 | 0.278 / 0.474 / 50.786 | 16038 | 1 |

The model dropped only disposable movements. The 50, 100 and 180 ms
profiles dropped 208 / 249, 225 / 233 and 233 / 220 updates respectively.
They stalled 184 / 174, 187 / 196 and 171 / 191 reliable deliveries.
These simulated impairments are separate from server rejections.

### Rejection trace

No press, release or cancel was rate-limited in any of the five matches.
There were no queue rejections. The 180 ms limiter rejected 14 home inputs
(nine rush holds, one through hold, four movements) and 43 away inputs
(38 rush holds, five movements). None fell within a credited scoring
gesture. All other profiles had zero limiter rejections.

| Profile | Peak dispatched per 16.7 ms, home / away | Limited holds | Limited movements | Late presses | Late releases | Late cancels | Late holds | Late movements |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Direct WS | 3 / 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Chromium | 3 / 3 | 0 | 0 | 1 | 0 | 0 | 0 | 2 |
| 50 ms | 7 / 7 | 0 | 0 | 0 | 0 | 0 | 0 | 7 |
| 100 ms | 11 / 15 | 0 | 0 | 0 | 1 | 0 | 12 | 0 |
| 180 ms | 21 / 30 | 48 | 9 | 0 | 0 | 0 | 0 | 23 |

Late inputs above received `NOT_PLAYING` after full time or during leave.
They exclude the deliberate negative checks. Chromium's home loft press
(sequence 14679, command tick 15882) and the 100 ms home through release
(sequence 14915, command tick 16425) were the only late action edges.
The 12 late holds were six through and six rush. Of 32 late movements,
30 belonged to finished games and two to rematch shutdown (one each in
Chromium and 50 ms). Counts use the full server trace, including messages
still in flight when client metrics were captured.

### Separate cooperative own goal on 4cb5116

The frozen `710f37b` cooperative test ran once from a separate harness
directory against the same clean server revision and integrated C01 sync.
It is excluded from the five matches above. Seed 2415723335 produced a
1–0 score under simulated 180 ms RTT, jitter and 2% loss. CBA-ban shot at
259, VGR-ave caught it at 395 and deliberately threw toward the away goal
at 421. Both clients observed the own goal at 447, away kickoff at 627
and VGR-ves pass at 648. Both pressed tackle on tick 690 and both missed
at 704. The case ended with confirmed leave after those observations.

The server rejected the intentional duplicate shot release (57) with
`STALE_SEQ` and one movement during leave with `NOT_PLAYING`. Zero inputs
were rate-limited or queue-rejected. No original action edge was rejected.
The cooperative link dropped 12 / 13 movements and stalled 6 / 8 reliable
deliveries. Peak dispatch was 11 / 4 inputs per 16.7 ms.
The live replicated clock interval per tick was 16.333 ms median and
21.000 ms p95 on both seats.

| Profile | ACK p95 ms | Correction p95 m | Down B/s | Up B/s | Step median / p95 / max ms | Steps | Over budget |
| --- | --- | --- | --- | --- | --- | ---: | ---: |
| Cooperative 180 ms | 271.621 / 304.717 | 0.474 / 0.218 | 127842 / 129906 | 8793 / 8860 | 0.222 / 0.779 / 6.432 | 758 | 0 |
