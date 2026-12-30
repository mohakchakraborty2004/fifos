# FIFOS 1.0 module interfaces

All runtime modules export named functions from `<directory>/index.mjs`. See [the types](index.mjs), [sample frames](samples.mjs), [practice controls](../sim-qa/README.md#opening-practice) and [owners, paths and checks](../docs/board.md). A01 is documentation and a projection test. No reference media is shipped in the client.

## Authority and time

The entry points in `integration/simulation.mjs` are shared by B05 and local play.

- `create({matchId,seed,settings,clubs,room?,lineups?})` accepts a pair of different club IDs. Only public lineup preferences from the room are used. The playable stadium is `Harbour`. The room host and both local modes reject unsupported venues. Club ground names remain roster data. The result is a mutable plain JSON state. A new match gets a new identity.
- `step(s,inputs,connected,carry?)` mutates the same object. Supply a pair of commands or nulls and a pair of booleans. A connected null reserves a neutral human and retains any restart charge. A disconnected seat yields to AI and clears the departing taker's charge before planning the restart. The server validates match, sequence and tick before the command is applied on the consumption tick. Each step increments tick once at the start. Initially the clock, players and ball wait 180 ticks. C12 then owns the first contact.
- Optional `carry[team]` is internal to the host and simulation. The value is null or `{playerId,move,sprint}`. Only a connected player with a null live input who remains selected after C13 can inherit movement. The command keeps neutral action fields and sequence zero. Selection sees the original inputs. The host expires carry after six missing ticks or 100 ms from consumption, whichever comes first. Neutral input, changed control, pause and disconnect clear it. Carry never advances an ACK or enters the v1 wire protocol.
- `message(s,seat,msg)` routes skip and tactics. `lobbyMessage(room,seat,msg)` routes pre-match choices. The authenticated socket supplies the seat.
- `integration/practice.mjs` exports `createPractice({clubs,mode,settings,seed})` with `getState()`, `step(command)` and `reset()`. Mode `offline` begins with the normal countdown. Mode `drill` begins live with the ball already travelling toward the receiver. Both use human home and AI away. Reset constructs a fresh object with the original options and no old cooldowns, votes or events. The local browser sends one command per step with the next simulation tick as its sequence. Dialogs can recreate input handlers without restarting that sequence. A reset or new match starts at 1.

World units are metres and seconds. Y points up, X toward the away goal in period one and Z toward the near camera. Home is team 0. Mirror both anchor coordinates at a period switch. Every simulation step uses 1/60 s. Wall time is reserved for networking and presentation.

| Module | Entry points and execution order |
|---|---|
| A02 | `createLoop({step,render,hz=60})` returns start, stop and advance(seconds). Callbacks receive (dt,tick) and (alpha,tick). |
| A03 | `clubs`, `rosterVersion`, `worldSeed`, `selectKits`. XI lists start with the keeper and run right to left within each line. |
| B12 | `createMatch({matchId,seed,settings,clubs})` initializes the kickoff. C17 fills ratings and anchors in the A03 XI slots. |
| C12 | `prepareRestart(s,ctx)` arranges legal positions before selection. |
| C13 | `selectPlayers(s,inputs,ctx)` writes both selections. Glue assigns humans by player ID. |
| C07, C08, B03 | `planAI(s,ctx)`, `planKeepers(s,ctx)`, then `movePlayer(p,c,ctx)` on active players. A live carrier’s run press calls an eligible support player through the same command path for at most 120 ticks. Holds, releases and movement carry cannot extend the call. C07 also supplies the nominated AI goalkeeper’s penalty command. C08 handles the defending keeper. A penalty commitment confirmed by C12 in `lastRestart.dive` is a world Z direction. C08 tracks it as `p.keeper.penaltySide` through the attempt. Zero leaves the choice automatic. A new play or retake releases the commitment. |
| C12, C08 | `executeRestart(s,ctx)` owns dead-ball deliveries. `keeperContacts(s,ctx)` plans glove contacts. |
| C04, C05, C03 | Open play uses `planStrikes`, `planDuels`, `planTouches` in order with (s,ctx). |
| B02 | `stepBall(s,ctx)` alone integrates, records ordered path and touches and emits confirmed kicks. It continues free flight during a goal hold. C08 plans catch, parry, tip, punch and throw. Only a confirmed legal catch sets heldBy. |
| C12, B12, C03 | `confirmRestart(s,ctx)` records lastRestart, clears restart and changes to live except in shootouts. On a drop, `lastRestart.takerId` remains the nominee. The referee records the first actual touch in `lastRestart.dropFirstPlayerId` and sets `otherTouched` only after a distinct player touches the ball. `trackPenalty(s,ctx)` projects the penalty status for the current tick. `updatePossession(s,ctx)` handles loose balls. |
| C09, C10, C11 | `evaluateOffside(s,ctx)`, `evaluateFouls(s,ctx)`, `decide(s,ctx,offside,foul)`, `finalizeSanctions(s,decision,ctx)`. C11 alone rules on a goal. C10 consumes delay and confirmed penaltyRetake evidence. |
| B12 | `stepMatch(s,decision,ctx)` applies cards, goals, intervals, shootout attempts and final result. `substitute(s,seat,outId,inId,ctx)` returns {ok,reason?}. `endGoalHold(s)` follows a successful mutual skip. |

Integration and simulation QA capture `ctx.prevPossession` at tick start. A loose ball has explicit null possession. Before physics, C10’s `advantageExpiry(s,ctx)` supplies `ctx.ballSampleAt` only on the expiry tick. B02 records position, velocity and holder at that fraction in `ctx.ballSample`, including contacts at the deadline. C10 evaluates control through that instant. These fields stay on the tick context and are absent from snapshots.

Integration and simulation QA capture `ctx.prevLastTouch` before physics, including explicit null when there has been no touch. When no new touch has occurred by advantage expiry, C10 checks the previous toucher’s control against the sampled ball. The old touch fraction belongs to its original tick. C11 uses this history until a confirmed in-play touch supersedes it at or before the first crossing. B02 still owns `s.lastTouch`. The context stays local to the tick.

C11 checks earlier offences and restart restrictions before calling C10 `recallForGoal(s,goal,ctx)` on a legal live crossing. C10 returns the original restart with applicable sanctions only if the opponents would score before advantage was realised or expired. Otherwise it returns null. The crossing time bounds the decision, and C11 passes the final ruling to sanction settlement once.

`effectiveKeeper(s, team)` from `contracts/keeper.mjs` returns the eligible player or `undefined`. It uses current roster order and prefers a natural goalkeeper. Dismissed players, unresolved injuries and players outside the shootout pool are ineligible. A teammate can take over when a keeper is unavailable or awaiting admission. If a substitution removed the keeper entirely, the change must be recorded and the side must account for eleven distinct roster slots, including pending entrants. The role survives release and event eviction without changing a player's position, ratings or wire data. An eligible natural keeper takes precedence on entry.

A prepared penalty can change keeper without changing its award, preparation tick or taker’s charge. After an accepted defending substitution, integration calls C12 `refreshPenaltyKeeper(s)` before the host can restore either seat. A change clears the former keeper’s dive and planner state, updates selection and places the replacement. C12 also checks eligibility before release. C01 treats a new keeper ID on that prepared penalty as a placement change for both views.

For a prepared, unreleased direct or indirect free kick, integration records the defending keeper ID before a substitution. Once the edit succeeds it calls C12 `refreshFreeKickWall(s, previousKeeperId)` before either seat can be restored. The effective keeper stays out of the wall. A new keeper takes up the defending position and vacant wall slots are filled without restarting the award or the taker’s charge. C01 checks for a change of defending keeper even when wall membership stays the same.

C11 checks the effective defending keeper throughout a tracked penalty. A moving parry leaves the attempt open. A held ball or the next play by another player can end it.

For a confirmed penalty outside shootouts, B12 keeps the release tick in `s.lifecycle.pendingPenalty`. It survives an authoritative clone. The codec omits that field from snapshots and deltas, and event messages never carry it. B12 provides `ctx.pendingPenalty` and `ctx.penaltyExtended` to C11 before the ruling, including the tick that exhausts added time. C11 reports `penaltyComplete` when the kick is resolved. Before expiry that signal can accompany continuing play. During an extension a moving parry or frame rebound keeps the kick alive. A retake starts a new attempt.

B12 determines when a period ends, accounting for added time, goals and penalty extensions. At the boundary, before personnel and statistics are updated, it calls C10 `settlePeriodSanctions(s,decision,ctx)`. This consumes pending or queued sanctions once and returns the ruling with applicable cards, a card-only decision or null. A card alone creates no restart. C11 retains authority over goals and restarts. On an advantage recall, the original restart stands. Independent misconduct at the whistle can still draw a card. Later contacts cannot change that ruling. A shot by the fouled side can complete advantage through the exact two-second cutoff. A later shot cannot undo the recall, and a later challenge cannot displace an earlier loss of possession.

B01 exposes `pitch` and `restartPosition(kind,point)`. The outside edges are x ±52.5 and z ±34. Frame axes are x ±52.44, z ±3.72 and bar y 2.50 with radius 0.06. The net is 2 m deep. The entire ball must cross, so equality at x ±52.61 remains in play. B02 exports `netDisplacement(event,worldPoint,ageSeconds)`. The shootout uses the +X goal for both teams. A retake retains the attempt. A shootout goal or miss changes only shootout totals.

## Transport

A04 `createDirectory({now,ttlMs,graceMs})` returns synchronous create(nickname), join(code,nickname), resume(token), get(code), disconnect(token), leave(token) and sweep(). The first three return {room,seat,token}. Errors have a code. B05 `createHost({wss,simulation,clubs,rosterVersion,createLoop,createDirectory,codec,recovery,options})` returns {rooms,close}. B05 owns rotation of client credentials. Only welcome and resume carry them.

The public room in welcome, lobby and load includes `paired:boolean`. A new invite starts false. After a guest joins it stays true for that code, including across departures and reloads. A survivor can use Change Teams to get a new unpaired invite. When a reload presents the current token before the previous socket closes, B05 returns `ALREADY_CONNECTED`. C02 retains the credential and retries within the original deadline. Successful resume rotates the token. Invalid, expired and superseded tokens return `INVALID_TOKEN`. When recovery expires with a closed socket the browser resumes unseated lobby connections.

A resume, swap or rematch can issue a private `welcome.resumeId` (opaque UUID). Initial and legacy welcomes need no receipt. C02 stores the new seat and credential before sending `{v:1,type:'resumed',resumeId}` on the same socket. If the first send fails, receive returns false so integration retires that transport before accepting the welcome. The host immediately echoes a matching receipt on the same socket. Only that echo clears a pending local retry deadline. The client retries the identical receipt after 500 ms and 1,500 ms unless it gets confirmation, leaves, detaches or receives a newer assignment. The server may re-echo the latest confirmed ID at most once per 250 ms on that socket. A lost echo alone must never evict a healthy connection.

One previous credential can follow its owner through a seat swap. Back-to-back rotations can reuse the provisional token with a fresh ID. Neither credential allows an active takeover. A matching receipt or successful use of the replacement retires the predecessor. A duplicate cannot repeat the handoff. Stale IDs are ignored. Connected changes start no countdown. An interruption starts 45 seconds of grace or keeps the outstanding deadline. Expiry retires the pending transport, so late replies cannot reopen the room. Credentials and receipts stay out of public room data.

B05 sends a WebSocket control ping every 10 seconds, including while paused or waiting in the lobby. A missing matching pong within 10 seconds of the write terminates the socket through normal disconnect handling. Silent loss normally takes up to about 20 seconds to detect, plus scheduling or write delays. The server then reserves the seat for the full 45 seconds. The recovery client has its own 45-second deadline from local loss or resume. An active old socket can delay recovery within that window. Starting local play cancels the tab’s retries and retires its transport. Leaving local play opens an unseated connection.

The host uses monotonic elapsed milliseconds for input, socket and source budgets and movement carry. Epoch milliseconds on the wire remain unchanged. The first accepted frame after the exact freshness pong establishes a new mapping between host time and the browser's monotonic clock. If more than 1.3 seconds elapse between sending the probe and receiving that frame, the client probes again before resuming input. During reconnect the lobby takes focus and hides gameplay controls until play resumes.

C01 starts a new interpolation interval when the first replicated `restart.preparedTick` arrives. The ball and wall immediately occupy their placed positions, even if a keyframe arrives after missing deltas. Sequence and ACK tracking continue normally.

The browser expects a matching application pong within 10 seconds. It sends its next ping 5 seconds after a reply. A freshness probe replaces the pending ping and uses the same deadline. A missed deadline retires the socket immediately, even if the browser reports OPEN or never delivers close. Only callbacks from the current socket can change the session. A dial also times out after 10 seconds. During play the HUD shows AI control and remaining opponent grace from the server's disconnect deadline, using the monotonic frame clock. Reconnection, expiry and match end clear the warning.

Use JSON v1 on /ws. The 20 Hz stream uses epoch milliseconds. B05 includes `inputSeq` on every full snapshot, starting at −1 and recording the highest validated input sequence for this match and seat. Deltas omit it. Older hosts may omit it on full snapshots too. The next command uses one plus the maximum of the same-match local sequence, inputSeq if present and ack. Only consumed commands advance ack. Never replay a cleared queue. A new match starts a new stream. C01 `encodeSnapshot(state,previousOrNull,ack,serverTime)` consumes an immutable baseline. A delta requires a matching matchId and baseTick and replaces top-level keys. A newer revision can supersede an equal tick for administrative changes. Reject old sequences and duplicate event IDs. `createSync({send,seat})` returns receive, input, `sample(performance.now(),timing?)` and dispose. C02 `createRecovery({send,connect,storage,onStatus})` receives current socket messages, onOpen, onClose, leave and dispose. Recovery lasts 45 seconds. Both clients must acknowledge load before stepping. On live resume or a gap over 1.3 seconds the browser drops queued controls, sends a ping and waits for an accepted frame after the matching pong before sampling again.

C01 samples include up to 64 current official events plus up to 128 recent events outside the server window, including between-snapshot envelopes. Non-official effects expire after 324 ticks. A separate bounded ID history rejects duplicate overflow. Replay records accepted envelopes independently so seeking does not rely on the current live window.

C17 `applyTactics(roomOrState,seat,msg,ctx)` validates lobby {matchId:null,seq,xi,formation,width} or match {matchId,seq,formation,width} or {matchId,seq,outId,inId}. `applyLineups(s,room,ctx)` runs at tick zero. Only B12 may change substitution counters. C16 `voteSkip(s,seat)` returns true once after both votes.

During a match the public seat's `tacticsSeq` and the restored `lineup[seat].seq` both track the last accepted change. Rejections leave that sequence available for a legal retry. Local play refreshes the open lineup editor immediately after a successful change because the dialog pauses simulation ticks.

## Browser

| Module | Interface |
|---|---|
| B01, B07, B08 | `createPitch(THREE,scene,options)` supplies grass, lines and goals. `createLighting(THREE,scene,{renderer,grass,quality})` and `createStadium(THREE,scene,{quality})` update with (s,dt,camera). |
| B09, B10, C06 | `badge(club)`, `chooseKits(home,away)`, `kitTexture(THREE,club,kit,player)`, `createAthlete(THREE,{player,club,kit,texture,surface})`, `createMotion(THREE,athlete).update(p,s,dt,options?)`. The caller owns the shirt atlas. Local forward is +Z. |
| B11 | `createCamera(THREE,camera,options)` offers configure and update(s,dt,seat) before stadium and HUD projection. |
| B04 | `createInput({target,bindings})` offers sample({tick,matchId,attacking,forward,dt,penaltyTaker?}), getBindings, rebind, suspend, resume and dispose. Keep the attacking side stable through loose passes. |
| B06 | `createLobby({root,clubs,send,onPractice,onSettings,onControls,onLineup})` offers update({room,seat,status,ping,error}) and setVisible. |
| C14, C17 | `createHUD({root,clubs,seat}).update(s,{ping,status,power,seat,project,replayActive,summaryRoot})` receives CSS pixels. `createLineup({root,send,clubs,seat})` offers update(roomOrState), open and close. |
| C15, C16 | `createSound()` offers unlock, update(s,seat) and setVolume. `createReplay({send,seat})` offers record(s), recordEvent(event), sample(nowMs,advanceReplay?) and skip. Pass event envelopes to recordEvent only after C01 accepts them. Feed both confirmed frames only. Replay never feeds live audio or match logic. |

Presentation is read-only. Dispose retired resources on replacement. `integration/main.mjs` owns the current transport and view instances. `integration/scene.mjs` owns Three.js and projections.

## Contact and rendering additions to v1

An optional player field `impact={tick,dx,dz,strength,kind,durationTicks}` describes the onset of a contact in world coordinates. The direction is unit length, strength is in [0,1] and kind is pressure, stumble, fall or slide. C05 applies the initial response once. B03 gets `ctx.tick` even with no command and handles subsequent recovery and expiry. Pressure alone does not disallow playing the ball. C12 handles dead-ball placement, integration clears impacts on period resets, and a fresh match or drill never reuses a player. C01, C16 and C06 keep the original impact and frame tick. Seat changes affect the camera only.

The rendering contracts below describe the upgrade interfaces. [The board](../docs/board.md) tracks which revisions have landed.

- `createScene(canvas,{quality='auto',onFrame}={})` accepts auto, high, low or overhead. Explicit high uses native sizing even on software. Optional `onFrame({renderer,scene,camera,models,ball})` observes a finished 3D frame. The ball is the world root. The model map is keyed by player ID. The callback is for local callers only.
- B02 `ball/visual.mjs` exports `createBallVisual(THREE,{quality})` returning root, update(s,dt) and dispose. The visual owns the world transform.
- B09 `kitSurface(THREE)` is shared by all B10 constructions via `{player,club,kit,texture,surface}`. Dispose individual atlases on retirement and the shared surface once after all athletes.
- Build B08 with `{quality,renderer}` before B07 with `{renderer,grass,quality,floodlights}`. B08 exports 16 floodlights with position and normalized direction in world space. B07 owns the environment, direct renderer tone mapping and exposure. Dispose lighting before pitch.
- B11 `camera/film.mjs` exports `createFilm(THREE,renderer,{quality,floodlights})` with render(scene,camera,dt) and dispose. High quality composites linear light and applies one output transform. Use the current drawing buffer dimensions on resize.
- Update the broadcast camera and lighting before stadium reflections. Render through film or directly, then call onFrame. No view may alter the simulation.

### Replay angle

The 3D view accepts `configure({replayAngle:'broadcast'|'pitchside',reducedMotion})`. Default to Broadcast. Pass `draw(s,dt,seat,replayActive=false,ballTick?)` the actual C16 sample and set the fourth argument to true only while displaying that sample. A goal phase alone does not activate the replay camera. Overhead and reduced motion suspend Pitchside without losing the user's choice.

B11 supplies `createPitchside(THREE,camera)` from `camera/pitchside.mjs`. Integration keeps a second perspective camera, updates Broadcast first, resets Pitchside on entry and lets B11 detect timeline cuts while active. Lighting, stadium reflections, film and HUD projections use the displayed camera. Input always reads the broadcast forward direction. Both cameras resize with the canvas. Pass `{replay:true}` to C06 and B02 for every C16 frame, including Broadcast and hidden advances. B02 alone updates the drawn ball. Neither replay nor live rendering changes authoritative contact data.

C01 writes the displayed ball time in simulation ticks to the caller's optional `timing.ballTick`, including fractional interpolation and exact holds. Use only the value belonging to the current sample. A confirmed local frame, C16 frame or confirmed fallback uses its own tick. For the matching player on a current-tick touch with finite `t` in [0,1], C06 receives `tickFraction = ballTick - (s.tick - 1)` when the fraction is in [t,1]. At t the boot meets the impact point. At 1 it follows through against the displayed endpoint. Omit unknown, earlier and out-of-range times. Never derive ball time from frame duration, reuse an earlier sample's time or send it to B02. One pose update per player is sufficient.

Pass the stable per-scene function `scene.advanceReplay` directly to `replay.sample(now,scene.advanceReplay)`. C16 calls it with each missed confirmed state and elapsed seconds before the displayed frame. It updates only the rigs and ball with the replay flag. The displayed target still goes through one normal draw. A replacement scene has its own cursor. The overhead view can omit the callback. Hidden frames never update the match, presentation clock, cameras, lighting, stadium, HUD, audio or network.

The B11 live view uses zoom 1 by default. Camera revision ef1a13b covers about 40–41 m at midfield. Use 0.85 to recover the earlier wide composition. Input stays in the broadcast basis even when Pitchside is active.

## Strike, flight and confirmed contact data

C04 sets the optional flat `Contact.foot` to anatomical L or R. It stays the same on both seats and when changing ends. Omit it for headers, hands and unknown contacts. The collider centre is `Contact.pos` at tick fraction `t`. Its world velocity is in m/s. B02 applies the net impulse once (maximum 25.8 N s, ball mass 0.43 kg). Spin is an absolute world target in rad/s.

On confirmation B02 keeps `Touch.pos` at the ball centre. Preserve `foot` and optional `contactPoint` on the confirmed touch, lastTouch and kick event. The latter point is the world ball surface toward the boot, computed by subtracting radius times the unit normal from the ball centre when the normal points toward the ball. Time in seconds is `(touch.tick - 1 + touch.t) / 60`. Both fields are optional for v1. Headers and other non-foot contacts omit them. No charge or speed metadata is required.

B02 supplies `predictFlight(ball,seconds,weather="dry")` for C08. It returns fresh world pos, vel and spin using free flight at 240 Hz including turf, excluding players, frame and net. Pass `s.settings.weather`. C08 may attach `p.keeper.target={x,y,z,t}` in world metres with seconds remaining. Camera changes do not transform player, ball or event data.

B02 emits net hits with id, tick, fractional t, part (side, back or roof), world contact pos, unit normal toward the incident ball and positive normal speed in m/s. The history holds up to 64 events. Under pressure it evicts events older than 90 ticks or routine touches first, then the oldest net hit, then the oldest remaining event. New deliveries always survive. A restore can lack older hits during extreme bursts. Confirmed frames continue to reach C16 during playback. A seek reads only events known at the displayed tick. B12 owns the 180-tick goal hold and mutual skip remains authoritative.

## Local controls during replication

Call B04 `input.suspend()` once on a stale stream. Neither sample nor send until the matching pong and a fresh accepted frame. Every intervening accepted frame must retain the match, period, phase, possession, selected player, held-ball status and applicable restart identity. Missing updates or ambiguity break continuity. Pass `input.resume({continuous,freshAt:performance.now()})` before the next sample. B04 keeps only a continuously held physical action that was already emitted. It cancels an interrupted action once and quarantines old key events. A real leave, disconnect, menu or new match disposes the input instance. Sequence floors and consumed ACKs do not change during recovery except through the usual accepted packets.

C14 displays `s.score` and `s.shootout.score` separately throughout the shootout and its final result. Both seats use home then away order.

The HUD receives normalized local power. On a held strike use C04 `liveStrikePower(action,held)` in live play. C12 uses `clamp(held / 0.85, 0, 1)` for the selected local taker during kickoff, a pending restart or a shootout penalty. Drops, inactive phases, non-strikes, releases and cancellations show zero. Gameplay always receives measured seconds.

For online High, four intervals over 200 ms within eight draws or two over 650 ms within four draws first limit the buffer to 960 pixels wide. Repeated pressure after this reduction activates Low for the room. A notice and the Settings panel identify this fallback. The selected preference is retained and restored on exit. The browser yields 65 ms for input and socket processing after an interval over 200 ms. Offline, practice and direct capture draws retain their requested quality.

## Live rendering and presentation history

B01 exports `createGrassInstances(THREE,turf,low)` from `pitch/grass.mjs`. B07 creates one set per scene and configures its material. B01 owns the mesh, geometry and material, and borrows the shared turf map. Each instance has a linear tint, a metre-scale transform and bladeFade in [0,1]. Local Y runs from root 0 to tip 1. Draw grass at order −2 before pitch lines at −1 and contacts at 0. Keep one visible bounded pass on Broadcast for each tier. B07 reads the displayed pose and ball transform without a second solve. Weather defaults to dry and the wet setting is rain. There is no time-of-day control.

B10 may provide `athlete.updateKit(p,s,dt,options)` and `athlete.resetKit()`. Each motion sample is followed immediately by one kit update with the same arguments, including hidden C16 frames. Call resetKit via scene.resetHistory on an explicit match or history reset even if the tick did not rewind. Live and replay have separate caches. The athlete handles ordinary replay seeks, placements and large gaps. Repeated samples are idempotent. Athlete disposal releases owned kit resources.

After pose, kit and ball updates, choose the displayed camera, update lighting and call B08 stadium.update. Supply only confirmed net contacts less than 90 ticks old to the cloth calculation, including a direct seek into the goal tail. B11 owns film and volume, using the existing banks and one output transform. Preserve the Auto software Low path, direct rendering on unsupported hardware and the Overhead fallback.

Integration writes `scene.userData.weather` immediately before lighting and rendering each presented frame. Use rain only for an exact match to the rain setting and dry for all other cases. B11 reads this value on the main pass. Hidden advances never change it. Volume target dimensions are one eighth on Low, one quarter on High.

Only a selected human taker of a pending regulation or shootout penalty receives the input flag `penaltyTaker`. It applies to each local sample including release. Keyboard diagonals retain their quadrant and use equal component magnitudes. Other camera-relative movement, analog aim and transmitted command fields stay unchanged.

The optional last argument of `scene.draw(s,dt,seat,replayActive,ballTick,directLow)` bypasses the film only for software Low outside replay. Only a live, visible online match with current input and snapshots counts toward this budget. Each observation measures submission to the first callback before the intentional pacing delay. Two slow windows at the High thresholds select direct rendering until leaving or changing graphics quality. This leaves scene lighting, grass, contact shadows, depth and the saved preference intact.
