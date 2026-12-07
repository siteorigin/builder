import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LIVE_CLOSE_CODES } from '../../src/shared/live/close-codes';
import { KEEPALIVE_PING } from '../../src/shared/live/keepalive';
import { LIVE_PROTOCOL_VERSION } from '../../src/shared/live/limits';
import { admitGuest, joinGuest, openRoom, reconnectHost, startRelay, type Relay } from './relay-harness';

/**
 * The relay's end of the keepalive (#4649): it answers the ping without waking the room, and closes an established
 * socket that says nothing at all for the timeout, keeping its place for its grace, as if it had dropped.
 */

const SILENCE_MS = 1500;
let relay: Relay;
beforeAll(async () => {
  relay = await startRelay({ KEEPALIVE_TIMEOUT_MS: String(SILENCE_MS), HANDSHAKE_TIMEOUT_MS: '3000' });
}, 60_000);
afterAll(() => relay?.dispose());

/** Ping as a live host or guest does, faster than the timeout, until stopped. */
function pinging(peer: { sendRaw(data: string): void }): () => void {
  const timer = setInterval(() => peer.sendRaw(KEEPALIVE_PING), 250);
  return () => clearInterval(timer);
}
const PONG = 'keepalive:pong' as never;

describe('the keepalive', () => {
  it('answers the exact ping with the pong, awake or hibernating, and reads anything else as a frame', async () => {
    const room = await openRoom(relay);
    room.host.sendRaw(KEEPALIVE_PING);
    await room.host.next(PONG);
    await relay.hibernate(room.roomId);
    room.host.sendRaw(KEEPALIVE_PING);
    await room.host.next(PONG);
    // Only that text: the same ping spelt any other way is a frame, and not one the protocol has.
    room.host.sendRaw(KEEPALIVE_PING.replace(':', ': '));
    expect(await room.host.next('protocol:error')).toMatchObject({ type: 'protocol:error' });
    expect(room.host.has(PONG)).toBe(false);
    room.host.close();
  });

  it('answers a socket still setting up, which must still finish setting up in time', async () => {
    const room = await openRoom(relay);
    const stop = pinging(room.host);
    const idle = await relay.socket(`/s/${room.roomId}/ws`);
    idle.sendRaw(KEEPALIVE_PING);
    await idle.next(PONG);
    expect((await idle.closed(10_000)).code).toBe(LIVE_CLOSE_CODES.HANDSHAKE_TIMEOUT);
    stop();
    room.host.close();
  });

  it('counts a socket’s frames as it counts its pings, before and after the room hibernates', async () => {
    const room = await openRoom(relay);
    const stopHost = pinging(room.host);
    const ann = await joinGuest(relay, room.roomId);
    await admitGuest(room.host, ann, 'collaborator');
    const at = (x: number) => ({ pageId: 'pg_home', viewportWidth: 1280 + x, selection: null, previewPath: '/' });
    for (let i = 0; i < 16; i++) {
      await new Promise((r) => setTimeout(r, 250));
      ann.guest.send('guest-to-relay', { type: 'presence:update', presence: at(i) });
      if (i === 8) await relay.hibernate(room.roomId);
    }
    // Four seconds of frames and never a ping: still in the room.
    expect(ann.guest.closeEvent).toBeNull();
    stopHost();
    room.host.close();
    ann.guest.close();
  });

  it('closes a guest that falls silent, keeps its place for its grace, and lets it back with its token', async () => {
    const room = await openRoom(relay);
    const stopHost = pinging(room.host);
    const ann = await joinGuest(relay, room.roomId);
    await admitGuest(room.host, ann, 'collaborator');
    // Her socket stays open, but nothing more comes from it.
    expect((await ann.guest.closed(SILENCE_MS * 5)).code).toBe(LIVE_CLOSE_CODES.UNRESPONSIVE);
    // The host hears she is away, not gone.
    let her;
    do her = (await room.host.next('room:roster')).participants.find((p) => p.guestId === ann.guestId);
    while (her?.status !== 'admitted' || her.connected);
    expect(her).toMatchObject({ status: 'admitted', connected: false });
    const back = await relay.socket<'relay-to-guest', 'guest-to-relay'>(`/s/${room.roomId}/ws`);
    back.send('guest-to-relay', { type: 'guest:join', version: LIVE_PROTOCOL_VERSION, displayName: 'Ann', resumeToken: ann.resumeToken });
    expect(await back.next('guest:status')).toMatchObject({ status: 'admitted', guestId: ann.guestId, role: 'collaborator' });
    // The host, pinging all along, was never taken for silent.
    expect(room.host.closeEvent).toBeNull();
    stopHost();
    room.host.close();
    back.close();
  });

  it('releases a host that falls silent for its grace, and the host takes the room back with its key', async () => {
    const room = await openRoom(relay);
    const ann = await joinGuest(relay, room.roomId);
    await admitGuest(room.host, ann);
    const stopAnn = pinging(ann.guest);
    expect((await room.host.closed(SILENCE_MS * 5)).code).toBe(LIVE_CLOSE_CODES.UNRESPONSIVE);
    while ((await ann.guest.next('host:availability')).connected);
    const { host, ready } = await reconnectHost(relay, room.roomId, room.keys);
    expect(ready.roomId).toBe(room.roomId);
    while (!(await ann.guest.next('host:availability')).connected);
    // The guest, pinging all along, kept its place throughout.
    expect(ann.guest.closeEvent).toBeNull();
    stopAnn();
    host.close();
    ann.guest.close();
  });
});
