import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiEvent, ChatMessage, LiveElementLock, LiveHostState, LiveJoinRequest, LivePresence, LiveRun } from '../../src/shared/api';
import type { RunDelegation } from '../../src/agent/orchestrator';
import { LIVE_AI_SETUP_PROBLEM, type LiveAiAnswerValue, type LiveAiContext } from '../../src/shared/live/ai';
import { LIVE_CLOSE_CODES } from '../../src/shared/live/close-codes';
import { KEEPALIVE_PONG } from '../../src/shared/live/keepalive';
import { newNonce, newRoomId, verifyHostChallenge } from '../../src/shared/live/crypto';
import {
  CURSOR_BACKLOG_BYTES,
  LIVE_PROTOCOL_VERSION,
  MAX_CURSOR_BYTES,
  MAX_FRAME_BYTES,
  MAX_SNAPSHOT_BYTES,
  type GuestRole
} from '../../src/shared/live/limits';
import { protocolErrorMessage, unsupportedVersionMessage } from '../../src/shared/live/protocol-error';
import type { Cursor, FrameOf, Participant, Presence } from '../../src/shared/live/messages';
import type { LiveApplyResult, LiveProjectSnapshot } from '../../src/shared/live/snapshot';
import { resolveRelayUrl, type ResolvedRelayUrl } from '../../src/shared/live/relay-url';
import {
  editTarget,
  GRANT_CLOCK_MARGIN_MS,
  GUEST_SNAPSHOT_BURST,
  LIVE_HOST_TIMINGS,
  LiveHostManager,
  MAX_GUEST_EDITS_IN_FLIGHT,
  MAX_GUEST_NOTE_CALLS,
  MAX_SOCKET_BACKLOG_BYTES,
  type LiveGuestEdit,
  type LiveHostContext,
  type LiveHostNotes,
  type LiveHostTimings,
  type LiveNotesAnswer
} from '../../src/main/live/host';
import { GUEST_NOTE_BURST, GUEST_NOTE_LIMIT, NOTE_KEPT, NOTES_CHANGED, type LiveNote, type NoteDraft } from '../../src/shared/live/notes';
import type { LiveMethod } from '../../src/shared/live/roles';
import { SnapshotAssembly } from '../../src/main/live/snapshot-chunks';
import type { RpcError } from '../../src/shared/live/messages';

/**
 * The host's live session manager against sockets the test drives frame by frame, for the orderings a real relay
 * cannot be made to produce on cue: answers that never come, challenges for the wrong room, frames from a connection
 * that has already dropped, and stopping while the room is being taken back. Deadlines are generous unless a test is
 * about one, so a slow machine never trips them.
 */

class FakeSocket extends EventTarget {
  readyState = 0;
  bufferedAmount = 0;
  readonly sent: Array<FrameOf<'host-to-relay'>> = [];
  closedWith: number | null = null;
  constructor(readonly url: string) {
    super();
  }
  send(text: string) {
    if (this.readyState !== 1) throw new Error('Not open');
    this.sent.push(JSON.parse(text));
  }
  close(code = 1000) {
    if (this.readyState >= 2) return;
    this.closedWith = code;
    this.readyState = 2;
    queueMicrotask(() => this.drop(code));
  }
  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
  }
  receive(frame: FrameOf<'relay-to-host'>) {
    this.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify(frame) }));
  }
  /** The connection ends from the relay's side (or the network's), with this code. */
  drop(code = 1006) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(Object.assign(new Event('close'), { code, reason: '' }));
  }
  types() {
    return this.sent.map((f) => f.type);
  }
}

const RELAY = 'http://relay.localhost:8787';
const ANN: Participant = {
  guestId: 'g1',
  displayName: 'Ann',
  status: 'admitted',
  role: 'viewer',
  guestExpiresAt: null,
  colorSlot: 0,
  connected: true
};
const managers: LiveHostManager[] = [];
afterEach(async () => {
  // No relay answers a test's last room:end: each is let go at a short deadline.
  for (const m of managers.splice(0)) {
    (m as unknown as { timings: LiveHostTimings }).timings.stopMs = 20;
    await m.end();
  }
});

