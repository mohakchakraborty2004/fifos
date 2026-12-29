# C12 restart controller

Use the same 60 Hz simulation for AI, local seats and the authoritative server.
All persistent controller data travels with the plain match state.

1. After advancing the tick, call `prepareRestart(s,ctx)` before selection and commands. It returns the ready restart or null. B12 owns the holds before kickoff and restart. A ready taker can release immediately.
2. Route a connected seat's current command to `s.restart.takerId` or the defending `keeperId` on penalties. Include neutral input when idle. Leave disconnected slots vacant for C07. Preserve commands already present for receiver runs.
3. After movement call `executeRestart(s,ctx)` before strikes. It reapplies legal positions and returns a planned contact or null. Route the remaining commands and contacts to the planners and B02. A drop uses gravity without a player strike.
4. Call `confirmRestart(s,ctx)` after B02 and before C09, C10 and C11. A true result clears `s.restart` and enters live play on clear movement, throw entry or ground contact. C11 reads the origin tick, fraction and taker from `s.lastRestart` to enforce second touches and direct scoring. Pass the single referee decision to B12.
5. During a shoot-out the phase stays `shootout`. A null restart means the kick is in flight. Both teams attack +X. Keep running physics, keeper, referee and lifecycle until B12 supplies another restart or ends the match. C12 never changes totals, rotation, attempts or `penaltyExtended`.

## Commands and feedback

- Use B04 world-space `aim` and standard pass, cross or shot actions. Press and hold update `restart.charge.power` from zero to one over 0.85 s. Release commits, including a short tap. Cancel clears the charge. Lateral movement adds curl, amplified by shield. A penalty uses aim Z for placement and always travels forward. Throws point inward.
- A run press selects an outfielder in the aimed direction and requests a sprint for up to 90 ticks while pending. A defending keeper can step laterally, commit with rush or tackle, or cancel. C08 handles live dives and glove contacts.
- C07 fills vacant outfield slots. For a goalkeeper taker with no input, full outfield command coverage and no charge or delay signal, C12 offers a fallback after 60 ticks. B12 chooses all shoot-out takers. In normal play an unavailable nominee is replaced by a legal player, preferring keepers on goal kicks.
- Call `signalDelay(s,ctx)` once on a ready throw or goal kick, or set `restart.delaySignalled`. The built-in judgement signals after eight unattended seconds from readiness. Display `restart.countdown` from 5 to 1. At signal tick + 300 the other side receives a throw at the same mark or a corner on the corresponding side. This timer ignores clock compression. Goalkeeper possession is separate.

## Scope and checks

Placement prevents encroachment before release. It models player centres and constrains delivery direction. Detailed limb faults, accidental penalty double touches and sanctions depend on evidence and decisions outside this controller. The eight-second automatic signal and 0.2 s follow-through are gameplay choices. See the [IFAB 2026/27 amendments](https://downloads.theifab.com/downloads/changes-to-the-laws-of-the-game-202627?l=en).

Run `node --test tests/C12.test.mjs` with roster, B01 pitch (including net dimensions), B02 ball, B12 match and C11 referee present. The shoot-out tests use real ball flight without an active save planner to isolate kick progression and scoring.
