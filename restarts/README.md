# C12 restart controller

Use the same 60 Hz simulation for AI, local seats and the authoritative server.
All persistent controller data travels with the plain match state.
Set `ctx.disciplineEnabled = true` on every tick with C10, including the first.
C10 owns the countdown and proposes any turnover. C12 never awards a turnover.

1. After advancing the tick, call `prepareRestart(s,ctx)` before selection and commands. It returns the ready restart or null. B12 owns the holds before kickoff and restart. A ready taker can release immediately.
2. Route a connected seat's current command to `s.restart.takerId` or the defending `keeperId` on penalties. Include neutral input when idle. Leave disconnected slots vacant for C07. Preserve commands already present for receiver runs.
3. After movement call `executeRestart(s,ctx)` before strikes. It reapplies legal positions and returns a planned contact or null. Route the remaining commands and contacts to the planners and B02. A drop uses gravity without a player strike.
4. Call `confirmRestart(s,ctx)` after B02 and before C09, C10 and C11. A true result clears `s.restart` and enters live play on clear movement, throw entry or ground contact. C11 reads the origin tick, fraction and taker from `s.lastRestart` to enforce second touches and direct scoring. Run C10 `evaluateFouls` on every tick, including dead balls. Pass that candidate to C11 `decide`, then use C10 `finalizeSanctions` on the ruling before B12 `stepMatch`. Preserve `s.advantage` and `s.discipline` in snapshots.
5. During a shoot-out the phase stays `shootout`. A null restart means the kick is in flight. Both teams attack +X. Keep running physics, keeper, referee and lifecycle until B12 supplies another restart or ends the match. C12 never changes totals, rotation, attempts or `penaltyExtended`.

Capture `previousKeeperId = effectiveKeeper(s, team)?.id` before a substitution. On success call `refreshDefendingRestart(s, previousKeeperId, team)` before publishing or restoring a snapshot. For a delayed entrant, capture the ID again before `stepMatch` and refresh when B12 admits the player at the new stoppage. Call once per affected team with its own previous keeper ID. Omitting the team selects the defending side.

The helper returns a boolean indicating a keeper, taker or wall reassignment. Before preparation, taker selection stays with `prepareRestart`. A prepared restart keeps its timing, wall and eligible taker's charge, including a stand-in taking a goal kick. If the taker leaves, the helper drops that charge and immediately places an eligible replacement. A released restart is left alone.

## Commands and feedback

- Use B04 world-space `aim` and standard pass, cross or shot actions. Press and hold update `restart.charge.power` from zero to one over 0.85 s. Release commits, including a short tap. Cancel clears the charge. Lateral movement adds curl, amplified by shield. A penalty uses aim Z for placement and always travels forward. Throws point inward.
- A run press selects an outfielder in the aimed direction and requests a sprint for up to 90 ticks while pending. A defending keeper can step laterally, commit with rush or tackle, or cancel. C08 handles live dives and glove contacts.
- C07 fills vacant outfield slots. B12 chooses all shoot-out takers. In normal play an unavailable nominee is replaced by a legal player, preferring keepers on goal kicks.
- Starting 60 ticks after preparation, C12 can take a goal kick for a disconnected keeper once every active outfielder on that team has a command and the keeper has no command or pending charge. Even a neutral command preserves human control. The fallback stays available during the delay countdown. If the referee signals at tick 481, tick 780 is the last chance to kick. At tick 781 C12 blocks the kick and C10 proposes a corner for the opponents.
- Call `signalDelay(s,ctx)` once on a ready throw or goal kick, or set `restart.delaySignalled`. C12 automatically signals after eight seconds without a delivery. Signal evidence at the end of a tick starts C10’s five-second countdown. Display `s.discipline.countdown.seconds` from 5 to 1. On expiry C10 proposes a throw for the other side or a corner on the corresponding side. C11 arbitrates and B12 replaces the pending restart. A committed motion sets `restart.taking` until entry. This timer ignores clock compression. Goalkeeper possession is separate.

## Scope and checks

Placement prevents encroachment before release. If physics confirms a defender played the penalty ball ahead of the kicker, C12 supplies one `penaltyRetake` evidence item for C10. Mere proximity is insufficient. C12 models player centres and constrains delivery direction. Detailed limb faults, accidental penalty double touches and sanctions depend on evidence and decisions outside this controller. The eight-second automatic signal and 0.2 s follow-through are gameplay choices. See the [IFAB 2026/27 amendments](https://downloads.theifab.com/downloads/changes-to-the-laws-of-the-game-202627?l=en).

Run `node --test tests/C12.test.mjs` with roster, B01 pitch (including net dimensions), B02 ball, B12 match, C10 discipline and C11 referee present. The shoot-out tests use real ball flight without an active save planner to isolate kick progression and scoring.
