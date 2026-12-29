import test from 'node:test';
import assert from 'node:assert/strict';
import { createDirectory } from '../rooms/index.mjs';

function fixture() {
  let time = 0;
  const directory = createDirectory({ now: () => time });
  const host = directory.create('  Alex  ');
  const { room } = host;
  return { directory, host, room, advance: (/** @type {number} */ ms) => { time += ms; } };
}

test('two competing joins claim exactly one guest seat in the same turn', async () => {
  const { directory, host, room } = fixture();
  assert.match(room.code, /^[A-HJ-KM-NP-Z2-9]{6}$/);
  assert.equal(host.seat, 0);
  assert.equal(room.seats[0]?.nickname, 'Alex');
  assert.equal(room.seats[1], null);
  const invite = '  ' + room.code.toLowerCase() + '  ';
  assert.equal(directory.get(invite), room);

  const attempts = ['Bea', 'Cam'].map(name =>
    Promise.resolve().then(() => directory.join(invite, name)));
  const results = await Promise.allSettled(attempts);
  const winners = results.filter(result => result.status === 'fulfilled');
  assert.equal(winners.length, 1);
  const guest = winners[0].value;
  assert.equal(guest.seat, 1);
  assert.equal(guest.room, room);
  const loser = results.find(result => result.status === 'rejected');
  assert.ok(loser?.reason instanceof Error && 'code' in loser.reason);
  assert.equal(loser.reason.code, 'ROOM_FULL');
  assert.deepEqual(room.seats.map(s => s?.nickname), ['Alex', 'Bea']);
  assert.ok(room.seats.every(s => s?.connected));
  assert.notEqual(host.token, guest.token);
  for (const token of [host.token, guest.token]) {
    assert.ok(token);
    assert.ok(!JSON.stringify(room).includes(token));
  }
});

test('bad codes and invalid nicknames leave the guest slot available', () => {
  const { directory, room } = fixture();
  for (const code of [' ', '0O1ILX', 'ABC1234', 'ABC XY', 'ABCDß']) {
    assert.equal(directory.get(code), null);
    assert.throws(() => directory.join(code, 'Bea'), { code: 'INVALID_CODE' });
  }
  assert.throws(() => directory.create('  '), { code: 'INVALID_NICKNAME' });
  assert.throws(() => directory.join(room.code, 'A\nB'), { code: 'INVALID_NICKNAME' });
  assert.equal(directory.join(room.code, 'Bea').seat, 1);
});

test('a late join fails at the waiting deadline even before sweep', () => {
  const { directory, host, room, advance } = fixture();
  advance(900_000);
  assert.throws(() => directory.join(room.code, 'Late'), { code: 'ROOM_EXPIRED' });
  assert.equal(directory.get(room.code), null);
  assert.throws(() => directory.resume(host.token), { code: 'INVALID_TOKEN' });
});

test('sweep removes idle rooms and preserves paired rooms beyond the waiting TTL', () => {
  const { directory, room, advance } = fixture();
  const idle = directory.create('Unpaired');
  assert.notEqual(room.code, idle.room.code);
  advance(899_999);
  directory.join(room.code, 'Bea');
  advance(1);
  assert.deepEqual(directory.sweep(), [idle.room.code]);
  assert.deepEqual(directory.sweep(), []);
  assert.throws(() => directory.join(idle.room.code, 'Late'), { code: 'ROOM_EXPIRED' });
  assert.equal(directory.get(room.code), room);
  assert.equal(room.expiresAt, null);
});

test('disconnect reserves the seat and resume rotates the private credential', () => {
  const { directory, room, advance } = fixture();
  const guest = directory.join(room.code, 'Bea');
  assert.throws(() => directory.resume(guest.token), { code: 'ALREADY_CONNECTED' });
  assert.deepEqual(directory.disconnect(guest.token), { room, seat: 1 });
  assert.equal(room.seats[1]?.connected, false);
  assert.throws(() => directory.join(room.code, 'Cam'), { code: 'ROOM_FULL' });
  assert.throws(() => directory.resume(room.code), { code: 'INVALID_TOKEN' });
  advance(44_999);
  directory.disconnect(guest.token);
  assert.equal(room.seats[1]?.reconnectUntil, 45_000);
  const resumed = directory.resume(guest.token);
  assert.equal(resumed.room, room);
  assert.equal(resumed.seat, 1);
  assert.notEqual(resumed.token, guest.token);
  assert.throws(() => directory.leave(guest.token), { code: 'INVALID_TOKEN' });
  advance(1);
  directory.sweep();
  assert.deepEqual(room.seats[1], { nickname: 'Bea', connected: true, reconnectUntil: null });
});

test('a timed-out seat cannot be reclaimed by token or invite during forfeit resolution', () => {
  const { directory, host, room, advance } = fixture();
  const guest = directory.join(room.code, 'Bea');
  directory.disconnect(host.token);
  advance(45_000);
  assert.throws(() => directory.resume(host.token), { code: 'INVALID_TOKEN' });
  assert.equal(room.seats[0], null);
  assert.equal(room.seats[1]?.connected, true);
  assert.throws(() => directory.join(room.code, 'Cam'), { code: 'ROOM_EXPIRED' });
  assert.deepEqual(directory.leave(guest.token), { room, seat: 1 });
  assert.equal(directory.get(room.code), null);
});

test('both disconnected seats expire independently and the last timeout deletes the room', () => {
  const { directory, host, room, advance } = fixture();
  const guest = directory.join(room.code, 'Bea');
  directory.disconnect(guest.token);
  advance(500);
  directory.disconnect(host.token);
  advance(44_500);
  assert.deepEqual(directory.sweep(), []);
  assert.equal(room.seats[1], null);
  assert.equal(room.seats[0]?.connected, false);
  advance(500);
  assert.deepEqual(directory.sweep(), [room.code]);
  assert.equal(directory.get(room.code), null);
});

test('confirmed cancellation invalidates the invite and token immediately', () => {
  const { directory, host, room } = fixture();
  directory.leave(host.token);
  assert.equal(directory.get(room.code), null);
  assert.throws(() => directory.join(room.code, 'Bea'), { code: 'ROOM_EXPIRED' });
  assert.throws(() => directory.resume(host.token), { code: 'INVALID_TOKEN' });
});

test('intentional guest departure closes admission and bounds the remaining room lifetime', () => {
  let time = 0;
  const directory = createDirectory({ now: () => time, ttlMs: 2000 });
  const host = directory.create('Alex');
  const { code } = host.room;
  const guest = directory.join(code, 'Bea');
  time += 5000;
  directory.leave(guest.token);
  assert.throws(() => directory.resume(guest.token), { code: 'INVALID_TOKEN' });
  assert.throws(() => directory.join(code, 'Cam'), { code: 'ROOM_EXPIRED' });
  assert.equal(directory.get(code)?.expiresAt, 7000);
  time += 2000;
  assert.deepEqual(directory.sweep(), [code]);
  assert.throws(() => directory.disconnect(host.token), { code: 'INVALID_TOKEN' });
});

test('join attempts are bounded and the limit resets after one second', () => {
  let time = 0;
  const directory = createDirectory({ now: () => time, joinLimit: 1 });
  const { room } = directory.create('Alex');
  assert.throws(() => directory.join('?', 'Bea'), { code: 'INVALID_CODE' });
  assert.throws(() => directory.join(room.code, 'Bea'), { code: 'RATE_LIMITED' });
  time += 1000;
  assert.equal(directory.join(room.code, 'Bea').seat, 1);
});
