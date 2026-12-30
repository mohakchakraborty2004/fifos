# C10 discipline

Import `evaluateFouls` and `finalizeSanctions` from `discipline/index.mjs`. Set `ctx.disciplineEnabled = true` before restart preparation on every tick. After physics and C12 restart confirmation, use this order during live play, restarts, shootouts and dead ticks.

```js
const candidate = evaluateFouls(s, ctx)
const ruling = decide(s, ctx, offsideDecision, candidate)
const decision = finalizeSanctions(s, ruling, ctx)
stepMatch(s, decision, ctx)
```

C11 alone selects the ruling. C10 returns null or a candidate with `t` and `cards`. For restarts and advantage, `team` is the beneficiary and `playerId`, when present, identifies the offender. A standalone card identifies the sanctioned team. A second caution returns yellow then red. Finalization merges warranted deferred cards once before B12 clears advantage on transition. Null, advantage and unresolved play keep the pending decision. B12 applies cards and emits events. C10 never writes player records, the ball, score, phase or restart.

When a live boundary crossing wins arbitration, C11 calls `recallForBoundary(s, ruling, ctx) ?? ruling` before penalty completion. Use the same tick context as `evaluateFouls`. An opposing goal, corner, throw-in or goal kick during an unfulfilled advantage restores the original restart at the crossing time. The ruling stands if it benefits the fouled team, that team took a shot from the offence through the crossing, or the two-second window expired. The recall includes `offenceTick` only for an advantage counted in an earlier tick. The compatibility export `recallForGoal` accepts goals only.

For a loose ball, a confirmed beneficiary shot exactly at the two-second deadline counts as concurrent and realizes advantage. A later shot cannot prevent recall. For example, a foul at tick 1, `t = 0.4` expires at tick 121, `t = 0.4` at 60 Hz. A new foul still takes priority over a shot at the same instant.

At actual period expiry B12 calls `settlePeriodSanctions(s, decision, ctx)` before applying cards, recording stats or clearing advantage. This preserves any earlier referee cutoff and otherwise settles through `t = 1`. A null ruling with outstanding sanctions becomes a card decision without a restart. B12 owns the clock and any penalty extension.

Preserve `s.advantage` and `s.discipline` in JSON snapshots. Start a new match with null advantage and no discipline memory. B01 `pitch/index.mjs` supplies pitch geometry and restart anchors. Run `node --test tests/C10.test.mjs` on Node 22 in the combined tree. The physics and lifecycle tests use real B02, C11, B12, contracts and roster when present.

## Rules and test checklist

