/**
 * Create an independent fixed-step clock. Tick numbers start at 1.
 * @param {object} options
 * @param {(dt: number, tick: number) => void} options.step Simulation update, in seconds.
 * @param {(alpha: number, tick: number) => void} [options.render] Interpolate previous to current state.
 * @param {number} [options.hz=60] Simulation ticks per second.
 */
export function createLoop({ step, render, hz = 60 }) {
  if (typeof step !== 'function' || (render !== undefined && typeof render !== 'function')) {
    throw new TypeError('step and optional render must be functions');
  }
  if (!Number.isFinite(hz) || hz <= 0 || !Number.isFinite(1 / hz)) {
    throw new RangeError('hz must be finite and positive');
  }

  const dt = 1 / hz;
  let tick = 0;
  let pending = 0; // Fractional ticks, retained across advances and pauses.
  let lastTime = 0;
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let timer;
  /** @type {number | undefined} */
  let frame;

  /** @param {number} seconds */
  function simulate(seconds) {
    const total = pending + seconds * hz;
    // Allow for roundoff when a sequence of fractional frames lands on a tick.
    const count = Math.floor(total + 1e-10);
    if (!Number.isSafeInteger(tick + count)) {
      throw new RangeError('tick counter would exceed safe integer range');
    }
    pending = Math.max(0, total - count);
    const activeTimer = timer;
    for (let i = 0; i < count; i++) {
      step(dt, ++tick);
      if (timer !== activeTimer) break;
    }
  }

  /**
   * Supply elapsed time manually and render once, even for a partial tick.
   * @param {number} seconds
   * @returns {number} Cumulative simulated ticks.
   */
  function advance(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) {
      throw new RangeError('seconds must be finite and non-negative');
    }
    simulate(seconds);
    render?.(pending, tick);
    return tick;
  }

  // Both wakeups sample the same clock. A frame can finish a due tick before
  // drawing, and the timer keeps simulation moving when no frames arrive.
  function sync() {
    const now = performance.now();
    const seconds = (now - lastTime) / 1000;
    lastTime = now;
    simulate(seconds);
  }

  function draw() {
    const activeTimer = timer;
    sync();
    if (timer !== activeTimer) return;
    render?.(pending, tick);
    if (timer === activeTimer) frame = requestAnimationFrame(draw);
  }

  function start() {
    if (timer !== undefined) return;
    lastTime = performance.now();
    const useFrames = render && typeof requestAnimationFrame === 'function';
    timer = setInterval(() => {
      sync();
      if (!useFrames && timer !== undefined) render?.(pending, tick);
    }, 1000 * dt);
    if (useFrames) frame = requestAnimationFrame(draw);
  }

  function stop() {
    if (timer !== undefined) clearInterval(timer);
    if (frame !== undefined) cancelAnimationFrame(frame);
    timer = frame = undefined;
  }

  return { start, stop, advance };
}
