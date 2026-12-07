import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Keepalive, KEEPALIVE_INTERVAL_MS, KEEPALIVE_PING, KEEPALIVE_PONG, KEEPALIVE_TIMEOUT_MS } from '../../src/shared/live/keepalive';
import { parseFrame } from '../../src/shared/live/messages';

/** The keepalive's watchdog (#4649), on a clock the test moves a millisecond at a time. */

let now = 0;
beforeEach(() => {
  now = 0;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.spyOn(performance, 'now').mockImplementation(() => now);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Time passes, and timers fire when they are due. */
function advance(ms: number) {
  for (let i = 0; i < ms; i++) {
    now++;
    vi.advanceTimersByTime(1);
  }
}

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
  it('allows two missed pings and a little over before a socket is taken for dead', () => {
    expect(KEEPALIVE_TIMEOUT_MS).toBeGreaterThan(2 * KEEPALIVE_INTERVAL_MS);
    // Neither is a frame of the protocol: nothing that parses frames ever takes one for one.
    for (const text of [KEEPALIVE_PING, KEEPALIVE_PONG]) {
      expect(parseFrame('host-to-relay', text).ok).toBe(false);
      expect(parseFrame('relay-to-guest', text).ok).toBe(false);
    }
  });

  it('pings on the interval and calls a socket that hears nothing dead once, at the timeout', () => {
    const { log } = watched();
    advance(29);
    expect(log.pings).toBe(0);
    advance(1);
    expect(log.pings).toBe(1);
    advance(30);
    expect(log.pings).toBe(2);
    expect(log.dead).toBe(0);
    advance(10);
    expect(log.dead).toBe(1);
    // Stopped: nothing more is sent or called.
    advance(1000);
    expect(log).toEqual({ pings: 2, dead: 1 });
  });

  it('counts anything heard as alive, however long the socket has been open', () => {
    const { keepalive, log } = watched();
    for (let i = 0; i < 20; i++) {
      advance(50);
      keepalive.heard();
    }
    expect(log.dead).toBe(0);
    expect(log.pings).toBeGreaterThanOrEqual(30);
    advance(70);
    expect(log.dead).toBe(1);
  });

  it('is not taken for dead while what it sends is still leaving, and is once that stops', () => {
    let queued = 10_000;
    const { log } = watched({ buffered: () => queued });
    for (let i = 0; i < 10; i++) {
      advance(30);
      queued -= 500;
    }
    expect(log.dead).toBe(0);
    advance(100);
    expect(log.dead).toBe(1);
  });

  it('checks once against the real silence when its timer fires late, as after the computer slept', () => {
    const { log } = watched();
    // The clock moves on with no timer running (the computer asleep), then the timer due at 30 ms fires.
    now += 500;
    advance(30);
    expect(log.dead).toBe(1);
    expect(log.pings).toBe(0);
  });

  it('does nothing once stopped, and starts only once', () => {
    const { keepalive, log } = watched();
    keepalive.stop();
    keepalive.start();
    advance(1000);
    expect(log).toEqual({ pings: 0, dead: 0 });
  });
});