The scope below covers the discipline parts of the [IFAB 2026/27 edition](https://downloads.theifab.com/downloads/changes-to-the-laws-of-the-game-202627?l=en).

- [x] Laws 5 and 12. Tests cover earliest contact, advantage, recall after JSON restore, a loose ball, delayed cautions, dismissal and a goal after DOGSO. Retained possession, a shot or an explicit `clearChance` allows a two-second window. An opponent gaining possession or a loose ball at expiry triggers recall unless the team got a shot. Penalties, serious foul play and second cautions stop play immediately. DOGSO requires a clear chance or shot for advantage. A goal phase during the window counts as a resulting goal. Independent reckless conduct still earns a caution. Set `advantage:false` to rule out continuation.
- [x] [Law 12](https://www.theifab.com/laws/latest/fouls-and-misconduct/). Tests cover C05 challenges, passive collisions, holding, pushing, impeding, handball, stopping promising attacks and denial of an obvious goal-scoring opportunity (DOGSO). Use `type:'challenge'` with C05 fields. Optional `kind` or standalone `type` can specify holding, pushing, obstruction or handball. A hold can supply `endPos`. Obstruction outside playing distance without contact is indirect. Handball needs `deliberate`, `unnatural` arm position or `immediateGoal`. The caller supplies these judgements.
- [x] Laws 12, 13 and 14. Tests cover switched ends, penalty area lines, mitigation and indirect kicks in the goal area. Penalties use the mark. [Attacking indirect kicks](https://www.theifab.com/laws/latest/free-kicks/) in the goal area move to its front line.
- [x] [Law 14 retakes](https://www.theifab.com/laws/latest/the-penalty-kick/). C12 reports an established retake as `{type:'penaltyRetake',reason:'encroachment',t,playerId?}`. Raw encroachment does not suffice. The current penalty takes precedence over stale restart history. Otherwise use the shootout attempt or last penalty. Return a penalty restart with the same team and taker. Shootouts use +X and preserve the attempt.
- [x] Laws 12 and 17. Tests cover back-passes, direct teammate throw-ins, rehandling, outside handling and fractional releases. Confirmed catch, parry, tip and punch touches count as handling. Only `ball.heldBy` starts control. Like B02, keeper hand legality uses the ball radius against the nearest point of the penalty area. Whole-ball exits go to C11. Player foul locations remain points. Beyond eight seconds the opponents get the [corner nearest the keeper](https://www.theifab.com/laws/latest/the-corner-kick/). A `throw` touch means a throw-in only with throw restart context.
- [x] Laws 15 and 16. Tests cover both [countdown outcomes](https://www.theifab.com/laws/latest/throw-in-and-goal-kick-countdown-protocol/) and a restart in motion. C12 signals via `ctx.evidence.push({type:'delay', t:1})`. Expiry is at signal tick + 300. A new prepared award resets this timer. Set `restart.taking` during the throwing or kicking motion. Display `s.discipline.countdown` when present. Its fields are `kind` (keeper, throw or goalKick), `team` and integer `seconds`. All countdowns use simulation ticks and dt.

## Judgement limits

### Charging a keeper in hand control

Under [Law 12](https://www.theifab.com/laws/latest/fouls-and-misconduct/), an opponent cannot challenge a keeper holding the ball. C05 supplies one tick of `keeperContact` evidence before collision response and separation. C10 checks the opposing players, the effective keeper, continued hand control and the absence of a new ball touch. A catch this tick, a parry, or a rebound at the exact release instant cannot establish a held charge.

The following thresholds are simulation choices. All must hold.

- The bodies overlap (`depth > 0`). C05 supplies zero drive for coincident centres and movement locked by recovery. A stumble caused by this impact does not cancel the approach.
- The command and motion each fall within 45° of the inward normal. This requires `drive ≥ moveStrength × √½` and `playerIn ≥ speed × √½`. A partial analog command can qualify. It must also satisfy `drive × 9.5 ≥ 0.5`, the minimum inward command capable of sustaining the pressure margin at maximum sprint pace.
- `playerIn ≥ |keeperIn| + 0.5 m/s`. Both speeds are signed toward the other player. This requires actual closing motion and gives the opponent at least C05's pressure margin over the keeper's contribution.

C05 reports each opponent’s inward speed before contact, commanded inward pace and net speed added by other players excluding the keeper. If that impulse takes the opponent from below 0.5 m/s to at least 0.5 m/s, C10 records the player for the next tick in `discipline.shove`. On consecutive ticks with the same holder, a previously pushed player is exempt while still moving inward at least 0.5 m/s and faster than commanded. A new impulse cannot erase a current charge. Reaching commanded pace, losing inward motion, missing evidence, release or a stoppage ends the exemption.

The defending team receives a direct free kick at the opponent's pre-separation position, also a legal [Law 13](https://www.theifab.com/laws/latest/free-kicks/) spot inside its own goal area. The normal timing, severity and card rules apply. Continued hand control alone gives no advantage. An explicit `clearChance` or `advantage` assessment can permit continuation. The evidence cannot distinguish an earlier voluntary run followed by coasting from a forced approach with zero drive. Very slow pressure, weak analog input and interference without player contact remain outside this test.

### Other challenges and handling

C05 reports with a null victim are ignored. For predicted ball-first contact with a supplied `ballT`, the player's matching tackle or slide must appear in `ctx.touches` by `playerT`. A controlled side-on shoulder charge in playing distance can be fair without a ball touch.

Force thresholds are simulation choices. A missed ball with force at least 0.12 normally means careless contact. Recklessness starts at 0.70, or 0.50 at 5 m/s with added risk such as high or late contact. Danger, excessive follow-through or force at least 0.90 overrides winning the ball. Absent explicit evidence, playing distance is 2.5 m. Tactical estimates use proximity and height of the ball, forward movement, distance to goal and defenders in a 7 m corridor. Planners may supply `control`, `towardsGoal`, `promisingAttack`, `dogso` and `canPlayBall`.

A deliberate pass-like kick reaching a teammate keeper is presumed intended for them unless an optional `targetId` says otherwise. A trap keeps the restriction. A clear kick or `attemptedClearance` lifts it. Restriction tracking requires the preceding touch history. One evaluation selects one offence per tick. The referee owns arbitration with lines, offside and goal confirmation. Integration checks cover C05 clean wins and dangerous slides, B02 saves, C11 and B12 adjudication, and C12 delay and retake handling. Countdown presentation and the full application remain outside this module.
