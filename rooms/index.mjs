import { randomBytes, randomInt } from 'node:crypto';

// Omit 0/O and 1/I/L. Keep the invite separate from both seat credentials.
const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const codePattern = new RegExp(`^[${alphabet}]{6}$`, 'i');
const sides = /** @type {const} */ ([0, 1]);

/** @typedef {0 | 1} Side */
/** @typedef {{nickname: string, connected: boolean, reconnectUntil: number | null}} Player */
/** @typedef {{code: string, seats: [Player | null, Player | null], expiresAt: number | null}} Room */
/** @typedef {{room: Room, tokens: (string | null)[], paired: boolean}} Entry */
/** @typedef {{room: Room, seat: Side, token: string}} Reservation */

/** @param {string} code @param {string} message @returns {never} */
function reject(code, message) {
  throw Object.assign(new Error(message), { code });
}

/** @param {string} input */
function normalize(input) {
  if (typeof input !== 'string') return null;
  const code = input.trim();
  return codePattern.test(code) ? code.toUpperCase() : null;
}

/** @param {string} input */
function nameOf(input) {
  const name = typeof input === 'string' ? input.trim() : '';
  if (!name || name.length > 64 || /\p{Cc}/u.test(name)) {
    reject('INVALID_NICKNAME', 'Enter a nickname of up to 64 characters without control characters.');
  }
  return name;
}

/**
 * Use one directory on the authoritative server event loop. Treat the live room
 * as read-only. Send the token only to its owner and replace it after resume.
 * Deadlines use milliseconds. Call sweep periodically to reclaim idle entries.
 * The directory-wide join ceiling supplements per-source limits at the transport.
 *
 * @param {object} [options]
 * @param {() => number} [options.now] Clock in milliseconds.
 * @param {number} [options.ttlMs] Lifetime of an unpaired room.
 * @param {number} [options.graceMs] Time to reclaim a disconnected seat.
 * @param {number} [options.joinLimit] Maximum join attempts per second.
 */
export function createDirectory({
  now = Date.now, ttlMs = 900_000, graceMs = 45_000, joinLimit = 120,
} = {}) {
  if (typeof now !== 'function' ||
      ![ttlMs, graceMs, joinLimit].every(n => Number.isSafeInteger(n) && n > 0)) {
    reject('INVALID_OPTIONS', 'Supply a clock function and positive integer limits.');
  }

  /** @type {Map<string, Entry>} */
  const rooms = new Map();
  /** @type {Map<string, {entry: Entry, seat: Side}>} */
  const sessions = new Map();
  let windowEnd = -Infinity;
  let attempts = 0;

  /** @param {Entry} entry @param {Side} seat @returns {Reservation} */
  function issue(entry, seat) {
    const token = randomBytes(32).toString('base64url');
    const previous = entry.tokens[seat];
    if (previous) sessions.delete(previous);
    entry.tokens[seat] = token;
    sessions.set(token, { entry, seat });
    return { room: entry.room, seat, token };
  }

  /** @param {Entry} entry @param {Side} seat @param {number} at */
  function release(entry, seat, at) {
    const { room, tokens } = entry;
    const token = tokens[seat];
    if (token) sessions.delete(token);
    tokens[seat] = null;
    room.seats[seat] = null;
    if (!room.seats[0] && !room.seats[1]) {
      rooms.delete(room.code);
    } else {
      // Give the remaining player time to resolve a forfeit or leave.
      room.expiresAt = at + ttlMs;
    }
  }

  /** Apply timeouts before a lookup can admit a late join or resume.
   * @param {Entry} entry @param {number} at
   */
  function expire(entry, at) {
    const { room } = entry;
    for (const seat of sides) {
      const deadline = room.seats[seat]?.reconnectUntil;
      if (deadline != null && deadline <= at) release(entry, seat, deadline);
    }
    if (room.expiresAt !== null && room.expiresAt <= at) {
      if (room.seats[0]) release(entry, 0, at);
      if (room.seats[1]) release(entry, 1, at);
    }
  }

  /** @param {string} code @param {number} at */
  function lookup(code, at) {
    const entry = rooms.get(code);
    if (entry) expire(entry, at);
    return rooms.get(code);
  }

  /** @param {string} token @param {number} at */
  function session(token, at) {
    const active = sessions.get(token);
    if (active) expire(active.entry, at);
    if (!active || !sessions.has(token)) {
      reject('INVALID_TOKEN', 'This seat is unavailable. Request a new invite.');
    }
    return active;
  }

  /** @param {string} nickname @returns {Reservation} */
  function create(nickname) {
    const name = nameOf(nickname);
    const at = now();
    let code;
    do {
      code = '';
      for (let i = 0; i < 6; i++) code += alphabet[randomInt(alphabet.length)];
    } while (rooms.has(code));

    /** @type {Entry} */
    const entry = {
      room: {
        code, expiresAt: at + ttlMs,
        seats: [{ nickname: name, connected: true, reconnectUntil: null }, null],
      },
      tokens: [null, null], paired: false,
    };
    const host = issue(entry, 0);
    rooms.set(code, entry);
    return host;
  }

  /** @param {string} code @param {string} nickname @returns {Reservation} */
  function join(code, nickname) {
    const at = now();
    if (at >= windowEnd) {
      windowEnd = at + 1000;
      attempts = 0;
    }
    if (++attempts > joinLimit) reject('RATE_LIMITED', 'Try joining again in a second.');
    const key = normalize(code);
    if (!key) reject('INVALID_CODE', 'Check the six-character room code.');
    const name = nameOf(nickname);
    // No yield or application callbacks between checking and claiming seat 1.
    const entry = lookup(key, at);
    if (entry?.room.seats[0] && entry.room.seats[1]) {
      reject('ROOM_FULL', 'Both seats are reserved. Ask for a new room.');
    }
    // Never let an invite replace either participant in a previous pairing.
    if (!entry || entry.paired) {
      reject('ROOM_EXPIRED', 'Room unavailable or expired. Ask for a fresh invite.');
    }
    const guest = issue(entry, 1);
    entry.room.seats[1] = { nickname: name, connected: true, reconnectUntil: null };
    entry.room.expiresAt = null;
    entry.paired = true;
    return guest;
  }

  /** @param {string} code @returns {Room | null} */
  function get(code) {
    const key = normalize(code);
    return key ? lookup(key, now())?.room ?? null : null;
  }

  /** @param {string} token */
  function disconnect(token) {
    const at = now();
    const { entry: { room }, seat } = session(token, at);
    const player = room.seats[seat];
    if (player?.connected) {
      player.connected = false;
      player.reconnectUntil = at + graceMs;
    }
    return { room, seat };
  }

  /** @param {string} token @returns {Reservation} */
  function resume(token) {
    const { entry, seat } = session(token, now());
    const player = entry.room.seats[seat];
    if (!player || player.connected) reject('ALREADY_CONNECTED', 'This seat is already connected.');
    const reservation = issue(entry, seat);
    player.connected = true;
    player.reconnectUntil = null;
    return reservation;
  }

  /** @param {string} token */
  function leave(token) {
    const at = now();
    const { entry, seat } = session(token, at);
    release(entry, seat, at);
    return { room: entry.room, seat };
  }

  /** @returns {string[]} Codes removed during this sweep. */
  function sweep() {
    const at = now();
    const expired = [];
    for (const [code, entry] of rooms) {
      expire(entry, at);
      if (!rooms.has(code)) expired.push(code);
    }
    return expired;
  }

  return { create, join, get, disconnect, resume, leave, sweep };
}
