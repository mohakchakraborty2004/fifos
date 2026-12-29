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
