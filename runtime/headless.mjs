import { createLoop } from './index.mjs';

// Run two seconds on the real-time clock with no renderer or DOM.
const loop = createLoop({
  step(dt, tick) {
    if (tick % 60 === 0) console.log(`tick=${tick} seconds=${tick * dt}`);
    if (tick === 120) loop.stop();
  },
});

loop.start();
