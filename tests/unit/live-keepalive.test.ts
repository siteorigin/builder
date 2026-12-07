import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Keepalive,
  KEEPALIVE_INTERVAL_MS,
  KEEPALIVE_PING,
  KEEPALIVE_PONG,
  KEEPALIVE_RELAY_TIMEOUT_MS,
  KEEPALIVE_TIMEOUT_MS
} from '../../src/shared/live/keepalive';
import { parseFrame } from '../../src/shared/live/messages';

/**
 * The keepalive's watchdog (#4649), on clocks the test moves a millisecond at a time: the monotonic clock and the wall
 * clock move together unless a test moves one alone.
 */

let now = 0;
let wall = 1_000_000;
beforeEach(() => {
  now = 0;
  wall = 1_000_000;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.spyOn(Date, 'now').mockImplementation(() => wall);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Time passes, and timers fire when they are due. */
function advance(ms: number) {
  for (let i = 0; i < ms; i++) {
    now++;
    wall++;
    vi.advanceTimersByTime(1);
  }
}

/** Interval 30, timeout 70: a ping sent once the socket is quiet past the timeout has 10 to be answered. */
function watched(options: { buffered?: () => number } = {}) {
  const log = { pings: 0, dead: 0 };
  const keepalive = new Keepalive({
    ping: () => void log.pings++,
    dead: () => void log.dead++,
    intervalMs: 30,
    timeoutMs: 70,
    ...options
  });
  keepalive.start();
  return { keepalive, log };
}

describe('the keepalive', () => {
  it('pings every 30 s; a host or guest gives up after 70 s of silence, the relay after one ping more', () => {
    expect(KEEPALIVE_INTERVAL_MS).toBe(30_000);
    expect(KEEPALIVE_TIMEOUT_MS).toBe(70_000);
    expect(KEEPALIVE_RELAY_TIMEOUT_MS).toBe(100_000);
    // Neither is a frame of the protocol: nothing that parses frames ever takes one for one.
    for (const text of [KEEPALIVE_PING, KEEPALIVE_PONG]) {
      expect(parseFrame('host-to-relay', text).ok).toBe(false);
      expect(parseFrame('relay-to-guest', text).ok).toBe(false);
    }
  });

  it('pings on the interval and calls a socket that hears nothing dead once, at the timeout', () => {
    const { keepalive, log } = watched();
    advance(29);
    expect(log.pings).toBe(0);
    advance(1);
    expect(log.pings).toBe(1);
    advance(30);
    expect(log.pings).toBe(2);
    advance(9);
    expect(log.dead).toBe(0);
    advance(1);
    expect(log.dead).toBe(1);
    // Stopped for good: no timer left, and starting again does nothing.
    expect(vi.getTimerCount()).toBe(0);
    keepalive.start();
    advance(1000);
    expect(log).toEqual({ pings: 2, dead: 1 });
  });

  it('counts anything heard as alive, from the moment it is heard', () => {
    const { keepalive, log } = watched();
    for (let i = 0; i < 20; i++) {
      advance(50);
      keepalive.heard();
    }
    expect(log.dead).toBe(0);
    expect(log.pings).toBeGreaterThanOrEqual(30);
    advance(69);
    expect(log.dead).toBe(0);
    advance(1);
    expect(log.dead).toBe(1);
  });

  it('keeps a socket whose queue is going down, never past twice the timeout without a word', () => {
    let queued = 1_000_000;
    const { log } = watched({ buffered: () => queued });
    // Draining all along: alive until the cap, then dead once a ping has gone unanswered.
    for (let i = 0; i < 4; i++) {
      advance(30);
      queued -= 1000;
    }
    expect(log.dead).toBe(0);
    for (let i = 0; i < 2; i++) {
      advance(10);
      queued -= 1000;
    }
    expect(log.dead).toBe(1);
  });

  it('does not count a queue that is growing, nor one that has stopped moving', () => {
    let queued = 0;
    const { log } = watched({ buffered: () => queued });
    for (let i = 0; i < 7; i++) {
      advance(10);
      queued += 1000;
    }
    expect(log.dead).toBe(1);
  });

  it('gives a timer that fires late a ping and its time to be answered, as after the computer slept', () => {
    const { keepalive, log } = watched();
    // The clocks move on with no timer running, then the timer due at 30 fires: it pings rather than giving up.
    now += 500;
    wall += 500;
    advance(30);
    expect(log).toEqual({ pings: 1, dead: 0 });
    // Answered: alive.
    keepalive.heard();
    advance(60);
    expect(log.dead).toBe(0);
    // Late again, with a ping sent before it unanswered: that one does not decide, a fresh one does.
    now += 500;
    wall += 500;
    const pings = log.pings;
    advance(10);
    expect(log).toEqual({ pings: pings + 1, dead: 0 });
    advance(9);
    expect(log.dead).toBe(0);
    advance(1);
    expect(log.dead).toBe(1);
  });

  it('hears an answer that was waiting while the process stalled, past an earlier ping’s time', () => {
    const { keepalive, log } = watched();
    advance(60);
    expect(log.pings).toBe(2);
    // The process stalls from 60 to 79, the pong waiting to be read; the timer due at 70 runs first, at 79.
    now += 19;
    wall += 19;
    advance(10);
    expect(log).toEqual({ pings: 3, dead: 0 });
    keepalive.heard();
    advance(60);
    expect(log.dead).toBe(0);
  });

  it('counts time the monotonic clock missed, as a Linux computer’s while it slept', () => {
    const { log } = watched();
    wall += 500;
    advance(30);
    expect(log).toEqual({ pings: 1, dead: 0 });
    advance(9);
    expect(log.dead).toBe(0);
    advance(1);
    expect(log.dead).toBe(1);
  });

  it('is not fooled by the wall clock going back', () => {
    const { log } = watched();
    advance(20);
    wall -= 10_000;
    advance(49);
    expect(log.dead).toBe(0);
    advance(1);
    expect(log.dead).toBe(1);
  });

  it('does nothing once stopped, and starts only once', () => {
    const { keepalive, log } = watched();
    keepalive.stop();
    expect(vi.getTimerCount()).toBe(0);
    keepalive.start();
    advance(1000);
    expect(log).toEqual({ pings: 0, dead: 0 });
  });
});
