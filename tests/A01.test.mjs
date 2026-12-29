import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const notes = readFileSync(new URL('../reference/README.md', import.meta.url), 'utf8');
const fixture = JSON.parse(notes.match(/```json\s+([\s\S]*?)```/)[1]);
const { camera, pitch, near, far, passStart, passEnd, travelTicks } = fixture;
const [width, height] = fixture.viewport;
const [eyeX, eyeY, eyeZ] = camera.eye;
const tilt = Math.atan2(eyeY - camera.aim[1], eyeZ - camera.aim[2]);
const c = Math.cos(tilt);
const s = Math.sin(tilt);
const focal = height / (2 * Math.tan(camera.verticalFovDeg * Math.PI / 360));

/** Project an XYZ point into preview pixels for the drill's zero-yaw camera.
 * @param {number[]} point
 */
function project([x, y, z]) {
  const depth = c * (eyeZ - z) + s * (eyeY - y);
  assert.ok(depth > 0);
  return [
    width / 2 + focal * (x - eyeX) / depth,
    height / 2 + focal * (c * (eyeY - y) - s * (eyeZ - z)) / depth,
  ];
}

/** @param {number} value @param {number} min @param {number} max */
function inBand(value, min, max) {
  assert.ok(value >= min && value <= max, `${value} outside [${min}, ${max}]`);
}

test('midfield reset agrees with the 729900 preview landmarks within reading error', () => {
  assert.deepEqual(fixture.viewport, [336, 188]);
  assert.equal(eyeX, camera.aim[0]);
  const r = pitch.circleRadius;
  const [x, y] = project([0, 0, 0]);
  inBand(x, 163, 167);
  inBand(y, 100, 104);
  const left = project([-r, 0, 0])[0];
  const right = project([r, 0, 0])[0];
  inBand(left, 98, 102);
  inBand(right, 227, 231);
  inBand(width * 2 * r / (right - left), 46, 49);
  inBand(project([0, 0, -r])[1], 85, 89);
  inBand(project([0, 0, r])[1], 119, 123);
  inBand(project([0, 0, -pitch.halfWidth])[1], 52, 56);
});

test('both upright depth markers fit the measured silhouette bands', () => {
  for (const [feet, x, y, min, max] of [[near, 222, 154, 14, 18], [far, 94, 79, 8, 12]]) {
    const [u, v] = project(feet);
    const head = project([feet[0], feet[1] + 1.8, feet[2]]);
    inBand(u, x - 2, x + 2);
    inBand(v, y - 2, y + 2);
    inBand(v - head[1], min, max);
  }
});

test('original ground pass stays visible through the scheduled 60 Hz reception', () => {
  assert.equal(travelTicks / 60, 0.9);
  const delta = passEnd.map((n, i) => n - passStart[i]);
  inBand(Math.hypot(...delta), 14.415, 14.425);
  inBand(Math.hypot(...delta) * 60 / travelTicks, 16.015, 16.025);
  assert.deepEqual(passStart, [fixture.server[0] + 0.5, 0.11, fixture.server[2]]);
  assert.deepEqual(passEnd, [fixture.receiver[0] - 0.5, 0.11, fixture.receiver[2]]);
  for (let tick = 0; tick <= travelTicks; tick++) {
    const point = passStart.map((n, i) => n + delta[i] * tick / travelTicks);
    const [x, y] = project(point);
    assert.equal(point[1], 0.11);
    inBand(x, 0, width - 1);
    inBand(y, 0, height - 1);
  }
});
