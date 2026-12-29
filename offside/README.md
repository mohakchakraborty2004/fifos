# C09 · Offside

Call `evaluateOffside(s, ctx)` once per tick after B02 and C12. It writes only
`s.offside` and returns `null` or a restart candidate. The referee compares
`tick` and `t` with other decisions. The candidate includes the offending
`playerId`, awarded `team`, `reason: 'offside'`, `involvement`, original
`pos`, `snapshot` and adjusted `restart.pos`. No whistle or score is emitted.

## 2026/27 checklist

Run `node --test tests/C09.test.mjs`. The tests use B01 when installed and
otherwise supply its geometry in a temporary directory.

- [x] [11.1](https://www.theifab.com/laws/latest/offside/) — Level runners,
  halfway paint, ball edge, second-last opponent, eligible body points,
  dismissals and changes of ends. Signed comparisons use the direction of
  attack. Stored X coordinates are in world metres.
- [x] **11.2** — First contact, goalkeeper throw release, inactive runners,
  subsequent touches, challenges and blocked sightlines. A frame for each
  team lets a deflection start a new phase for one side while preserving
  the other side's candidates. B02 supplies `deliberate` and `save`. Saves,
  deflections and rebounds off the frame of the goal preserve eligibility.
- [x] **11.3** — The initiating throw-in, goal kick or corner creates no
  candidates. Match C12's `s.lastRestart` by tick, fraction, team and taker.
  Tests include same-tick receipts, subsequent passes and free kicks.
- [x] **11.4 and [13.2](https://www.theifab.com/laws/latest/free-kicks/)** —
  Indirect kick at involvement, including a return into the runner's half.
  Clip to the boundary and apply B01 goal-area geometry. The defending
  side keeps the actual spot in its own goal area.

## Judgement limits

V1 provides a player axis and velocity. Rewind linearly within the tick.
Optional simulation `player.joints` maps joint names to world points at tick
end. The evaluator also considers the head, trunk, shoulders, legs and feet
when these points exist. It ignores hands and arms. Off-field players are
bounded at the goal line. Permission to leave, re-entry and discipline are
outside the available player data. Adjacent matching touch samples from one
player in a single tick are treated as one play.

A challenge requires a planned impulse within 20 cm of ball contact, ball
height at most 2.2 m and an opponent within 1.2 m of the ball and 0.8 m of
the collider horizontally. A screen requires a path segment advancing at
least 5 m/s along the pitch and projecting into the goal. The runner must
stand between ball and keeper, within 3 m of the keeper and 20 cm of the
sightline in plan view. Eye and obstruction heights are 1.65 m and 1.85 m.
These heuristics cover close contests and keeper screens. They can miss
other actions affecting an opponent, especially on curved shots.
