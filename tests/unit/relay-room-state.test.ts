import { describe, expect, it } from 'vitest';
import { nextDeadline, releaseVanished, type GuestRecord, type RoomSnapshot } from '../../relay/src/room-state';

/** The relay's room bookkeeping on its own: what is due when, and how a room read back after a restart is squared with its sockets. */

const T = 1_000_000;

function room(patch: Partial<RoomSnapshot> = {}, guests: GuestRecord[] = []): RoomSnapshot {
  return {
    roomId: 'abcdefghijkmnpqrstuvwxyz',
    publicKey: 'k',
    projectName: 'Site',
    startedAt: T,
    expiresAt: T + 60_000,
    locked: false,
    hostConnectionId: 'host',
    hostGraceMs: 30_000,
    hostGraceUntil: null,
    hostPage: null,
    guests,
    ...patch
  };
}
const away = { hostConnectionId: null, hostGraceUntil: T + 30_000 };
const droppedGuest: GuestRecord = {
  guestId: 'g1',
  displayName: 'Ann',
  status: 'pending',
  connectionId: null,
  reconnectUntil: T + 5_000,
  resumeToken: 'r'.repeat(43)
};
const admitted = (connectionId: string | null): GuestRecord => ({
  guestId: 'g2',
  displayName: 'Bea',
  status: 'admitted',
  role: 'viewer',
  guestExpiresAt: T + 20_000,
  grantVersion: 1,
  ticket: null,
  ticketUntil: null,
  colorSlot: 0,
  connectionId,
  reconnectUntil: null,
  resumeToken: 's'.repeat(43)
});

describe('deadlines', () => {
  it('takes the earliest of the session’s end, the host’s grace, guests’ access and kept places, and handshakes', () => {
    expect(nextDeadline(room(), [])).toBe(T + 60_000);
    expect(nextDeadline(room({}, [admitted('c')]), [])).toBe(T + 20_000);
    expect(nextDeadline(room(away, [admitted('c')]), [])).toBe(T + 20_000);
    expect(nextDeadline(room({ ...away, hostGraceUntil: T + 15_000 }, [admitted('c')]), [])).toBe(T + 15_000);
    expect(nextDeadline(room({}, [admitted('c'), droppedGuest]), [])).toBe(T + 5_000);
    expect(nextDeadline(room(), [T + 2_000])).toBe(T + 2_000);
    // A present host's old grace is not a deadline.
    expect(nextDeadline(room({ hostGraceUntil: T + 1 }), [])).toBe(T + 60_000);
    expect(nextDeadline(null, [])).toBeNull();
  });
});

describe('a room read back after a restart', () => {
  const now = T + 10_000;

  it('takes whoever was on a connection that is no longer open as away from now: the host with the room’s own grace, guests with a kept place', () => {
    // The room's own grace, whatever the relay's setting is now.
    const restored = room({ hostGraceMs: 7_000 }, [admitted('gone')]);
    expect(releaseVanished(restored, () => false, now, 4_000)).toEqual({ changed: true, host: true });
    expect(restored).toMatchObject({ hostConnectionId: null, hostGraceUntil: now + 7_000 });
    expect(restored.guests[0]).toMatchObject({ connectionId: null, reconnectUntil: now + 4_000, status: 'admitted', grantVersion: 1 });
    // What a restart deals with as a whole: a deadline already passed due on top is the alarm's to apply.
    expect(nextDeadline(restored, [])).toBe(now + 4_000);
  });

  it('leaves alone connections still open, and grace already running', () => {
    const hibernated = room({}, [admitted('open')]);
    expect(releaseVanished(hibernated, (id) => id === 'host' || id === 'open', now, 4_000)).toEqual({ changed: false, host: false });
    expect(hibernated).toEqual(room({}, [admitted('open')]));

    const alreadyAway = room(away, [droppedGuest, admitted('open')]);
    expect(releaseVanished(alreadyAway, (id) => id === 'open', now, 4_000)).toEqual({ changed: false, host: false });
    expect(alreadyAway).toMatchObject({ hostGraceUntil: T + 30_000, guests: [{ reconnectUntil: T + 5_000 }, { connectionId: 'open' }] });
  });

  it('releases a guest whose connection is gone while the host’s is still open', () => {
    const restored = room({}, [admitted('gone')]);
    expect(releaseVanished(restored, (id) => id === 'host', now, 4_000)).toEqual({ changed: true, host: false });
    expect(restored).toMatchObject({
      hostConnectionId: 'host',
      hostGraceUntil: null,
      guests: [{ connectionId: null, reconnectUntil: now + 4_000 }]
    });
  });
});
