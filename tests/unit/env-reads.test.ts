import { describe, expect, it } from 'vitest';
import { readInFlight } from '../../src/renderer/src/panels/env-reads';

describe('readInFlight (#4242)', () => {
  const flight = { sig: 'host\na\nb\nconn', n: 3, at: 1000 };
  const now = 2000;

  it('joins a read of the same target and connection still on its way', () => {
    expect(readInFlight(flight, 3, 'host\na\nb\nconn', now)).toBe(true);
  });

  it('starts a read when none is on its way, e.g. after the earlier one finished', () => {
    expect(readInFlight(null, 3, 'host\na\nb\nconn', now)).toBe(false);
  });

  it('starts a read when a variable was set or the target changed since (the read was overtaken)', () => {
    expect(readInFlight(flight, 4, 'host\na\nb\nconn', now)).toBe(false);
  });

  it('starts a read when the one on its way has run past the join window (a host that stopped answering)', () => {
    expect(readInFlight(flight, 3, 'host\na\nb\nconn', 1000 + 30_000)).toBe(false);
  });

  it('starts a read for another connection, review kind or target', () => {
    expect(readInFlight(flight, 3, 'host\na\nb\nother', now)).toBe(false);
    expect(readInFlight(flight, 3, 'local\na\nb\nconn', now)).toBe(false);
    expect(readInFlight(flight, 3, 'host\nz\nb\nconn', now)).toBe(false);
  });
});
