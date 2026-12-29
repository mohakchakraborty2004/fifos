# FIFOS runtime

From the repository root with Node 22, run the tests and headless example.

```sh
node --test tests/A02.test.mjs
node runtime/headless.mjs
```

The example prints ticks 60 and 120 at simulation seconds 1 and 2, then exits.
The loop and tests need no packages.

## Browser demo

Serve the repository root over HTTP, for example with
`python3 -m http.server 8022 --bind 127.0.0.1`. Open
[the clock demo](http://127.0.0.1:8022/runtime/demo.html).
Choose **Pause rendering**. Ticks keep advancing while the ball and frame
count freeze. Resume to sample the current simulation state.

The page uses a local import map for `three@0.180.0` from the integration
install at `node_modules/three/build/three.module.js`. If Three.js or WebGL 2
is unavailable, a DOM marker shows the same motion. To try the WebGL path
on a bare checkout without changing the repo, serve a temporary directory
instead (POSIX shell).

```sh
demo=$(mktemp -d)
npm install --prefix "$demo" --no-save --no-package-lock --ignore-scripts three@0.180.0
ln -s "$PWD/runtime" "$demo/runtime"
python3 -m http.server 8022 --bind 127.0.0.1 --directory "$demo"
```

## Integration

Import `createLoop` from `./runtime/index.mjs`. Each instance owns its clock.

- `createLoop({ step, render, hz = 60 })` takes synchronous callbacks.
  `step(dt, tick)` receives a constant `1 / hz` seconds and a one-based tick.
  Store the previous and current simulation state here.
- Optional `render(alpha, tick)` receives the fraction in `[0, 1)` between
  ticks and the latest completed tick (initially zero). Interpolate with
  `previous + (current - previous) * alpha`. Keep game logic in `step`.
- `start()` uses a monotonic clock and a timer. Browser frames also sample
  that clock before drawing. Without animation frames, Node can render on
  timer wakeups. `stop()` cancels scheduling and retains tick and fractional
  progress. Repeated starts or stops are safe.
- For manual driving, leave the loop stopped. `advance(seconds)` adds
  nonnegative elapsed time, runs all due steps, renders once if supplied,
  and returns the cumulative tick count. For example, `advance(2)` on a
  fresh default clock returns 120.

The clock catches up elapsed time after scheduling delays. Stop it explicitly
if suspended time should be excluded. The demo motion is a timing probe.
Game physics, input, networking and the root client remain with integration.
