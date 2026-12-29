import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createLoop } from '../runtime/index.mjs';

test('same tick sequence at 24, 60 and 144 fps and without a renderer', () => {
  const ticks = Array.from({ length: 120 }, (_, i) => i + 1);
  for (const fps of [0, 24, 60, 144]) {
    const seen = [];
    let frames = 0;
    const loop = createLoop({
      step(dt, tick) {
        assert.equal(dt, 1 / 60);
        seen.push(tick);
      },
      render: fps ? (alpha, tick) => {
        assert.ok(alpha >= 0 && alpha < 1);
        assert.equal(tick, seen.length);
        frames++;
      } : undefined,
    });
    if (fps) {
      for (let i = 0; i < fps * 2; i++) loop.advance(1 / fps);
    } else {
      assert.equal(loop.advance(2), 120);
    }
    assert.deepEqual(seen, ticks);
    assert.equal(frames, fps * 2);
  }
});

test('fractional ticks carry forward, including across long frames', () => {
  const events = [];
  const loop = createLoop({
    hz: 4,
    step: (dt, tick) => events.push(['step', dt, tick]),
    render: (alpha, tick) => events.push(['render', alpha, tick]),
  });
  assert.equal(loop.advance(0.125), 0);
  assert.equal(loop.advance(0.5), 2);
  assert.equal(loop.advance(0.125), 3);
  assert.deepEqual(events, [
    ['render', 0.5, 0],
    ['step', 0.25, 1], ['step', 0.25, 2], ['render', 0.5, 2],
    ['step', 0.25, 3], ['render', 0, 3],
  ]);
});

test('invalid input cannot corrupt the accumulator', () => {
  const step = () => {};
  assert.throws(() => createLoop({}), TypeError);
  assert.throws(() => createLoop({ step, render: 1 }), TypeError);
  const loop = createLoop({ step });
  loop.advance(1 / 120);
  for (const value of [-1, Infinity, NaN, '60']) {
    assert.throws(() => createLoop({ step, hz: value }), RangeError);
    assert.throws(() => loop.advance(value), RangeError);
  }
  assert.throws(() => createLoop({ step, hz: 0 }), RangeError);
  assert.equal(loop.advance(1 / 120), 1);
});

test('headless demo runs the real clock and exits on tick 120', { timeout: 6000 }, async () => {
  const path = fileURLToPath(new URL('../runtime/headless.mjs', import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [path], { timeout: 5000 });
  assert.equal(stdout, 'tick=60 seconds=1\ntick=120 seconds=2\n');
});

test('automatic steps continue without frames and exclude stopped time', t => {
  let now = 0;
  let wake;
  let draw;
  const ticks = [];
  const frames = [];
  t.mock.method(performance, 'now', () => now);
  const schedule = t.mock.method(globalThis, 'setInterval', fn => {
    wake = fn;
    return 1;
  });
  const clear = t.mock.method(globalThis, 'clearInterval', () => {});
  // Node 22 has no animation frame API. Hold requests until explicitly drawn.
  globalThis.requestAnimationFrame = fn => {
    draw = fn;
    return 0;
  };
  globalThis.cancelAnimationFrame = () => { draw = undefined; };
  t.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });

  const loop = createLoop({
    step: (_, tick) => ticks.push(tick),
    render: (alpha, tick) => frames.push([alpha, tick]),
  });
  loop.start();
  loop.start();
  assert.equal(schedule.mock.callCount(), 1);
  now = 75;
  wake();
  assert.deepEqual(ticks, [1, 2, 3, 4]);
  assert.deepEqual(frames, []);
  draw();
  assert.deepEqual(frames, [[0.5, 4]]);
  loop.stop();
  loop.stop();
  assert.equal(clear.mock.callCount(), 1);
  assert.equal(draw, undefined);

  now += 1000;
  loop.start();
  now += 25;
  draw();
  wake();
  loop.stop();
  assert.deepEqual(ticks, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(frames.at(-1), [0, 6]);
});
