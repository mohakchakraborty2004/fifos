# FIFOS 1.0 match lifecycle

The rules baseline is the [IFAB Laws of the Game 2026/27, effective 1 July 2026](https://downloads.theifab.com/downloads/laws-of-the-game-202627-double-pages?l=en).
Use that edition if the [online laws](https://www.theifab.com/laws/latest/) change.
Competition choices and presentation timings below are FIFOS defaults.

## Integration

Import named exports from `match/index.mjs`. Run `node --test tests/B12.test.mjs` on Node 22.
The standalone tests supply the players, restart confirmations, rulings and event sink.

- `createMatch({matchId, seed, settings, clubs, competition?})` creates fresh JSON state with two club IDs, an empty player list and a centre kick-off. Glue installs the lineups, runs the opening 180-tick countdown and restores `kickoff`. Rematches require a new state and ID.
- Call `trackPenalty(s, ctx)` immediately after C12 confirms restarts and before the referee rules. It exposes `ctx.pendingPenalty` and the projected `ctx.penaltyExtended` for the current tick. The private `s.lifecycle.pendingPenalty` holds the confirmed origin tick or null. Preserve it in authority clones and omit it from network snapshots, deltas and events.
- `stepMatch(s, decision, ctx)` runs after the referee once per tick. Glue increments `s.tick` before simulation and mirrors the anchors when `s.attack` flips. C12 clears `restart` and sets `live` when taken, except in shoot-outs. Only physics writes touches and integrates the ball. The event sink assigns ID and tick and appends the event. The lifecycle never increments the tick.
- Supply one winning decision or null. A live `goal` carries the **scoring** team, including own goals. The lifecycle emits the score event. Do not replay old anonymous decisions after a new kick-off. If provided, decision `matchId`, `tick` and goal `id` protect against stale input. An advantage's provisional restart has no effect until recall.
- `PHASE_SECONDS` gives the gameplay durations below. `endGoalHold(s)` accepts a mutual skip during the celebration, returns a boolean and leaves the normal transition to the next step. It never advances the clock by the skipped time.
- `s.winner` is the winning team or null. `s.endReason` is `time`, `shootout` or `minimumPlayers` at full-time. An abandoned match has no assigned winner.

| Phase | Duration and transition |
| --- | --- |
| setup, countdown | External. No clock progression. |
| kickoff, restart | Wait for C12. A referee turnover replaces the pending restart. |
| live | A half lasts 2,700 game seconds, an extra period 900. The clock holds at expiry for an awarded or unresolved penalty, including retakes. |
| stoppage | 0.5 seconds before restart preparation. |
| goal | 3 seconds before the conceding side kicks off, or before the period ends at expiry. |
| halftime, extra | 5 seconds at each interval. `extra` precedes period 3. Ends change on entry to each new period. |
| shootout | Wait for a terminal ruling per attempt. Keep the final match clock and score. |
| fulltime | Terminal. |

`settings.halfSeconds` is a positive duration, default 360 and loopback QA 15.
Each running tick adds `ctx.dt * 2700 / halfSeconds` game seconds to `clock`.
Once the period has started, all dead time before expiry also increases `added`.
This compensates even routine restart delays in full. Opening kicks and intervals are excluded.
The host owns production limits, disconnects and networking timers.

Under [Law 14.1](https://www.theifab.com/laws/latest/the-penalty-kick/), a moving rebound
off the defending keeper or frame may still score. C11 signals completion with
`penaltyComplete: true` on a catch, a stopped ball or play by another participant.
Before expiry, this clears tracking while ordinary play continues. Goals and restart
rulings also clear the attempt. A retake starts a new attempt on its own confirmed
release. During an extension, completion ends the period. A confirmed goal still gets
its normal hold, with no pending kick-off. Shoot-outs use their own attempt state.

## Official team statistics

Read `s.stats[0]` and `s.stats[1]` directly from the snapshot. All fields are numeric and start
at zero on every `createMatch`. Only `stepMatch` updates them. No additional call or client event
accumulator is needed. The lifecycle guard ignores repeated ticks, including after JSON restore.

| Field | Counting rule |
| --- | --- |
| `goals` | Mirrors the official score on confirmation, including own goals for the benefiting team. |
| `passes` | Confirmed pass, driven, through, loft, cross, cutback and oneTwo kicks. Counts attempts regardless of reception. |
| `shots` | Confirmed shot, placed, power, chip, volley and header actions. The action vocabulary treats headers as attempts. |
| `shotsOnTarget` | One per shot followed by a goal for that side or an opposing save. No trajectory estimate. |
| `saves` | Keeper contacts classified as saves by physics. |
| `tackles` | Tackle and slide contacts plus event-only challenge attempts recorded as tackles by duels, including misses. |
| `corners` | Awarded by a ruling, including delay turnovers. Preparation and delivery do not add another. |
| `fouls` | Direct free kicks, penalties, obstruction, dangerous play and advantage, charged to the offending side. Recall does not add another. |
| `yellowCards`, `redCards` | Cautions and dismissals in the personnel record. |
| `possessionTicks` | Number of live 60 Hz samples for which this team controlled the ball. Divide by 60 for gameplay seconds. |
| `possession` | Control share as a whole percentage of both teams’ combined controlled ticks. Both shares stay zero until either team controls the ball. |

Only live actions up to the ruling's tick fraction count. Physics reports the same play as a
touch and an event. Match uses the player, team, kind and fraction to count it once. It ignores
planned contacts, older event history, celebrations and shoot-out kicks.

### Auditing control share

After physics and restart confirmation, C03 sets `s.possession` to the controlling team or
`null`. It checks whether the keeper holds the ball or the last player to touch it can play
it again. A first-time shot can leave the ball out of reach immediately. The shot counts
even if neither team controls the ball at the sampling point.

Sample once on each tick that enters `stepMatch` in `live`, before a ruling or period end
can clear possession. Include the tick that puts a restart in play. Exclude preparation,
intervals, celebrations and shoot-outs. A restart taker assigned before release has no
claim on those dead ticks.

For an independent audit, count live samples by value (`0`, `1`, `null`) at that point.
The two official tick counts plus the single unclaimed count must equal all live samples.
Unclaimed ticks are a test measurement. They are excluded from the share denominator.
If there is any control, the home share is the nearest integer to
`100 * homeTicks / (homeTicks + awayTicks)` and the away share is its complement.
For example, 60 home ticks and zero away ticks in 1,800 live samples give 100% and
0% of one second of control, with 29 seconds unclaimed. A rematch starts at zero.

## Competition and personnel

Optional `competition` defaults to `{firstKick:0, extraKick:0, shootoutKick:0, subs:5, windows:3}`.
The kicking sides stand in for toss outcomes. The other side opens the second period of each pair.
Knockout extra time carries unused substitutions and opportunities forward without a bonus.

`substitute(s, team, outId, inId, ctx)` returns `{ok:true}` or `{ok:false, reason}`.
Call with the authenticated seat after tactics validation, only at a stoppage or interval.
The registered bench comes from the team's `ctx.clubs` entry. The replacement takes the outgoing slot
and home anchor. A team shares one opportunity across changes at a single stoppage. Interval changes
count only against the total. Selection references are updated and an outgoing taker is cleared.

The call represents confirmed exit. The default exit is immediate. For timed exits the official supplies
`ctx.substitutionSignal = {tick, exception?}` with the final board signal tick after inspection, shared by
that batch. The [Law 3 protocol](https://www.theifab.com/laws/latest/the-players/) gives ten running
seconds. The official can waive the deadline for `injury`, `safety`, `security` or a player already
crossing the `boundary`. An unexcused late exit locks the change, leaving the team short until the
first new stoppage after 60 running seconds from resumption. Admission at that stop models permission.
The referee determines excessive delay separately. There is no automatic caution for missing ten seconds.

`s.personnel[team]` holds the captain, usage, opportunities, replaced IDs, waiting entries,
injuries, cautions and dismissals. `recordInjury(s, {playerId, reason, cleared?})` logs onset or
clearance and returns a boolean. Treatment, permission to return, goalkeeper role changes and
special concussion substitutes require external decisions. Injuries alone do not remove players.

## Shoot-out contract

After a tied fourth period `s.phase` stays `shootout` until decided. Both teams use the +X goal.
`s.shootout` holds `team`, `takerId`, one-based `attempt`, `kicks`, `score`, `taken`, `eligible`,
`excluded` and `used`. The match needs populated lineups. Order follows the lineup with keepers last.
The larger side drops outfield players from the end of that order. Dismissals and unresolved
injuries trigger re-equalisation. The simulation treats an open injury at an eligibility check as
unable to continue. Exclusions persist for the shoot-out. A defender standing in for a dismissed
keeper keeps their outfield position and their turn in the kicking order.
Cautions reset for the shoot-out. The seven-player cutoff no longer applies.

A pending penalty has `s.restart`. C12 clears it on the first legal contact. A null restart means the
kick is active, including rebounds. Only C11 ends it with
`{type:'goal'|'miss', team, shootout:true, attempt, reason}` or orders a penalty retake via
`{type:'restart', restart, ...}`. Retakes preserve the taker and attempt. A completed kick emits a
`whistle` with the outcome and shoot-out totals, never a match goal. Five alternating kicks per side
allow early elimination. Sudden death compares only equal numbers of kicks.

## Laws 1–17 checklist

Checked rows have lifecycle tests. Unchecked rows describe integration checks still required.
A checked row does not certify every provision of that law.

| Law | Lifecycle behaviour or integration requirement | Evidence or open test |
| --- | --- | --- |
| [ ] 1 Field | Metres from centre. Penalty mark assumes a 105 m field. | Verify pitch boundaries and goal dimensions with physics. |
| [ ] 2 Ball | Initial centre height 0.11 m. Physics owns further motion. | Verify radius and swept contacts. |
| [x] 3 Players | Substitution quotas, intervals, exit deadlines, captains, injuries and minimum seven. | Five subs, ten-second boundary and dismissal tests. Physical exits are abstracted. |
| [ ] 4 Equipment | No kit or equipment simulation here. | Validate eligibility before the final signal. |
| [x] 5 Referee | Consume one ruling, with advantage recall and card data. | Provisional restart and single ruling tests. Medical return protocol remains external. |
| [ ] 6 Other officials | No separate assistants. | Verify one authoritative decision and event sequence. |
| [x] 7 Duration | Two halves, actual lost time, extension for penalties and retakes. | 15-second loopback, default clock, skip and last-tick tests. |
| [x] 8 Start and restart | Alternate openers and ends, conceding side restarts. | Match, rematch and extra-period tests. Check C12 placement and dropped balls separately. |
| [ ] 9 Ball in/out | Lifecycle accepts the referee's restart. | Test whole ball crossing the outside edge versus partial overlap and rebounds. |
| [x] 10 Outcome | Confirmed goals only, separate shoot-out, eligible rotation and early finish. | Duplicate ruling, 3–0 elimination and 10–11 sudden death. Keeper incapacity replacements remain external. |
| [ ] 11 Offside | External snapshot and involvement ruling. | Test level attackers, eligible body parts, line-of-sight obstruction, contest for the ball, deliberate saves and restart exemptions. |
| [ ] 12 Fouls | Apply supplied sanctions. No contact classification here. | Verify contact time, intensity, arm movement toward the ball or unjustified body enlargement, DOGSO, back-pass and eight-second keeper control. |
| [ ] 13 Free kicks | Carry through restart kind and location. | Verify wall distance, indirect scoring, second touches and quick restarts. |
| [x] 14 Penalty | Extend expired period, preserve shoot-out retakes. | Last-tick penalty and active kick tests. Encroachment, double contact and completion decisions remain external. |
| [ ] 15 Throw-in | Accept a change of team before restart. | Turnover fixture. Verify the signalled five-second countdown and direct scoring restrictions. |
| [ ] 16 Goal kick | Accept a replacement restart. | Verify signalled five-second expiry awards a corner. |
| [ ] 17 Corner | Preserve referee choice of team and location. | Verify correct side for keeper delay, placement and direct goals. |