function host(
  opts: {
    timings?: Partial<LiveHostTimings>;
    relay?: () => Promise<ResolvedRelayUrl>;
    preview?: { port: number } | null;
    publishing?: () => boolean;
  } & Pick<LiveHostContext, 'guestSnapshot' | 'guestPageTitle' | 'applyGuest' | 'hostPaths' | 'notes' | 'publishedRevision'> = {}
) {
  const sockets: FakeSocket[] = [];
  const states: LiveHostState[] = [];
  const requests: LiveJoinRequest[] = [];
  const presence: LivePresence[] = [];
  const locks: LiveElementLock[] = [];
  const manager = new LiveHostManager(
    {
      opening: () => ({ workspaceKey: '/sites/acme#1', projectName: 'Acme' }),
      preview: () => opts.preview ?? null,
      relay: opts.relay ?? (async () => resolveRelayUrl({ env: RELAY })),
      publishing: opts.publishing,
      publishedRevision: opts.publishedRevision,
      guestSnapshot: opts.guestSnapshot,
      guestPageTitle: opts.guestPageTitle,
      applyGuest: opts.applyGuest,
      hostPaths: opts.hostPaths,
      notes: opts.notes,
      emit: (channel, payload) =>
        void (channel === 'live:state'
          ? states.push(payload as LiveHostState)
          : channel === 'live:presence'
            ? presence.push(payload as LivePresence)
            : channel === 'live:element-lock'
              ? locks.push(payload as LiveElementLock)
              : requests.push(payload as LiveJoinRequest))
    },
    {
      createSocket: (url) => {
        const socket = new FakeSocket(url);
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
      timings: { handshakeMs: 10_000, backoffBaseMs: 10, backoffMaxMs: 20, stopMs: 10_000, reloadMs: 5, ...opts.timings }
    }
  );
  managers.push(manager);
  /** The manager's own deadlines, to change between connections. */
  const timings = (manager as unknown as { timings: LiveHostTimings }).timings;
  return { manager, sockets, states, requests, presence, locks, timings };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(check: () => T | undefined | null | false, what: string, ms = 5000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await wait(2);
  }
}
/** Whether a promise has settled, without waiting for it. */
function tracked<T>(promise: Promise<T>) {
  const t = { settled: false, value: undefined as T | undefined };
  void promise.then((value) => Object.assign(t, { settled: true, value }));
  return t;
}

const sentOf = <T extends FrameOf<'host-to-relay'>['type']>(socket: FakeSocket, type: T) =>
  socket.sent.find((f) => f.type === type) as Extract<FrameOf<'host-to-relay'>, { type: T }> | undefined;
type ReadyExtra = Partial<{ expiresAt: number; locked: boolean; hostGraceMs: number }>;
const ready = (roomId: string, now = Date.now(), extra: ReadyExtra = {}): FrameOf<'relay-to-host'> => ({
  type: 'room:ready',
  version: LIVE_PROTOCOL_VERSION,
  roomId,
  startedAt: now,
  expiresAt: extra.expiresAt ?? now + 2 * 3600_000,
  locked: extra.locked ?? false,
  hostGraceMs: extra.hostGraceMs ?? 120_000,
  now
});

/** Answer the room:create the manager sends on its first socket, as the relay would. */
async function opened(h: ReturnType<typeof host>, participants: Participant[] = [ANN], extra: ReadyExtra = {}) {
  const starting = h.manager.start({ opening: '/sites/acme#1', duration: '2h' });
  const socket = await until(() => h.sockets[0], 'the host socket');
  socket.open();
  const create = sentOf(socket, 'room:create')!;
  const roomId = newRoomId();
  const now = Date.now();
  socket.receive(ready(roomId, now, extra));
  socket.receive({ type: 'room:roster', participants });
  const result = await starting;
  if (!result.ok) throw new Error(result.message);
  const state = h.manager.state;
  if (state.phase !== 'active') throw new Error(`Expected an active session, got ${state.phase}`);
  const run: LiveRun = { workspaceKey: state.workspaceKey, runId: state.runId };
  return { socket, roomId, publicKey: create.publicKey, run, now, state };
}

/** Prove the host on a reconnect socket, as the relay would, checking its signature against the room's key. */
async function reclaimed(socket: FakeSocket, roomId: string, publicKey: string, extra: ReadyExtra = {}) {
  socket.open();
  expect(sentOf(socket, 'host:reconnect')).toEqual({ type: 'host:reconnect', version: LIVE_PROTOCOL_VERSION, roomId });
  const nonce = newNonce();
  socket.receive({ type: 'host:challenge', roomId, nonce });
  const proof = await until(() => sentOf(socket, 'host:proof'), 'the proof');
  socket.receive(ready(roomId, Date.now(), extra));
  socket.receive({ type: 'room:roster', participants: [ANN] });
  expect(await verifyHostChallenge(publicKey, { roomId, nonce }, proof.signature)).toBe(true);
}

describe('starting', () => {
  it('runs one session at a time, even while the first is still finding its relay', async () => {
    let release!: (relay: ResolvedRelayUrl) => void;
    const h = host({ relay: () => new Promise((resolve) => (release = resolve)) });
    const first = h.manager.start({ opening: '/sites/acme#1', duration: '2h' });
    expect(await h.manager.start({ opening: '/sites/acme#1', duration: '2h' })).toEqual({
      ok: false,
      message: 'A live session is already running.'
    });
    release(resolveRelayUrl({ env: RELAY }));
    const socket = await until(() => h.sockets[0], 'the host socket');
    socket.open();
    socket.receive(ready(newRoomId()));
    socket.receive({ type: 'room:roster', participants: [] });
    expect((await first).ok).toBe(true);
    expect(h.sockets.length).toBe(1);
    expect(socket.types()).toEqual(['room:create']);
  });

  it('asks for nothing when stopped while finding its relay', async () => {
    let release!: (relay: ResolvedRelayUrl) => void;
    const h = host({ relay: () => new Promise((resolve) => (release = resolve)) });
    const starting = h.manager.start({ opening: '/sites/acme#1', duration: '2h' });
    await h.manager.end();
    release(resolveRelayUrl({ env: RELAY }));
    expect(await starting).toMatchObject({ ok: false });
    await wait(20);
    expect(h.sockets).toEqual([]);
    expect(h.manager.state).toEqual({ phase: 'idle', lastError: null });
  });

  it('fails a start the relay never answers, whether or not the connection opens, and tries no other room', async () => {
    for (const opens of [false, true]) {
      const h = host({ timings: { handshakeMs: 40 } });
      const starting = h.manager.start({ opening: '/sites/acme#1', duration: '2h' });
      if (opens) (await until(() => h.sockets[0], 'the host socket')).open();
      expect(await starting).toMatchObject({ ok: false, message: expect.stringContaining(RELAY) });
      expect(h.manager.state).toMatchObject({ phase: 'idle' });
      await wait(60);
      expect(h.sockets.length).toBe(1);
    }
  });

  it('fails a start the relay refuses, in words for the author rather than the relay’s', async () => {
    const h = host();
    const starting = h.manager.start({ opening: '/sites/acme#1', duration: '2h' });
    const socket = await until(() => h.sockets[0], 'the host socket');
    socket.open();
    socket.receive({ type: 'protocol:error', code: 'INVALID_FRAME', message: 'publicKey: Invalid input' });
    socket.drop(LIVE_CLOSE_CODES.POLICY);
    expect(await starting).toEqual({ ok: false, message: protocolErrorMessage({ code: 'INVALID_FRAME', message: '' }) });
    expect(h.manager.state).toEqual({ phase: 'idle', lastError: 'The relay could not read a message from SiteOrigin Studio.' });
  });

  it('fails a start against a relay on another protocol version with which side to update, never the schema’s text (#4207)', async () => {
    const cases = [
      { relay: LIVE_PROTOCOL_VERSION - 1, says: 'Try again later, once the relay has been updated.' },
      { relay: LIVE_PROTOCOL_VERSION + 1, says: 'Update SiteOrigin Studio, then try again.' }
    ];
    for (const { relay, says } of cases) {
      const h = host();
      const starting = h.manager.start({ opening: '/sites/acme#1', duration: '2h' });
      const socket = await until(() => h.sockets[0], 'the host socket');
      socket.open();
      expect(sentOf(socket, 'room:create')).toMatchObject({ version: LIVE_PROTOCOL_VERSION });
      // An earlier refusal gives way to the mismatch, which is what the author can act on.
      socket.receive({ type: 'protocol:error', code: 'WRONG_STATE', message: 'Open the room with room:create first.' });
      // The relay refuses the handshake, and the start ends then, whether or not its close follows.
      socket.receive({ type: 'protocol:error', code: 'UNSUPPORTED_VERSION', message: `version: Invalid input: expected ${relay}` });
      const result = await starting;
      expect(result).toEqual({ ok: false, message: expect.stringContaining(says) });
      expect((result as { message: string }).message).not.toMatch(/Invalid input|expected \d/);
      expect(socket.closedWith).not.toBeNull();
      expect(h.manager.state).toEqual({ phase: 'idle', lastError: (result as { message: string }).message });
      await wait(40);
      expect(h.sockets.length).toBe(1);
    }
  });
});

describe('running the room', () => {
  it('shows what the relay refuses without changing the room', async () => {
    const h = host();
    const { socket, run, state } = await opened(h);
    expect(h.manager.setLocked(run, true)).toEqual({ ok: true });
    socket.receive({ type: 'protocol:error', code: 'WRONG_STATE', message: 'No guest with that ID is in the room.' });
    expect(h.manager.state).toMatchObject({
      phase: 'active',
      locked: false,
      lastError: 'The relay could not do that at this point in the live session.',
      expiresAt: state.expiresAt
    });
    expect(h.states.at(-1)).toMatchObject({ lastError: 'The relay could not do that at this point in the live session.' });
  });

  it('never lets a second extension end the session sooner than the first asked for', async () => {
    const h = host();
    const { socket, run, state } = await opened(h);
    expect(h.manager.extend(run, state.expiresAt + 2 * 3600_000)).toEqual({ ok: true });
    expect(h.manager.extend(run, state.expiresAt + 3600_000)).toMatchObject({ ok: false });
    // Once the relay confirms, the room's own end is what counts.
    socket.receive({
      type: 'room:state',
      startedAt: state.startedAt,
      expiresAt: state.expiresAt + 2 * 3600_000,
      locked: false,
      now: Date.now()
    });
    expect(h.manager.extend(run, state.expiresAt + 3 * 3600_000)).toEqual({ ok: true });
    expect(socket.sent.filter((f) => f.type === 'room:set-expiry').map((f) => (f as { expiresAt: number }).expiresAt)).toEqual([
      state.expiresAt + 2 * 3600_000,
      state.expiresAt + 3 * 3600_000
    ]);
  });

  it('still counts an extension that is unconfirmed when another change to the room is confirmed', async () => {
    const h = host();
    const { socket, run, state } = await opened(h);
    expect(h.manager.setLocked(run, true)).toEqual({ ok: true });
    expect(h.manager.extend(run, state.expiresAt + 2 * 3600_000)).toEqual({ ok: true });
    // The lock's confirmation arrives first, with the old end.
    socket.receive({ type: 'room:state', startedAt: state.startedAt, expiresAt: state.expiresAt, locked: true, now: Date.now() });
    expect(h.manager.extend(run, state.expiresAt + 3600_000)).toMatchObject({ ok: false });
  });

  it('holds a guest reload while a save is landing, and sends it once it has', async () => {
    let landing = true;
    const h = host({ preview: { port: 5173 }, publishing: () => landing });
    const { socket } = await opened(h);
    h.manager.projectChanged();
    await wait(40);
    expect(sentOf(socket, 'preview:reload')).toBeUndefined();
    landing = false;
    await until(() => sentOf(socket, 'preview:reload'), 'the reload');
    expect(socket.sent.filter((f) => f.type === 'preview:reload').length).toBe(1);
  });

  it('gives up a connection whose outgoing backlog has stopped moving, and takes the room back on another', async () => {
    const h = host();
    const { socket, run, roomId, publicKey } = await opened(h);
    socket.bufferedAmount = MAX_SOCKET_BACKLOG_BYTES + 1;
    expect(h.manager.setLocked(run, true)).toMatchObject({ ok: false });
    expect(socket.closedWith).toBe(4000);
    expect(h.manager.state.phase).toBe('reconnecting');
    await reclaimed(await until(() => h.sockets[1], 'a reconnect'), roomId, publicKey);
    expect(h.manager.state.phase).toBe('active');
  });
});

describe('the host’s presence', () => {
  const at = (pageId: string | null, viewportWidth = 1280, previewPath: string | null = '/') => ({
    pageId,
    viewportWidth,
    selection: null,
    previewPath
  });
  const presences = (socket: FakeSocket) =>
    socket.sent.filter((f) => f.type === 'presence:update').map((f) => (f as { presence: unknown }).presence);

  it('sends where the host is while the room is held, and only when it changes', async () => {
    const h = host();
    const { socket, run } = await opened(h);
    expect(h.manager.setPresence(run, at('home'))).toEqual({ ok: true });
    expect(h.manager.setPresence(run, at('home'))).toEqual({ ok: true });
    expect(h.manager.setPresence(run, at('about', 390, '/about/'))).toEqual({ ok: true });
    // The width alone, or the address alone, is a change too.
    expect(h.manager.setPresence(run, at('about', 834, '/about/'))).toEqual({ ok: true });
    expect(h.manager.setPresence(run, at('about', 834, '/about/?tab=2'))).toEqual({ ok: true });
    expect(presences(socket)).toEqual([
      at('home'),
      at('about', 390, '/about/'),
      at('about', 834, '/about/'),
      at('about', 834, '/about/?tab=2')
    ]);
  });

  it('sends a presence given before the room was open once it is, and again on the room taken back', async () => {
    const h = host();
    const starting = h.manager.start({ opening: '/sites/acme#1', duration: '2h' });
    const socket = await until(() => h.sockets[0], 'the host socket');
    const run = { workspaceKey: '/sites/acme#1', runId: (h.manager.state as LiveRun).runId };
    expect(h.manager.setPresence(run, at('home'))).toEqual({ ok: true });
    socket.open();
    const create = sentOf(socket, 'room:create')!;
    const roomId = newRoomId();
    socket.receive(ready(roomId));
    expect(presences(socket)).toEqual([]);
    socket.receive({ type: 'room:roster', participants: [ANN] });
    await starting;
    expect(presences(socket)).toEqual([at('home')]);
    socket.drop(1006);
    // Kept while the room is being taken back, and sent once it has been: the latest only.
    expect(h.manager.setPresence(run, at('about', 834, '/about/'))).toEqual({ ok: true });
    const again = await until(() => h.sockets[1], 'a reconnect');
    await reclaimed(again, roomId, create.publicKey);
    expect(presences(again)).toEqual([at('about', 834, '/about/')]);
  });

  it('refuses a presence the relay would not read, and one for a session that has ended', async () => {
    const h = host();
    const { socket, run } = await opened(h);
    expect(h.manager.setPresence(run, at('home', 10))).toMatchObject({ ok: false });
    expect(h.manager.setPresence(run, at('home', 1280, '../etc'))).toMatchObject({ ok: false });
    expect(h.manager.setPresence(run, { ...at('home'), extra: true })).toMatchObject({ ok: false });
    expect(h.manager.setPresence({ ...run, runId: 'other' }, at('home'))).toMatchObject({ ok: false });
    // Ending, and ended: nothing more goes out.
    const stopping = h.manager.stop(run);
    expect(h.manager.setPresence(run, at('home'))).toMatchObject({ ok: false });
    socket.drop(LIVE_CLOSE_CODES.ENDED);
    await stopping;
    expect(h.manager.setPresence(run, at('home'))).toMatchObject({ ok: false });
    expect(presences(socket)).toEqual([]);
  });
});

describe('taking the room back', () => {
  it('reconnects on the room’s socket, proves itself with the session key, and takes the room as the relay has it', async () => {
    const h = host({ preview: { port: 5173 } });
    const { socket, roomId, publicKey, state } = await opened(h);
    socket.drop(1006);
    expect(h.manager.state.phase).toBe('reconnecting');
    const again = await until(() => h.sockets[1], 'a reconnect');
    expect(new URL(again.url).pathname).toBe(`/s/${roomId}/ws`);
    await reclaimed(again, roomId, publicKey, { locked: true, expiresAt: state.expiresAt + 60_000 });
    expect(h.manager.state).toMatchObject({
      phase: 'active',
      roomId,
      locked: true,
      expiresAt: state.expiresAt + 60_000,
      participants: [{ guestId: 'g1', status: 'admitted' }]
    });
    expect(Math.abs((h.manager.state as { relayClockOffsetMs: number }).relayClockOffsetMs)).toBeLessThan(1000);
    // Whatever was on its way to guests when the connection dropped may never have arrived: they reload once.
    await until(() => sentOf(again, 'preview:reload'), 'a reload after the reconnect');
  });

  it('gives up on a reconnect that is never answered and tries again', async () => {
    const h = host({ timings: { handshakeMs: 40 } });
    const { socket, roomId, publicKey } = await opened(h);
    socket.drop(1006);
    const silent = await until(() => h.sockets[1], 'the first reconnect');
    // Only this attempt is short of time: the next has all it needs.
    h.timings.handshakeMs = 10_000;
    silent.open();
    const next = await until(() => h.sockets[2], 'the second reconnect');
    expect(silent.closedWith).toBe(4000);
    await reclaimed(next, roomId, publicKey);
    expect(h.manager.state.phase).toBe('active');
  });

  it('never signs a challenge for another room', async () => {
    const h = host();
    const { socket, roomId } = await opened(h);
    socket.drop(1006);
    const again = await until(() => h.sockets[1], 'a reconnect');
    again.open();
    again.receive({ type: 'host:challenge', roomId: newRoomId(), nonce: newNonce() });
    // Given up at once, not at the handshake deadline.
    expect(again.closedWith).toBe(4000);
    await wait(20);
    expect(sentOf(again, 'host:proof')).toBeUndefined();
    expect(new URL((await until(() => h.sockets[2], 'another reconnect')).url).pathname).toBe(`/s/${roomId}/ws`);
  });

  it('ignores what a connection that has dropped still delivers', async () => {
    const h = host();
    const { socket } = await opened(h);
    socket.drop(1006);
    socket.receive({ type: 'room:roster', participants: [] });
    socket.receive({ type: 'room:state', startedAt: 1, expiresAt: 2, locked: true, now: 1 });
    expect(h.manager.state).toMatchObject({ phase: 'reconnecting', locked: false, participants: [{ guestId: 'g1' }] });
  });

  it('announces a waiting guest once, however many times the roster is sent again', async () => {
    const h = host();
    const ben: Participant = { guestId: 'g2', displayName: 'Ben', status: 'pending' };
    const { socket, roomId, publicKey } = await opened(h, [ANN, ben]);
    socket.receive({ type: 'room:roster', participants: [ANN, ben] });
    socket.drop(1006);
    const again = await until(() => h.sockets[1], 'a reconnect');
    again.open();
    const nonce = newNonce();
    again.receive({ type: 'host:challenge', roomId, nonce });
    await until(() => sentOf(again, 'host:proof'), 'the proof');
    again.receive(ready(roomId));
    again.receive({ type: 'room:roster', participants: [ANN, ben] });
    expect(h.requests.map((r) => r.guestId)).toEqual(['g2']);
    void publicKey;
  });

  it('ends the session when the relay will not have this key back', async () => {
    const h = host();
    const { socket, roomId } = await opened(h);
    socket.drop(1006);
    const again = await until(() => h.sockets[1], 'a reconnect');
    again.open();
    again.receive({ type: 'host:challenge', roomId, nonce: newNonce() });
    await until(() => sentOf(again, 'host:proof'), 'the proof');
    // The relay checks the signature and refuses it.
    again.receive({ type: 'protocol:error', code: 'AUTH_FAILED', message: 'The signature does not match this room’s host key.' });
    expect(h.manager.state).toEqual({ phase: 'idle', lastError: 'The relay did not accept this computer as the live session’s host.' });
    await wait(40);
    expect(h.sockets.length).toBe(2);
  });

  it('ends the session when the relay it reconnects to has moved to another protocol version', async () => {
    for (const [relay, says] of [
      [LIVE_PROTOCOL_VERSION + 1, 'Update SiteOrigin Studio, then try again.'],
      [LIVE_PROTOCOL_VERSION - 1, 'Try again later, once the relay has been updated.']
    ] as const) {
      const h = host();
      const { socket } = await opened(h);
      socket.drop(1006);
      const again = await until(() => h.sockets[1], 'a reconnect');
      again.open();
      expect(sentOf(again, 'host:reconnect')).toBeTruthy();
      again.receive({ type: 'protocol:error', code: 'UNSUPPORTED_VERSION', message: unsupportedVersionMessage(relay) });
      expect(h.manager.state).toEqual({ phase: 'idle', lastError: expect.stringContaining(says) });
      expect(again.closedWith).not.toBeNull();
      await wait(40);
      expect(h.sockets.length).toBe(2);
    }
  });

  it('keeps trying for as long as the relay keeps the room for it, and stops then, even part way through a reconnect', async () => {
    const h = host();
    // The relay says how long it keeps the room once this host's connection drops.
    const { socket } = await opened(h, [ANN], { hostGraceMs: 300 });
    const droppedAt = performance.now();
    socket.drop(1006);
    // The reconnect opens but is never answered; the relay's grace, not the 10 s handshake deadline, ends it.
    (await until(() => h.sockets[1], 'a reconnect')).open();
    await until(() => h.manager.state.phase === 'idle', 'giving up', 2000);
    expect(performance.now() - droppedAt).toBeGreaterThanOrEqual(290);
    expect(h.manager.state).toEqual({ phase: 'idle', lastError: expect.stringContaining('could not get it back') });
  });

  it('tries to take the room back at least once, however short the relay’s grace is next to the first backoff', async () => {
    const h = host({ timings: { backoffBaseMs: LIVE_HOST_TIMINGS.backoffBaseMs, backoffMaxMs: LIVE_HOST_TIMINGS.backoffMaxMs } });
    // The first backoff is 250 to 500 ms; the grace is shorter than all of it.
    const { socket } = await opened(h, [ANN], { hostGraceMs: 100 });
    socket.drop(1006);
    await until(() => h.sockets[1], 'a reconnect', 2000);
    await until(() => h.manager.state.phase === 'idle', 'giving up', 2000);
    expect(h.manager.state).toEqual({ phase: 'idle', lastError: expect.stringContaining('could not get it back') });
  });

  const ENDINGS = {
    ENDED: 'has ended',
    SESSION_EXPIRED: 'reached its end',
    HOST_GONE: 'away for too long',
    REPLACED: 'took over',
    POLICY: 'refused this computer',
    TOO_LARGE: 'too large',
    NO_ROOM: 'no longer holds it'
  } as const;
  for (const [name, reason] of Object.entries(ENDINGS))
    it(`ends the session without reconnecting when the relay closes with ${name}`, async () => {
      const h = host();
      const { socket } = await opened(h);
      socket.drop(LIVE_CLOSE_CODES[name as keyof typeof ENDINGS]);
      expect(h.manager.state).toEqual({ phase: 'idle', lastError: expect.stringContaining(reason) });
      await wait(40);
      expect(h.sockets.length).toBe(1);
    });
});

describe('ending', () => {
  it('asks the relay to end the room and waits for the relay to close the connection', async () => {
    const h = host();
    const { socket, run } = await opened(h);
    const stopping = tracked(h.manager.stop(run));
    expect(h.manager.state.phase).toBe('stopping');
    expect(socket.sent.at(-1)).toEqual({ type: 'room:end' });
    await wait(30);
    expect(stopping.settled).toBe(false);
    socket.drop(LIVE_CLOSE_CODES.ENDED);
    await until(() => stopping.settled, 'the stop');
    expect(stopping.value).toEqual({ ok: true });
    expect(h.manager.state).toEqual({ phase: 'idle', lastError: null });
  });

  it('lets go at the deadline when the relay does not confirm the end', async () => {
    const h = host({ timings: { stopMs: 150 } });
    const { socket, run } = await opened(h);
    const stopping = tracked(h.manager.stop(run));
    await wait(50);
    expect(stopping.settled).toBe(false);
    await until(() => stopping.settled, 'the stop', 2000);
    expect(socket.closedWith).toBe(1000);
    expect(h.manager.state.phase).toBe('idle');
  });

  it('sends room:end straight after room:create when stopped before the relay answers', async () => {
    const h = host();
    const starting = h.manager.start({ opening: '/sites/acme#1', duration: '2h' });
    const socket = await until(() => h.sockets[0], 'the host socket');
    socket.open();
    const stopping = h.manager.end();
    expect(socket.types()).toEqual(['room:create', 'room:end']);
    expect(await starting).toMatchObject({ ok: false });
    // The relay's answers to the create still arrive; nothing more is sent for them.
    socket.receive(ready(newRoomId()));
    socket.receive({ type: 'room:roster', participants: [] });
    expect(socket.types()).toEqual(['room:create', 'room:end']);
    socket.drop(LIVE_CLOSE_CODES.ENDED);
    await stopping;
    expect(h.manager.state).toEqual({ phase: 'idle', lastError: null });
  });

  it('takes a dropped room back only to end it, when stopped while reconnecting', async () => {
    // Backoff long enough that the stop comes first.
    const h = host({ timings: { backoffBaseMs: 10_000, backoffMaxMs: 10_000 } });
    const { socket, roomId, publicKey, run } = await opened(h);
    socket.drop(1006);
    const stopping = h.manager.stop(run);
    const again = await until(() => h.sockets[1], 'the reconnect made to end the room');
    again.open();
    const nonce = newNonce();
    again.receive({ type: 'host:challenge', roomId, nonce });
    const proof = await until(() => sentOf(again, 'host:proof'), 'the proof');
    expect(await verifyHostChallenge(publicKey, { roomId, nonce }, proof.signature)).toBe(true);
    again.receive(ready(roomId));
    expect(again.sent.at(-1)).toEqual({ type: 'room:end' });
    // Never shown as running again on the way out, and nobody waiting is announced.
    again.receive({ type: 'room:roster', participants: [{ guestId: 'g9', displayName: 'Zed', status: 'pending' }] });
    expect(h.manager.state.phase).toBe('stopping');
    expect(h.requests).toEqual([]);
    again.drop(LIVE_CLOSE_CODES.ENDED);
    expect(await stopping).toEqual({ ok: true });
    expect(h.manager.state).toEqual({ phase: 'idle', lastError: null });
    expect(h.sockets.length).toBe(2);
  });

  it('takes the room back again to end it when the connection drops before the relay confirms', async () => {
    const h = host();
    const { socket, roomId, publicKey, run } = await opened(h);
    const stopping = tracked(h.manager.stop(run));
    expect(socket.sent.at(-1)).toEqual({ type: 'room:end' });
    // Dropped by the network, not closed by the relay ending the room: the end may never have arrived.
    socket.drop(1006);
    const again = await until(() => h.sockets[1], 'a reconnect to end the room');
    again.open();
    const nonce = newNonce();
    again.receive({ type: 'host:challenge', roomId, nonce });
    const proof = await until(() => sentOf(again, 'host:proof'), 'the proof');
    expect(await verifyHostChallenge(publicKey, { roomId, nonce }, proof.signature)).toBe(true);
    again.receive(ready(roomId));
    expect(again.sent.at(-1)).toEqual({ type: 'room:end' });
    expect(stopping.settled).toBe(false);
    again.drop(LIVE_CLOSE_CODES.ENDED);
    await until(() => stopping.settled, 'the stop');
    expect(h.manager.state).toEqual({ phase: 'idle', lastError: null });
  });

  it('waits for a connection that is already closing to say how, and ends the room on another only if it must', async () => {
    for (const [code, reclaims] of [
      [1006, true],
      [LIVE_CLOSE_CODES.ENDED, false]
    ] as const) {
      const h = host();
      const { socket, roomId, run } = await opened(h);
      // Closing, its close event not yet delivered.
      socket.readyState = 2;
      h.timings.stopMs = 300;
      const stopping = h.manager.stop(run);
      expect(sentOf(socket, 'room:end')).toBeUndefined();
      await wait(30);
      expect(h.sockets.length).toBe(1);
      socket.drop(code);
      if (reclaims) expect(new URL((await until(() => h.sockets[1], 'a reconnect to end the room')).url).pathname).toBe(`/s/${roomId}/ws`);
      expect(await stopping).toEqual({ ok: true });
      expect(h.sockets.length).toBe(reclaims ? 2 : 1);
    }
  });

  it('keeps trying to take the room back to end it when a connection cannot even be made, until the deadline', async () => {
    const h = host();
    const { socket, run } = await opened(h);
    socket.drop(1006);
    let tries = 0;
    h.manager.createSocket = () => {
      tries++;
      throw new Error('offline');
    };
    h.timings.stopMs = 200;
    const at = Date.now();
    expect(await h.manager.stop(run)).toEqual({ ok: true });
    expect(tries).toBeGreaterThan(1);
    expect(Date.now() - at).toBeLessThan(1000);
  });
});

// ---------------------------------------------------------------------------
// Guests' editor calls (#765)

const SNAPSHOT: LiveProjectSnapshot = {
  revision: 3,
  state: {} as LiveProjectSnapshot['state'],
  readOnly: false,
  aiBusy: false,
  runtime: { state: 'ready' },
  copyEditable: {}
};
const EDIT = {
  operations: [{ type: 'node.setContent', owner: { kind: 'page', id: 'pg_home' }, nodeId: 'n_title', field: 'text', value: 'Hello' }]
};
/** A layout edit: one a collaborator may make, and a copy editor may not. */
const LAYOUT = { operations: [{ type: 'node.remove', owner: { kind: 'page', id: 'pg_home' }, nodeId: 'n_title' }] };
const HERE: Presence = { pageId: 'pg_home', viewportWidth: 1280, selection: null, previewPath: '/' };

/**
 * A host whose editor answers guests: a snapshot (the same object until `env.snapshot` is replaced), and edits that
 * are held until the test lets each one go, as a busy write queue would hold them, then checked as the editor checks.
 */
function editor(
  opts: { timings?: Partial<LiveHostTimings> } & Pick<LiveHostContext, 'hostPaths' | 'guestPageTitle' | 'publishedRevision'> = {}
) {
  const env = { snapshot: SNAPSHOT as LiveProjectSnapshot | null, reads: 0 };
  const edits: Array<{ guest: LiveGuestEdit; batch: unknown; release: () => void; result: Promise<LiveApplyResult> }> = [];
  const h = host({
    ...opts,
    guestSnapshot: () => (env.reads++, env.snapshot),
    applyGuest: (_opening, guest, batch) => {
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      const result = held.then((): LiveApplyResult => {
        const refused = guest.check();
        return refused ? { ok: false, error: refused } : { ok: true, revision: 4, results: [{ nodeId: 'n_new' }] };
      });
      edits.push({ guest, batch, release, result });
      return result;
    }
  });
  return { ...h, env, edits };
}

/** Open a room with Ann waiting, and let her in as the host does, with the relay confirming it. */
async function letIn(h: ReturnType<typeof editor>, role: GuestRole = 'collaborator', guestExpiresAt: number | null = null) {
  const o = await opened(h, [{ guestId: 'g1', displayName: 'Ann', status: 'pending' }]);
  expect(h.manager.admit(o.run, 'g1', role, guestExpiresAt)).toEqual({ ok: true });
  o.socket.receive(roster(role, guestExpiresAt));
  return o;
}

const admittedAs = (
  guestId: string,
  displayName: string,
  role: GuestRole,
  guestExpiresAt: number | null = null,
  connected = true
): Participant => ({ guestId, displayName, status: 'admitted', role, guestExpiresAt, colorSlot: 0, connected });
const roster = (role: GuestRole, guestExpiresAt: number | null = null): FrameOf<'relay-to-host'> => ({
  type: 'room:roster',
  participants: [admittedAs('g1', 'Ann', role, guestExpiresAt)]
});
const call = (socket: FakeSocket, requestId: string, method: LiveMethod, args: unknown[] = []) =>
  socket.receive({ type: 'rpc:request', guestId: 'g1', requestId, method, args });
const answerTo = (socket: FakeSocket, requestId: string) =>
  until(
    () =>
      socket.sent.find((f) => f.type === 'rpc:response' && f.requestId === requestId) as
        Extract<FrameOf<'host-to-relay'>, { type: 'rpc:response' }> | undefined,
    `the answer to ${requestId}`
  );

describe('guests’ editor calls', () => {
  it('gives a viewer neither the project nor its edits, before the editor sees either (#4324)', async () => {
    const h = editor();
    const { socket } = await letIn(h, 'viewer');
    call(socket, 'q1', 'project.snapshot');
    expect(await answerTo(socket, 'q1')).toMatchObject({
      type: 'rpc:response',
      guestId: 'g1',
      requestId: 'q1',
      method: 'project.snapshot',
      ok: false,
      error: { code: 'PERMISSION_DENIED' }
    });
    call(socket, 'q2', 'project.apply', [EDIT]);
    expect(await answerTo(socket, 'q2')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    expect(h.edits).toEqual([]);
  });

  it('tells a viewer let in, or back, what the host’s preview is doing now, as it has no project to read it from (#4324)', async () => {
    const h = editor();
    h.env.snapshot = { ...SNAPSHOT, runtime: { state: 'starting' } };
    const { socket, run } = await opened(h, [
      { guestId: 'g1', displayName: 'Ann', status: 'pending' },
      { guestId: 'g2', displayName: 'Bea', status: 'pending' }
    ]);
    h.manager.admit(run, 'g1', 'viewer');
    h.manager.admit(run, 'g2', 'collaborator');
    const both = (annConnected = true) => ({
      type: 'room:roster' as const,
      participants: [admittedAs('g1', 'Ann', 'viewer', null, annConnected), admittedAs('g2', 'Bea', 'collaborator')]
    });
    socket.receive(both());
    const told = () => socket.sent.filter((f) => f.type === 'rpc:event' && f.event === 'runtime:status');
    // The collaborator reads it with the project it asks for.
    expect(told()).toEqual([{ type: 'rpc:event', event: 'runtime:status', payload: { state: 'starting' }, guestId: 'g1' }]);
    // A roster that changes nothing for it tells it nothing again.
    socket.receive(both());
    expect(told()).toHaveLength(1);
    // The viewer's connection drops and comes back: it heard nothing meanwhile, so it is told again, as things are now.
    socket.receive(both(false));
    h.env.snapshot = { ...SNAPSHOT, runtime: { state: 'ready' } };
    socket.receive(both());
    expect(told().slice(1)).toEqual([{ type: 'rpc:event', event: 'runtime:status', payload: { state: 'ready' }, guestId: 'g1' }]);
    // The collaborator made a viewer, on the same connection, is told too: what it read with the project is gone.
    h.env.snapshot = { ...SNAPSHOT, runtime: { state: 'error' } };
    h.manager.setRole(run, 'g2', 'viewer');
    socket.receive({
      type: 'room:roster',
      participants: [admittedAs('g1', 'Ann', 'viewer'), admittedAs('g2', 'Bea', 'viewer')]
    });
    expect(told().slice(2)).toEqual([{ type: 'rpc:event', event: 'runtime:status', payload: { state: 'error' }, guestId: 'g2' }]);
  });

  it('tells a viewer that was away while the host took the room back what the preview is doing now (#4324)', async () => {
    const h = editor();
    h.env.snapshot = { ...SNAPSHOT, runtime: { state: 'error' } };
    const { socket, roomId, run } = await letIn(h, 'viewer');
    const told = (s: FakeSocket) =>
      s.sent.filter((f) => f.type === 'rpc:event' && f.event === 'runtime:status' && 'guestId' in f && f.guestId === 'g1');
    expect(told(socket)).toHaveLength(1);
    // Both drop; the host fixes the preview and takes the room back while the viewer is still away.
    socket.drop(1006);
    h.env.snapshot = { ...SNAPSHOT, runtime: { state: 'ready' } };
    const next = await until(() => h.sockets[1], 'the reconnect');
    next.open();
    next.receive({ type: 'host:challenge', roomId, nonce: newNonce() });
    await until(() => sentOf(next, 'host:proof'), 'the proof');
    next.receive(ready(roomId));
    next.receive({ type: 'room:roster', participants: [admittedAs('g1', 'Ann', 'viewer', null, false)] });
    expect(told(next)).toEqual([]);
    // Back, it is told, though it was told before the drop.
    next.receive(roster('viewer'));
    expect(told(next)).toEqual([{ type: 'rpc:event', event: 'runtime:status', payload: { state: 'ready' }, guestId: 'g1' }]);
    void run;
  });

  it('tells a viewer there throughout what the preview is doing once the host has taken the room back (#4324)', async () => {
    const h = editor();
    h.env.snapshot = { ...SNAPSHOT, runtime: { state: 'error' } };
    const { socket, roomId } = await letIn(h, 'viewer');
    socket.drop(1006);
    // Fixed while the host was away: the viewer, still there, heard nothing of it.
    h.env.snapshot = { ...SNAPSHOT, runtime: { state: 'ready' } };
    const next = await until(() => h.sockets[1], 'the reconnect');
    next.open();
    next.receive({ type: 'host:challenge', roomId, nonce: newNonce() });
    await until(() => sentOf(next, 'host:proof'), 'the proof');
    next.receive(ready(roomId));
    next.receive(roster('viewer'));
    expect(next.sent.filter((f) => f.type === 'rpc:event' && f.event === 'runtime:status' && 'guestId' in f)).toEqual([
      { type: 'rpc:event', event: 'runtime:status', payload: { state: 'ready' }, guestId: 'g1' }
    ]);
  });

  it('tells a viewer let in at the end of the room what the preview is doing once the room is given more time (#4324)', async () => {
    const h = editor();
    h.env.snapshot = { ...SNAPSHOT, runtime: { state: 'error' } };
    const now = Date.now();
    const o = await opened(h, [{ guestId: 'g1', displayName: 'Ann', status: 'pending' }], { expiresAt: now + 3_000 });
    expect(h.manager.admit(o.run, 'g1', 'viewer')).toEqual({ ok: true });
    o.socket.receive(roster('viewer'));
    const told = () => o.socket.sent.filter((f) => f.type === 'rpc:event' && f.event === 'runtime:status' && 'guestId' in f);
    // Too near the end for the host to count her in.
    expect(told()).toEqual([]);
    o.socket.receive({ type: 'room:state', startedAt: now, expiresAt: now + 3600_000, locked: false, now: Date.now() });
    expect(told()).toEqual([{ type: 'rpc:event', event: 'runtime:status', payload: { state: 'error' }, guestId: 'g1' }]);
  });

  it('lets in again, on taking the room back, a guest whose admission the relay never had', async () => {
    const h = editor();
    const o = await opened(h, [{ guestId: 'g1', displayName: 'Ann', status: 'pending' }]);
    const until30 = o.now + 30 * 60_000;
    expect(h.manager.admit(o.run, 'g1', 'copy-editor', until30)).toEqual({ ok: true });
    o.socket.drop(1006);
    const next = await until(() => h.sockets[1], 'the reconnect');
    next.open();
    next.receive({ type: 'host:challenge', roomId: o.roomId, nonce: newNonce() });
    await until(() => sentOf(next, 'host:proof'), 'the proof');
    next.receive(ready(o.roomId));
    // The relay still has her waiting.
    next.receive({ type: 'room:roster', participants: [{ guestId: 'g1', displayName: 'Ann', status: 'pending' }] });
    expect(next.sent.filter((f) => f.type === 'guest:admit')).toEqual([
      { type: 'guest:admit', guestId: 'g1', role: 'copy-editor', guestExpiresAt: until30 }
    ]);
    next.receive(roster('copy-editor', until30));
    call(next, 'q1', 'project.snapshot');
    expect(await answerTo(next, 'q1')).toMatchObject({ ok: true });
  });

  it('lets a guest in once: a second admission before the relay answers the first is refused', async () => {
    const h = editor();
    const o = await opened(h, [{ guestId: 'g1', displayName: 'Ann', status: 'pending' }]);
    expect(h.manager.admit(o.run, 'g1', 'copy-editor')).toEqual({ ok: true });
    expect(h.manager.admit(o.run, 'g1', 'viewer')).toEqual({ ok: false, message: 'That guest has already been let in.' });
    // Nor turned away: the relay would refuse it after the admission, and the host would still hold her let in.
    expect(h.manager.decline(o.run, 'g1')).toEqual({ ok: false, message: 'That guest has already been let in; remove them instead.' });
    expect(o.socket.sent.filter((f) => f.type === 'guest:admit' || f.type === 'guest:decline')).toHaveLength(1);
  });

  it('makes a collaborator’s edit with exactly the batch that was checked, naming the guest', async () => {
    const h = editor();
    const { socket } = await letIn(h);
    call(socket, 'q1', 'project.apply', [{ ...EDIT, expectedRevision: 3, label: 'Edit text' }]);
    const edit = await until(() => h.edits[0], 'the edit');
    expect(edit.guest).toMatchObject({ guestId: 'g1', displayName: 'Ann' });
    expect(edit.batch).toEqual({ operations: EDIT.operations, expectedRevision: 3, label: 'Edit text' });
    edit.release();
    expect(await answerTo(socket, 'q1')).toEqual({
      type: 'rpc:response',
      guestId: 'g1',
      requestId: 'q1',
      method: 'project.apply',
      ok: true,
      result: { revision: 4, results: [{ nodeId: 'n_new' }] }
    });
  });

  it('refuses code, host-only settings and anything extra a guest adds, before the editor sees them', async () => {
    const h = editor();
    const { socket } = await letIn(h);
    const refusals: Array<[string, unknown[]]> = [
      ['q1', [{ operations: [{ type: 'component.updateSource', definitionId: 'cmp_hero', source: '<script>alert(1)</script>' }] }]],
      ['q2', [{ operations: [{ type: 'component.createCode', name: 'X', source: '<p>x</p>' }] }]],
      ['q3', [{ operations: [{ type: 'site.update', baseUrl: 'https://evil.example' }] }]],
      ['q4', [EDIT, { opening: '/sites/other#2' }]],
      ['q5', [{ ...EDIT, opening: '/sites/other#2' }]],
      ['q6', [{ ...EDIT, coalesceKey: 'k' }]]
    ];
    for (const [id, args] of refusals) call(socket, id, 'project.apply', args);
    for (const [id] of refusals) expect((await answerTo(socket, id)).ok, id).toBe(false);
    call(socket, 'q7', 'project.snapshot', [{ include: 'dir' }]);
    expect(await answerTo(socket, 'q7')).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    // A method no guest may call never parses as a forwarded call: dropped, with nothing run.
    socket.receive({ type: 'rpc:request', guestId: 'g1', requestId: 'q8', method: 'ai.chat', args: [] } as never);
    await wait(10);
    expect(socket.sent.some((f) => f.type === 'rpc:response' && f.requestId === 'q8')).toBe(false);
    expect(h.edits).toEqual([]);
  });

  it('answers nobody it has not let in, and nobody it removed, whatever the relay’s roster still says', async () => {
    // Listed as admitted, but never let in by this host.
    const stranger = editor();
    const { socket } = await opened(stranger, [ANN]);
    call(socket, 'q1', 'project.snapshot');
    expect(await answerTo(socket, 'q1')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    // Removed, and the relay has not said so yet.
    const h = editor();
    const o = await letIn(h);
    expect(h.manager.kick(o.run, 'g1')).toEqual({ ok: true });
    call(o.socket, 'q2', 'project.snapshot');
    expect(await answerTo(o.socket, 'q2')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    call(o.socket, 'q3', 'project.apply', [EDIT]);
    expect(await answerTo(o.socket, 'q3')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    expect(h.edits).toEqual([]);
  });

  it('takes a role away at once, before the relay confirms it, and gives one back only once it has', async () => {
    const h = editor();
    const { socket, run } = await letIn(h);
    expect(h.manager.setRole(run, 'g1', 'viewer')).toEqual({ ok: true });
    call(socket, 'q1', 'project.apply', [EDIT]);
    expect(await answerTo(socket, 'q1')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    // A roster the relay sent before it had the change still shows a collaborator: still refused.
    socket.receive(roster('collaborator'));
    call(socket, 'q2', 'project.apply', [EDIT]);
    expect(await answerTo(socket, 'q2')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    socket.receive(roster('viewer'));
    expect(h.manager.setRole(run, 'g1', 'collaborator')).toEqual({ ok: true });
    call(socket, 'q3', 'project.apply', [EDIT]);
    expect(await answerTo(socket, 'q3')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    socket.receive(roster('collaborator'));
    call(socket, 'q4', 'project.apply', [EDIT]);
    (await until(() => h.edits[0], 'the edit')).release();
    expect(await answerTo(socket, 'q4')).toMatchObject({ ok: true });
  });

  it('refuses an edit sent before a demotion the host has since undone', async () => {
    const h = editor();
    const { socket, run } = await letIn(h);
    // Ann's edit is on its way when the host makes her a viewer and then a collaborator again: it arrives before the
    // relay confirms either, so it may have been forwarded before the first.
    expect(h.manager.setRole(run, 'g1', 'viewer')).toEqual({ ok: true });
    expect(h.manager.setRole(run, 'g1', 'collaborator')).toEqual({ ok: true });
    call(socket, 'q1', 'project.apply', [EDIT]);
    expect(await answerTo(socket, 'q1')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    socket.receive(roster('viewer'));
    socket.receive(roster('collaborator'));
    call(socket, 'q2', 'project.apply', [EDIT]);
    (await until(() => h.edits[0], 'the edit')).release();
    expect(await answerTo(socket, 'q2')).toMatchObject({ ok: true });
  });

  it('refuses an edit still waiting its turn when the guest is made a viewer, removed or runs out of time', async () => {
    for (const change of ['demote', 'demote and restore', 'kick', 'expire'] as const) {
      const h = editor();
      const now = Date.now();
      const { socket, run } = await letIn(h, 'collaborator', change === 'expire' ? now + GRANT_CLOCK_MARGIN_MS + 150 : null);
      call(socket, 'q1', 'project.apply', [EDIT]);
      const edit = await until(() => h.edits[0], 'the edit');
      expect(edit.guest.check()).toBeNull();
      if (change === 'kick') h.manager.kick(run, 'g1');
      else if (change === 'expire') await wait(200);
      else {
        h.manager.setRole(run, 'g1', 'viewer');
        socket.receive(roster('viewer'));
        if (change === 'demote and restore') {
          h.manager.setRole(run, 'g1', 'collaborator');
          socket.receive(roster('collaborator'));
        }
      }
      edit.release();
      expect(await answerTo(socket, 'q1'), change).toMatchObject({
        ok: false,
        error: { code: change === 'expire' ? 'EXPIRED' : 'PERMISSION_DENIED' }
      });
    }
  });

  it('refuses an edit whose connection dropped while it waited', async () => {
    const h = editor();
    const { socket } = await letIn(h);
    call(socket, 'q1', 'project.apply', [EDIT]);
    const edit = await until(() => h.edits[0], 'the edit');
    socket.drop(1006);
    edit.release();
    expect(await edit.result).toMatchObject({ ok: false, error: { code: 'UNAVAILABLE' } });
  });

  it('holds a guest to a few edits at once and a few snapshots in a burst', async () => {
    const h = editor();
    const { socket } = await letIn(h);
    for (let i = 0; i < MAX_GUEST_EDITS_IN_FLIGHT; i++) call(socket, `e${i}`, 'project.apply', [EDIT]);
    call(socket, 'over', 'project.apply', [EDIT]);
    expect(await answerTo(socket, 'over')).toMatchObject({ ok: false, error: { code: 'BUSY', recoverable: true } });
    expect(h.edits.length).toBe(MAX_GUEST_EDITS_IN_FLIGHT);
    for (const e of h.edits) e.release();
    await answerTo(socket, `e${MAX_GUEST_EDITS_IN_FLIGHT - 1}`);
    call(socket, 'again', 'project.apply', [EDIT]);
    (await until(() => h.edits[MAX_GUEST_EDITS_IN_FLIGHT], 'the next edit')).release();
    expect(await answerTo(socket, 'again')).toMatchObject({ ok: true });
    for (let i = 0; i < GUEST_SNAPSHOT_BURST; i++) call(socket, `s${i}`, 'project.snapshot');
    call(socket, 'more', 'project.snapshot');
    for (let i = 0; i < GUEST_SNAPSHOT_BURST; i++) expect((await answerTo(socket, `s${i}`)).ok).toBe(true);
    expect(await answerTo(socket, 'more')).toMatchObject({ ok: false, error: { code: 'BUSY', recoverable: true } });
  });

  it('answers with a snapshot too large for one frame in parts, and sends such a change in parts (#3888)', async () => {
    const h = editor({ timings: { eventsMs: 5 } });
    const { socket } = await letIn(h);
    // About 1.4 MB of JSON, two bytes a character: three parts, with characters cut across their edges.
    const big = {
      ...SNAPSHOT,
      revision: 9,
      state: { pad: 'é'.repeat(700 * 1024) } as never,
      diagnostics: [{ severity: 'warning' as const, code: 'IMAGE_UNFILLED', message: 'Home: an empty picture.' }]
    };
    h.env.snapshot = big;
    const whole = (parts: unknown[]) => {
      const assembly = SnapshotAssembly.start(parts[0])!;
      const steps = parts.map((part) => assembly.add(part));
      expect(steps.slice(0, -1).every((step) => step.ok && !step.done)).toBe(true);
      return (steps.at(-1) as { value: unknown }).value;
    };
    const complete = <T extends { count: number }>(parts: T[]) => (parts.length && parts.length === parts[0].count ? parts : undefined);

    call(socket, 'q1', 'project.snapshot');
    const answers = await until(
      () =>
        complete(
          socket.sent.flatMap((f) => (f.type === 'rpc:response' && f.requestId === 'q1' && f.ok ? [f.result as { count: number }] : []))
        ),
      'every part of the answer'
    );
    expect(answers).toHaveLength(3);
    // Each part's frame fits; the parts make the snapshot, its findings and all.
    for (const f of socket.sent) expect(Buffer.byteLength(JSON.stringify(f))).toBeLessThanOrEqual(MAX_FRAME_BYTES);
    expect(whole(answers)).toMatchObject(big);

    h.manager.editorChanged();
    const events = await until(
      () =>
        complete(
          socket.sent.flatMap((f) => (f.type === 'rpc:event' && f.event === 'project:changed' ? [f.payload as { count: number }] : []))
        ),
      'every part of the change'
    );
    expect(events.map((e) => (e as unknown as { kind: string }).kind)).toEqual(['chunk', 'chunk', 'chunk']);
    expect(whole(events)).toEqual(big);

    // A host with that much still going out has a guest ask again shortly, rather than queueing more behind it; one
    // whose parts still fit under the backlog is answered.
    socket.bufferedAmount = 6.5 * 1024 * 1024;
    call(socket, 'q2', 'project.snapshot');
    expect(await answerTo(socket, 'q2')).toMatchObject({ ok: false, error: { code: 'BUSY', recoverable: true } });
    h.env.snapshot = { ...SNAPSHOT, revision: 10, state: { pad: 'x'.repeat(800 * 1024) } as never };
    call(socket, 'q3', 'project.snapshot');
    expect(await answerTo(socket, 'q3')).toMatchObject({ ok: true, result: { kind: 'chunk', seq: 0, count: 2 } });
  });

  it('writes a snapshot’s JSON once, however many answers, changes and preview revisions send it, whole or in parts (#4296)', async () => {
    const preview = { revision: 8 };
    const h = editor({ timings: { eventsMs: 5 }, publishedRevision: () => preview.revision });
    const { socket } = await letIn(h);
    // Three parts' worth, as in the test before; and a small project, sent whole.
    const state = { pad: 'é'.repeat(700 * 1024) } as never;
    const small = { pad: 'small' } as never;
    const findings = [{ severity: 'warning' as const, code: 'IMAGE_UNFILLED', message: 'Home: an empty picture.' }];
    const big: LiveProjectSnapshot = { ...SNAPSHOT, revision: 9, state, diagnostics: findings };
    h.env.snapshot = big;
    // Every JSON.stringify that writes the project's documents, wherever in a frame they are.
    const reaches = (v: unknown, depth = 4): boolean =>
      v === state || v === small || (depth > 0 && !!v && typeof v === 'object' && Object.values(v).some((x) => reaches(x, depth - 1)));
    // And every one that writes a part of it, whose frame is made from the part's data as it was cut.
    const part = (v: unknown, depth = 3): boolean =>
      !!v &&
      typeof v === 'object' &&
      ((v as { kind?: unknown }).kind === 'chunk' || (depth > 0 && Object.values(v).some((x) => part(x, depth - 1))));
    const original = JSON.stringify;
    let written = 0;
    let partsWritten = 0;
    const spy = vi.spyOn(JSON, 'stringify').mockImplementation(((...args: Parameters<typeof JSON.stringify>) => {
      if (reaches(args[0])) written++;
      if (part(args[0])) partsWritten++;
      return original.apply(JSON, args);
    }) as typeof JSON.stringify);
    const parts = (requestId: string | null) =>
      until(
        () => {
          const found = socket.sent.flatMap((f) =>
            requestId === null
              ? f.type === 'rpc:event' && f.event === 'project:changed'
                ? [f.payload as { count: number }]
                : []
              : f.type === 'rpc:response' && f.requestId === requestId && f.ok
                ? [f.result as { count: number }]
                : []
          );
          return found.length && found.length === found[0].count ? found : undefined;
        },
        `every part of ${requestId ?? 'the change'}`
      );
    const whole = (found: unknown[]) => {
      const assembly = SnapshotAssembly.start(found[0])!;
      return (found.map((part) => assembly.add(part)).at(-1) as { value: unknown }).value;
    };
    try {
      call(socket, 'q1', 'project.snapshot');
      expect(whole(await parts('q1'))).toEqual({ ...big, previewRevision: 8 });
      h.manager.editorChanged();
      expect(whole(await parts(null))).toEqual(big);
      call(socket, 'q2', 'project.snapshot');
      expect(whole(await parts('q2'))).toEqual({ ...big, previewRevision: 8 });
      // The preview moves on with the project as it was: the same JSON, with its new revision.
      preview.revision = 10;
      call(socket, 'q3', 'project.snapshot');
      expect(whole(await parts('q3'))).toEqual({ ...big, previewRevision: 10 });
      expect(written).toBe(1);
      expect(partsWritten).toBe(0);
      // Another snapshot is written again, once, whether sent whole or asked for.
      h.env.snapshot = { ...SNAPSHOT, revision: 11, state: small };
      call(socket, 'q4', 'project.snapshot');
      expect(await answerTo(socket, 'q4')).toEqual(
        expect.objectContaining({ ok: true, result: { ...SNAPSHOT, revision: 11, state: small, previewRevision: 10 } })
      );
      h.manager.editorChanged();
      await until(
        () =>
          socket.sent.some((f) => f.type === 'rpc:event' && (f.payload as { snapshot?: { revision?: number } }).snapshot?.revision === 11),
        'the change sent whole'
      );
      expect(written).toBe(2);
    } finally {
      spy.mockRestore();
    }
  });

  it('holds a change back while the host is still sending, and sends it as it is once that has gone (#3888)', async () => {
    const h = editor({ timings: { eventsMs: 5 } });
    const { socket } = await letIn(h);
    const changes = () => socket.sent.filter((f) => f.type === 'rpc:event' && f.event === 'project:changed');
    socket.bufferedAmount = 9 * 1024 * 1024;
    h.env.snapshot = { ...SNAPSHOT, revision: 4 };
    h.manager.editorChanged();
    // Going down, however slowly: still held, and the connection kept.
    for (let left = 8.9; left > 8.5; left -= 0.1) {
      await new Promise((r) => setTimeout(r, 15));
      socket.bufferedAmount = left * 1024 * 1024;
    }
    expect(changes()).toHaveLength(0);
    expect(socket.closedWith).toBeNull();
    // Changed meanwhile, with nothing more said: what is sent is the project as it is once the backlog has gone.
    h.env.snapshot = { ...SNAPSHOT, revision: 5 };
    socket.bufferedAmount = 0;
    await until(() => changes().length, 'the change');
    await new Promise((r) => setTimeout(r, 30));
    expect(changes().map((f) => (f as { payload: { snapshot: { revision: number } } }).payload.snapshot.revision)).toEqual([5]);
  });

  it('gives up a connection whose backlog holds changes back without moving (#3888)', async () => {
    const h = editor({ timings: { eventsMs: 5, stalledMs: 60 } });
    const { socket } = await letIn(h);
    // Draining and filling again, never below the backlog, for longer than the deadline: moving, so kept.
    h.manager.editorChanged();
    for (let i = 0; i < 20; i++) {
      socket.bufferedAmount = (i % 2 ? 8.3 : 8.7) * 1024 * 1024;
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(socket.closedWith).toBeNull();
    // Where it is, and staying there: stopped.
    socket.bufferedAmount = 9 * 1024 * 1024;
    await until(() => socket.closedWith !== null, 'the connection given up');
    expect(socket.closedWith).toBe(4000);
    expect(h.manager.state.phase).toBe('reconnecting');
    expect(socket.sent.filter((f) => f.type === 'rpc:event' && f.event === 'project:changed')).toHaveLength(0);
  });

  it('refuses a snapshot too large even in parts, and announces such a change by its revision', async () => {
    const h = editor({ timings: { eventsMs: 5 } });
    const { socket } = await letIn(h);
    h.env.snapshot = { ...SNAPSHOT, revision: 9, state: { pad: 'x'.repeat(MAX_SNAPSHOT_BYTES) } as never };
    call(socket, 'q1', 'project.snapshot');
    expect(await answerTo(socket, 'q1')).toMatchObject({ ok: false, error: { code: 'TOO_LARGE' } });
    h.manager.editorChanged();
    const event = await until(() => socket.sent.find((f) => f.type === 'rpc:event' && f.event === 'project:changed'), 'the event');
    expect(event).toEqual({ type: 'rpc:event', event: 'project:changed', payload: { kind: 'too-large', revision: 9 } });
  });

  it('sends a snapshot without Project health’s findings when only they make it too large even in parts (#1797)', async () => {
    const h = editor({ timings: { eventsMs: 5 } });
    const { socket } = await letIn(h);
    const findings = [{ severity: 'warning' as const, code: 'IMAGE_UNFILLED', message: 'x'.repeat(MAX_SNAPSHOT_BYTES) }];
    h.env.snapshot = { ...SNAPSHOT, revision: 9, diagnostics: findings };
    call(socket, 'q1', 'project.snapshot');
    const answer = await answerTo(socket, 'q1');
    expect(answer).toMatchObject({ ok: true, result: { revision: 9 } });
    expect((answer as { result: object }).result).not.toHaveProperty('diagnostics');
    h.manager.editorChanged();
    const event = await until(() => socket.sent.find((f) => f.type === 'rpc:event' && f.event === 'project:changed'), 'the event');
    expect(event).toEqual({
      type: 'rpc:event',
      event: 'project:changed',
      payload: { kind: 'snapshot', snapshot: { ...SNAPSHOT, revision: 9 } }
    });
    // Findings that fit go with the documents.
    const small = [{ severity: 'warning' as const, code: 'IMAGE_UNFILLED', message: 'Home: an empty picture.' }];
    h.env.snapshot = { ...SNAPSHOT, revision: 10, diagnostics: small };
    call(socket, 'q2', 'project.snapshot');
    expect(await answerTo(socket, 'q2')).toMatchObject({ ok: true, result: { revision: 10, diagnostics: small } });
    // A project too large without its findings is said to be.
    h.env.snapshot = { ...SNAPSHOT, revision: 11, state: { pad: 'x'.repeat(MAX_SNAPSHOT_BYTES) } as never, diagnostics: [] };
    call(socket, 'q3', 'project.snapshot');
    expect(await answerTo(socket, 'q3')).toMatchObject({ ok: false, error: { code: 'TOO_LARGE' } });
  });

  it('sends guests each change once, however many come together, and the preview’s state when it changes', async () => {
    const h = editor({ timings: { eventsMs: 20 } });
    const { socket } = await letIn(h, 'copy-editor');
    const events = () => socket.sent.filter((f) => f.type === 'rpc:event');
    for (let i = 0; i < 5; i++) h.manager.editorChanged();
    await until(() => events().length === 2, 'the first events');
    expect(events()).toEqual([
      { type: 'rpc:event', event: 'runtime:status', payload: { state: 'ready' } },
      { type: 'rpc:event', event: 'project:changed', payload: { kind: 'snapshot', snapshot: SNAPSHOT } }
    ]);
    // Nothing a guest sees changed: nothing is sent.
    h.manager.editorChanged();
    await wait(60);
    expect(events().length).toBe(2);
    h.env.snapshot = { ...SNAPSHOT, revision: 4 };
    h.manager.editorChanged();
    await until(() => events().length === 3, 'the next change');
    expect(events()[2]).toMatchObject({ event: 'project:changed', payload: { kind: 'snapshot', snapshot: { revision: 4 } } });
  });

  it('sends again what it decided about a guest when the commands may have been lost with the connection', async () => {
    const h = editor();
    const { socket, roomId, publicKey, run } = await letIn(h);
    expect(h.manager.kick(run, 'g1')).toEqual({ ok: true });
    socket.drop(1006);
    const next = await until(() => h.sockets[1], 'the reconnect');
    // The relay never had the kick: its roster still lists her.
    await reclaimed(next, roomId, publicKey);
    expect(next.sent.filter((f) => f.type === 'guest:kick')).toEqual([{ type: 'guest:kick', guestId: 'g1' }]);
  });

  it('shows the editor where collaborators are, and nobody else', async () => {
    const h = editor();
    const { socket, run } = await letIn(h);
    socket.receive({ type: 'presence:changed', participant: { kind: 'guest', guestId: 'g1' }, presence: HERE });
    expect(h.presence.at(-1)).toEqual({
      workspaceKey: run.workspaceKey,
      runId: run.runId,
      guests: { g1: HERE },
      spotlights: {},
      activity: {},
      cursors: {}
    });
    // Made a viewer: gone from the editor at once, and what a viewer sends is not shown.
    h.manager.setRole(run, 'g1', 'viewer');
    expect(h.presence.at(-1)).toEqual({
      workspaceKey: run.workspaceKey,
      runId: run.runId,
      guests: {},
      spotlights: {},
      activity: {},
      cursors: {}
    });
    const shown = h.presence.length;
    socket.receive(roster('viewer'));
    socket.receive({ type: 'presence:changed', participant: { kind: 'guest', guestId: 'g1' }, presence: HERE });
    // Nor the presence of someone who was never let in.
    socket.receive({ type: 'presence:changed', participant: { kind: 'guest', guestId: 'g9' }, presence: HERE });
    expect(h.presence.length).toBe(shown);
  });

  it('answers nothing for a guest let in before the relay has confirmed it', async () => {
    const h = editor();
    const { socket, run } = await opened(h, [{ guestId: 'g1', displayName: 'Ann', status: 'pending' }]);
    expect(h.manager.admit(run, 'g1', 'collaborator')).toEqual({ ok: true });
    call(socket, 'q1', 'project.snapshot');
    call(socket, 'q2', 'project.apply', [EDIT]);
    expect(await answerTo(socket, 'q1')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    expect(await answerTo(socket, 'q2')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    expect(h.edits).toEqual([]);
  });

  it('ends a guest’s access as the host shortened it, before the relay confirms, a little before the relay would', async () => {
    const h = editor();
    const { socket, run, state } = await letIn(h);
    call(socket, 'q1', 'project.apply', [EDIT]);
    const edit = await until(() => h.edits[0], 'the edit');
    expect(h.manager.setGuestExpiry(run, 'g1', Date.now() + state.relayClockOffsetMs + GRANT_CLOCK_MARGIN_MS + 150)).toEqual({ ok: true });
    expect(edit.guest.check()).toBeNull();
    await wait(250);
    edit.release();
    expect(await answerTo(socket, 'q1')).toMatchObject({ ok: false, error: { code: 'EXPIRED' } });
  });

  it('holds a guest to every demotion still unconfirmed, however many changes follow', async () => {
    const h = editor();
    const { socket, run } = await letIn(h);
    for (const role of ['viewer', 'collaborator', 'viewer', 'collaborator'] as const) h.manager.setRole(run, 'g1', role);
    // The relay confirms the first pair only.
    socket.receive(roster('viewer'));
    socket.receive(roster('collaborator'));
    call(socket, 'q1', 'project.apply', [EDIT]);
    expect(await answerTo(socket, 'q1')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    socket.receive(roster('viewer'));
    socket.receive(roster('collaborator'));
    call(socket, 'q2', 'project.apply', [EDIT]);
    (await until(() => h.edits[0], 'the edit')).release();
    expect(await answerTo(socket, 'q2')).toMatchObject({ ok: true });
  });

  it('holds a guest to the least of every role change still unconfirmed, not only the first', async () => {
    const h = editor();
    const { socket, run } = await letIn(h);
    // The change waiting first is to a copy editor, which may make this edit; the one behind it, to a viewer, may not.
    for (const role of ['copy-editor', 'viewer', 'collaborator'] as const) h.manager.setRole(run, 'g1', role);
    call(socket, 'q1', 'project.apply', [EDIT]);
    expect(await answerTo(socket, 'q1')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    socket.receive(roster('copy-editor'));
    call(socket, 'q2', 'project.apply', [EDIT]);
    expect(await answerTo(socket, 'q2')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    socket.receive(roster('viewer'));
    socket.receive(roster('collaborator'));
    call(socket, 'q3', 'project.apply', [EDIT]);
    (await until(() => h.edits[0], 'the edit')).release();
    expect(await answerTo(socket, 'q3')).toMatchObject({ ok: true });
  });

  it('holds a copy editor to its own edits, and hands the editor each with the role it was checked as', async () => {
    const h = editor();
    const { socket } = await letIn(h, 'copy-editor');
    call(socket, 'q1', 'project.apply', [LAYOUT]);
    expect(await answerTo(socket, 'q1')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED', operationIndex: 0 } });
    expect(h.edits).toEqual([]);
    call(socket, 'q2', 'project.apply', [EDIT]);
    const edit = await until(() => h.edits[0], 'the edit');
    expect(edit.guest).toMatchObject({ guestId: 'g1', displayName: 'Ann', role: 'copy-editor' });
    edit.release();
    expect(await answerTo(socket, 'q2')).toMatchObject({ ok: true });
  });

  it('never lands a layout edit asked for before a collaborator was made a copy editor, though made a collaborator again', async () => {
    const h = editor();
    const { socket, run } = await letIn(h);
    // Ann's layout edit is waiting its turn when the host makes her a copy editor, then a collaborator again.
    call(socket, 'q1', 'project.apply', [LAYOUT]);
    const queued = await until(() => h.edits[0], 'the queued edit');
    expect(queued.guest.role).toBe('collaborator');
    expect(h.manager.setRole(run, 'g1', 'copy-editor')).toEqual({ ok: true });
    expect(h.manager.setRole(run, 'g1', 'collaborator')).toEqual({ ok: true });
    // One arriving before the relay confirms either may have been forwarded before the first: a copy editor's.
    call(socket, 'q2', 'project.apply', [LAYOUT]);
    expect(await answerTo(socket, 'q2')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED', operationIndex: 0 } });
    // A roster the relay sent before it had either still shows a collaborator: still a copy editor's.
    socket.receive(roster('collaborator'));
    call(socket, 'q3', 'project.apply', [LAYOUT]);
    expect(await answerTo(socket, 'q3')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED', operationIndex: 0 } });
    // Meanwhile her copy edits are made, as a copy editor's.
    call(socket, 'q4', 'project.apply', [EDIT]);
    const copy = await until(() => h.edits[1], 'the copy edit');
    expect(copy.guest.role).toBe('copy-editor');
    socket.receive(roster('copy-editor'));
    socket.receive(roster('collaborator'));
    // Both confirmed, and Ann a collaborator again: the edit asked for before the demotion still lands nothing.
    queued.release();
    expect(await answerTo(socket, 'q1')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    copy.release();
    expect(await answerTo(socket, 'q4')).toMatchObject({ ok: true });
    // Her layout edits from now on are a collaborator's.
    call(socket, 'q5', 'project.apply', [LAYOUT]);
    const later = await until(() => h.edits[2], 'the later edit');
    expect(later.guest.role).toBe('collaborator');
    later.release();
    expect(await answerTo(socket, 'q5')).toMatchObject({ ok: true });
  });

  it('keeps a copy editor’s waiting edit to its grant when made a collaborator, and refuses it when made a viewer', async () => {
    for (const role of ['collaborator', 'viewer'] as const) {
      const h = editor();
      const { socket, run } = await letIn(h, 'copy-editor');
      call(socket, 'q1', 'project.apply', [EDIT]);
      const edit = await until(() => h.edits[0], 'the edit');
      h.manager.setRole(run, 'g1', role);
      socket.receive(roster(role));
      // The editor still holds it to what a copy editor may change.
      expect(edit.guest.role).toBe('copy-editor');
      edit.release();
      expect(await answerTo(socket, 'q1'), role).toMatchObject(
        role === 'collaborator' ? { ok: true } : { ok: false, error: { code: 'PERMISSION_DENIED' } }
      );
    }
  });

  it('refuses a waiting edit when the relay says the guest holds less than it was asked as, whatever the host decided', async () => {
    for (const restored of [false, true]) {
      const h = editor();
      const { socket } = await letIn(h);
      call(socket, 'q1', 'project.apply', [LAYOUT]);
      const edit = await until(() => h.edits[0], 'the edit');
      // A roster that lists Ann as a copy editor, which the host never asked for, and perhaps one giving it back.
      socket.receive(roster('copy-editor'));
      if (restored) socket.receive(roster('collaborator'));
      edit.release();
      expect(await answerTo(socket, 'q1'), `restored: ${restored}`).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    }
  });

  it('stops showing where a collaborator is once made a copy editor', async () => {
    const h = editor();
    const { socket, run } = await letIn(h);
    socket.receive({ type: 'presence:changed', participant: { kind: 'guest', guestId: 'g1' }, presence: HERE });
    expect(h.presence.at(-1)).toEqual({
      workspaceKey: run.workspaceKey,
      runId: run.runId,
      guests: { g1: HERE },
      spotlights: {},
      activity: {},
      cursors: {}
    });
    h.manager.setRole(run, 'g1', 'copy-editor');
    expect(h.presence.at(-1)).toEqual({
      workspaceKey: run.workspaceKey,
      runId: run.runId,
      guests: {},
      spotlights: {},
      activity: {},
      cursors: {}
    });
    const shown = h.presence.length;
    // Neither before the relay confirms it nor after.
    socket.receive({ type: 'presence:changed', participant: { kind: 'guest', guestId: 'g1' }, presence: HERE });
    socket.receive(roster('copy-editor'));
    socket.receive({ type: 'presence:changed', participant: { kind: 'guest', guestId: 'g1' }, presence: HERE });
    expect(h.presence.length).toBe(shown);
  });

  it('sends the project only to guests it still lets in, when the relay lists one it has removed', async () => {
    const h = editor({ timings: { eventsMs: 5 } });
    const { socket, run } = await opened(h, [
      { guestId: 'g1', displayName: 'Ann', status: 'pending' },
      { guestId: 'g2', displayName: 'Bea', status: 'pending' }
    ]);
    h.manager.admit(run, 'g1', 'collaborator');
    h.manager.admit(run, 'g2', 'collaborator');
    socket.receive({
      type: 'room:roster',
      participants: [admittedAs('g1', 'Ann', 'collaborator'), admittedAs('g2', 'Bea', 'collaborator')]
    });
    expect(h.manager.kick(run, 'g2')).toEqual({ ok: true });
    h.manager.editorChanged();
    await until(() => socket.sent.some((f) => f.type === 'rpc:event' && f.event === 'project:changed'), 'the event');
    const events = socket.sent.filter((f) => f.type === 'rpc:event');
    expect(events.length).toBeGreaterThan(0);
    for (const e of events) expect(e).toMatchObject({ guestId: 'g1' });
  });

  it('sends the project’s documents only to guests that read them, never to a viewer, in a room of every role (#4324)', async () => {
    const h = editor({ timings: { eventsMs: 5 } });
    const { socket, run } = await opened(h, [
      { guestId: 'g1', displayName: 'Ann', status: 'pending' },
      { guestId: 'g2', displayName: 'Bea', status: 'pending' },
      { guestId: 'g3', displayName: 'Cy', status: 'pending' }
    ]);
    h.manager.admit(run, 'g1', 'viewer');
    h.manager.admit(run, 'g2', 'collaborator');
    h.manager.admit(run, 'g3', 'copy-editor');
    const everyone = (roles: [GuestRole, GuestRole, GuestRole]): FrameOf<'relay-to-host'> => ({
      type: 'room:roster',
      participants: [admittedAs('g1', 'Ann', roles[0]), admittedAs('g2', 'Bea', roles[1]), admittedAs('g3', 'Cy', roles[2])]
    });
    socket.receive(everyone(['viewer', 'collaborator', 'copy-editor']));
    const sentSince = (from: number, event: string) =>
      socket.sent
        .slice(from)
        .filter((f): f is Extract<FrameOf<'host-to-relay'>, { type: 'rpc:event' }> => f.type === 'rpc:event' && f.event === event);
    const changedTo = (from: number) => sentSince(from, 'project:changed').map((f) => f.guestId);

    let from = socket.sent.length;
    h.manager.editorChanged();
    await until(() => sentSince(from, 'project:changed').length === 2, 'the change');
    // The preview's state goes to everyone, in one frame; the documents to each guest that reads them, by name.
    expect(sentSince(from, 'runtime:status').map((f) => f.guestId)).toEqual([undefined]);
    expect(changedTo(from)).toEqual(['g2', 'g3']);

    // A change too large for one frame goes in parts, each to the readers alone.
    from = socket.sent.length;
    h.env.snapshot = { ...SNAPSHOT, revision: 9, state: { pad: 'é'.repeat(700 * 1024) } as never };
    h.manager.editorChanged();
    await until(() => sentSince(from, 'project:changed').length === 6, 'every part of the change');
    expect(new Set(changedTo(from))).toEqual(new Set(['g2', 'g3']));

    // Made a viewer, Bea is sent nothing more of the project from the moment the host decides it, before the relay
    // confirms, and cannot ask for it either.
    expect(h.manager.setRole(run, 'g2', 'viewer')).toEqual({ ok: true });
    from = socket.sent.length;
    h.env.snapshot = { ...SNAPSHOT, revision: 10 };
    h.manager.editorChanged();
    await until(() => sentSince(from, 'project:changed').length === 1, 'the next change');
    await wait(20);
    expect(changedTo(from)).toEqual(['g3']);
    socket.receive({ type: 'rpc:request', guestId: 'g2', requestId: 'b1', method: 'project.snapshot', args: [] });
    expect(await until(() => socket.sent.find((f) => f.type === 'rpc:response' && f.requestId === 'b1'), 'the refusal')).toMatchObject({
      ok: false,
      error: { code: 'PERMISSION_DENIED' }
    });

    // Nobody left who reads it: the preview's state still goes to everyone, and no documents to anybody.
    socket.receive(everyone(['viewer', 'viewer', 'copy-editor']));
    expect(h.manager.setRole(run, 'g3', 'viewer')).toEqual({ ok: true });
    socket.receive(everyone(['viewer', 'viewer', 'viewer']));
    from = socket.sent.length;
    h.env.snapshot = { ...SNAPSHOT, revision: 11, runtime: { state: 'starting' } };
    h.manager.editorChanged();
    await until(() => sentSince(from, 'runtime:status').length === 1, 'the preview’s state');
    await wait(20);
    expect(sentSince(from, 'runtime:status')[0]).toEqual({ type: 'rpc:event', event: 'runtime:status', payload: { state: 'starting' } });
    expect(changedTo(from)).toEqual([]);

    // Made a collaborator again once the relay confirms it, Ann reads the project: she asks for it, and is sent changes.
    expect(h.manager.setRole(run, 'g1', 'collaborator')).toEqual({ ok: true });
    socket.receive(everyone(['collaborator', 'viewer', 'viewer']));
    call(socket, 'a1', 'project.snapshot');
    expect(await answerTo(socket, 'a1')).toMatchObject({ ok: true, result: { revision: 11 } });
    from = socket.sent.length;
    h.env.snapshot = { ...SNAPSHOT, revision: 12 };
    h.manager.editorChanged();
    await until(() => sentSince(from, 'project:changed').length === 1, 'the change to Ann');
    expect(changedTo(from)).toEqual(['g1']);
  });

  it('tells guests each time the preview’s state changes', async () => {
    const h = editor({ timings: { eventsMs: 5 } });
    const { socket } = await letIn(h, 'viewer');
    const runtime = () => socket.sent.filter((f) => f.type === 'rpc:event' && f.event === 'runtime:status');
    h.manager.editorChanged();
    await until(() => runtime().length === 1, 'the first status');
    h.env.snapshot = { ...SNAPSHOT, runtime: { state: 'starting' } };
    h.manager.editorChanged();
    await until(() => runtime().length === 2, 'the next status');
    expect(runtime()[1]).toEqual({ type: 'rpc:event', event: 'runtime:status', payload: { state: 'starting' } });
  });

  it('sends again a role and an end of access the relay may never have had', async () => {
    const h = editor();
    const { socket, roomId, publicKey, run, now } = await letIn(h);
    const until2 = now + 60 * 60_000;
    h.manager.setRole(run, 'g1', 'viewer');
    h.manager.setGuestExpiry(run, 'g1', until2);
    socket.drop(1006);
    const next = await until(() => h.sockets[1], 'the reconnect');
    // The relay still has Ann as a collaborator with no end of her own.
    next.open();
    const nonce = newNonce();
    next.receive({ type: 'host:challenge', roomId, nonce });
    await until(() => sentOf(next, 'host:proof'), 'the proof');
    next.receive(ready(roomId));
    next.receive(roster('collaborator'));
    expect(next.sent.filter((f) => f.type === 'guest:set-role' || f.type === 'guest:set-expiry')).toEqual([
      { type: 'guest:set-role', guestId: 'g1', role: 'viewer' },
      { type: 'guest:set-expiry', guestId: 'g1', guestExpiresAt: until2 }
    ]);
    void publicKey;
    // Until it confirms, she is a viewer.
    call(next, 'q1', 'project.apply', [EDIT]);
    expect(await answerTo(next, 'q1')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
  });

  it('never lets in again a guest it removed, waiting or not', async () => {
    const h = editor();
    const { socket, roomId, publicKey, run } = await opened(h, [{ guestId: 'g1', displayName: 'Ann', status: 'pending' }]);
    expect(h.manager.kick(run, 'g1')).toEqual({ ok: true });
    expect(h.manager.admit(run, 'g1', 'viewer')).toMatchObject({ ok: false });
    socket.drop(1006);
    const next = await until(() => h.sockets[1], 'the reconnect');
    next.open();
    const nonce = newNonce();
    next.receive({ type: 'host:challenge', roomId, nonce });
    await until(() => sentOf(next, 'host:proof'), 'the proof');
    next.receive(ready(roomId));
    next.receive({ type: 'room:roster', participants: [{ guestId: 'g1', displayName: 'Ann', status: 'pending' }] });
    expect(next.sent.filter((f) => f.type === 'guest:kick')).toEqual([{ type: 'guest:kick', guestId: 'g1' }]);
    void publicKey;
  });
});

describe('spotlights, edits and connections in the editor (#768)', () => {
  const spotlight = {
    previewPath: '/about/',
    target: { owner: { kind: 'page' as const, id: 'pg_home' }, instancePath: [], nodeId: 'n_title' },
    x: 0.5,
    y: 0.25
  };
  const pointed = (guestId = 'g1'): FrameOf<'relay-to-host'> => ({ type: 'spotlight:pointed', guestId, spotlight });
  const last = (h: { presence: LivePresence[] }) => h.presence.at(-1)!;

  it('shows a spotlight from a guest let in, a viewer too, for a while, then takes it off', async () => {
    const h = editor({ timings: { spotlightMs: 60 } });
    const { socket, run } = await letIn(h, 'viewer');
    socket.receive(pointed());
    expect(last(h)).toMatchObject({
      workspaceKey: run.workspaceKey,
      runId: run.runId,
      guests: {},
      spotlights: { g1: { seq: expect.any(Number), spotlight } },
      activity: {}
    });
    // A newer one replaces it, under a new number, so the editor draws it from its start.
    const first = last(h).spotlights.g1.seq;
    socket.receive(pointed());
    expect(last(h).spotlights.g1.seq).toBeGreaterThan(first);
    await until(() => Object.keys(last(h).spotlights).length === 0, 'the spotlight to go');
    // Nobody the relay does not list as let in is shown.
    const shown = h.presence.length;
    socket.receive(pointed('g9'));
    expect(h.presence.length).toBe(shown);
  });

  it('takes a guest’s spotlight and presence off at once when it is removed', async () => {
    const h = editor();
    const { socket, run } = await letIn(h);
    socket.receive({ type: 'presence:changed', participant: { kind: 'guest', guestId: 'g1' }, presence: HERE });
    socket.receive(pointed());
    expect(Object.keys(last(h).spotlights)).toEqual(['g1']);
    h.manager.kick(run, 'g1');
    expect(last(h)).toEqual({ workspaceKey: run.workspaceKey, runId: run.runId, guests: {}, spotlights: {}, activity: {}, cursors: {} });
    // What arrives from it before the relay has removed it is not shown.
    const shown = h.presence.length;
    socket.receive(pointed());
    expect(h.presence.length).toBe(shown);
  });

  it('keeps a demoted guest’s spotlight but not where it was, nor its edit', async () => {
    // Made a viewer or a copy editor: either may still point, and neither shows anybody where it is.
    for (const role of ['viewer', 'copy-editor'] as const) {
      const h = editor();
      const { socket, run } = await letIn(h);
      socket.receive({ type: 'presence:changed', participant: { kind: 'guest', guestId: 'g1' }, presence: HERE });
      call(socket, 'q1', 'project.apply', [EDIT]);
      (await until(() => h.edits[0], 'the edit')).release();
      await answerTo(socket, 'q1');
      socket.receive(pointed());
      expect(Object.keys(last(h).activity)).toEqual(['g1']);
      h.manager.setRole(run, 'g1', role);
      expect(last(h).guests, role).toEqual({});
      expect(last(h).activity, role).toEqual({});
      expect(Object.keys(last(h).spotlights), role).toEqual(['g1']);
    }
  });

  it('takes each spotlight and edit off at its own time, one after another', async () => {
    const h = editor({ timings: { spotlightMs: 400, activityMs: 40 } });
    const { socket } = await letIn(h);
    socket.receive(pointed());
    call(socket, 'q1', 'project.apply', [EDIT]);
    (await until(() => h.edits[0], 'the edit')).release();
    await answerTo(socket, 'q1');
    expect(Object.keys(last(h).activity)).toEqual(['g1']);
    await until(() => Object.keys(last(h).activity).length === 0, 'the edit’s cue to go');
    // The spotlight, due later, is still shown, and goes at its own time.
    expect(Object.keys(last(h).spotlights)).toEqual(['g1']);
    await until(() => Object.keys(last(h).spotlights).length === 0, 'the spotlight to go');
  });

  it('tells an editor that starts following the session, a reloaded one too, where everyone is', async () => {
    const h = editor();
    const { socket, run } = await letIn(h);
    socket.receive({ type: 'presence:changed', participant: { kind: 'guest', guestId: 'g1' }, presence: HERE });
    h.manager.setPresence(run, HERE);
    const shown = h.presence.length;
    // The same place again, as a reloaded editor says it.
    expect(h.manager.setPresence(run, HERE)).toEqual({ ok: true });
    expect(h.presence.length).toBe(shown + 1);
    expect(last(h).guests).toEqual({ g1: HERE });
  });

  it('stops showing a guest whose connection dropped, until it is back and says where it is again', async () => {
    const h = editor();
    const { socket } = await letIn(h);
    socket.receive({ type: 'presence:changed', participant: { kind: 'guest', guestId: 'g1' }, presence: HERE });
    socket.receive(pointed());
    socket.receive({ type: 'room:roster', participants: [admittedAs('g1', 'Ann', 'collaborator', null, false)] });
    expect(last(h)).toEqual(expect.objectContaining({ guests: {}, spotlights: {}, activity: {} }));
    const shown = h.presence.length;
    socket.receive({ type: 'presence:changed', participant: { kind: 'guest', guestId: 'g1' }, presence: HERE });
    socket.receive(pointed());
    expect(h.presence.length).toBe(shown);
    socket.receive({ type: 'room:roster', participants: [admittedAs('g1', 'Ann', 'collaborator', null, true)] });
    socket.receive({ type: 'presence:changed', participant: { kind: 'guest', guestId: 'g1' }, presence: HERE });
    expect(last(h).guests).toEqual({ g1: HERE });
  });

  it('shows a collaborator editing what its edit changed once the edit is made, and tells the other collaborators', async () => {
    const h = editor({ timings: { activityMs: 60 } });
    const { socket } = await letIn(h);
    call(socket, 'q1', 'project.apply', [EDIT]);
    const edit = await until(() => h.edits[0], 'the edit');
    // Nothing is shown while the edit waits its turn.
    expect(h.presence.some((p) => Object.keys(p.activity).length)).toBe(false);
    edit.release();
    expect(await answerTo(socket, 'q1')).toMatchObject({ ok: true });
    const target = { owner: { kind: 'page', id: 'pg_home' }, instancePath: [], nodeId: 'n_title' };
    expect(last(h).activity).toEqual({ g1: { seq: expect.any(Number), target } });
    expect(socket.sent.filter((f) => f.type === 'activity:edit')).toEqual([{ type: 'activity:edit', guestId: 'g1', target }]);
    await until(() => Object.keys(last(h).activity).length === 0, 'the edit’s cue to go');
  });

  it('shows no edit for a copy, whose operations name what it was copied from', async () => {
    const h = editor();
    const { socket } = await letIn(h);
    call(socket, 'q1', 'project.apply', [
      { operations: [{ type: 'node.duplicate', owner: { kind: 'page', id: 'pg_home' }, nodeId: 'n_title' }] }
    ]);
    (await until(() => h.edits[0], 'the edit')).release();
    expect(await answerTo(socket, 'q1')).toMatchObject({ ok: true });
    expect(h.presence.some((p) => Object.keys(p.activity).length)).toBe(false);
    expect(socket.sent.some((f) => f.type === 'activity:edit')).toBe(false);
  });

  it('shows nothing for an edit that was not made', async () => {
    const h = editor();
    const { socket, run } = await letIn(h);
    call(socket, 'q1', 'project.apply', [EDIT]);
    const edit = await until(() => h.edits[0], 'the edit');
    h.manager.setRole(run, 'g1', 'viewer');
    edit.release();
    expect(await answerTo(socket, 'q1')).toMatchObject({ ok: false });
    expect(h.presence.some((p) => Object.keys(p.activity).length)).toBe(false);
    expect(socket.sent.some((f) => f.type === 'activity:edit')).toBe(false);
  });

  it('names the one element a batch changed, and nothing for any other batch', () => {
    const op = (owner: { kind: string; id: string }, nodeId: string) => ({
      type: 'node.setContent',
      owner,
      nodeId,
      field: 'text',
      value: 'x'
    });
    const home = { kind: 'page', id: 'pg_home' };
    expect(editTarget({ operations: [op(home, 'n1'), op(home, 'n1')] })).toEqual({ owner: home, instancePath: [], nodeId: 'n1' });
    expect(editTarget({ operations: [op({ kind: 'shell', id: 'header' }, 'n_logo')] })).toEqual({
      owner: { kind: 'shell', id: 'header' },
      instancePath: [],
      nodeId: 'n_logo'
    });
    expect(editTarget({ operations: [op(home, 'n1'), op(home, 'n2')] })).toBeNull();
    expect(editTarget({ operations: [op(home, 'n1'), op({ kind: 'page', id: 'pg_about' }, 'n1')] })).toBeNull();
    expect(editTarget({ operations: [op({ kind: 'component', id: 'c_card' }, 'n1')] })).toBeNull();
    expect(editTarget({ operations: [{ type: 'site.setName', name: 'Acme' }] })).toBeNull();
    // A copy or a duplicate leaves the element it names as it was: no edit is shown for it at all.
    expect(
      editTarget({ operations: [{ ...op(home, 'n1'), type: 'node.copy', toOwner: { kind: 'page', id: 'pg_about' } }] })
    ).toBeUndefined();
    expect(editTarget({ operations: [{ ...op(home, 'n1'), type: 'node.duplicate' }] })).toBeUndefined();
    expect(editTarget({ operations: [op(home, 'n1'), { ...op(home, 'n1'), type: 'node.duplicate' }] })).toBeUndefined();
    expect(
      editTarget({
        operations: [
          { type: 'page.update', pageId: 'pg_home', title: 'Home' },
          { ...op(home, 'n1'), type: 'node.duplicate' }
        ]
      })
    ).toBeUndefined();
    expect(editTarget({ operations: [op({ kind: 'page', id: 'p'.repeat(129) }, 'n1')] })).toBeNull();
    expect(editTarget({ operations: [op(home, 'n'.repeat(129))] })).toBeNull();
    expect(editTarget({ operations: [] })).toBeNull();
    expect(editTarget(null)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The host's AI for collaborators (#769)

/**
 * A host whose AI takes collaborators' requests the way the app's does: each request waits until the test starts it,
 * which asks the delegation whether it may still run, as the assistant asks just before installing the run.
 */
function withAi(h: ReturnType<typeof editor>) {
  const sends: Array<{
    opening: string;
    text: string;
    context: LiveAiContext;
    delegation: RunDelegation;
    start: (runId?: string) => string | null;
  }> = [];
  const stops: string[] = [];
  /** What each stop said of the request's changes (#6943): nothing, unless the guest chose. */
  const hows: Array<string | undefined> = [];
  const answers: Array<[string, string, LiveAiAnswerValue]> = [];
  h.manager.ai = {
    send: (opening, text, context, delegation) =>
      new Promise((resolve) => {
        sends.push({
          opening,
          text,
          context,
          delegation,
          start: (runId = `run-${sends.length}`) => {
            const refused = delegation.accept(runId);
            resolve(refused ? { ok: false, message: refused } : { ok: true, runId });
            return refused;
          }
        });
      }),
    stop: async (runId, how) => void (stops.push(runId), hows.push(how)),
    answer: (runId, questionId, answer) => (answers.push([runId, questionId, answer]), true)
  };
  return { sends, stops, hows, answers };
}

const PAGE_REQUEST: LiveAiContext = { scope: 'page', pageId: 'pg_home', selection: null, viewport: 1280 };
const aiCall = (socket: FakeSocket, requestId: string, method: 'ai.send' | 'ai.stop' | 'ai.answer', args: unknown[], guestId = 'g1') =>
  socket.receive({ type: 'rpc:request', guestId, requestId, method, args });
const aiEvents = (socket: FakeSocket, event: 'ai:access' | 'ai:turn') =>
  socket.sent.filter((f) => f.type === 'rpc:event' && f.event === event) as Array<Extract<FrameOf<'host-to-relay'>, { type: 'rpc:event' }>>;
const userMessage = (runId: string, text: string): ChatMessage => ({ id: `u-${runId}`, role: 'user', text, time: '', runId });
const reply = (runId: string, text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id: `a-${runId}`,
  role: 'assistant',
  text,
  time: '',
  runId,
  activities: [],
  ...extra
});
const event = (runId: string, e: Omit<AiEvent, 'runId' | 'conversationId'>): AiEvent => ({ runId, conversationId: 'conv-1', ...e });

/** Ann in as a collaborator, AI allowed (with `turnLimit`), and one request of hers asked for and started. */
async function running(opts: { turnLimit?: number | null; hostPaths?: string[] } = {}) {
  const h = editor({ hostPaths: opts.hostPaths ? () => opts.hostPaths! : undefined });
  const ai = withAi(h);
  const o = await letIn(h);
  expect(h.manager.setAi(o.run, 'g1', { allowed: true, turnLimit: opts.turnLimit ?? null })).toEqual({ ok: true });
  aiCall(o.socket, 's1', 'ai.send', ['Make the heading bigger', PAGE_REQUEST]);
  const sent = await until(() => ai.sends[0], 'the request');
  expect(sent.start('run-1')).toBeNull();
  expect(await answerTo(o.socket, 's1')).toMatchObject({ ok: true, result: { runId: 'run-1' } });
  return { h, ai, ...o, sent };
}

describe('the host’s AI for collaborators (#769)', () => {
  it('refuses a collaborator’s AI requests until the host allows them, and never asks the AI', async () => {
    const h = editor();
    const ai = withAi(h);
    const { socket } = await letIn(h);
    expect(h.manager.state).toMatchObject({ ai: { g1: { allowed: false, turnLimit: null, turnsUsed: 0 } } });
    aiCall(socket, 'q1', 'ai.send', ['Make the heading bigger', PAGE_REQUEST]);
    expect(await answerTo(socket, 'q1')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    aiCall(socket, 'q2', 'ai.stop', ['run-1']);
    expect(await answerTo(socket, 'q2')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    expect(ai.sends).toEqual([]);
    // Nobody but a collaborator is ever allowed, nor anyone at all while this computer has no AI to offer.
    const v = editor();
    withAi(v);
    const viewer = await letIn(v, 'viewer');
    expect(v.manager.setAi(viewer.run, 'g1', { allowed: true, turnLimit: null })).toMatchObject({ ok: false });
    const none = editor();
    const alone = await letIn(none);
    expect(none.manager.setAi(alone.run, 'g1', { allowed: true, turnLimit: null })).toMatchObject({ ok: false });
    // A limit that is not a number of requests is refused, whoever it is for.
    for (const turnLimit of [-1, 1.5, 101, '3'])
      expect(h.manager.setAi(h.manager.state as LiveRun & object as LiveRun, 'g1', { allowed: true, turnLimit })).toMatchObject({
        ok: false
      });
  });

  it('tells the guest how long its request has worked as of each send, a resent turn included (#6942)', async () => {
    const { h, socket } = await running();
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const workingMs = () => (aiEvents(socket, 'ai:turn').at(-1)!.payload as { turn: { workingMs?: number } }).turn.workingMs;
      h.manager.aiEvent(event('run-1', { kind: 'message', message: reply('run-1', '') }));
      h.manager.aiEvent(event('run-1', { kind: 'status', status: 'running', mode: 'edit', workingSince: now - 45_000 }));
      expect(workingMs()).toBe(45_000);
      now += 60_000;
      h.manager.aiEvent(event('run-1', { kind: 'message', message: reply('run-1', 'Bigger now.') }));
      expect(workingMs()).toBe(105_000);
      // A guest back from a dropped connection asks for the project, and is told its turn again as of now.
      now += 15_000;
      const sent = aiEvents(socket, 'ai:turn').length;
      call(socket, 'again', 'project.snapshot');
      await until(() => aiEvents(socket, 'ai:turn').length > sent, 'the turn again');
      expect(workingMs()).toBe(120_000);
      h.manager.aiEvent(event('run-1', { kind: 'status', status: 'awaiting-input', mode: 'edit' }));
      expect(workingMs()).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
  });

  it('runs an allowed collaborator’s request in the host’s AI, tells only that guest, and counts it against its limit', async () => {
    const { h, socket, run, sent } = await running({ turnLimit: 2 });
    expect(sent).toMatchObject({
      opening: '/sites/acme#1',
      text: 'Make the heading bigger',
      context: PAGE_REQUEST,
      delegation: { guestName: 'Ann' }
    });
    // Told when it was turned on, and again once its request was taken.
    expect(aiEvents(socket, 'ai:access').map((f) => [f.guestId, f.payload])).toEqual([
      ['g1', { allowed: true, turnsLeft: 2 }],
      ['g1', { allowed: true, turnsLeft: 1 }]
    ]);
    expect(h.manager.state).toMatchObject({ ai: { g1: { allowed: true, turnLimit: 2, turnsUsed: 1 } } });
    expect(sent.delegation.check()).toBeNull();
    // Another admission of the same guest would hear another conversation.
    expect(sent.delegation.grantId).toMatch(/^[0-9a-f-]{36}$/);
    expect(run).toBeTruthy();
  });

  it('names a request’s page by its title alone, never making the whole project over for guests to read it (#4296)', async () => {
    const titles: Array<[string, string]> = [];
    const h = editor({
      guestPageTitle: (opening, pageId) => (titles.push([opening, pageId]), pageId === 'pg_hours' ? 'Opening hours' : 'Another page')
    });
    const ai = withAi(h);
    const { socket, run } = await letIn(h);
    expect(h.manager.setAi(run, 'g1', { allowed: true, turnLimit: null })).toEqual({ ok: true });
    const reads = h.env.reads;
    aiCall(socket, 's1', 'ai.send', ['Make the heading bigger', { ...PAGE_REQUEST, pageId: 'pg_hours' }]);
    const sent = await until(() => ai.sends[0], 'the request');
    expect(sent.start('run-1')).toBeNull();
    expect(h.env.reads).toBe(reads);
    expect(titles).toEqual([['/sites/acme#1', 'pg_hours']]);
    h.manager.aiEvent(event('run-1', { kind: 'message', message: reply('run-1', 'Bigger now.') }));
    expect(aiEvents(socket, 'ai:turn').at(-1)!.payload).toMatchObject({ turn: { about: { scope: 'page', page: 'Opening hours' } } });
  });

  it('streams the guest’s own request to it alone, made safe to share, and nothing of anyone else’s', async () => {
    const { h, socket } = await running({
      hostPaths: ['/Users/host/site', '/Volumes/Private Work/Acme', '/Volumes', '/Volumes/Private Work/Acme/Secret Plans']
    });
    h.manager.aiEvent(event('run-1', { kind: 'message', message: userMessage('run-1', 'Make the heading bigger') }));
    h.manager.aiEvent(event('run-1', { kind: 'message', message: reply('run-1', '') }));
    h.manager.aiEvent(event('run-1', { kind: 'status', status: 'running', mode: 'edit' }));
    h.manager.aiEvent(event('run-1', { kind: 'text', text: 'Reading /Users/host/site/pages ' }));
    // A path part way written is held back until it can be taken out whole.
    h.manager.aiEvent(event('run-1', { kind: 'text', text: 'and /Users/host/si', at: 31 }));
    h.manager.aiEvent(event('run-1', { kind: 'text', text: 'te/x now', at: 49 }));
    // A path with a space in it is held back whole too, however the pieces fall.
    h.manager.aiEvent(event('run-1', { kind: 'text', text: '. Saved in /Volumes/Private ', at: 57 }));
    h.manager.aiEvent(event('run-1', { kind: 'text', text: 'Work/Acme today.', at: 85 }));
    // The host's own request, run after or beside it, is never the guest's to see.
    h.manager.aiEvent(event('run-host', { kind: 'message', message: reply('run-host', 'Host secret') }));
    const turns = aiEvents(socket, 'ai:turn');
    expect(turns.every((f) => f.guestId === 'g1')).toBe(true);
    const payloads = turns.map(
      (f) => f.payload as { kind: string; turn?: { reply: string; status: string | null; request: string }; text?: string; at?: number }
    );
    expect(payloads[0]).toMatchObject({ kind: 'turn', turn: { request: 'Make the heading bigger', reply: '', status: null } });
    expect(payloads.slice(-4)).toEqual([
      { kind: 'text', runId: 'run-1', at: 'Reading …/pages '.length, text: 'and ' },
      { kind: 'text', runId: 'run-1', at: 'Reading …/pages and '.length, text: '…/x now' },
      { kind: 'text', runId: 'run-1', at: 'Reading …/pages and …/x now'.length, text: '. Saved in ' },
      { kind: 'text', runId: 'run-1', at: 'Reading …/pages and …/x now. Saved in '.length, text: '… today.' }
    ]);
    expect(JSON.stringify(payloads)).not.toContain('/Users/host');
    expect(JSON.stringify(payloads)).not.toContain('Private');
    // A longer path written over a shorter one is held back whole, and an address on the host's network never goes.
    h.manager.aiEvent(event('run-1', { kind: 'text', text: ' See /Volumes/Private Work/Acme/Secret ', at: 101 }));
    h.manager.aiEvent(event('run-1', { kind: 'text', text: 'Plans and http://192.168.1.9:1234/v1 ', at: 140 }));
    const later = JSON.stringify(aiEvents(socket, 'ai:turn').map((f) => f.payload));
    expect(later).not.toContain('Secret');
    expect(later).not.toContain('192.168');
    expect(JSON.stringify(payloads)).not.toContain('Host secret');
    // Its end, with how it went, and nothing of it after: it can no longer be stopped or answered.
    h.manager.aiEvent(event('run-1', { kind: 'status', status: 'completed', mode: 'edit' }));
    // A reply that ends part way through a path has that end taken out.
    h.manager.aiEvent(
      event('run-1', {
        kind: 'message',
        message: reply('run-1', 'Done at /Users/host/site. Copied to /Volumes/Priv', {
          result: {
            status: 'completed',
            summary: 'Made it bigger.',
            changes: [{ label: 'Heading size', operations: ['node.setStyle'] }],
            validation: [],
            canUndo: true
          }
        })
      })
    );
    const last = aiEvents(socket, 'ai:turn').at(-1)!.payload;
    expect(last).toMatchObject({
      kind: 'turn',
      turn: {
        reply: 'Done at …. Copied to …',
        result: { status: 'completed', summary: 'Made it bigger.', changes: [{ label: 'Heading size' }] }
      }
    });
    expect(JSON.stringify(last)).not.toContain('node.setStyle');
    const count = aiEvents(socket, 'ai:turn').length;
    h.manager.aiEvent(event('run-1', { kind: 'text', text: 'late' }));
    expect(aiEvents(socket, 'ai:turn')).toHaveLength(count);
    aiCall(socket, 'q9', 'ai.stop', ['run-1']);
    expect(await answerTo(socket, 'q9')).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
  });

  it('stops a guest’s request and keeps its changes as the guest asks, telling it so until it ends (#6943)', async () => {
    const { h, socket, ai } = await running();
    h.manager.aiEvent(event('run-1', { kind: 'message', message: userMessage('run-1', 'Make the heading bigger') }));
    h.manager.aiEvent(event('run-1', { kind: 'message', message: reply('run-1', 'Making it bigger.') }));
    aiCall(socket, 'q1', 'ai.stop', ['run-1', 'keep']);
    expect(await answerTo(socket, 'q1')).toMatchObject({ ok: true, result: { stopped: true } });
    expect([ai.stops, ai.hows]).toEqual([['run-1'], ['keep']]);
    const turns = () => aiEvents(socket, 'ai:turn').map((f) => (f.payload as { turn: Record<string, unknown> }).turn);
    h.manager.aiEvent(event('run-1', { kind: 'status', status: 'validating', mode: 'edit', keeping: true }));
    await until(() => turns().at(-1)?.keeping, 'the turn that says it');
    expect(turns().at(-1)).toMatchObject({ status: 'validating', keeping: true, result: null });
    // Stop and undo after it says nothing of keeping any more.
    aiCall(socket, 'q2', 'ai.stop', ['run-1']);
    expect(await answerTo(socket, 'q2')).toMatchObject({ ok: true });
    expect(ai.hows).toEqual(['keep', undefined]);
    h.manager.aiEvent(event('run-1', { kind: 'status', status: 'stopping', mode: 'edit' }));
    await until(() => turns().at(-1)?.status === 'stopping', 'the turn being undone');
    expect(turns().at(-1)).not.toHaveProperty('keeping');
  });

  it('tells a guest coming back how its request stands, and ends it when the host loses the relay', async () => {
    const { h, socket, ai, roomId } = await running({ hostPaths: ['/Users/host/site'] });
    h.manager.aiEvent(event('run-1', { kind: 'message', message: userMessage('run-1', 'Make the heading bigger') }));
    h.manager.aiEvent(
      event('run-1', {
        kind: 'message',
        message: reply('run-1', 'Which heading? ', { questions: [{ id: 'q1', text: 'Which one?', choices: ['Top', 'Bottom'] }] })
      })
    );
    // The guest asks for the project on coming back: it is told its access and its request again, question and all.
    const before = aiEvents(socket, 'ai:turn').length;
    call(socket, 'q1', 'project.snapshot');
    await answerTo(socket, 'q1');
    expect(
      aiEvents(socket, 'ai:turn')
        .slice(before)
        .map((f) => f.payload)
    ).toEqual([
      {
        kind: 'turn',
        turn: expect.objectContaining({
          runId: 'run-1',
          question: { id: 'q1', text: 'Which one?', choices: ['Top', 'Bottom'] },
          result: null
        })
      }
    ]);
    // The relay drops: the host cannot hear whether the guest is still there, so its request is stopped.
    socket.drop(1006);
    expect(ai.stops).toEqual(['run-1']);
    const next = await until(() => h.sockets[1], 'the reconnect socket');
    next.open();
    next.receive({ type: 'host:challenge', roomId, nonce: newNonce() });
    await until(() => sentOf(next, 'host:proof'), 'the proof');
    next.receive(ready(roomId));
    next.receive(roster('collaborator'));
    // Taken back, the guest is told its request ended, and why, and that it may ask again.
    await until(() => aiEvents(next, 'ai:turn').length, 'the ending sent again');
    expect(aiEvents(next, 'ai:turn').at(-1)!.payload).toMatchObject({
      kind: 'turn',
      turn: { runId: 'run-1', question: null, result: { status: 'cancelled', summary: expect.stringContaining('connection') } }
    });
    expect(aiEvents(next, 'ai:access').at(-1)!.payload).toEqual({ allowed: true, turnsLeft: null });
  });

  it('never starts a request whose acceptance finds the connection gone, nor one asked for on a connection let go', async () => {
    const h = editor();
    const ai = withAi(h);
    const { socket, run, roomId } = await letIn(h);
    expect(h.manager.setAi(run, 'g1', { allowed: true, turnLimit: null })).toEqual({ ok: true });
    aiCall(socket, 'q1', 'ai.send', ['One', PAGE_REQUEST]);
    const first = await until(() => ai.sends[0], 'the request');
    // Telling the guest its access gives the connection up (it has stopped moving).
    socket.bufferedAmount = MAX_SOCKET_BACKLOG_BYTES + 1;
    expect(first.start('run-1')).not.toBeNull();
    expect(h.manager.state).toMatchObject({ ai: { g1: { turnsUsed: 0 } } });
    // A request that never started never shows as one, stopped or otherwise.
    expect(aiEvents(socket, 'ai:turn')).toEqual([]);
    // A request asked for before the drop and accepted once the room is taken back never runs either.
    const next = await until(() => h.sockets[1], 'the reconnect socket');
    next.open();
    next.receive({ type: 'host:challenge', roomId, nonce: newNonce() });
    await until(() => sentOf(next, 'host:proof'), 'the proof');
    next.receive(ready(roomId));
    next.receive(roster('collaborator'));
    aiCall(next, 'q2', 'ai.send', ['Two', PAGE_REQUEST]);
    const second = await until(() => ai.sends[1], 'the second request');
    expect(second.start('run-2')).toBeNull();
    expect(h.manager.state).toMatchObject({ ai: { g1: { turnsUsed: 1 } } });
  });

  it('tells a guest how a request it lost access to really ended, when it was more than a stop', async () => {
    const { h, socket, run } = await running();
    h.manager.aiEvent(event('run-1', { kind: 'message', message: reply('run-1', '') }));
    // A bare ending is never sent ahead of the message that says what the request did.
    const before = aiEvents(socket, 'ai:turn').length;
    h.manager.aiEvent(event('run-1', { kind: 'status', status: 'completed', mode: 'edit' }));
    expect(aiEvents(socket, 'ai:turn')).toHaveLength(before);
    // Taken away as it finished: the guest is told it stopped, then that its changes were in fact kept.
    expect(h.manager.setAi(run, 'g1', { allowed: false, turnLimit: null })).toEqual({ ok: true });
    expect(aiEvents(socket, 'ai:turn').at(-1)!.payload).toMatchObject({ turn: { result: { status: 'cancelled' } } });
    h.manager.aiEvent(event('run-1', { kind: 'text', text: 'progress after the stop' }));
    h.manager.aiEvent(
      event('run-1', {
        kind: 'message',
        message: reply('run-1', 'Done.', {
          result: { status: 'completed', summary: 'Done.', changes: [{ label: 'Heading' }], validation: [], canUndo: true }
        })
      })
    );
    const turns = aiEvents(socket, 'ai:turn').map((f) => f.payload);
    expect(JSON.stringify(turns)).not.toContain('progress after the stop');
    expect(turns.at(-1)).toMatchObject({
      kind: 'turn',
      turn: { runId: 'run-1', result: { status: 'completed', changes: [{ label: 'Heading' }] } }
    });
    // A stop that was only a stop keeps the reason the guest was given.
    const again = await running();
    expect(again.h.manager.setRole(again.run, 'g1', 'viewer')).toEqual({ ok: true });
    const told = aiEvents(again.socket, 'ai:turn').length;
    again.h.manager.aiEvent(
      event('run-1', {
        kind: 'message',
        message: reply('run-1', 'Stopped.', {
          result: { status: 'cancelled', summary: 'Stopped.', changes: [], validation: [], canUndo: false }
        })
      })
    );
    expect(aiEvents(again.socket, 'ai:turn')).toHaveLength(told);
  });

  it('keeps a request’s real ending when the connection gives way as it is sent', async () => {
    const { h, socket, roomId } = await running();
    h.manager.aiEvent(event('run-1', { kind: 'message', message: reply('run-1', '') }));
    socket.bufferedAmount = MAX_SOCKET_BACKLOG_BYTES + 1;
    h.manager.aiEvent(
      event('run-1', {
        kind: 'message',
        message: reply('run-1', 'Done.', {
          result: { status: 'completed', summary: 'Done.', changes: [{ label: 'Heading' }], validation: [], canUndo: true }
        })
      })
    );
    const next = await until(() => h.sockets[1], 'the reconnect socket');
    next.open();
    next.receive({ type: 'host:challenge', roomId, nonce: newNonce() });
    await until(() => sentOf(next, 'host:proof'), 'the proof');
    next.receive(ready(roomId));
    next.receive(roster('collaborator'));
    await until(() => aiEvents(next, 'ai:turn').length, 'the ending sent again');
    expect(aiEvents(next, 'ai:turn').at(-1)!.payload).toMatchObject({
      kind: 'turn',
      turn: { runId: 'run-1', result: { status: 'completed', changes: [{ label: 'Heading' }] } }
    });
  });

  it('never lets a guest start a request while the host is away from the relay', async () => {
    const h = editor();
    const ai = withAi(h);
    const { socket, run } = await letIn(h);
    expect(h.manager.setAi(run, 'g1', { allowed: true, turnLimit: null })).toEqual({ ok: true });
    aiCall(socket, 'q1', 'ai.send', ['Make the heading bigger', PAGE_REQUEST]);
    const late = await until(() => ai.sends[0], 'the request');
    socket.drop(1006);
    expect(late.start('run-1')).not.toBeNull();
    expect(h.manager.state).toMatchObject({ ai: { g1: { turnsUsed: 0 } } });
  });

  it('lets a guest stop or answer only its own request while it runs', async () => {
    const { socket, ai, h } = await running();
    aiCall(socket, 'q1', 'ai.stop', ['run-host']);
    expect(await answerTo(socket, 'q1')).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    aiCall(socket, 'q2', 'ai.answer', ['run-host', 'qn', 'Yes']);
    expect(await answerTo(socket, 'q2')).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    aiCall(socket, 'q3', 'ai.answer', ['run-1', 'qn', 'Yes']);
    expect(await answerTo(socket, 'q3')).toMatchObject({ ok: true, result: true });
    expect(ai.answers).toEqual([['run-1', 'qn', 'Yes']]);
    // A picture answers only from those the question offered (#2029): never another of the host's images, nor one for a
    // question that offered none, nor a document it listed.
    h.manager.aiEvent(
      event('run-1', {
        kind: 'message',
        message: reply('run-1', '', {
          questions: [
            {
              id: 'qn',
              text: 'Which photo?',
              choices: [],
              images: [
                { assetId: 'img-1', name: 'Hero' },
                { assetId: 'img-2', name: 'Hero' },
                { assetId: 'doc-1', name: 'Menu', kind: 'document' }
              ]
            },
            { id: 'qt', text: 'Which?', choices: ['A'] }
          ]
        })
      })
    );
    aiCall(socket, 'q3b', 'ai.answer', ['run-1', 'qn', { assetId: 'img-2' }]);
    expect(await answerTo(socket, 'q3b')).toMatchObject({ ok: true, result: true });
    for (const [id, args] of [
      ['q3c', ['run-1', 'qn', { assetId: 'img-9' }]],
      ['q3d', ['run-1', 'qn', { assetId: 'doc-1' }]],
      ['q3e', ['run-1', 'qt', { assetId: 'img-1' }]],
      ['q3f', ['run-1', 'qx', { assetId: 'img-1' }]]
    ] as const) {
      aiCall(socket, id, 'ai.answer', [...args]);
      expect(await answerTo(socket, id), id).toMatchObject({ ok: true, result: false });
    }
    aiCall(socket, 'q3g', 'ai.answer', ['run-host', 'qn', { assetId: 'img-2' }]);
    expect(await answerTo(socket, 'q3g')).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    expect(ai.answers).toEqual([
      ['run-1', 'qn', 'Yes'],
      ['run-1', 'qn', { assetId: 'img-2' }]
    ]);
    aiCall(socket, 'q4', 'ai.stop', ['run-1']);
    expect(await answerTo(socket, 'q4')).toMatchObject({ ok: true });
    expect(ai.stops).toEqual(['run-1']);
  });

  for (const how of ['AI turned off', 'made a viewer', 'removed', 'gone from the room'] as const)
    it(`stops the guest’s request and refuses the next when it is ${how}`, async () => {
      const { h, socket, run, ai, sent } = await running();
      const before = aiEvents(socket, 'ai:turn').length;
      if (how === 'AI turned off') expect(h.manager.setAi(run, 'g1', { allowed: false, turnLimit: null })).toEqual({ ok: true });
      else if (how === 'made a viewer') expect(h.manager.setRole(run, 'g1', 'viewer')).toEqual({ ok: true });
      else if (how === 'removed') expect(h.manager.kick(run, 'g1')).toEqual({ ok: true });
      else socket.receive({ type: 'room:roster', participants: [] });
      expect(ai.stops).toEqual(['run-1']);
      // The guest is told its request ended, and why, never that its changes were taken back; nothing more of it
      // reaches the guest, and nothing more it does lands.
      expect(aiEvents(socket, 'ai:turn')).toHaveLength(before + 1);
      expect(aiEvents(socket, 'ai:turn').at(-1)!.payload).toMatchObject({
        kind: 'turn',
        turn: { runId: 'run-1', result: { status: 'cancelled', summary: expect.stringMatching(/stopped\.$/) } }
      });
      h.manager.aiEvent(event('run-1', { kind: 'message', message: reply('run-1', 'Still going') }));
      expect(aiEvents(socket, 'ai:turn')).toHaveLength(before + 1);
      expect(sent.delegation.check()).not.toBeNull();
      if (how === 'AI turned off' || how === 'made a viewer')
        expect(aiEvents(socket, 'ai:access').at(-1)!.payload).toEqual({ allowed: false, turnsLeft: null });
      aiCall(socket, 'q2', 'ai.send', ['Again', PAGE_REQUEST]);
      expect(await answerTo(socket, 'q2')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
      expect(ai.sends).toHaveLength(1);
      if (how === 'gone from the room') expect(h.manager.state).not.toHaveProperty('ai.g1');
      // AI given back after being turned off starts from the requests already made.
      if (how === 'AI turned off') {
        expect(h.manager.setAi(run, 'g1', { allowed: true, turnLimit: 1 })).toEqual({ ok: true });
        expect(aiEvents(socket, 'ai:access').at(-1)!.payload).toEqual({ allowed: true, turnsLeft: 0 });
      }
      // A collaborator again has no AI until the host turns it on again.
      if (how === 'made a viewer') {
        expect(h.manager.setRole(run, 'g1', 'collaborator')).toEqual({ ok: true });
        socket.receive(roster('collaborator'));
        expect(h.manager.state).toMatchObject({ ai: { g1: { allowed: false } } });
      }
    });

  it('never lets one guest stop or answer another’s request', async () => {
    const h = editor();
    const ai = withAi(h);
    const o = await opened(h, [
      { guestId: 'g1', displayName: 'Ann', status: 'pending' },
      { guestId: 'g2', displayName: 'Bo', status: 'pending' }
    ]);
    expect(h.manager.admit(o.run, 'g1', 'collaborator')).toEqual({ ok: true });
    expect(h.manager.admit(o.run, 'g2', 'collaborator')).toEqual({ ok: true });
    o.socket.receive({
      type: 'room:roster',
      participants: [admittedAs('g1', 'Ann', 'collaborator'), admittedAs('g2', 'Bo', 'collaborator')]
    });
    for (const id of ['g1', 'g2']) expect(h.manager.setAi(o.run, id, { allowed: true, turnLimit: null })).toEqual({ ok: true });
    aiCall(o.socket, 's1', 'ai.send', ['Bigger', PAGE_REQUEST]);
    (await until(() => ai.sends[0], 'Ann’s request')).start('run-1');
    expect(await answerTo(o.socket, 's1')).toMatchObject({ ok: true });
    aiCall(o.socket, 'q1', 'ai.stop', ['run-1'], 'g2');
    expect(await answerTo(o.socket, 'q1')).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    aiCall(o.socket, 'q2', 'ai.answer', ['run-1', 'qn', 'Yes'], 'g2');
    expect(await answerTo(o.socket, 'q2')).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    expect(ai.stops).toEqual([]);
    expect(ai.answers).toEqual([]);
    // Each admission hears its own turns alone.
    expect(ai.sends[0].delegation.grantId).not.toBe(
      (h.manager as unknown as { run: { grants: Map<string, { id: string }> } }).run.grants.get('g2')!.id
    );
    // Turning one guest's AI off leaves the other's as it was.
    expect(h.manager.setRole(o.run, 'g2', 'viewer')).toEqual({ ok: true });
    expect(h.manager.state).toMatchObject({ ai: { g1: { allowed: true }, g2: { allowed: false } } });
    expect(ai.stops).toEqual([]);
  });

  it('never runs a request asked for before AI was taken away, even once it is given back, and spends nothing on it', async () => {
    const h = editor();
    const ai = withAi(h);
    const { socket, run } = await letIn(h);
    expect(h.manager.setAi(run, 'g1', { allowed: true, turnLimit: 1 })).toEqual({ ok: true });
    aiCall(socket, 'q1', 'ai.send', ['Make the heading bigger', PAGE_REQUEST]);
    const late = await until(() => ai.sends[0], 'the request');
    // While the assistant reads the conversation, the host takes AI away and gives it back.
    expect(h.manager.setAi(run, 'g1', { allowed: false, turnLimit: 1 })).toEqual({ ok: true });
    expect(h.manager.setAi(run, 'g1', { allowed: true, turnLimit: 1 })).toEqual({ ok: true });
    expect(late.start('run-1')).not.toBeNull();
    expect(await answerTo(socket, 'q1')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    expect(h.manager.state).toMatchObject({ ai: { g1: { allowed: true, turnsUsed: 0 } } });
    // No request of hers is running, so no event of the run that did start instead reaches her.
    h.manager.aiEvent(event('run-1', { kind: 'message', message: reply('run-1', 'Host run') }));
    expect(aiEvents(socket, 'ai:turn')).toEqual([]);
    // Refused, it is no longer on its way: her next request reaches the AI.
    aiCall(socket, 'q2', 'ai.send', ['Again', PAGE_REQUEST]);
    await until(() => ai.sends[1], 'the next request');
    // And a limit lowered to none while it is on its way keeps it from running, spending nothing.
    expect(h.manager.setAi(run, 'g1', { allowed: true, turnLimit: 0 })).toEqual({ ok: true });
    expect(ai.sends[1].start('run-2')).not.toBeNull();
    expect(h.manager.state).toMatchObject({ ai: { g1: { turnsUsed: 0 } } });
  });

  it('gives a request back to the guest when the host’s AI setup stopped it, and only then (#1805)', async () => {
    const failed = {
      status: 'failed' as const,
      summary: 'Add your OpenAI API key in Settings to use the assistant.',
      changes: [],
      validation: [],
      canUndo: false,
      repair: 'key' as const
    };
    const { h, socket, ai, sent } = await running({ turnLimit: 3 });
    // A first request that went through is spent for good.
    h.manager.aiEvent(
      event('run-1', {
        kind: 'message',
        message: reply('run-1', 'Done.', { result: { status: 'completed', summary: 'Done.', changes: [], validation: [], canUndo: true } })
      })
    );
    aiCall(socket, 's2', 'ai.send', ['Make it red', PAGE_REQUEST]);
    expect((await until(() => ai.sends[1], 'the second request')).start('run-2')).toBeNull();
    expect(await answerTo(socket, 's2')).toMatchObject({ ok: true });
    expect(h.manager.state).toMatchObject({ ai: { g1: { turnsUsed: 2 } } });
    h.manager.aiEvent(event('run-2', { kind: 'message', message: reply('run-2', '') }));
    h.manager.aiEvent(event('run-2', { kind: 'message', message: reply('run-2', '', { result: failed }) }));
    // The guest is told it failed on the host's setup, and that the request it spent is its own again.
    expect(aiEvents(socket, 'ai:turn').at(-1)!.payload).toMatchObject({
      kind: 'turn',
      turn: { runId: 'run-2', result: { status: 'failed', summary: LIVE_AI_SETUP_PROBLEM, setupFailure: true } }
    });
    expect(aiEvents(socket, 'ai:access').at(-1)!.payload).toEqual({ allowed: true, turnsLeft: 2 });
    expect(h.manager.state).toMatchObject({ ai: { g1: { turnsUsed: 1 } } });
    // Heard again, the same ending gives nothing more back, and the run is never stopped once it has ended.
    h.manager.aiEvent(event('run-2', { kind: 'message', message: reply('run-2', '', { result: failed }) }));
    expect(h.manager.state).toMatchObject({ ai: { g1: { turnsUsed: 1 } } });
    expect(ai.stops).toEqual([]);
    expect(sent.delegation.grantId).toBeTruthy();
    // One that changed something is still spent, whatever stopped it.
    const changed = await running({ turnLimit: 3 });
    changed.h.manager.aiEvent(
      event('run-1', { kind: 'message', message: reply('run-1', '', { result: { ...failed, changes: [{ label: 'Heading' }] } }) })
    );
    expect(changed.h.manager.state).toMatchObject({ ai: { g1: { turnsUsed: 1 } } });
    expect(aiEvents(changed.socket, 'ai:turn').at(-1)!.payload).not.toMatchObject({ turn: { result: { setupFailure: true } } });
    // A request that failed for any other reason is still spent.
    const other = await running({ turnLimit: 3 });
    other.h.manager.aiEvent(
      event('run-1', {
        kind: 'message',
        message: reply('run-1', '', {
          result: { status: 'failed', summary: 'The AI request failed: overloaded', changes: [], validation: [], canUndo: false }
        })
      })
    );
    expect(other.h.manager.state).toMatchObject({ ai: { g1: { turnsUsed: 1 } } });
    // One the host took AI away from as it failed on the setup is given back too, and the guest told it is still off.
    const revoked = await running({ turnLimit: 3 });
    expect(revoked.h.manager.setAi(revoked.run, 'g1', { allowed: false, turnLimit: 3 })).toEqual({ ok: true });
    // No provider chosen at all is the host's setup too.
    revoked.h.manager.aiEvent(
      event('run-1', {
        kind: 'message',
        message: reply('run-1', '', {
          result: { ...failed, summary: 'Choose an AI provider in Settings to use the assistant.', repair: 'settings' }
        })
      })
    );
    expect(revoked.h.manager.state).toMatchObject({ ai: { g1: { allowed: false, turnsUsed: 0 } } });
    expect(aiEvents(revoked.socket, 'ai:access').at(-1)!.payload).toEqual({ allowed: false, turnsLeft: null });
    expect(aiEvents(revoked.socket, 'ai:turn').at(-1)!.payload).toMatchObject({ turn: { runId: 'run-1', result: { setupFailure: true } } });
  });

  it('holds a guest to its limit on requests, and to one on its way at a time', async () => {
    const h = editor();
    const ai = withAi(h);
    const { socket, run } = await letIn(h);
    expect(h.manager.setAi(run, 'g1', { allowed: true, turnLimit: 1 })).toEqual({ ok: true });
    aiCall(socket, 'q1', 'ai.send', ['One', PAGE_REQUEST]);
    aiCall(socket, 'q2', 'ai.send', ['Two', PAGE_REQUEST]);
    expect(await answerTo(socket, 'q2')).toMatchObject({ ok: false, error: { code: 'BUSY' } });
    (await until(() => ai.sends[0], 'the request')).start('run-1');
    expect(await answerTo(socket, 'q1')).toMatchObject({ ok: true });
    expect(aiEvents(socket, 'ai:access').at(-1)!.payload).toEqual({ allowed: true, turnsLeft: 0 });
    aiCall(socket, 'q3', 'ai.send', ['Three', PAGE_REQUEST]);
    expect(await answerTo(socket, 'q3')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    expect(ai.sends).toHaveLength(1);
    // Its request still running can be stopped once the limit is spent.
    aiCall(socket, 'q4', 'ai.stop', ['run-1']);
    expect(await answerTo(socket, 'q4')).toMatchObject({ ok: true });
  });

  it('stops the guest’s request when the session ends', async () => {
    const { h, ai } = await running();
    (h.manager as unknown as { timings: LiveHostTimings }).timings.stopMs = 20;
    await h.manager.end();
    expect(ai.stops).toEqual(['run-1']);
  });
});

/**
 * A host whose notes are kept in memory. Each change is held until the test lets it go, as the notes file's queue
 * would hold it, then checked as the keeper checks it just before writing.
 */
function noteKeeper(opts: { timings?: Partial<LiveHostTimings> } = {}) {
  const kept: LiveNote[] = [];
  const changes: Array<{ kind: string; args: unknown[]; release: () => void; result: Promise<LiveNotesAnswer> }> = [];
  const hold = (kind: string, args: unknown[], check: () => RpcError | null, make: () => void) => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const result = held.then((): LiveNotesAnswer => {
      const refused = check();
      if (refused) return { ok: false, error: refused };
      make();
      return { ok: true, notes: { notes: [...kept], guestNotes: true } };
    });
    changes.push({ kind, args, release, result });
    return result;
  };
  const notes: LiveHostNotes = {
    list: async () => ({ ok: true, notes: { notes: [...kept], guestNotes: true, places: {}, paths: {} } }),
    add: (_opening, author, draft, check) =>
      hold('add', [author, draft], check, () =>
        kept.unshift({
          id: `n${kept.length + 1}`,
          text: draft.text,
          authorName: author.name,
          authorRole: author.role,
          createdAt: 1,
          pageId: 'p_home',
          target: null,
          resolved: false
        })
      ),
    resolve: (_opening, id, resolved, check) =>
      hold('resolve', [id, resolved], check, () => kept.forEach((n) => n.id === id && (n.resolved = resolved))),
    delete: (_opening, id, check) =>
      hold('delete', [id], check, () =>
        kept.splice(
          kept.findIndex((n) => n.id === id),
          1
        )
      )
  };
  const h = editor({ ...opts, notes } as never);
  return { ...h, kept, changes };
}

const NOTE: NoteDraft = { text: 'Swap this hero photo', previewPath: '/' };
const releaseAll = (h: ReturnType<typeof noteKeeper>) => h.changes.forEach((c) => c.release());

describe('guests’ notes (#770)', () => {
  it('lets a viewer read the notes and leave one, naming them, and nothing more', async () => {
    const h = noteKeeper();
    const { socket } = await letIn(h, 'viewer');
    call(socket, 'q1', 'notes.add', [NOTE]);
    const add = await until(() => h.changes[0], 'the note');
    expect(add.args).toEqual([{ name: 'Ann', role: 'viewer' }, NOTE]);
    add.release();
    expect(await answerTo(socket, 'q1')).toEqual({
      type: 'rpc:response',
      guestId: 'g1',
      requestId: 'q1',
      method: 'notes.add',
      ok: true,
      result: NOTE_KEPT
    });
    call(socket, 'q2', 'notes.list');
    expect(await answerTo(socket, 'q2')).toMatchObject({
      ok: true,
      result: { notes: [{ text: 'Swap this hero photo', authorName: 'Ann', authorRole: 'viewer' }], guestNotes: true }
    });
    for (const [method, args] of [
      ['notes.resolve', ['n1', true]],
      ['notes.delete', ['n1']]
    ] as const) {
      const id = method.replace('.', '-');
      call(socket, id, method, [...args]);
      expect(await answerTo(socket, id), method).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    }
    expect(h.changes.map((c) => c.kind)).toEqual(['add']);
  });

  it('lets a collaborator resolve and delete notes', async () => {
    const h = noteKeeper();
    const { socket } = await letIn(h, 'collaborator');
    call(socket, 'q1', 'notes.add', [NOTE]);
    (await until(() => h.changes[0], 'the note')).release();
    await answerTo(socket, 'q1');
    call(socket, 'q2', 'notes.resolve', ['n1', true]);
    (await until(() => h.changes[1], 'the resolve')).release();
    expect(await answerTo(socket, 'q2')).toMatchObject({ ok: true, result: NOTE_KEPT });
    expect(h.kept[0].resolved).toBe(true);
    call(socket, 'q3', 'notes.delete', ['n1']);
    (await until(() => h.changes[2], 'the delete')).release();
    expect(await answerTo(socket, 'q3')).toMatchObject({ ok: true });
    expect(h.kept).toEqual([]);
  });

  it('refuses a malformed note, or one with fields a guest may not set, before the keeper sees it', async () => {
    const h = noteKeeper();
    const { socket } = await letIn(h, 'viewer');
    const bad = [
      [],
      [NOTE, NOTE],
      [{ ...NOTE, authorName: 'Host' }],
      [{ ...NOTE, resolved: true }],
      [{ text: 'x' }],
      [{ text: 'x', pageId: 'p', previewPath: '/' }],
      [{ text: 'x'.repeat(2000), previewPath: '/' }],
      [{ ...NOTE, target: { nodeId: 'n' } }]
    ];
    for (const [i, args] of bad.entries()) {
      call(socket, `b${i}`, 'notes.add', args);
      expect(await answerTo(socket, `b${i}`), JSON.stringify(args).slice(0, 80)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_ARGUMENT' }
      });
    }
    expect(h.changes).toEqual([]);
  });

  it('holds guests to Allow guest notes, a burst, and a count for the session', async () => {
    const h = noteKeeper();
    const { socket, run } = await letIn(h, 'viewer');
    // Only so many wait their turn at once.
    for (let i = 0; i < MAX_GUEST_NOTE_CALLS; i++) call(socket, `w${i}`, 'notes.add', [NOTE]);
    call(socket, 'waiting', 'notes.add', [NOTE]);
    expect(await answerTo(socket, 'waiting')).toMatchObject({ ok: false, error: { code: 'BUSY', recoverable: true } });
    releaseAll(h);
    await answerTo(socket, `w${MAX_GUEST_NOTE_CALLS - 1}`);
    // And only so many in a burst, one after another.
    for (let i = MAX_GUEST_NOTE_CALLS; i < GUEST_NOTE_BURST; i++) {
      call(socket, `a${i}`, 'notes.add', [NOTE]);
      (await until(() => h.changes[i], `note ${i}`)).release();
      expect(await answerTo(socket, `a${i}`)).toMatchObject({ ok: true });
    }
    call(socket, 'fast', 'notes.add', [NOTE]);
    expect(await answerTo(socket, 'fast')).toMatchObject({ ok: false, error: { code: 'BUSY', recoverable: true } });
    expect(h.changes.length).toBe(GUEST_NOTE_BURST);
    expect(h.manager.setGuestNotes(run, false)).toEqual({ ok: true });
    expect(h.manager.state).toMatchObject({ guestNotes: false });
    expect(socket.sent).toContainEqual({ type: 'rpc:event', event: 'notes:changed', payload: NOTES_CHANGED });
    call(socket, 'off', 'notes.add', [NOTE]);
    expect(await answerTo(socket, 'off')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    // Reading is still allowed.
    call(socket, 'read', 'notes.list');
    expect(await answerTo(socket, 'read')).toMatchObject({ ok: true });
    // The count: a guest that has left GUEST_NOTE_LIMIT notes this session leaves no more, however slowly.
    const internal = (h.manager as unknown as { run: { notesLeft: Map<string, number>; noteWrites: Map<string, { tokens: number }> } }).run;
    h.manager.setGuestNotes(run, true);
    internal.notesLeft.set('g1', GUEST_NOTE_LIMIT);
    internal.noteWrites.set('g1', { tokens: GUEST_NOTE_BURST, at: performance.now() } as never);
    call(socket, 'many', 'notes.add', [NOTE]);
    expect(await answerTo(socket, 'many')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
  });

  it('counts notes sent together against the session’s count, and gives back one that was not kept', async () => {
    const h = noteKeeper();
    const { socket } = await letIn(h, 'viewer');
    const internal = (h.manager as unknown as { run: { notesLeft: Map<string, number> } }).run;
    internal.notesLeft.set('g1', GUEST_NOTE_LIMIT - 1);
    call(socket, 'last', 'notes.add', [NOTE]);
    call(socket, 'over', 'notes.add', [NOTE]);
    expect(await answerTo(socket, 'over')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    expect(h.changes.length).toBe(1);
    // Turned off before the one waiting is written: it is not kept, and does not count.
    h.manager.setGuestNotes(h.manager.state as LiveRun, false);
    h.changes[0].release();
    expect(await answerTo(socket, 'last')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    expect(internal.notesLeft.get('g1')).toBe(GUEST_NOTE_LIMIT - 1);
  });

  it('keeps no change a guest asked for once it was made a viewer, removed, or its connection dropped', async () => {
    for (const change of ['demote and restore', 'kick', 'drop'] as const) {
      const h = noteKeeper();
      const { socket, run } = await letIn(h, 'collaborator');
      h.kept.push({
        id: 'n1',
        text: 'Fix',
        authorName: 'Bo',
        authorRole: 'viewer',
        createdAt: 1,
        pageId: 'p_home',
        target: null,
        resolved: false
      });
      call(socket, 'q1', 'notes.delete', ['n1']);
      const del = await until(() => h.changes[0], 'the delete');
      if (change === 'kick') h.manager.kick(run, 'g1');
      else if (change === 'drop') socket.drop(1006);
      else {
        h.manager.setRole(run, 'g1', 'viewer');
        socket.receive(roster('viewer'));
        h.manager.setRole(run, 'g1', 'collaborator');
        socket.receive(roster('collaborator'));
      }
      del.release();
      expect(await del.result, change).toMatchObject({ ok: false });
      expect(h.kept.length, change).toBe(1);
    }
  });

  it('tells only guests it still lets in that the notes changed', async () => {
    const h = noteKeeper();
    const o = await opened(h, [
      { guestId: 'g1', displayName: 'Ann', status: 'pending' },
      { guestId: 'g2', displayName: 'Bo', status: 'pending' }
    ]);
    h.manager.admit(o.run, 'g1', 'viewer');
    h.manager.admit(o.run, 'g2', 'viewer');
    o.socket.receive({ type: 'room:roster', participants: [admittedAs('g1', 'Ann', 'viewer'), admittedAs('g2', 'Bo', 'viewer')] });
    // Each viewer let in is told what the preview is doing (#4324): what is said after is the subject here.
    o.socket.sent.length = 0;
    h.manager.notesChanged();
    expect(o.socket.sent.filter((f) => f.type === 'rpc:event')).toEqual([
      { type: 'rpc:event', event: 'notes:changed', payload: NOTES_CHANGED }
    ]);
    h.manager.kick(o.run, 'g2');
    o.socket.sent.length = 0;
    h.manager.notesChanged();
    expect(o.socket.sent.filter((f) => f.type === 'rpc:event')).toEqual([
      { type: 'rpc:event', event: 'notes:changed', payload: NOTES_CHANGED, guestId: 'g1' }
    ]);
  });
});

describe('collaborators’ pointers in the editor (#4645)', () => {
  const ref = { owner: { kind: 'page' as const, id: 'pg_home' }, instancePath: [], nodeId: 'n_title' };
  const cursor: Cursor = { previewPath: '/about/', page: { x: 0.5, y: 0.25 }, target: { ref, x: 0.1, y: 0.9 } };
  const moved = (c: Cursor | null = cursor, guestId = 'g1'): FrameOf<'relay-to-host'> => ({
    type: 'cursor:changed',
    participant: { kind: 'guest', guestId },
    cursor: c
  });
  const last = (h: { presence: LivePresence[] }) => h.presence.at(-1)!;

  it('shows a collaborator’s pointer where it last moved, and takes it off at once when it leaves the canvas', async () => {
    const h = editor();
    const { socket, run } = await letIn(h);
    socket.receive(moved());
    await until(() => last(h).cursors.g1, 'the pointer');
    expect(last(h)).toEqual({
      workspaceKey: run.workspaceKey,
      runId: run.runId,
      guests: {},
      spotlights: {},
      activity: {},
      cursors: { g1: cursor }
    });
    const next = { ...cursor, page: { x: 0.75, y: 0.5 }, target: null };
    socket.receive(moved(next));
    await until(() => last(h).cursors.g1?.target === null, 'the pointer’s move');
    expect(last(h).cursors).toEqual({ g1: next });
    socket.receive(moved(null));
    expect(last(h).cursors).toEqual({});
    // A null for a pointer not shown changes nothing.
    const shown = h.presence.length;
    socket.receive(moved(null));
    expect(h.presence.length).toBe(shown);
  });

  it('tells the editor of a burst of moves at most every CURSOR_INTERVAL_MS, the latest last, and of a pointer leaving at once', async () => {
    const h = editor();
    const { socket } = await letIn(h);
    const before = h.presence.length;
    for (let i = 1; i <= 10; i++) socket.receive(moved({ ...cursor, page: { x: i / 10, y: 0 } }));
    expect(h.presence.length - before).toBeLessThanOrEqual(1);
    await until(() => last(h).cursors.g1?.page.x === 1, 'the last move');
    expect(h.presence.length - before).toBeLessThanOrEqual(2);
    socket.receive(moved());
    socket.receive(moved(null));
    expect(last(h).cursors).toEqual({});
  });

  it('shows no viewer’s or copy editor’s pointer, nor one from a guest the relay does not list', async () => {
    for (const role of ['viewer', 'copy-editor'] as const) {
      const h = editor();
      const { socket } = await letIn(h, role);
      const shown = h.presence.length;
      socket.receive(moved());
      socket.receive(moved(cursor, 'g9'));
      expect(h.presence.length, role).toBe(shown);
    }
  });

  it('takes a pointer off once it has stood still for a while, and a move keeps it shown', async () => {
    const h = editor({ timings: { cursorMs: 150 } });
    const { socket } = await letIn(h);
    socket.receive(moved());
    await new Promise((r) => setTimeout(r, 100));
    socket.receive(moved({ ...cursor, page: { x: 0.2, y: 0.2 } }));
    await new Promise((r) => setTimeout(r, 100));
    // Moved 100 ms ago: still shown, though the first move was 200 ms ago.
    expect(Object.keys(last(h).cursors)).toEqual(['g1']);
    await until(() => Object.keys(last(h).cursors).length === 0, 'the pointer to go');
  });

  it('shows a cursor chat remark with its pointer, and takes it off by itself when the clear never comes (#4646)', async () => {
    const h = editor({ timings: { chatTypingMs: 150, chatLingerMs: 250 } });
    const { socket } = await letIn(h);
    const typing = { ...cursor, chat: { text: 'Bigger hea', typing: true, id: 1 } };
    socket.receive(moved(typing));
    await until(() => last(h).cursors.g1?.chat, 'the remark');
    expect(last(h).cursors).toEqual({ g1: typing });
    // Said again while it is typed: still shown past the first hearing's time.
    await new Promise((r) => setTimeout(r, 100));
    socket.receive(moved(typing));
    await new Promise((r) => setTimeout(r, 100));
    expect(last(h).cursors.g1?.chat).toEqual({ text: 'Bigger hea', typing: true, id: 1 });
    // Its sender went quiet (the sent remark lost on the way): the pointer stays, without the remark.
    await until(() => last(h).cursors.g1 && !last(h).cursors.g1.chat, 'the remark to go');
    expect(last(h).cursors).toEqual({ g1: cursor });
    // A sent remark shows for its time from when it was first heard sent, however often it is said again.
    const sent = { ...cursor, chat: { text: 'Here?', typing: false, id: 1 } };
    socket.receive(moved(sent));
    const at = performance.now();
    await new Promise((r) => setTimeout(r, 150));
    socket.receive(moved(sent));
    await until(() => last(h).cursors.g1 && !last(h).cursors.g1.chat, 'the sent remark to go');
    expect(performance.now() - at).toBeLessThan(250 + 140);
    // Another remark in the same words is news of its own, with a time of its own.
    socket.receive(moved(sent));
    await until(() => last(h).cursors.g1?.chat, 'the remark heard again');
    await new Promise((r) => setTimeout(r, 150));
    const again = { ...sent, chat: { ...sent.chat, id: 2 } };
    socket.receive(moved(again));
    await new Promise((r) => setTimeout(r, 150));
    expect(last(h).cursors.g1?.chat).toEqual(again.chat);
    await until(() => last(h).cursors.g1 && !last(h).cursors.g1.chat, 'the second remark to go');
  });

  it('takes a remark off at once when its pointer comes without one (#4646)', async () => {
    const h = editor({ timings: { chatTypingMs: 60_000, chatLingerMs: 60_000 } });
    const { socket } = await letIn(h);
    socket.receive(moved({ ...cursor, chat: { text: 'Bigger hea', typing: true, id: 3 } }));
    await until(() => last(h).cursors.g1?.chat, 'the remark');
    socket.receive(moved(cursor));
    await until(() => last(h).cursors.g1 && !last(h).cursors.g1.chat, 'the cleared remark', 500);
    expect(last(h).cursors).toEqual({ g1: cursor });
  });

  it('sends the host’s own cursor chat remark with its pointer, a sent one past a backlog (#4646)', async () => {
    const h = editor();
    const { socket, run } = await letIn(h);
    socket.sent.length = 0;
    const typing = { ...cursor, chat: { text: 'Here', typing: true, id: 1 } };
    const said = { ...cursor, chat: { text: 'Here?', typing: false, id: 1 } };
    expect(h.manager.setCursor(run, typing)).toBe(true);
    expect(h.manager.setCursor(run, said)).toBe(true);
    // One the relay would refuse (a line break, no ID) is never sent.
    expect(h.manager.setCursor(run, { ...cursor, chat: { text: 'two\nlines', typing: true, id: 1 } })).toBe(false);
    expect(h.manager.setCursor(run, { ...cursor, chat: { text: 'Here', typing: true } })).toBe(false);
    // Behind a backlog a remark being typed waits for the next to say it, as a position does; one just sent, said only
    // once, still goes.
    socket.bufferedAmount = CURSOR_BACKLOG_BYTES + 1;
    expect(h.manager.setCursor(run, typing)).toBe(false);
    expect(h.manager.setCursor(run, cursor)).toBe(false);
    expect(h.manager.setCursor(run, said)).toBe(true);
    socket.bufferedAmount = 0;
    expect(socket.sent.filter((f) => f.type === 'cursor:update')).toEqual([
      { type: 'cursor:update', cursor: typing },
      { type: 'cursor:update', cursor: said },
      { type: 'cursor:update', cursor: said }
    ]);
  });

  it('stops showing a pointer when its guest is made a viewer, removed, or its connection drops', async () => {
    const h = editor();
    const { socket, run } = await letIn(h);
    socket.receive(moved());
    h.manager.setRole(run, 'g1', 'viewer');
    expect(last(h).cursors).toEqual({});
    const g = editor();
    const other = await letIn(g);
    other.socket.receive(moved());
    other.socket.receive({ type: 'room:roster', participants: [admittedAs('g1', 'Ann', 'collaborator', null, false)] });
    expect(last(g).cursors).toEqual({});
    // Nor a move that reaches the host from a collaborator the relay lists as gone.
    const gone = g.presence.length;
    other.socket.receive(moved());
    await new Promise((r) => setTimeout(r, 80));
    expect(g.presence.length).toBe(gone);
    other.socket.receive({ type: 'room:roster', participants: [admittedAs('g1', 'Ann', 'collaborator', null, true)] });
    other.socket.receive(moved());
    g.manager.kick(other.run, 'g1');
    expect(last(g).cursors).toEqual({});
  });

  it('forgets every pointer when the host’s own connection drops: none shows again until it moves', async () => {
    const h = editor();
    const { socket } = await letIn(h);
    socket.receive(moved());
    socket.drop(1006);
    expect(h.manager.state.phase).toBe('reconnecting');
    expect(last(h).cursors).toEqual({});
  });

  it('sends the host’s own pointer at once while the room is held, and nothing the relay would refuse', async () => {
    const h = editor();
    const { socket, run } = await letIn(h);
    expect(h.manager.setCursor(run, cursor)).toBe(true);
    expect(h.manager.setCursor(run, null)).toBe(true);
    expect(socket.sent.filter((f) => f.type === 'cursor:update')).toEqual([
      { type: 'cursor:update', cursor },
      { type: 'cursor:update', cursor: null }
    ]);
    // Nor one larger than the relay passes on (IDs JSON escapes), however it is otherwise well formed.
    const escaped = '\u0001'.repeat(128);
    const oversized = { ...cursor, target: { ref: { ...ref, instancePath: Array(16).fill(escaped) }, x: 0, y: 0 } };
    // Under the cap in characters, over it in UTF-8 bytes.
    const wide = {
      ...cursor,
      target: { ref: { ...ref, instancePath: Array(16).fill('€'.repeat(128)), itemPath: Array(16).fill('€'.repeat(128)) }, x: 0, y: 0 }
    };
    expect(JSON.stringify(wide).length).toBeLessThan(MAX_CURSOR_BYTES);
    for (const bad of [
      { ...cursor, page: { x: Number.NaN, y: 0 } },
      { ...cursor, page: { x: 2, y: 0 } },
      { ...cursor, extra: 1 },
      'here',
      oversized,
      wide,
      undefined
    ])
      expect(h.manager.setCursor(run, bad)).toBe(false);
    expect(h.manager.setCursor({ ...run, runId: 'another' }, cursor)).toBe(false);
    expect(socket.sent.filter((f) => f.type === 'cursor:update')).toHaveLength(2);
    // Behind a backlog, no position is queued; a pointer leaving still is.
    socket.bufferedAmount = 128 * 1024;
    expect(h.manager.setCursor(run, cursor)).toBe(false);
    expect(h.manager.setCursor(run, null)).toBe(true);
    socket.bufferedAmount = 0;
    // Away from the relay nothing is kept to send later: the next move says where it is.
    socket.drop(1006);
    expect(h.manager.setCursor(run, cursor)).toBe(false);
  });
});

describe('keepalive (#4649)', () => {
  const PONG = JSON.parse(KEEPALIVE_PONG) as FrameOf<'relay-to-host'>;
  const ref = { owner: { kind: 'page' as const, id: 'pg_home' }, instancePath: [], nodeId: 'n_title' };
  const cursor: Cursor = { previewPath: '/', page: { x: 0.5, y: 0.25 }, target: { ref, x: 0.1, y: 0.9 } };
  const pinged = (socket: FakeSocket) => socket.sent.filter((f) => (f.type as string) === 'keepalive:ping').length;

  it('pings while it holds the room and takes the room back once the relay falls silent, socket still open', async () => {
    const h = editor({ timings: { keepaliveMs: 50, silenceMs: 600 } });
    const { socket, roomId, publicKey, run } = await letIn(h);
    socket.receive({ type: 'presence:changed', participant: { kind: 'guest', guestId: 'g1' }, presence: HERE });
    socket.receive({ type: 'cursor:changed', participant: { kind: 'guest', guestId: 'g1' }, cursor });
    await until(() => h.presence.at(-1)?.cursors.g1, 'the pointer');
    await until(() => pinged(socket), 'a ping');
    // Pongs alone, then frames alone, say the connection is alive: well past the silence allowed, it still holds the room.
    for (const frame of [PONG, roster('collaborator')])
      for (let i = 0; i < 14; i++) {
        await wait(50);
        socket.receive(frame);
      }
    expect(h.sockets).toHaveLength(1);
    expect(h.manager.state.phase).toBe('active');
    // Then nothing: the socket is never closed by the relay or the network, and is given up all the same.
    const next = await until(() => h.sockets[1], 'the reconnect');
    expect(socket.closedWith).toBe(4000);
    expect(h.manager.state.phase).toBe('reconnecting');
    // Where the guest was, and its pointer, are no longer known.
    expect(h.presence.at(-1)).toEqual({
      workspaceKey: run.workspaceKey,
      runId: run.runId,
      guests: {},
      spotlights: {},
      activity: {},
      cursors: {}
    });
    await reclaimed(next, roomId, publicKey);
    expect(h.manager.state).toMatchObject({ phase: 'active', roomId, participants: [{ guestId: 'g1', status: 'admitted' }] });
    // What the old socket still says changes nothing.
    socket.receive(PONG);
    socket.drop(LIVE_CLOSE_CODES.REPLACED);
    await wait(20);
    expect(h.manager.state.phase).toBe('active');
    expect(h.sockets).toHaveLength(2);
  });

  it('keeps a connection that is busy sending while what it sends is still leaving, and gives it up once that stops', async () => {
    const h = host({ timings: { keepaliveMs: 50, silenceMs: 500 } });
    const { socket } = await opened(h);
    socket.bufferedAmount = 1_000_000;
    for (let i = 0; i < 14; i++) {
      await wait(50);
      socket.bufferedAmount -= 50_000;
    }
    expect(h.sockets).toHaveLength(1);
    expect(h.manager.state.phase).toBe('active');
    // Stuck: given up.
    await until(() => h.sockets[1], 'the reconnect');
    expect(socket.closedWith).toBe(4000);
  });

  it('stops watching a connection once the session ends', async () => {
    const h = host({ timings: { keepaliveMs: 10, silenceMs: 40 } });
    const { socket, run } = await opened(h);
    const stopping = h.manager.stop(run);
    await wait(80);
    // Still waiting for the relay to confirm the end: the silence is not taken for a drop.
    expect(h.sockets).toHaveLength(1);
    socket.drop(LIVE_CLOSE_CODES.ENDED);
    await stopping;
    const sent = socket.sent.length;
    await wait(60);
    expect(socket.sent.length).toBe(sent);
  });
});

describe('soft edit locks (#4647)', () => {
  const A = { owner: { kind: 'page' as const, id: 'pg_home' }, instancePath: [], nodeId: 'n_title' };
  const B = { owner: { kind: 'page' as const, id: 'pg_home' }, instancePath: [], nodeId: 'n_text' };
  const ANN_HOLDS = { kind: 'guest' as const, guestId: 'g1', displayName: 'Ann' };
  const claim = (socket: FakeSocket, requestId: string, claimId: string, ref: typeof A | null) =>
    call(socket, requestId, 'live.elementLock', [{ kind: 'select', claimId, ref }]);
  const lockEvents = (socket: FakeSocket) =>
    socket.sent.filter((f) => f.type === 'rpc:event' && f.event === 'lock:changed') as Array<
      Extract<FrameOf<'host-to-relay'>, { type: 'rpc:event' }>
    >;
  const setProps = (nodeId: string) => ({ operations: [{ ...EDIT.operations[0], nodeId }] });

  it('answers a collaborator’s claim and the host’s own with who edits the element: the first to select it', async () => {
    const h = editor();
    const { socket, run } = await letIn(h);
    claim(socket, 'r1', 'c_ann_0001', A);
    expect(await answerTo(socket, 'r1')).toMatchObject({
      ok: true,
      method: 'live.elementLock',
      result: { claimId: 'c_ann_0001', ref: A, own: true, holder: null }
    });
    expect(h.manager.elementLock(run, { kind: 'select', claimId: 'c_host_001', ref: A })).toMatchObject({
      claimId: 'c_host_001',
      own: false,
      holder: ANN_HOLDS
    });
    // The host's own claim on another element is its own.
    expect(h.manager.elementLock(run, { kind: 'select', claimId: 'c_host_002', ref: B })).toMatchObject({ own: true, holder: null });
    // Nothing for a session that has ended or a command that is not one.
    expect(h.manager.elementLock({ ...run, runId: 'another' }, { kind: 'select', claimId: 'c_host_003', ref: A })).toBeNull();
    expect(h.manager.elementLock(run, { kind: 'select', claimId: 'short', ref: A })).toBeNull();
    expect(h.manager.elementLock(run, { kind: 'select', claimId: 'c_host_003', ref: { ...A, extra: 1 } })).toBeNull();
  });

  it('takes an element over for the host, and tells the collaborator it was taken from, alone, who took it', async () => {
    const h = editor();
    const { socket, run } = await letIn(h);
    claim(socket, 'r1', 'c_ann_0001', A);
    await answerTo(socket, 'r1');
    const waiting = h.manager.elementLock(run, { kind: 'select', claimId: 'c_host_001', ref: A })!;
    const taken = h.manager.elementLock(run, { kind: 'take', claimId: 'c_host_001', version: waiting.version })!;
    expect(taken).toMatchObject({ own: true, holder: null });
    expect(lockEvents(socket)).toEqual([
      {
        type: 'rpc:event',
        event: 'lock:changed',
        guestId: 'g1',
        payload: {
          view: { claimId: 'c_ann_0001', ref: A, own: false, holder: { kind: 'host' }, version: taken.version },
          takenBy: { kind: 'host' }
        }
      }
    ]);
    // Ann takes it back: the host's editor is told on its own channel.
    call(socket, 'r2', 'live.elementLock', [{ kind: 'take', claimId: 'c_ann_0001', version: taken.version }]);
    expect((await answerTo(socket, 'r2')) as { result?: unknown }).toMatchObject({ ok: true, result: { own: true } });
    expect(h.locks.at(-1)).toEqual({
      workspaceKey: run.workspaceKey,
      runId: run.runId,
      change: { view: expect.objectContaining({ claimId: 'c_host_001', own: false, holder: ANN_HOLDS }), takenBy: ANN_HOLDS }
    });
  });

  for (const [how, go] of [
    ['moves away', async (h: ReturnType<typeof editor>, socket: FakeSocket) => claim(socket, 'r9', 'c_ann_0002', B)],
    ['selects nothing', async (h: ReturnType<typeof editor>, socket: FakeSocket) => claim(socket, 'r9', 'c_ann_0002', null)],
    ['is made a viewer', async (h: ReturnType<typeof editor>, _socket: FakeSocket, run: LiveRun) => h.manager.setRole(run, 'g1', 'viewer')],
    [
      'is made a copy editor',
      async (h: ReturnType<typeof editor>, _s: FakeSocket, run: LiveRun) => h.manager.setRole(run, 'g1', 'copy-editor')
    ],
    ['is removed', async (h: ReturnType<typeof editor>, _socket: FakeSocket, run: LiveRun) => h.manager.kick(run, 'g1')],
    [
      'drops its connection',
      async (_h: ReturnType<typeof editor>, socket: FakeSocket) =>
        socket.receive({ type: 'room:roster', participants: [admittedAs('g1', 'Ann', 'collaborator', null, false)] })
    ],
    ['leaves', async (_h: ReturnType<typeof editor>, socket: FakeSocket) => socket.receive({ type: 'room:roster', participants: [] })]
  ] as const)
    it(`passes the element to the host waiting for it at once when the collaborator editing it ${how}`, async () => {
      const h = editor();
      const { socket, run } = await letIn(h);
      claim(socket, 'r1', 'c_ann_0001', A);
      await answerTo(socket, 'r1');
      expect(h.manager.elementLock(run, { kind: 'select', claimId: 'c_host_001', ref: A })!.own).toBe(false);
      await go(h, socket, run);
      await until(() => h.locks.at(-1), 'the host told it edits the element');
      expect(h.locks.at(-1)!.change).toEqual({ view: expect.objectContaining({ claimId: 'c_host_001', ref: A, own: true, holder: null }) });
      expect(h.locks).toHaveLength(1);
    });

  it('forgets every collaborator’s claim when the host’s own connection drops, and the host edits what it waited for', async () => {
    const h = editor();
    const { socket, run } = await letIn(h);
    claim(socket, 'r1', 'c_ann_0001', A);
    await answerTo(socket, 'r1');
    h.manager.elementLock(run, { kind: 'select', claimId: 'c_host_001', ref: A });
    socket.drop(1006);
    expect(h.manager.state.phase).toBe('reconnecting');
    expect(h.locks.at(-1)!.change.view).toMatchObject({ claimId: 'c_host_001', own: true });
    // The host goes on claiming while it is away.
    expect(h.manager.elementLock(run, { kind: 'select', claimId: 'c_host_002', ref: B })).toMatchObject({ own: true });
  });

  it('refuses a collaborator’s claim it may not make: a viewer’s, a copy editor’s, or one that is not a claim', async () => {
    for (const role of ['viewer', 'copy-editor'] as const) {
      const h = editor();
      const { socket } = await letIn(h, role);
      claim(socket, 'r1', 'c_ann_0001', A);
      expect(await answerTo(socket, 'r1'), role).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    }
    const h = editor();
    const { socket } = await letIn(h);
    call(socket, 'r1', 'live.elementLock', [{ kind: 'select', claimId: 'c_ann_0001', ref: A, extra: 1 }]);
    expect(await answerTo(socket, 'r1')).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    call(socket, 'r2', 'live.elementLock', []);
    expect(await answerTo(socket, 'r2')).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
  });

  it('refuses a collaborator’s edit of what it selected while someone else edits it, judged as the edit arrives', async () => {
    const h = editor();
    const { socket, run } = await letIn(h);
    claim(socket, 'r1', 'c_ann_0001', A);
    await answerTo(socket, 'r1');
    // Ann edits what is hers; the edit is waiting its turn when the host takes it over: made as she made it, hers.
    call(socket, 'r2', 'project.apply', [setProps('n_title')]);
    await until(() => h.edits[0], 'the edit held');
    const waiting = h.manager.elementLock(run, { kind: 'select', claimId: 'c_host_001', ref: A })!;
    h.manager.elementLock(run, { kind: 'take', claimId: 'c_host_001', version: waiting.version });
    h.edits[0].release();
    expect(await answerTo(socket, 'r2')).toMatchObject({ ok: true });
    // One she makes after it was taken over, before she has heard, is not made, and never waits its turn.
    call(socket, 'r3', 'project.apply', [setProps('n_title')]);
    expect(await answerTo(socket, 'r3')).toMatchObject({
      ok: false,
      error: {
        code: 'CANCELLED',
        recoverable: true,
        message: expect.stringContaining('The host was editing this element when your change came')
      }
    });
    expect(h.edits).toHaveLength(1);
    // An edit of another element is made.
    call(socket, 'r4', 'project.apply', [setProps('n_text')]);
    await until(() => h.edits[1], 'the second edit held');
    h.edits[1].release();
    expect(await answerTo(socket, 'r4')).toMatchObject({ ok: true });
    // Selected while the host edits it, and edited before its answer came: the claim arrived first, so it waits.
    claim(socket, 'r5', 'c_ann_0002', B);
    claim(socket, 'r6', 'c_ann_0003', A);
    call(socket, 'r7', 'project.apply', [setProps('n_title')]);
    expect(await answerTo(socket, 'r7')).toMatchObject({ ok: false, error: { code: 'CANCELLED' } });
    // Nor one she makes with something else selected, of what the host edits: whoever edits it decides, not her claim.
    claim(socket, 'r8', 'c_ann_0004', B);
    call(socket, 'r9', 'project.apply', [setProps('n_title')]);
    expect(await answerTo(socket, 'r9')).toMatchObject({ ok: false, error: { code: 'CANCELLED' } });
    // Once the host moves away, it is anyone's to edit: one Ann makes is made, though the host selects it again and she
    // waits for it before its turn comes. What is selected after an edit never changes what becomes of it.
    h.manager.elementLock(run, { kind: 'select', claimId: 'c_host_002', ref: null });
    call(socket, 'r10', 'project.apply', [setProps('n_title')]);
    await until(() => h.edits[2], 'the third edit held');
    h.manager.elementLock(run, { kind: 'select', claimId: 'c_host_003', ref: A });
    claim(socket, 'r11', 'c_ann_0005', A);
    expect(await answerTo(socket, 'r11')).toMatchObject({ ok: true, result: { own: false } });
    h.edits[2].release();
    expect(await answerTo(socket, 'r10')).toMatchObject({ ok: true });
  });

  it('refuses a collaborator’s edit of what the host edits though the collaborator never claimed it (a claim lost on its way)', async () => {
    const h = editor();
    const { socket, run } = await letIn(h);
    h.manager.elementLock(run, { kind: 'select', claimId: 'c_host_001', ref: A });
    call(socket, 'r1', 'project.apply', [setProps('n_title')]);
    expect(await answerTo(socket, 'r1')).toMatchObject({
      ok: false,
      error: { code: 'CANCELLED', message: expect.stringContaining('The host was editing this element when your change came') }
    });
    expect(h.edits).toHaveLength(0);
    // A copy editor takes no part in who edits what: its words are made as always.
    const c = editor();
    const copy = await letIn(c, 'copy-editor');
    c.manager.elementLock(copy.run, { kind: 'select', claimId: 'c_host_009', ref: A });
    call(copy.socket, 'r9', 'project.apply', [setProps('n_title')]);
    await until(() => c.edits[0], 'the copy edit held');
    c.edits[0].release();
    expect(await answerTo(copy.socket, 'r9')).toMatchObject({ ok: true });
    // The host's own edits are never refused: the lock is soft.
    h.manager.elementLock(run, { kind: 'select', claimId: 'c_host_002', ref: null });
    call(socket, 'r3', 'project.apply', [setProps('n_title')]);
    await until(() => h.edits[0], 'the edit held');
    h.edits[0].release();
    expect(await answerTo(socket, 'r3')).toMatchObject({ ok: true });
  });

  it('keeps a collaborator’s selection while the host is busy sending, so what it edits next is judged by it', async () => {
    const h = editor();
    const { socket, run } = await letIn(h);
    h.manager.elementLock(run, { kind: 'select', claimId: 'c_host_001', ref: A });
    socket.bufferedAmount = 9 * 1024 * 1024;
    claim(socket, 'r1', 'c_ann_0001', A);
    expect(await answerTo(socket, 'r1')).toMatchObject({ ok: true, result: { own: false, holder: { kind: 'host' } } });
    socket.bufferedAmount = 0;
    call(socket, 'r2', 'project.apply', [setProps('n_title')]);
    expect(await answerTo(socket, 'r2')).toMatchObject({ ok: false, error: { code: 'CANCELLED' } });
    // A release said while busy is kept too: the host's claim on what Ann let go of is its own again at once.
    claim(socket, 'r3', 'c_ann_0002', B);
    await answerTo(socket, 'r3');
    socket.bufferedAmount = 9 * 1024 * 1024;
    h.manager.elementLock(run, { kind: 'select', claimId: 'c_host_002', ref: B });
    claim(socket, 'r4', 'c_ann_0003', null);
    expect(await answerTo(socket, 'r4')).toMatchObject({ ok: true });
    expect(h.locks.at(-1)!.change.view).toMatchObject({ claimId: 'c_host_002', own: true });
  });

  it('claims nothing in a component’s design or a collection’s layout, and lets go of what was claimed before', async () => {
    const h = editor();
    const { socket, run } = await letIn(h);
    claim(socket, 'r1', 'c_ann_0001', A);
    await answerTo(socket, 'r1');
    h.manager.elementLock(run, { kind: 'select', claimId: 'c_host_001', ref: A });
    const design = { owner: { kind: 'component' as const, id: 'proj.card-ab12c' }, instancePath: [], nodeId: 'root' };
    call(socket, 'r2', 'live.elementLock', [{ kind: 'select', claimId: 'c_ann_0002', ref: design }]);
    expect(await answerTo(socket, 'r2')).toMatchObject({
      ok: true,
      result: { claimId: 'c_ann_0002', ref: null, own: false, holder: null, version: 0 }
    });
    expect(h.locks.at(-1)!.change.view).toMatchObject({ claimId: 'c_host_001', own: true });
    // Nor does the host claim one.
    expect(h.manager.elementLock(run, { kind: 'select', claimId: 'c_host_002', ref: design })).toMatchObject({ ref: null, own: false });
  });
});
