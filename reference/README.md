# A01 · Midfield reference for FIFOS v1

**One wide still, no playable sequence.** The [source](https://www.youtube.com/watch?v=cgDlmvU2sA4) required sign-in in Chromium and returned no streams to the format probe. The public watch page supplied chapter previews. Only one supports a midfield framing check. No decoded frame timestamps, source dimensions, aspect ratio, frame rate, speed, cut boundaries or continuous play could be verified. The title alone cannot establish those properties. Use the still for composition only. No reference media belongs in the build.

## Locate the evidence

At [12:09–12:11](https://www.youtube.com/watch?v=cgDlmvU2sA4&t=729s), look for the full centre circle, the halfway stripe just left of centre and a cluster of players to the right above the circle. The [336 × 188 preview](https://i.ytimg.com/vi/cgDlmvU2sA4/hqdefault_729900.jpg?sqp=-oaymwEjCNACELwBSFryq4qpAxUIARUAAAAAGAElAADIQj0AgKJDeAE=&rs=AOn4CLC1sLvfpsOv5d1DQETehzrizsc6Yg) is the evidence. **12:09.900 is a seek estimate** from the thumbnail filename in the auto chapter starting at 11:56.240. The range is a search window around a single image. Confidence is medium for its location and low for the type of play. A wide view with a bottom radar is consistent with gameplay. Motion, possession and input are unknown.

To reproduce, expand the watch page chapters and inspect the fourth preview at its larger size. Match the filename and landmarks if chapters change. The inspected JPEG had SHA-256 `3613b07bb83192ba29c3360df8a2a6858ba49ad91d3b68cf96eab18b1f6a9d20`. Read pixels from the upper left, x right and y down. Allow about 2 px per endpoint for compression and pose.

Other sampled previews are excluded from play measurements. Seek times below follow the same filename convention. Confidence is high for the visible framing, medium for each locator. No durations or transitions are inferred.

| Seek near | Preview suffix | Reason to exclude |
| --- | --- | --- |
| [00:28.866](https://youtu.be/cgDlmvU2sA4?t=28) | 28866 | Walkout view from behind a line of players |
| [02:32.966](https://youtu.be/cgDlmvU2sA4?t=152) | 152966 | Single player close-up by photographers |
| [07:31.900](https://youtu.be/cgDlmvU2sA4?t=451) | 451900 | Red shirt fills much of the frame |
| [15:04.133](https://youtu.be/cgDlmvU2sA4?t=904) | 904133 | Close-up in front of goal |
| [20:04.100](https://youtu.be/cgDlmvU2sA4?t=1204) | 1204100 | Players together by the stands, possible celebration |
| [24:14.866](https://youtu.be/cgDlmvU2sA4?t=1454) | 1454866 | Low sideline perspective with ball at lower right |

Menus, slow motion and replays remain unclassified. None of these stills establishes a build-up, sprint, sharp turn, completed pass, challenge, shot or save.

## Camera and graphics · comparison at reset

Compare the same landmarks side by side. The right column is a **synthetic projection** of the original drill at tick zero using the parameters below. The preview aspect is 84:47. Use a 336 × 188 viewport or an integer multiple for this check.

![Measured landmark sketch alongside the Three.js drill projection](midfield.svg)

The dashed guides interpolate approximate readings. The solid guides use rounded projections from Three.js PerspectiveCamera. Ball symbols are enlarged for legibility.

| Cue at ~12:09.900 | Preview estimate and confidence | Drill projection in px |
| --- | --- | --- |
| Halfway stripe through centre spot | (165, 102), medium | (164.8, 101.9) |
| Circle left and right at spot row | x ≈ 100–229, high for span, 38.4% of width | 100.6–229.0 |
| Halfway stripe meets far and near arcs | y ≈ 87 and 121, medium | 86.5 and 120.5 |
| Far edge of grass at halfway | y ≈ 52–56, medium, exact touchline unclear | far touchline 55.4 |
| Near red figure, x ≈ 222 | head y ≈ 138 to boots ≈ 154, 14–18 px (7.4–9.6% of height), medium | 15.5 high |
| Far red figure, x ≈ 94 | head y ≈ 69 to boots ≈ 79, 8–12 px (4.3–6.4%), medium | 10.7 high |
| Bright fleck left of the right-hand pair | (237, 83), roughly (0.71, 0.44) normalized, **low**. Could be a boot | ball (237.8, 83.0) |

Assuming an 18.3 m centre-circle diameter and negligible yaw, horizontal coverage at the spot is about **48 m** (336 × 18.3 / 129, roughly 46–49 m with ±4 px on span). The circle occupies about 18% of frame height. Perspective varies with depth. The visible pitch area and ball height remain unknown. Do not tune tracking to the fleck.

For camera, align the centre spot with aim, fit width with vertical FOV and distance, then check tilt against both arcs. For graphics, check silhouette and kit contrast at both depths before adjusting player scale. At 1080 px tall the working bands scale to roughly 80–103 and 46–69 px. Measure head to planted sole, excluding shadows and markers. These are composition checks for this view only.

## Original drill · diagonal release

One reproducible starting point for Three.js 0.180.0. All dimensions, camera settings, marker locations, IDs and timing here are design choices. No lens or hidden game parameters were recovered. Use metres, +Y up, +Z toward the near stand, home team 0 attacking +X in H1. Use the ball centre and foot positions in XYZ. Assume a flat pitch, upright 1.8 m markers and zero roll.

```json
{
  "viewport": [336, 188],
  "camera": { "eye": [0.45, 25, 92], "aim": [0.45, 0, -4.5], "verticalFovDeg": 16 },
  "pitch": { "circleRadius": 9.15, "halfWidth": 34 },
  "near": [6.3, 0, 22],
  "far": [-11.5, 0, -15],
  "server": [11, 0, -11],
  "receiver": [20, 0, 1],
  "passStart": [11.5, 0.11, -11],
  "passEnd": [19.5, 0.11, 1],
  "travelTicks": 54
}
```

1. Place four home markers with stable IDs matching the keys above. Frame the server and two depth markers. Freeze the camera for the reset capture. The receiver waits half a metre beyond the target along +X.
2. At 60 Hz release a grounded ball from passStart toward passEnd. Use tick 0 as the first moving sample, tick 54 as the scripted first contact. The straight segment is 14.42 m in 0.90 s, mean 16.02 m/s. For a reference path interpolate linearly by tick / 54. In the engine log actual first movement and first receiver contact separately. Adjust pass impulse and ground drag using elapsed time and miss distance.
3. Repeat with follow enabled. Compare reset, release, halfway and reception at matching aspect. Only reset currently has a reference framing anchor. Compare dynamics only after confirming equivalent events in continuous footage.

## Unobserved dynamics · tunable starting values

All bands below are **untested assumptions**, with zero clip evidence. They are experiments for the named owners, never acceptance thresholds for source similarity.

| Owner and parameter | Initial band | Repeatable measurement |
| --- | --- | --- |
| Camera pan delay | 0.08–0.18 s | Start from rest. Time release to first of three consecutive samples with the spot moving opposite play by ≥1 px total at preview scale. |
| Camera switch zoom | 0–10% wider | Switch from Z −15 to +15 through halfway. Compare peak and initial horizontal coverage at the same world location after recalibration. |
| Physics ground pass | 0.8–1.0 s | Repeat the drill. Count first visible ball displacement through receiver contact, excluding wind-up. |
| Animation cadence and dribble | 3.5–4.5 footfalls/s, 3–5 touches in 2 s | Run straight at steady sprint for 2 s. Count alternating plants and distinct ball contacts separately. Same-foot stride cycles/s are half the step rate. |
| Animation turn | 0.25–0.45 s | Request a 90° turn at speed. Time departure by 10° from the old travel direction to within 10° of the new one. |
| Physics challenge | 0.15–0.35 s | Send a defender across the carrier’s lane. Time first visible lunge to ball contact. Record misses separately. |
| Animation keeper recovery | 0.8–1.5 s | Repeat a low shot to one side. Time first ground landing after dive to an upright balanced ready pose. |

## QA · reserved interval and validation

Reserve [12:30–12:40](https://youtu.be/cgDlmvU2sA4?t=750) **unseen** for final comparison. It did not inform tuning. Its content and suitability are unknown. Lock settings before viewing. If the interval has no comparable continuous play, record no comparison. Never substitute a replay or infer a result from a chapter heading.

With an authorized local copy, inspect actual video stream and frame presentation times, including duplicates and discontinuities. For example, run the following outside the repository.

```sh
ffprobe -v error -select_streams v:0 -show_entries stream=width,height,sample_aspect_ratio,display_aspect_ratio,avg_frame_rate,time_base -of json "$CLIP"
ffprobe -v error -select_streams v:0 -read_intervals '729%+15,750%+15' -show_frames -show_entries frame=best_effort_timestamp_time,duration_time -of csv "$CLIP"
```

Seeking can start at an earlier keyframe. Use actual timestamps, inspect adjacent images at 1× and flag cuts, overlays, slow motion, replays and celebrations. A match clock is insufficient to establish playback speed. For each usable event log the first and last frame times, visible cue, uncertainty of each endpoint and measurement. Refit a ground-plane mapping from at least four non-collinear known markings whenever the view moves. Check a fifth landmark. Skip metric distances if landmarks are insufficient. Project only grounded contact points. For airborne intervals report screen positions only.

Capture the integrated drill at the verified display aspect, align release to release and contact to contact, then compare normalized player heights, pitch span, ball position and elapsed seconds side by side. Keep captures local. Report unmatched events and signed differences separately from the tuning set. **Integrated capture and held-out verification are pending.**

Run `node --test tests/A01.test.mjs` with Node 22. This checks the numerical drill and framing against the supplied manual readings. It cannot verify the video. The JSON block is a reference fixture only. There is no runtime API or asset dependency.
