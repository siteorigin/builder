/**
 * This app as a guest in another computer's live session (#766): the main process's guest manager, against a socket
 * played by the test. It joins under a checked name, waits, is let in, redeems its preview ticket, follows the host's
 * project, makes a collaborator's edits only while it may, takes its place back after a drop, and ends cleanly for
 * every way a session can end, leaving nothing running.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RemoteAi, RemoteState } from '../../src/shared/api';
import { LIVE_CLOSE_CODES } from '../../src/shared/live/close-codes';
import { LIVE_PROTOCOL_VERSION, MAX_CURSOR_BYTES, type GuestRole } from '../../src/shared/live/limits';
import { unsupportedVersionMessage } from '../../src/shared/live/protocol-error';
import type { LiveProjectSnapshot } from '../../src/shared/live/snapshot';
import { createStarterState } from '../../src/catalogue/starters';
import { ENDING_MESSAGES, LiveGuestManager, type LiveGuestTimings, type RemotePreviewAccess } from '../../src/main/live/guest';
import { snapshotChunks } from '../../src/main/live/snapshot-chunks';

const ROOM = 'abcdefghijkmnpqrstuvwxyz';
const INVITE = `http://relay.localhost:8787/s/${ROOM}`;

/** A WebSocket the test plays the relay's end of. */
class FakeSocket {
  readyState = 0;
  bufferedAmount = 0;
  sent: Array<Record<string, unknown>> = [];
  closedWith: number | null = null;
  private listeners = new Map<string, Array<(event: unknown) => void>>();
  constructor(readonly url: string) {}
  addEventListener(type: string, fn: (event: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  close(code = 1000) {
    if (this.readyState >= 2) return;
    this.closedWith = code;
    this.readyState = 3;
  }
  private fire(type: string, event: unknown) {
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }
  open() {
    this.readyState = 1;
    this.fire('open', {});
  }
  receive(frame: Record<string, unknown>) {
    this.fire('message', { data: JSON.stringify(frame) });
  }
  /** The relay closes the socket. */
  drop(code = 1006) {
    this.readyState = 3;
    this.fire('close', { code });
  }
  last(type: string) {
    return [...this.sent].reverse().find((f) => f.type === type);
  }
}

const state = createStarterState('business', 'Acme', false);
const snapshotAt = (revision: number, extra: Partial<LiveProjectSnapshot> = {}): LiveProjectSnapshot => ({
  revision,
  state: state as never,
  readOnly: false,
  aiBusy: false,
  runtime: { state: 'ready' },
  copyEditable: {},
  ...extra
});

const managers: LiveGuestManager[] = [];
afterEach(() => {
  for (const m of managers.splice(0)) m.dispose();
  vi.useRealTimers();
});

function guest(timings: Partial<LiveGuestTimings> = {}) {
  const sockets: FakeSocket[] = [];
  const states: RemoteState[] = [];
  const changed: Array<{ joinId: string; snapshot: LiveProjectSnapshot }> = [];
  const reloads: Array<{ joinId: string; revision: number | null }> = [];
  const presence: unknown[] = [];
  const ai: RemoteAi[] = [];
  const undone: unknown[] = [];
  const locks: unknown[] = [];
  const redeemed: Array<{ origin: string; ticket: string }> = [];
  const preview = { started: 0, closed: 0, targets: [] as unknown[] };
  let redeemAnswer: (ticket: string) => Promise<{ ok: true; cookie: string } | { ok: false; message: string }> = async (ticket) => ({
    ok: true,
    cookie: `so_preview=${ticket}`
  });
  const manager = new LiveGuestManager(
    {
      emit: (channel: string, payload: unknown) => {
        if (channel === 'remote:state') states.push(payload as RemoteState);
        if (channel === 'remote:changed') changed.push(payload as never);
        if (channel === 'remote:reload') reloads.push(payload as never);
        if (channel === 'remote:presence') presence.push(payload);
        if (channel === 'remote:ai') ai.push(payload as RemoteAi);
        if (channel === 'remote:undone') undone.push(payload);
        if (channel === 'remote:element-lock') locks.push(payload);
      }
    },
    {
      createSocket: (url) => {
        const s = new FakeSocket(url);
        sockets.push(s);
        return s as unknown as WebSocket;
      },
      timings: { backoffBaseMs: 10, backoffMaxMs: 20, presenceMs: 5, busyRetryMs: 10, ...timings },
      createPreview: () => ({
        url: 'http://127.0.0.1:4555',
        secret: 'local-secret',
        start: async () => {
          preview.started++;
          return 'http://127.0.0.1:4555';
        },
        setTarget: (t) => void preview.targets.push(t),
        close: async () => void preview.closed++
      }),
      redeem: (origin, ticket) => {
        redeemed.push({ origin, ticket });
        return redeemAnswer(ticket);
      }
    }
  );
  const access: Array<RemotePreviewAccess | null> = [];
  manager.onPreviewAccess = (a) => access.push(a);
  managers.push(manager);
  return {
    undone,
    locks,
    manager,
    sockets,
    states,
    changed,
    reloads,
    presence,
    ai,
    redeemed,
    preview,
    access,
    socket: () => sockets[sockets.length - 1],
    answerRedeem(fn: typeof redeemAnswer) {
      redeemAnswer = fn;
    }
  };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};
const until = async (check: () => unknown, what: string) => {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`Timed out waiting for ${what}`);
};

const pending = { type: 'guest:status', status: 'pending', guestId: 'g-1', resumeToken: 'resume-token-0123456789abcd' };
const admitted = (extra: Record<string, unknown> = {}) => ({
  type: 'guest:status',
  status: 'admitted',
  guestId: 'g-1',
  role: 'collaborator',
  guestExpiresAt: null,
  sessionExpiresAt: Date.now() + 3_600_000,
  projectName: 'Acme Bakery',
  now: Date.now(),
  ...extra
});

/**
 * Join, and be let straight in as `role`, answering the first snapshot with revision 3. A viewer asks for none: it is
 * never sent the host's project (#4324).
 */
async function inRoom(g: ReturnType<typeof guest>, role: GuestRole = 'collaborator') {
  const joined = g.manager.join({ inviteLink: INVITE, displayName: '  Sarah   Lee ' });
  await until(() => g.sockets.length, 'the socket');
  g.socket().open();
  g.socket().receive(pending);
  expect((await joined).ok).toBe(true);
  g.socket().receive(admitted({ role, previewTicket: 'ticket-0123456789abcdef' }));
  if (role === 'viewer') {
    await flush();
    expect(g.socket().sent.filter((f) => f.type === 'rpc:request')).toEqual([]);
    return (g.manager.state as Extract<RemoteState, { phase: 'admitted' }>).joinId;
  }
  const ask = g.socket().last('rpc:request')!;
  expect(ask).toMatchObject({ method: 'project.snapshot', args: [] });
  g.socket().receive({ type: 'rpc:response', requestId: ask.requestId, method: 'project.snapshot', ok: true, result: snapshotAt(3) });
  await flush();
  return (g.manager.state as Extract<RemoteState, { phase: 'admitted' }>).joinId;
}

describe('joining', () => {
  it('refuses a link that is not an invite and a name that shows nothing, before anything connects', async () => {
    const g = guest();
    expect(await g.manager.join({ inviteLink: 'https://example.com/whatever', displayName: 'Sarah' })).toMatchObject({ ok: false });
    expect(await g.manager.join({ inviteLink: INVITE, displayName: '   ' })).toMatchObject({ ok: false });
    expect(g.sockets).toHaveLength(0);
  });

  it('asks to join on the room’s socket under the name as it travels, and waits until the host answers', async () => {
    const g = guest();
    const joined = g.manager.join({ inviteLink: INVITE, displayName: '  Sarah   Lee ' });
    await until(() => g.sockets.length, 'the socket');
    expect(g.socket().url).toBe(`ws://relay.localhost:8787/s/${ROOM}/ws`);
    g.socket().open();
    expect(g.socket().sent[0]).toEqual({ type: 'guest:join', version: LIVE_PROTOCOL_VERSION, displayName: 'Sarah Lee' });
    g.socket().receive(pending);
    const result = await joined;
    expect(result.ok && result.state.phase).toBe('waiting');
    // Nothing of the host's editor is asked for before the host lets the guest in.
    expect(g.socket().sent.filter((f) => f.type === 'rpc:request')).toHaveLength(0);
    expect(await g.manager.join({ inviteLink: INVITE, displayName: 'Other' })).toMatchObject({ ok: false });
  });

  it('is turned away by a relay on another protocol version with which side to update, never the schema’s text (#4207)', async () => {
    const cases = [
      { relay: LIVE_PROTOCOL_VERSION - 1, says: 'Try again later, once the relay has been updated.' },
      { relay: LIVE_PROTOCOL_VERSION + 1, says: 'Update SiteOrigin Studio, then try again.' },
      { relay: null, says: 'Check for an update to SiteOrigin Studio, or try again later.' }
    ];
    for (const { relay, says } of cases) {
      const g = guest();
      const joined = g.manager.join({ inviteLink: INVITE, displayName: 'Sarah' });
      await until(() => g.sockets.length, 'the socket');
      g.socket().open();
      g.socket().receive({
        type: 'protocol:error',
        code: 'UNSUPPORTED_VERSION',
        message: relay === null ? 'version: something else entirely' : `version: Invalid input: expected ${relay}`
      });
      // The guest lets the socket go at once; the relay's close that follows changes nothing.
      expect(g.socket().closedWith).not.toBeNull();
      g.socket().drop(LIVE_CLOSE_CODES.POLICY);
      const result = await joined;
      expect(result).toEqual({ ok: false, message: expect.stringContaining(says) });
      const message = (result as { message: string }).message;
      expect(message).not.toMatch(/Invalid input|something else|link|connection/);
      expect(g.manager.state).toEqual({ phase: 'idle', ended: { reason: 'refused', message } });
      expect(g.sockets).toHaveLength(1);
    }
  });

  it('is turned away when the relay it comes back to has moved to another protocol version', async () => {
    const g = guest();
    await inRoom(g);
    g.socket().drop(1006);
    await until(() => g.sockets.length === 2, 'the reconnect');
    g.sockets[1].open();
    expect(g.sockets[1].last('guest:join')).toMatchObject({ resumeToken: 'resume-token-0123456789abcd' });
    g.sockets[1].receive({
      type: 'protocol:error',
      code: 'UNSUPPORTED_VERSION',
      message: unsupportedVersionMessage(LIVE_PROTOCOL_VERSION + 1)
    });
    expect(g.manager.state).toEqual({
      phase: 'idle',
      ended: { reason: 'refused', message: expect.stringContaining('Update SiteOrigin Studio') }
    });
  });

  it('is let in: the ticket is redeemed on the room’s preview origin, the preview is reachable, and the host’s project arrives', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    expect(g.redeemed).toEqual([
      { origin: expect.stringMatching(/^http:\/\/p-[a-z0-9]+\.relay\.localhost:8787$/), ticket: 'ticket-0123456789abcdef' }
    ]);
    expect(g.preview.targets).toEqual([{ origin: g.redeemed[0].origin, cookie: 'so_preview=ticket-0123456789abcdef' }]);
    expect(g.access.at(-1)).toEqual({ url: 'http://127.0.0.1:4555', header: 'x-siteorigin-remote-preview', secret: 'local-secret' });
    expect(g.changed.map((c) => [c.joinId, c.snapshot.revision])).toEqual([[joinId, 3]]);
    expect(g.manager.state).toMatchObject({
      phase: 'admitted',
      role: 'collaborator',
      projectName: 'Acme Bakery',
      previewUrl: 'http://127.0.0.1:4555',
      hostRuntime: 'ready'
    });
    expect(await g.manager.snapshot(joinId)).toMatchObject({ revision: 3 });
    expect(await g.manager.snapshot('another-join')).toBeNull();
  });

  it('takes a newer project from the host and never an older one that arrives after it', async () => {
    const g = guest();
    await inRoom(g);
    g.socket().receive({ type: 'rpc:event', event: 'project:changed', payload: { kind: 'snapshot', snapshot: snapshotAt(5) } });
    g.socket().receive({ type: 'rpc:event', event: 'project:changed', payload: { kind: 'snapshot', snapshot: snapshotAt(4) } });
    expect(g.changed.map((c) => c.snapshot.revision)).toEqual([3, 5]);
    // A change missed by a slow connection is asked for, once.
    g.socket().receive({ type: 'rpc:event', event: 'project:changed', payload: { kind: 'missed' } });
    const ask = g.socket().last('rpc:request')!;
    g.socket().receive({ type: 'rpc:response', requestId: ask.requestId, method: 'project.snapshot', ok: true, result: snapshotAt(6) });
    await flush();
    expect(g.changed.map((c) => c.snapshot.revision)).toEqual([3, 5, 6]);
    // One too large to send is not asked for again: the editor keeps the last one that fitted and says so.
    const asked = g.socket().sent.length;
    g.socket().receive({ type: 'rpc:event', event: 'project:changed', payload: { kind: 'too-large', revision: 7 } });
    expect(g.socket().sent).toHaveLength(asked);
    expect(g.manager.state).toMatchObject({ tooLarge: true });
  });

  it('passes on the revision the host’s preview serves with each reload', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    g.socket().receive({ type: 'preview:reload', revision: 9 });
    g.socket().receive({ type: 'preview:reload' });
    expect(g.reloads).toEqual([
      { joinId, revision: 9 },
      { joinId, revision: 9 }
    ]);
  });
});

describe('a project too large for one frame, in parts (#3888)', () => {
  /** About 1.2 MB of JSON, two bytes a character: three parts. */
  const bigAt = (revision: number) => snapshotAt(revision, { copyEditable: { hero: ['é'.repeat(600 * 1024)] } });
  const partsOf = (value: LiveProjectSnapshot & { previewRevision?: number }) => snapshotChunks(value, value.revision)!;
  const asks = (g: ReturnType<typeof guest>) => g.socket().sent.filter((f) => f.type === 'rpc:request' && f.method === 'project.snapshot');
  const answer = (g: ReturnType<typeof guest>, requestId: unknown, result: unknown) =>
    g.socket().receive({ type: 'rpc:response', requestId, method: 'project.snapshot', ok: true, result });
  const change = (g: ReturnType<typeof guest>, payload: unknown) =>
    g.socket().receive({ type: 'rpc:event', event: 'project:changed', payload });

  it('opens a project the host answers with in parts, and takes a change sent in parts', async () => {
    const g = guest();
    const joined = g.manager.join({ inviteLink: INVITE, displayName: 'Sarah' });
    await until(() => g.sockets.length, 'the socket');
    g.socket().open();
    g.socket().receive(pending);
    expect((await joined).ok).toBe(true);
    g.socket().receive(admitted({ previewTicket: 'ticket-0123456789abcdef' }));
    const ask = g.socket().last('rpc:request')!;
    const first = partsOf({ ...bigAt(3), previewRevision: 3 });
    expect(first).toHaveLength(3);
    for (const part of first.slice(0, -1)) answer(g, ask.requestId, part);
    await flush();
    // Nothing is handed over before the last part.
    expect(g.changed).toHaveLength(0);
    answer(g, ask.requestId, first.at(-1));
    await until(() => g.changed.length, 'the project');
    expect(g.changed[0].snapshot).toEqual(bigAt(3));
    expect(g.manager.state).toMatchObject({ phase: 'admitted', tooLarge: false });

    const next = partsOf(bigAt(5));
    for (const part of next.slice(0, -1)) change(g, part);
    expect(g.changed).toHaveLength(1);
    change(g, next.at(-1));
    expect(g.changed.map((c) => c.snapshot.revision)).toEqual([3, 5]);
    expect(g.changed[1].snapshot).toEqual(bigAt(5));
    // Put together, it is taken as any change: an older one after it is not.
    for (const part of partsOf(bigAt(4))) change(g, part);
    expect(g.changed.map((c) => c.snapshot.revision)).toEqual([3, 5]);
    expect(asks(g)).toHaveLength(1);
  });

  it('gives up a change whose parts come out of order, cut short or too late, and asks for the project instead', async () => {
    const g = guest({ partsMs: 50 });
    await inRoom(g);
    const [a, b, c] = partsOf(bigAt(5));
    // Out of order: asked for at once; the part that was due, arriving later, is passed over.
    change(g, a);
    change(g, c);
    expect(asks(g)).toHaveLength(2);
    change(g, b);
    expect(asks(g)).toHaveLength(2);
    answer(g, asks(g)[1].requestId, snapshotAt(6));
    await flush();
    expect(g.changed.map((c) => c.snapshot.revision)).toEqual([3, 6]);

    // Cut short by the relay, for a connection too far behind: the rest of it is passed over too.
    const later = partsOf(bigAt(7));
    change(g, later[0]);
    change(g, { kind: 'missed' });
    expect(asks(g)).toHaveLength(3);
    change(g, later[1]);
    change(g, later[2]);
    answer(g, asks(g)[2].requestId, snapshotAt(8));
    await flush();
    expect(g.changed.map((c) => c.snapshot.revision)).toEqual([3, 6, 8]);

    // A newer change's first part replaces one still arriving.
    const stale = partsOf(bigAt(9));
    change(g, stale[0]);
    for (const part of partsOf(bigAt(10))) change(g, part);
    expect(g.changed.map((c) => c.snapshot.revision)).toEqual([3, 6, 8, 10]);
    change(g, stale[1]);
    expect(asks(g)).toHaveLength(3);

    // Never finished: given up once its time is up, and the project asked for.
    change(g, partsOf(bigAt(11))[0]);
    await until(() => asks(g).length === 4, 'the project asked for again');
    expect(g.changed.map((c) => c.snapshot.revision)).toEqual([3, 6, 8, 10]);
  });

  it('answers a request whose parts do not add up as unavailable, and asks again', async () => {
    const g = guest({ busyRetryMs: 10 });
    const joined = g.manager.join({ inviteLink: INVITE, displayName: 'Sarah' });
    await until(() => g.sockets.length, 'the socket');
    g.socket().open();
    g.socket().receive(pending);
    await joined;
    g.socket().receive(admitted({ previewTicket: 'ticket-0123456789abcdef' }));
    const [a, b, c] = partsOf(bigAt(3));
    // A part missing: the call is answered, nothing is shown, and the project is asked for again shortly.
    answer(g, asks(g)[0].requestId, a);
    answer(g, asks(g)[0].requestId, c);
    await until(() => asks(g).length === 2, 'the second request');
    expect(g.changed).toHaveLength(0);
    // The rest of the first answer, arriving late, is no answer to the second.
    answer(g, asks(g)[0].requestId, b);
    // The relay saying the guest is too far behind, in place of a part, answers it too.
    answer(g, asks(g)[1].requestId, a);
    g.socket().receive({
      type: 'rpc:response',
      requestId: asks(g)[1].requestId,
      method: 'project.snapshot',
      ok: false,
      error: { code: 'UNAVAILABLE', message: 'Your connection is too far behind. Try again shortly.', recoverable: true }
    });
    await until(() => asks(g).length === 3, 'the third request');
    // Begun with a later part: refused at once.
    answer(g, asks(g)[2].requestId, b);
    await until(() => asks(g).length === 4, 'the fourth request');
    for (const part of partsOf(bigAt(4))) answer(g, asks(g)[3].requestId, part);
    await until(() => g.changed.length, 'the project');
    expect(g.changed.map((c) => c.snapshot.revision)).toEqual([4]);
  });

  it('asks again for a project it could not be sent, and for one whose parts say one thing and hold another', async () => {
    const g = guest({ busyRetryMs: 10 });
    await inRoom(g);
    // The relay held back the whole answer from a connection too far behind: asked again, as no change may follow.
    change(g, { kind: 'missed' });
    expect(asks(g)).toHaveLength(2);
    g.socket().receive({
      type: 'rpc:response',
      requestId: asks(g)[1].requestId,
      method: 'project.snapshot',
      ok: false,
      error: { code: 'UNAVAILABLE', message: 'Your connection is too far behind. Try again shortly.', recoverable: true }
    });
    await until(() => asks(g).length === 3, 'the project asked for again');
    answer(g, asks(g)[2].requestId, snapshotAt(4));
    await flush();
    expect(g.changed.map((c) => c.snapshot.revision)).toEqual([3, 4]);
    // A first part that cannot be read: the project is asked for rather than the rest passed over.
    const [a, b, c] = partsOf(bigAt(5));
    change(g, { ...a, data: 'not base64' });
    expect(asks(g)).toHaveLength(4);
    change(g, b);
    change(g, c);
    answer(g, asks(g)[3].requestId, snapshotAt(5));
    await flush();
    // Parts that say revision 7 but hold revision 6: not shown, and asked for.
    for (const part of snapshotChunks(bigAt(6), 7)!) change(g, part);
    expect(asks(g)).toHaveLength(5);
    expect(g.changed.map((c) => c.snapshot.revision)).toEqual([3, 4, 5]);
  });

  it('lets a change part way through arriving, and a request, go when the host takes the room on a new connection', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    g.socket().receive({ type: 'host:availability', connected: true });
    expect(asks(g)).toHaveLength(1);
    const [a, b, c] = partsOf(bigAt(5));
    change(g, a);
    // A request the old connection was answering in parts.
    const fresh = g.manager.snapshot(joinId, true);
    expect(asks(g)).toHaveLength(2);
    answer(g, asks(g)[1].requestId, a);
    // Told again on the same socket: the old connection will send no more of either, and the project is asked for.
    g.socket().receive({ type: 'host:availability', connected: true });
    await until(() => asks(g).length === 3, 'the project asked for again');
    change(g, b);
    change(g, c);
    expect(g.changed.map((s) => s.snapshot.revision)).toEqual([3]);
    answer(g, asks(g)[2].requestId, snapshotAt(6));
    await fresh;
    await flush();
    expect(g.changed.map((s) => s.snapshot.revision)).toEqual([3, 6]);
  });

  it('never asks for, takes or hands over the project as a viewer, and still reads the notes (#4324)', async () => {
    const g = guest({ busyRetryMs: 5, partsMs: 20 });
    const joinId = await inRoom(g, 'viewer');
    expect(await g.manager.snapshot(joinId)).toBeNull();
    expect(await g.manager.snapshot(joinId, true)).toBeNull();
    // Whatever reaches it anyway, whole, in parts, or as word of one, is passed over, and nothing is asked for.
    change(g, { kind: 'snapshot', snapshot: snapshotAt(4) });
    for (const part of partsOf(bigAt(5))) change(g, part);
    change(g, partsOf(bigAt(6))[0]);
    change(g, { kind: 'too-large', revision: 7 });
    change(g, { kind: 'missed' });
    g.socket().receive({ type: 'host:availability', connected: false });
    g.socket().receive({ type: 'host:availability', connected: true });
    g.socket().receive(admitted({ role: 'viewer', guestExpiresAt: Date.now() + 60_000 }));
    await new Promise((r) => setTimeout(r, 60));
    expect(asks(g)).toEqual([]);
    expect(g.changed).toEqual([]);
    expect(g.manager.state).toMatchObject({ phase: 'admitted', role: 'viewer', tooLarge: false });
    // The preview's state still reaches it, and so do the notes.
    g.socket().receive({ type: 'rpc:event', event: 'runtime:status', payload: { state: 'ready' } });
    expect(g.manager.state).toMatchObject({ hostRuntime: 'ready' });
    const notes = g.manager.notes(joinId);
    expect(g.socket().last('rpc:request')).toMatchObject({ method: 'notes.list' });
    g.socket().receive({
      type: 'rpc:response',
      requestId: g.socket().last('rpc:request')!.requestId,
      method: 'notes.list',
      ok: true,
      result: { notes: [], guestNotes: true, places: { n1: 'Home' }, paths: { n1: '/' } }
    });
    // With where each note is, as the host names it, and its page's address (#4039): a viewer has no project to name it from.
    expect(await notes).toEqual({ notes: [], guestNotes: true, places: { n1: 'Home' }, paths: { n1: '/' } });
  });

  for (const role of ['collaborator', 'copy-editor'] as const)
    it(`lets go of the project, and of every part of it on its way, once a ${role} is made a viewer, and asks afresh when made one again (#4324)`, async () => {
      const g = guest({ busyRetryMs: 5, partsMs: 20 });
      const joinId = await inRoom(g, role);
      expect(g.changed.map((c) => c.snapshot.revision)).toEqual([3]);
      // A change arriving in parts, and a request answered in parts, are both part way through.
      const pushed = partsOf(bigAt(5));
      change(g, pushed[0]);
      const fresh = g.manager.snapshot(joinId, true);
      expect(asks(g)).toHaveLength(2);
      const answered = partsOf({ ...bigAt(6), previewRevision: 6 });
      answer(g, asks(g)[1].requestId, answered[0]);
      const sentBefore = g.socket().sent.length;

      g.socket().receive(admitted({ role: 'viewer' }));
      // The request waiting is answered with nothing; nothing of the project is kept or handed over.
      expect(await fresh).toBeNull();
      expect(await g.manager.snapshot(joinId)).toBeNull();
      for (const part of pushed.slice(1)) change(g, part);
      for (const part of answered.slice(1)) answer(g, asks(g)[1].requestId, part);
      change(g, { kind: 'snapshot', snapshot: snapshotAt(7) });
      change(g, { kind: 'missed' });
      await new Promise((r) => setTimeout(r, 60));
      expect(g.changed.map((c) => c.snapshot.revision)).toEqual([3]);
      expect(
        g
          .socket()
          .sent.slice(sentBefore)
          .filter((f) => f.type === 'rpc:request')
      ).toEqual([]);
      expect(g.manager.state).toMatchObject({ role: 'viewer', tooLarge: false });

      // Made one that reads it again: the project is asked for afresh, whatever revision it was at, and handed over.
      g.socket().receive(admitted({ role }));
      await until(() => asks(g).length === 3, 'the project asked for afresh');
      answer(g, asks(g)[2].requestId, { ...snapshotAt(7), previewRevision: 7 });
      await until(() => g.changed.length === 2, 'the project handed over');
      expect(g.changed[1].snapshot.revision).toBe(7);
      expect(await g.manager.snapshot(joinId)).toMatchObject({ revision: 7 });
    });

  it('never hands over an answer that came before the guest was made a viewer, even once made an editor again (#4324)', async () => {
    const g = guest();
    const joinId = await inRoom(g, 'copy-editor');
    const fresh = g.manager.snapshot(joinId, true);
    expect(asks(g)).toHaveLength(2);
    // The answer arrives, and before it is taken the host makes the guest a viewer and then a copy editor again.
    answer(g, asks(g)[1].requestId, { ...snapshotAt(5), previewRevision: 5 });
    g.socket().receive(admitted({ role: 'viewer' }));
    g.socket().receive(admitted({ role: 'copy-editor' }));
    // Nothing of revision 5 is handed over: the project is asked for afresh, and that answer is the one taken.
    await until(() => asks(g).length === 3, 'the project asked for afresh');
    expect(g.changed.map((c) => c.snapshot.revision)).toEqual([3]);
    answer(g, asks(g)[2].requestId, { ...snapshotAt(6), previewRevision: 6 });
    await until(() => g.changed.length === 2, 'the fresh project handed over');
    expect(g.changed.map((c) => c.snapshot.revision)).toEqual([3, 6]);
    expect(await fresh).toMatchObject({ revision: 6 });
  });

  it('lets a change part way through arriving go when the connection drops, and when the session ends', async () => {
    const g = guest({ partsMs: 60_000 });
    await inRoom(g);
    const [a, b, c] = partsOf(bigAt(5));
    change(g, a);
    g.socket().drop();
    await until(() => g.sockets.length === 2, 'the reconnect');
    // What arrives on the old socket is not this one's.
    g.sockets[0].receive({ type: 'rpc:event', event: 'project:changed', payload: b });
    g.socket().open();
    g.socket().receive(admitted());
    change(g, b);
    change(g, c);
    expect(g.changed.map((s) => s.snapshot.revision)).toEqual([3]);
    vi.useFakeTimers();
    change(g, a);
    g.manager.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('editing the host’s project', () => {
  it('sends a collaborator’s edit as the host expects it and gives back what the host made', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    const batch = {
      operations: [{ type: 'page.update', pageId: state.site.homePageId, title: 'Welcome' }],
      expectedRevision: 3,
      label: 'Rename page'
    };
    const result = g.manager.apply(joinId, batch);
    const ask = g.socket().last('rpc:request')!;
    expect(ask).toMatchObject({ method: 'project.apply', args: [batch] });
    g.socket().receive({
      type: 'rpc:response',
      requestId: ask.requestId,
      method: 'project.apply',
      ok: true,
      result: { revision: 4, results: [{}] }
    });
    expect(await result).toEqual({ ok: true, revision: 4, results: [{}] });
  });

  it('answers an edit the relay refuses in words for the author, and stays in the room', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    // Refusals tied to the edit's request, as the relay could send them: each answers that edit alone.
    const cases = [
      ['FORBIDDEN', 'PERMISSION_DENIED', 'The relay did not allow that in this live session.'],
      ['RATE_LIMITED', 'BUSY', 'Too many requests reached the relay. Wait a moment, then try again.'],
      ['INVALID_FRAME', 'INTERNAL', 'The relay could not read a message from SiteOrigin Studio.'],
      [
        'UNSUPPORTED_VERSION',
        'INTERNAL',
        'The live session relay and this copy of SiteOrigin Studio run different versions of live sessions. Check for an update to SiteOrigin Studio, or try again later.'
      ]
    ] as const;
    for (const [relayCode, code, message] of cases) {
      const result = g.manager.apply(joinId, {
        operations: [{ type: 'page.update', pageId: state.site.homePageId, title: 'Welcome' }],
        expectedRevision: 3,
        label: 'Rename page'
      });
      const ask = g.socket().last('rpc:request')!;
      expect(ask).toMatchObject({ method: 'project.apply' });
      g.socket().receive({
        type: 'protocol:error',
        code: relayCode,
        message: 'args.0.operations: Invalid input',
        requestId: ask.requestId
      });
      expect(await result).toEqual({ ok: false, error: { code, message, recoverable: code === 'BUSY' } });
      expect(g.manager.state.phase).toBe('admitted');
    }
  });

  it('refuses an edit the host would refuse for its arguments here, sending nothing (#4566)', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    const before = g.socket().sent.length;
    for (const batch of [
      { operations: [{ type: 'page.update', pageId: 42 }] },
      { operations: 'x' },
      { operations: [], expectedRevision: 'x' }
    ])
      expect(await g.manager.apply(joinId, batch as never)).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    expect(g.socket().sent).toHaveLength(before);
  });

  it('checks an edit as the host will read it, written as JSON, and refuses one that can’t be written (#4566)', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    const before = g.socket().sent.length;
    const owner = { kind: 'page', id: state.site.homePageId };
    const big = { operations: [{ type: 'node.setContent', owner, nodeId: 'n_title', field: 'text', value: ['Welcome', 1n] }] };
    expect(await g.manager.apply(joinId, big as never)).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    expect(g.socket().sent).toHaveLength(before);
    // A field left undefined isn't written at all, so it is no reason to refuse the edit.
    const edit = { type: 'page.update', pageId: state.site.homePageId, title: 'Welcome', note: undefined };
    void g.manager.apply(joinId, { operations: [edit], expectedRevision: undefined } as never);
    await until(() => g.socket().sent.some((f) => f.type === 'rpc:request' && f.method === 'project.apply'), 'the edit sent');
  });

  it('refuses a viewer’s edit here, and every edit once the host makes the guest a viewer', async () => {
    const g = guest();
    const joinId = await inRoom(g, 'viewer');
    const sent = g.socket().sent.length;
    expect(await g.manager.apply(joinId, { operations: [] })).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    expect(g.socket().sent).toHaveLength(sent);
    g.socket().receive(admitted({ role: 'collaborator' }));
    expect(g.manager.state).toMatchObject({ role: 'collaborator' });
    g.socket().receive(admitted({ role: 'viewer' }));
    expect(await g.manager.apply(joinId, { operations: [] })).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
  });

  it('sends a copy editor’s edit for the host to check, and none once the host makes it a viewer', async () => {
    const g = guest();
    const joinId = await inRoom(g, 'copy-editor');
    expect(g.manager.state).toMatchObject({ phase: 'admitted', role: 'copy-editor' });
    const batch = {
      operations: [
        { type: 'node.setContent', owner: { kind: 'page', id: state.site.homePageId }, nodeId: 'n_title', field: 'text', value: 'Welcome' }
      ]
    };
    const result = g.manager.apply(joinId, batch);
    const ask = g.socket().last('rpc:request')!;
    expect(ask).toMatchObject({ method: 'project.apply', args: [batch] });
    g.socket().receive({
      type: 'rpc:response',
      requestId: ask.requestId,
      method: 'project.apply',
      ok: true,
      result: { revision: 4, results: [] }
    });
    expect(await result).toEqual({ ok: true, revision: 4, results: [] });
    g.socket().receive(admitted({ role: 'viewer' }));
    const sent = g.socket().sent.length;
    expect(await g.manager.apply(joinId, batch)).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    expect(g.socket().sent).toHaveLength(sent);
  });

  it('says an edit on its way when the connection drops may have been made, and never sends it again', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    const result = g.manager.apply(joinId, { operations: [{ type: 'page.update', pageId: state.site.homePageId, title: 'Welcome' }] });
    g.socket().drop(1006);
    const answer = await result;
    expect(answer).toMatchObject({ ok: false, error: { code: 'UNAVAILABLE' } });
    expect(!answer.ok && answer.error.message).toMatch(/may still have been made/);
    await until(() => g.sockets.length === 2, 'the reconnect');
    g.sockets[1].open();
    expect(g.sockets[1].sent.filter((f) => f.type === 'rpc:request' && f.method === 'project.apply')).toHaveLength(0);
  });
});

describe('what the guest typed that the host does not have yet (#4650)', () => {
  const edit = { operations: [{ type: 'page.update', pageId: state.site.homePageId, title: 'Welcome' }] };
  const draft = (id: string, seq: number, text = 'Welcome') => ({ id, kind: 'live-offline-edit', seq, at: 1, data: { text } });

  it('says whether an edit the connection let down left this computer', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    // Never sent while the host is away.
    g.socket().receive({ type: 'host:availability', connected: false });
    expect(await g.manager.apply(joinId, edit)).toMatchObject({ ok: false, error: { code: 'UNAVAILABLE' }, delivery: 'unsent' });
    g.socket().receive({ type: 'host:availability', connected: true });
    // On its way as the connection dropped: the host may have it.
    const sent = g.manager.apply(joinId, edit);
    g.socket().drop(1006);
    expect(await sent).toMatchObject({ ok: false, error: { code: 'UNAVAILABLE' }, delivery: 'uncertain' });
    // Never sent while this computer reconnects.
    expect(await g.manager.apply(joinId, edit)).toMatchObject({ ok: false, delivery: 'unsent' });
  });

  it('says nothing of delivery for an answer the host or the relay gave', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    const result = g.manager.apply(joinId, edit);
    const ask = g.socket().last('rpc:request')!;
    g.socket().receive({
      type: 'rpc:response',
      requestId: ask.requestId,
      method: 'project.apply',
      ok: false,
      error: { code: 'CONFLICT', message: 'No.', recoverable: false }
    });
    expect(await result).not.toHaveProperty('delivery');
  });

  it('keeps drafts for the join in memory, the latest kept of each, and lets them go as asked', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    expect(g.manager.keepDraft(joinId, draft('a', 7, 'Before a reload'))).toBe(true);
    // The editor loaded again counts its versions from the start: the latest it keeps is the one kept.
    expect(g.manager.keepDraft(joinId, draft('a', 2))).toBe(true);
    // Another join keeps nothing.
    expect(g.manager.keepDraft('another-join', draft('b', 1))).toBe(false);
    expect(g.manager.drafts('another-join')).toEqual([]);
    // Nothing that is not a draft, or too big to keep.
    for (const bad of [null, { ...draft('c', 1), seq: -1 }, { ...draft('', 1) }, { ...draft('d', 1), data: 'x'.repeat(600_000) }])
      expect(g.manager.keepDraft(joinId, bad)).toBe(false);
    expect(g.manager.drafts(joinId)).toEqual([draft('a', 2)]);
    // Dropping a version older than the one kept leaves it, and so does a version that is no number.
    g.manager.dropDraft(joinId, 'a', 1);
    g.manager.dropDraft(joinId, 'a', '9' as never);
    g.manager.dropDraft(joinId, 'a', null as never);
    expect(g.manager.drafts(joinId)).toHaveLength(1);
    g.manager.dropDraft(joinId, 'a', 2);
    expect(g.manager.drafts(joinId)).toEqual([]);
  });

  it('lets every draft go once the guest is made a viewer, and once the join ends', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    g.manager.keepDraft(joinId, draft('a', 1));
    g.socket().receive(admitted({ role: 'viewer' }));
    expect(g.manager.drafts(joinId)).toEqual([]);
    expect(g.manager.keepDraft(joinId, draft('a', 2))).toBe(false);
    g.socket().receive(admitted({ role: 'collaborator' }));
    // Made an editor again, nothing of before comes back.
    expect(g.manager.drafts(joinId)).toEqual([]);
    expect(g.manager.keepDraft(joinId, draft('a', 3))).toBe(true);
    g.manager.leave();
    expect(g.manager.drafts(joinId)).toEqual([]);
  });

  it('lets every draft go when the host removes the guest', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    g.manager.keepDraft(joinId, draft('a', 1));
    g.socket().receive({ type: 'guest:status', status: 'kicked' });
    expect(g.manager.drafts(joinId)).toEqual([]);
  });
});

describe('a change of the guest’s the host undid (#2192)', () => {
  it('tells the editor which, for the join it was made in, and nothing for a payload that names none', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    g.socket().receive({ type: 'rpc:event', event: 'history:undone', payload: { label: '  Rename Home  ' } });
    for (const payload of [null, {}, { label: 7 }, { label: '   ' }])
      g.socket().receive({ type: 'rpc:event', event: 'history:undone', payload });
    g.socket().receive({ type: 'rpc:event', event: 'history:undone', payload: { label: 'x'.repeat(500) } });
    expect(g.undone).toEqual([
      { joinId, label: 'Rename Home' },
      { joinId, label: 'x'.repeat(200) }
    ]);
  });
});

describe('a guest’s own Undo and Redo (#4648)', () => {
  const admittedState = (g: ReturnType<typeof guest>) => g.manager.state as Extract<RemoteState, { phase: 'admitted' }>;

  it('shows what the host offers it to undo and redo, read with care, and offers a viewer nothing', async () => {
    const g = guest();
    await inRoom(g);
    expect(admittedState(g).history).toEqual({ undo: null, redo: null });
    const told = g.states.length;
    g.socket().receive({
      type: 'rpc:event',
      event: 'history:state',
      payload: { undo: { entryId: 'h-3', label: '  Rename Home  ' }, redo: null }
    });
    expect(admittedState(g).history).toEqual({ undo: { entryId: 'h-3', label: 'Rename Home' }, redo: null });
    expect(g.states.length).toBe(told + 1);
    // The same again changes nothing; what is not an offer is ignored.
    g.socket().receive({
      type: 'rpc:event',
      event: 'history:state',
      payload: { undo: { entryId: 'h-3', label: 'Rename Home' }, redo: null }
    });
    for (const payload of [null, {}, { undo: 'h-3', redo: null }, { undo: { entryId: '', label: 'x' }, redo: null }, { undo: null }])
      g.socket().receive({ type: 'rpc:event', event: 'history:state', payload });
    expect(g.states.length).toBe(told + 1);
    expect(admittedState(g).history).toEqual({ undo: { entryId: 'h-3', label: 'Rename Home' }, redo: null });
    // A label with nothing to show reads as an edit; a long one is cut short.
    g.socket().receive({
      type: 'rpc:event',
      event: 'history:state',
      payload: { undo: { entryId: 'h-4', label: '   ' }, redo: { entryId: 'h-3', label: 'x'.repeat(500) } }
    });
    expect(admittedState(g).history).toEqual({ undo: { entryId: 'h-4', label: 'Edit' }, redo: { entryId: 'h-3', label: 'x'.repeat(200) } });

    // Held back by the host: said as the host said it, and held back even when that can't be shown.
    const blocked = 'The host changed your access after “Rename Home”, so only the host can undo it now.';
    g.socket().receive({
      type: 'rpc:event',
      event: 'history:state',
      payload: {
        undo: { entryId: 'h-4', label: 'Rename Home', blocked: `  ${blocked}  ` },
        redo: { entryId: 'h-3', label: 'x', blocked: '\u202e' }
      }
    });
    expect(admittedState(g).history).toEqual({
      undo: { entryId: 'h-4', label: 'Rename Home', blocked },
      redo: { entryId: 'h-3', label: 'x', blocked: 'Only the host can take this step now.' }
    });
    // An ID that is blank, padded or too long, or a reason that is not text, is no offer; a label that would reorder or
    // hide text reads as an edit.
    const was = admittedState(g).history;
    for (const undo of [
      { entryId: '   ', label: 'x' },
      { entryId: ' h-5', label: 'x' },
      { entryId: 'h'.repeat(5000), label: 'x' },
      { entryId: 'h-5', label: 'x', blocked: 7 }
    ])
      g.socket().receive({ type: 'rpc:event', event: 'history:state', payload: { undo, redo: null } });
    expect(admittedState(g).history).toEqual(was);
    g.socket().receive({
      type: 'rpc:event',
      event: 'history:state',
      payload: { undo: { entryId: 'h-5', label: 'Rename\u202eemaN' }, redo: null }
    });
    expect(admittedState(g).history).toEqual({ undo: { entryId: 'h-5', label: 'Edit' }, redo: null });

    const viewer = guest();
    await inRoom(viewer, 'viewer');
    viewer
      .socket()
      .receive({ type: 'rpc:event', event: 'history:state', payload: { undo: { entryId: 'h-3', label: 'Rename' }, redo: null } });
    expect(admittedState(viewer).history).toEqual({ undo: null, redo: null });
    // Nor does a viewer ask the host for anything.
    const asked = viewer.socket().sent.length;
    expect(await viewer.manager.stepHistory(admittedState(viewer).joinId, 'undo', 'h-3')).toMatchObject({
      ok: false,
      error: { code: 'PERMISSION_DENIED' }
    });
    expect(viewer.socket().sent.length).toBe(asked);
  });

  it('sends the host the step it was offered, and answers with the revision that has it', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    const undoing = g.manager.stepHistory(joinId, 'undo', 'h-3');
    const ask = g.socket().last('rpc:request')!;
    expect(ask).toMatchObject({ method: 'project.undo', args: [{ entryId: 'h-3' }] });
    g.socket().receive({ type: 'rpc:response', requestId: ask.requestId, method: 'project.undo', ok: true, result: { revision: 4 } });
    expect(await undoing).toEqual({ ok: true, revision: 4, results: [] });
    // Refused by the host: as it said.
    const redoing = g.manager.stepHistory(joinId, 'redo', 'h-3');
    const again = g.socket().last('rpc:request')!;
    expect(again).toMatchObject({ method: 'project.redo', args: [{ entryId: 'h-3' }] });
    const conflict = {
      code: 'CONFLICT',
      message: 'Nothing was redone: someone else has changed what “Rename” changed since you undid it.'
    };
    g.socket().receive({
      type: 'rpc:response',
      requestId: again.requestId,
      method: 'project.redo',
      ok: false,
      error: { ...conflict, recoverable: false }
    });
    expect(await redoing).toMatchObject({ ok: false, error: conflict });
    // Nothing is sent for another join, another way, or no step.
    const sent = g.socket().sent.length;
    expect(await g.manager.stepHistory('join-other', 'undo', 'h-3')).toMatchObject({ ok: false });
    expect(await g.manager.stepHistory(joinId, 'sideways', 'h-3')).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    for (const entryId of ['', 7, 'h'.repeat(5000)])
      expect(await g.manager.stepHistory(joinId, 'undo', entryId)).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    expect(g.socket().sent.length).toBe(sent);
  });
});

describe('the host’s AI (#769)', () => {
  const PAGE = { scope: 'page', pageId: 'pg_home', selection: null, viewport: 1280 };
  const turn = (runId: string, extra: Record<string, unknown> = {}) => ({
    runId,
    request: 'Make it bigger',
    reply: '',
    status: 'running',
    activities: [],
    question: null,
    result: null,
    ...extra
  });
  const aiEvent = (event: 'ai:access' | 'ai:turn', payload: unknown) => ({ type: 'rpc:event', event, payload });

  it('starts with no AI, and asks the host nothing until the host allows it', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    expect(g.manager.ai(joinId)).toEqual({ joinId, access: { allowed: false, turnsLeft: null }, turns: [], activeRunId: null });
    const sent = g.socket().sent.length;
    expect(await g.manager.aiSend(joinId, 'Make it bigger', PAGE)).toMatchObject({ ok: false });
    expect(g.socket().sent).toHaveLength(sent);
    // Allowed, but with no requests left: nothing is asked of the host.
    g.socket().receive(aiEvent('ai:access', { allowed: true, turnsLeft: 0 }));
    expect(await g.manager.aiSend(joinId, 'Make it bigger', PAGE)).toMatchObject({ ok: false });
    expect(g.socket().sent).toHaveLength(sent);
    // The host says so for a viewer too, by mistake: a viewer still has none.
    const v = guest();
    const viewer = await inRoom(v, 'viewer');
    v.socket().receive(aiEvent('ai:access', { allowed: true, turnsLeft: null }));
    expect(v.manager.ai(viewer)?.access).toEqual({ allowed: false, turnsLeft: null });
  });

  it('counts its request’s working time from its own clock, whatever the host’s says (#6942)', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    g.socket().receive(aiEvent('ai:access', { allowed: true, turnsLeft: null }));
    const before = Date.now();
    g.socket().receive(aiEvent('ai:turn', { kind: 'turn', turn: turn('run-1', { workingMs: 90_000 }) }));
    const since = g.manager.ai(joinId)!.workingSince!;
    expect(since).toBeGreaterThanOrEqual(before - 90_000);
    expect(since).toBeLessThanOrEqual(Date.now() - 90_000);
    // A piece of the reply keeps it, and so does what the host says of its access.
    g.socket().receive(aiEvent('ai:turn', { kind: 'text', runId: 'run-1', at: 0, text: 'Making ' }));
    g.socket().receive(aiEvent('ai:access', { allowed: true, turnsLeft: 1 }));
    expect(g.ai.at(-1)!.workingSince).toBe(since);
    // Waiting for an answer, it is not working.
    g.socket().receive(aiEvent('ai:turn', { kind: 'turn', turn: turn('run-1', { status: 'awaiting-input' }) }));
    expect(g.manager.ai(joinId)).not.toHaveProperty('workingSince');
    // At work again, then the connection drops: nothing is counted while nothing is heard of it.
    g.socket().receive(aiEvent('ai:turn', { kind: 'turn', turn: turn('run-1', { workingMs: 95_000 }) }));
    expect(g.manager.ai(joinId)).toHaveProperty('workingSince');
    g.socket().drop();
    expect(g.ai.at(-1)).not.toHaveProperty('workingSince');
    expect(g.ai.at(-1)!.activeRunId).toBe('run-1');
  });

  it('sends an allowed request, follows its own turn as the host sends it, and stops or answers it', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    g.socket().receive(aiEvent('ai:access', { allowed: true, turnsLeft: 2 }));
    expect(g.ai.at(-1)).toMatchObject({ joinId, access: { allowed: true, turnsLeft: 2 } });
    // A request the host would refuse for its context is refused here, and nothing is sent (#4566).
    const unsent = g.socket().sent.length;
    expect(await g.manager.aiSend(joinId, 'Make it bigger', { ...PAGE, viewport: 'wide' } as never)).toMatchObject({ ok: false });
    expect(g.socket().sent).toHaveLength(unsent);
    const sending = g.manager.aiSend(joinId, 'Make it bigger', PAGE);
    const ask = g.socket().last('rpc:request')!;
    expect(ask).toMatchObject({ method: 'ai.send', args: ['Make it bigger', PAGE] });
    g.socket().receive({ type: 'rpc:response', requestId: ask.requestId, method: 'ai.send', ok: true, result: { runId: 'run-1' } });
    expect(await sending).toEqual({ ok: true, runId: 'run-1' });
    expect(g.manager.ai(joinId)?.activeRunId).toBe('run-1');
    // One request at a time.
    expect(await g.manager.aiSend(joinId, 'Again', PAGE)).toMatchObject({ ok: false });
    g.socket().receive(aiEvent('ai:turn', { kind: 'turn', turn: turn('run-1', { reply: 'Making ' }) }));
    g.socket().receive(aiEvent('ai:turn', { kind: 'text', runId: 'run-1', at: 7, text: 'it bigger. ' }));
    // A piece that does not follow what is held is left for the next whole turn.
    g.socket().receive(aiEvent('ai:turn', { kind: 'text', runId: 'run-1', at: 3, text: 'XX' }));
    expect(g.manager.ai(joinId)?.turns).toEqual([turn('run-1', { reply: 'Making it bigger. ' })]);
    const answering = g.manager.aiAnswer(joinId, 'run-1', 'q1', 'The first');
    const answer = g.socket().last('rpc:request')!;
    expect(answer).toMatchObject({ method: 'ai.answer', args: ['run-1', 'q1', 'The first'] });
    g.socket().receive({ type: 'rpc:response', requestId: answer.requestId, method: 'ai.answer', ok: true, result: true });
    expect(await answering).toBe(true);
    // An offered picture goes by its ID alone, whatever else the panel passed; anything else is never sent (#2029).
    const before = g.socket().sent.length;
    for (const bad of [null, 3, {}, { assetId: '' }, { assetId: 7 }])
      expect(await g.manager.aiAnswer(joinId, 'run-1', 'q1', bad)).toBe(false);
    expect(g.socket().sent).toHaveLength(before);
    const picking = g.manager.aiAnswer(joinId, 'run-1', 'q1', { assetId: 'img-2', name: 'Hero', src: 'file:///x' });
    const picked = g.socket().last('rpc:request')!;
    expect(picked).toMatchObject({ method: 'ai.answer', args: ['run-1', 'q1', { assetId: 'img-2' }] });
    expect((picked as { args: unknown[] }).args[2]).toEqual({ assetId: 'img-2' });
    g.socket().receive({ type: 'rpc:response', requestId: picked.requestId, method: 'ai.answer', ok: true, result: true });
    expect(await picking).toBe(true);
    const stopping = g.manager.aiStop(joinId, 'run-1');
    const stop = g.socket().last('rpc:request')!;
    expect(stop).toMatchObject({ method: 'ai.stop', args: ['run-1'] });
    g.socket().receive({ type: 'rpc:response', requestId: stop.requestId, method: 'ai.stop', ok: true, result: { stopped: true } });
    expect(await stopping).toBe(true);
    // Stop and keep (#6943) says so; anything else is the ordinary stop.
    for (const [how, args] of [
      ['keep', ['run-1', 'keep']],
      ['whatever', ['run-1']]
    ] as const) {
      const asked = g.manager.aiStop(joinId, 'run-1', how);
      const sent = g.socket().last('rpc:request')!;
      expect(sent).toMatchObject({ method: 'ai.stop', args });
      g.socket().receive({ type: 'rpc:response', requestId: sent.requestId, method: 'ai.stop', ok: true, result: { stopped: true } });
      expect(await asked).toBe(true);
    }
    // Its end: nothing of it running any more.
    g.socket().receive(
      aiEvent('ai:turn', {
        kind: 'turn',
        turn: turn('run-1', { status: 'cancelled', result: { status: 'cancelled', summary: 'Stopped.', changes: [] } })
      })
    );
    expect(g.manager.ai(joinId)).toMatchObject({ activeRunId: null, turns: [{ runId: 'run-1', result: { status: 'cancelled' } }] });
    // Anything that is not a turn is never taken for one.
    g.socket().receive(aiEvent('ai:turn', { kind: 'turn', turn: { runId: 'run-2' } }));
    expect(g.manager.ai(joinId)?.turns).toHaveLength(1);
  });

  it('takes a request that ended before the host’s answer came as ended, so the next can be sent', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    g.socket().receive(aiEvent('ai:access', { allowed: true, turnsLeft: null }));
    const sending = g.manager.aiSend(joinId, 'Make it bigger', PAGE);
    const ask = g.socket().last('rpc:request')!;
    g.socket().receive(
      aiEvent('ai:turn', {
        kind: 'turn',
        turn: turn('run-1', { status: 'completed', result: { status: 'completed', summary: 'Done.', changes: [] } })
      })
    );
    g.socket().receive({ type: 'rpc:response', requestId: ask.requestId, method: 'ai.send', ok: true, result: { runId: 'run-1' } });
    expect(await sending).toEqual({ ok: true, runId: 'run-1' });
    expect(g.manager.ai(joinId)?.activeRunId).toBeNull();
    // A late word of a request that has ended never opens it again.
    g.socket().receive(aiEvent('ai:turn', { kind: 'turn', turn: turn('run-1') }));
    g.socket().receive(aiEvent('ai:turn', { kind: 'text', runId: 'run-1', at: 0, text: 'late' }));
    expect(g.manager.ai(joinId)).toMatchObject({
      activeRunId: null,
      turns: [{ runId: 'run-1', reply: '', result: { status: 'completed' } }]
    });
    // And it keeps only its newest requests.
    for (let i = 2; i < 60; i++)
      g.socket().receive(
        aiEvent('ai:turn', {
          kind: 'turn',
          turn: turn(`run-${i}`, { status: 'completed', result: { status: 'completed', summary: 'Done.', changes: [] } })
        })
      );
    expect(g.manager.ai(joinId)?.turns).toHaveLength(50);
    expect(g.manager.ai(joinId)?.turns.at(-1)?.runId).toBe('run-59');
  });

  it('loses AI at once when the host makes it a viewer, and its requests when the join ends', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    g.socket().receive(aiEvent('ai:access', { allowed: true, turnsLeft: null }));
    g.socket().receive(aiEvent('ai:turn', { kind: 'turn', turn: turn('run-1') }));
    expect(g.manager.ai(joinId)?.activeRunId).toBe('run-1');
    g.socket().receive(admitted({ role: 'viewer' }));
    expect(g.manager.ai(joinId)).toMatchObject({
      access: { allowed: false },
      activeRunId: null,
      turns: [{ runId: 'run-1', result: { status: 'cancelled' } }]
    });
    expect(await g.manager.aiSend(joinId, 'Hi', PAGE)).toMatchObject({ ok: false });
    await g.manager.leave();
    expect(g.manager.ai(joinId)).toBeNull();
  });
});

describe('keeping its place', () => {
  it('takes its place back with its resume token after a drop, then asks for the project and reloads the preview', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    g.socket().drop(1006);
    expect(g.manager.state).toMatchObject({ phase: 'admitted', reconnecting: true });
    await until(() => g.sockets.length === 2, 'the reconnect');
    g.sockets[1].open();
    expect(g.sockets[1].sent[0]).toEqual({
      type: 'guest:join',
      version: LIVE_PROTOCOL_VERSION,
      displayName: 'Sarah Lee',
      resumeToken: 'resume-token-0123456789abcd'
    });
    g.sockets[1].receive(admitted({ previewTicket: 'ticket-after-the-drop-01' }));
    expect(g.manager.state).toMatchObject({ phase: 'admitted', reconnecting: false });
    expect(g.sockets[1].last('rpc:request')).toMatchObject({ method: 'project.snapshot' });
    await flush();
    expect(g.reloads.length).toBeGreaterThan(0);
    expect(g.reloads.every((r) => r.joinId === joinId)).toBe(true);
    // The fresh ticket is redeemed; a ticket already used is not.
    expect(g.redeemed.map((r) => r.ticket)).toEqual(['ticket-0123456789abcdef', 'ticket-after-the-drop-01']);
  });

  it('ignores what a socket it has replaced still says', async () => {
    const g = guest();
    await inRoom(g);
    const old = g.socket();
    old.drop(1006);
    await until(() => g.sockets.length === 2, 'the reconnect');
    old.receive({ type: 'guest:status', status: 'kicked' });
    expect(g.manager.state.phase).toBe('admitted');
  });

  it('gives up its place once the relay no longer holds it', async () => {
    const g = guest();
    await inRoom(g);
    g.socket().drop(1006);
    await until(() => g.sockets.length === 2, 'the reconnect');
    g.sockets[1].open();
    g.sockets[1].receive({ type: 'protocol:error', code: 'AUTH_FAILED', message: 'That place in the room is no longer held.' });
    g.sockets[1].drop(LIVE_CLOSE_CODES.POLICY);
    expect(g.manager.state).toEqual({ phase: 'idle', ended: { reason: 'lost', message: expect.stringMatching(/not kept/) } });
  });

  it('stops trying after the relay’s grace and says the place was lost', async () => {
    const g = guest({ reconnectForMs: 30 });
    await inRoom(g);
    g.socket().drop(1006);
    for (let i = 0; i < 20 && g.manager.state.phase !== 'idle'; i++) {
      await until(() => g.socket().readyState === 0, 'a retry');
      g.socket().drop(1006);
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(g.manager.state).toMatchObject({ phase: 'idle', ended: { reason: 'lost' } });
  });
});

describe('ending', () => {
  const cases: Array<[string, (s: FakeSocket) => void, string]> = [
    ['the host declines', (s) => s.receive({ type: 'guest:status', status: 'declined' }), 'declined'],
    ['the host removes the guest', (s) => s.receive({ type: 'guest:status', status: 'kicked' }), 'kicked'],
    ['the guest’s own access ends', (s) => s.receive({ type: 'guest:status', status: 'expired', scope: 'guest' }), 'expired-guest'],
    ['the session reaches its end', (s) => s.receive({ type: 'guest:status', status: 'expired', scope: 'session' }), 'expired-session'],
    [
      'the host ends the session',
      (s) => {
        s.receive({ type: 'guest:status', status: 'ended' });
        s.drop(LIVE_CLOSE_CODES.ENDED);
      },
      'ended'
    ],
    [
      'the host stays away past its grace (ended, then the close that says so)',
      (s) => {
        s.receive({ type: 'guest:status', status: 'ended' });
        s.drop(LIVE_CLOSE_CODES.HOST_GONE);
      },
      'host-gone'
    ],
    ['the relay removes the guest with no status', (s) => s.drop(LIVE_CLOSE_CODES.REMOVED), 'kicked'],
    ['the host stayed away too long', (s) => s.drop(LIVE_CLOSE_CODES.HOST_GONE), 'host-gone']
  ];
  for (const [what, act, reason] of cases) {
    it(`ends cleanly when ${what}`, async () => {
      const g = guest();
      const joinId = await inRoom(g);
      const call = g.manager.apply(joinId, { operations: [{ type: 'page.update', pageId: state.site.homePageId, title: 'Hi' }] });
      act(g.socket());
      expect(g.manager.state).toMatchObject({ phase: 'idle', ended: { reason } });
      expect(await call).toMatchObject({ ok: false, error: { code: 'UNAVAILABLE' } });
      expect(g.preview.closed).toBe(1);
      expect(g.access.at(-1)).toBeNull();
      expect(g.manager.previewAccess).toBeNull();
      // Nothing of the join answers any more.
      expect(await g.manager.snapshot(joinId)).toBeNull();
    });
  }

  it('says a room it could not reach is unavailable, and a locked one is locked', async () => {
    const g = guest();
    const joined = g.manager.join({ inviteLink: INVITE, displayName: 'Sarah' });
    await until(() => g.sockets.length, 'the socket');
    g.socket().drop(1006);
    // Nothing says the room is not there: the connection is what to check.
    expect(await joined).toEqual({ ok: false, message: ENDING_MESSAGES.unavailable });
    expect(ENDING_MESSAGES.unavailable).toContain('your connection');
    expect(g.manager.state).toMatchObject({ phase: 'idle', ended: { reason: 'unavailable' } });
    const again = g.manager.join({ inviteLink: INVITE, displayName: 'Sarah' });
    await until(() => g.sockets.length === 2, 'the socket');
    g.socket().open();
    g.socket().receive({ type: 'guest:status', status: 'locked' });
    expect(await again).toMatchObject({ ok: false });
    expect(g.manager.state).toMatchObject({ phase: 'idle', ended: { reason: 'locked' } });
  });

  it('says a room the relay does not have may have ended or be the wrong link, not to check the connection (#4209)', async () => {
    const g = guest();
    const joined = g.manager.join({ inviteLink: INVITE, displayName: 'Sarah' });
    await until(() => g.sockets.length, 'the socket');
    g.socket().open();
    g.socket().drop(LIVE_CLOSE_CODES.NO_ROOM);
    expect(await joined).toEqual({ ok: false, message: ENDING_MESSAGES.missing });
    expect(ENDING_MESSAGES.missing).toMatch(/no live session at this invite link.*may have ended.*link may be wrong/);
    expect(ENDING_MESSAGES.missing).not.toContain('connection');
    expect(g.manager.state).toEqual({ phase: 'idle', ended: { reason: 'missing', message: ENDING_MESSAGES.missing } });
    // Said once, and nothing is left trying.
    expect(g.states.filter((s) => s.phase === 'idle' && s.ended?.reason === 'missing')).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 40));
    expect(g.sockets).toHaveLength(1);
  });

  it('says a room that ended before its socket asked to join is not there either', async () => {
    const g = guest();
    const joined = g.manager.join({ inviteLink: INVITE, displayName: 'Sarah' });
    await until(() => g.sockets.length, 'the socket');
    g.socket().open();
    // The relay let the socket in, then the host ended the room before any place was given: it closes with ENDED.
    g.socket().drop(LIVE_CLOSE_CODES.ENDED);
    expect(await joined).toEqual({ ok: false, message: ENDING_MESSAGES.missing });
    expect(g.manager.state).toMatchObject({ phase: 'idle', ended: { reason: 'missing' } });
  });

  for (const held of ['waiting', 'admitted'] as const)
    it(`ends a place it held while ${held}, rather than trying again, when the relay no longer has its room`, async () => {
      const g = guest();
      if (held === 'admitted') await inRoom(g);
      else {
        const joined = g.manager.join({ inviteLink: INVITE, displayName: 'Sarah' });
        await until(() => g.sockets.length, 'the socket');
        g.socket().open();
        g.socket().receive(pending);
        expect((await joined).ok).toBe(true);
      }
      g.socket().drop(1006);
      await until(() => g.sockets.length === 2, 'the reconnect');
      g.socket().open();
      g.socket().drop(LIVE_CLOSE_CODES.NO_ROOM);
      // It ended while this computer was away, for a reason the relay no longer has: not "the host ended it".
      expect(g.manager.state).toEqual({ phase: 'idle', ended: { reason: 'gone', message: ENDING_MESSAGES.gone } });
      expect(ENDING_MESSAGES.gone).not.toContain('host');
      await new Promise((r) => setTimeout(r, 60));
      expect(g.sockets).toHaveLength(2);
    });

  it('keeps a Leave made before the relay says the room is not there', async () => {
    const g = guest();
    const joined = g.manager.join({ inviteLink: INVITE, displayName: 'Sarah' });
    await until(() => g.sockets.length, 'the socket');
    const socket = g.socket();
    socket.open();
    g.manager.leave();
    socket.drop(LIVE_CLOSE_CODES.NO_ROOM);
    expect(await joined).toMatchObject({ ok: false });
    expect(g.manager.state).toMatchObject({ phase: 'idle', ended: { reason: 'left' } });
  });

  it('leaves for good: the relay is told, the socket closes and the preview goes', async () => {
    const g = guest();
    await inRoom(g);
    const socket = g.socket();
    g.manager.leave();
    expect(socket.last('guest:leave')).toEqual({ type: 'guest:leave' });
    expect(socket.closedWith).toBe(1000);
    expect(g.preview.closed).toBe(1);
    expect(g.manager.state).toEqual({ phase: 'idle', ended: { reason: 'left', message: 'You left the live session.' } });
    // A late frame from the socket that was left changes nothing.
    socket.receive({ type: 'guest:status', status: 'kicked' });
    expect(g.manager.state).toMatchObject({ ended: { reason: 'left' } });
  });
});

describe('what the review found (#766)', () => {
  it('ends an `ended` status on its own when no close follows, as the host ending it', async () => {
    const g = guest();
    await inRoom(g);
    g.socket().receive({ type: 'guest:status', status: 'ended' });
    expect(g.manager.state.phase).toBe('admitted');
    await until(() => g.manager.state.phase === 'idle', 'the end');
    expect(g.manager.state).toMatchObject({ ended: { reason: 'ended' } });
  });

  it('holds the join from the first moment: leaving before it connects ends it, and nothing connects after', async () => {
    const g = guest();
    const joined = g.manager.join({ inviteLink: INVITE, displayName: 'Sarah' });
    expect(g.manager.active).toBe(true);
    g.manager.leave();
    expect(await joined).toMatchObject({ ok: false });
    await flush();
    expect(g.sockets).toHaveLength(0);
    expect(g.manager.state).toMatchObject({ phase: 'idle', ended: { reason: 'left' } });
  });

  it('answers a call at once when the host drops, rather than at its deadline', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    const edit = g.manager.apply(joinId, { operations: [{ type: 'page.update', pageId: state.site.homePageId, title: 'Hi' }] });
    g.socket().receive({ type: 'host:availability', connected: false });
    const answer = await edit;
    expect(answer).toMatchObject({ ok: false, error: { code: 'UNAVAILABLE' } });
    expect(!answer.ok && answer.error.message).toMatch(/may still have been made/);
  });

  it('pauses edits while the host’s project is too large to see', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    g.socket().receive({ type: 'rpc:event', event: 'project:changed', payload: { kind: 'too-large', revision: 9 } });
    const sent = g.socket().sent.length;
    expect(await g.manager.apply(joinId, { operations: [] })).toMatchObject({ ok: false, error: { code: 'TOO_LARGE' } });
    expect(g.socket().sent).toHaveLength(sent);
  });

  it('takes no answer for another method as the call’s, and no snapshot the editor could not open', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    const edit = g.manager.apply(joinId, { operations: [{ type: 'page.update', pageId: state.site.homePageId, title: 'Hi' }] });
    const ask = g.socket().last('rpc:request')!;
    g.socket().receive({ type: 'rpc:response', requestId: ask.requestId, method: 'project.snapshot', ok: true, result: { revision: 4 } });
    expect(await edit).toMatchObject({ ok: false, error: { code: 'INTERNAL' } });
    g.socket().receive({
      type: 'rpc:event',
      event: 'project:changed',
      payload: { kind: 'snapshot', snapshot: { ...snapshotAt(8), state: {} } }
    });
    const noHome = { ...state, pages: { ...state.pages, [state.site.homePageId]: null } };
    g.socket().receive({
      type: 'rpc:event',
      event: 'project:changed',
      payload: { kind: 'snapshot', snapshot: { ...snapshotAt(9), state: noHome } }
    });
    // Nor one that does not say, as lists of property names, what a copy editor may change (#1318).
    for (const copyEditable of [undefined, ['heading'], { hero: 'heading' }, { hero: [1] }, { hero: ['heading'], card: [null] }])
      g.socket().receive({
        type: 'rpc:event',
        event: 'project:changed',
        payload: { kind: 'snapshot', snapshot: { ...snapshotAt(10), copyEditable } }
      });
    expect(g.changed.map((c) => c.snapshot.revision)).toEqual([3]);
    g.socket().receive({
      type: 'rpc:event',
      event: 'project:changed',
      payload: { kind: 'snapshot', snapshot: snapshotAt(11, { copyEditable: { hero: ['heading'] } }) }
    });
    expect(g.changed.map((c) => c.snapshot.revision)).toEqual([3, 11]);
  });

  it('shows the host’s Project health findings it can read, and the documents whatever the rest say (#1797)', async () => {
    const g = guest();
    await inRoom(g);
    const finding = {
      severity: 'warning',
      code: 'IMAGE_UNFILLED',
      message: 'Home: an empty picture.',
      owner: { kind: 'page', id: 'pg_home' },
      nodeId: 'n1',
      site: 'n1|image',
      entryId: 'e1'
    };
    const bare = { severity: 'error', code: 'PAGE_EMPTY', message: 'About is empty.' };
    const unreadable = [
      null,
      'x',
      { ...finding, severity: 'fatal' },
      { ...finding, code: 4 },
      { ...finding, message: 7 },
      { ...finding, owner: 'pg_home' },
      { ...finding, owner: { kind: 'page' } },
      { ...finding, nodeId: 3 },
      { ...finding, site: null },
      { ...finding, entryId: 9 }
    ];
    g.socket().receive({
      type: 'rpc:event',
      event: 'project:changed',
      payload: { kind: 'snapshot', snapshot: { ...snapshotAt(10), diagnostics: [finding, ...unreadable, bare] } }
    });
    g.socket().receive({
      type: 'rpc:event',
      event: 'project:changed',
      payload: { kind: 'snapshot', snapshot: { ...snapshotAt(11), diagnostics: { 0: finding } } }
    });
    await until(() => g.changed.some((c) => c.snapshot.revision === 11), 'the snapshots');
    const at = (revision: number) => g.changed.find((c) => c.snapshot.revision === revision)!.snapshot;
    expect(at(10).diagnostics).toEqual([finding, bare]);
    // Findings that are no list are as good as not sent: never "No problems".
    expect(at(11)).not.toHaveProperty('diagnostics');
    // Sent without them, too large for one frame with them: none said.
    g.socket().receive({ type: 'rpc:event', event: 'project:changed', payload: { kind: 'snapshot', snapshot: snapshotAt(12) } });
    await until(() => g.changed.some((c) => c.snapshot.revision === 12), 'the last snapshot');
    expect(at(12)).not.toHaveProperty('diagnostics');
  });

  it('takes the host’s word for the sections it ships only as hashes by ID, and the documents whatever it says (#2184)', async () => {
    const g = guest();
    await inRoom(g);
    const shipped = { 'foundation.layout.section': 'sha256:abc' };
    const unreadable: unknown[] = [
      ['sha256:abc'],
      'sha256:abc',
      { 'foundation.layout.section': 7 },
      { ...shipped, 'foundation.layout.split': 7 },
      null
    ];
    for (const [i, bad] of [shipped, ...unreadable].entries())
      g.socket().receive({
        type: 'rpc:event',
        event: 'project:changed',
        payload: { kind: 'snapshot', snapshot: { ...snapshotAt(20 + i), shipped: bad } }
      });
    await until(() => g.changed.some((c) => c.snapshot.revision === 20 + unreadable.length), 'the snapshots');
    const at = (revision: number) => g.changed.find((c) => c.snapshot.revision === revision)!.snapshot;
    expect(at(20).shipped).toEqual(shipped);
    for (const i of unreadable.keys()) expect(at(21 + i)).not.toHaveProperty('shipped');
  });

  it('takes the releases the host names for those sections only with them, each by ID, version and digest (#4995)', async () => {
    const g = guest();
    await inRoom(g);
    const shipped = { 'studio.hero.split': 'sha256:abc' };
    const studio = { version: '1.0.0', digest: 'a'.repeat(64), name: 'Studio' };
    const sent: Array<Record<string, unknown>> = [
      { shipped, releases: { studio, 'Not an ID': studio, bad: { ...studio, digest: 'abc' } } },
      // Without the hashes they name nothing.
      { releases: { studio } },
      { shipped, releases: [studio] },
      { shipped, releases: { bad: { ...studio, version: 'one' } } },
      // Hashes that are not hashes vouch for nothing, so name nothing either.
      { shipped: { 'studio.hero.split': 7 }, releases: { studio } }
    ];
    for (const [i, extra] of sent.entries())
      g.socket().receive({
        type: 'rpc:event',
        event: 'project:changed',
        payload: { kind: 'snapshot', snapshot: { ...snapshotAt(40 + i), ...extra } }
      });
    await until(() => g.changed.some((c) => c.snapshot.revision === 40 + sent.length - 1), 'the snapshots');
    const at = (revision: number) => g.changed.find((c) => c.snapshot.revision === revision)!.snapshot;
    expect(at(40).releases).toEqual({ studio });
    for (const revision of [41, 42, 43, 44]) expect(at(revision)).not.toHaveProperty('releases');
  });

  it('ends a join whose access ran out while its connection was down', async () => {
    const g = guest();
    await inRoom(g);
    g.socket().receive(admitted({ guestExpiresAt: Date.now() + 20, now: Date.now() }));
    await new Promise((r) => setTimeout(r, 30));
    g.socket().drop(1006);
    await until(() => g.manager.state.phase === 'idle', 'the end');
    expect(g.manager.state).toMatchObject({ ended: { reason: 'expired-guest' } });
  });

  it('keeps the revision the host’s preview serves from the snapshot it was asked for, and asks afresh when told to', async () => {
    const g = guest();
    const joined = g.manager.join({ inviteLink: INVITE, displayName: 'Sarah' });
    await until(() => g.sockets.length, 'the socket');
    g.socket().open();
    g.socket().receive(pending);
    await joined;
    g.socket().receive(admitted({ previewTicket: 'ticket-0123456789abcdef' }));
    const ask = g.socket().last('rpc:request')!;
    g.socket().receive({
      type: 'rpc:response',
      requestId: ask.requestId,
      method: 'project.snapshot',
      ok: true,
      result: { ...snapshotAt(3), previewRevision: 2 }
    });
    await flush();
    expect(g.manager.state).toMatchObject({ previewRevision: 2 });
    // What the editor is given is the snapshot itself.
    expect(g.changed.at(-1)!.snapshot).not.toHaveProperty('previewRevision');
    const joinId = (g.manager.state as { joinId: string }).joinId;
    const fresh = g.manager.snapshot(joinId, true);
    const again = g.socket().last('rpc:request')!;
    expect(again.requestId).not.toBe(ask.requestId);
    g.socket().receive({ type: 'rpc:response', requestId: again.requestId, method: 'project.snapshot', ok: true, result: snapshotAt(5) });
    expect(await fresh).toMatchObject({ revision: 5 });
  });

  it('asks again for the first snapshot when the host could not answer it', async () => {
    const g = guest();
    const joined = g.manager.join({ inviteLink: INVITE, displayName: 'Sarah' });
    await until(() => g.sockets.length, 'the socket');
    g.socket().open();
    g.socket().receive(pending);
    await joined;
    g.socket().receive(admitted());
    const ask = g.socket().last('rpc:request')!;
    g.socket().receive({
      type: 'rpc:response',
      requestId: ask.requestId,
      method: 'project.snapshot',
      ok: false,
      error: { code: 'UNAVAILABLE', message: 'Not now', recoverable: true }
    });
    await until(() => g.socket().last('rpc:request')!.requestId !== ask.requestId, 'the second ask');
    const again = g.socket().last('rpc:request')!;
    g.socket().receive({ type: 'rpc:response', requestId: again.requestId, method: 'project.snapshot', ok: true, result: snapshotAt(3) });
    await until(() => g.changed.length, 'the project');
  });

  it('hands the editor the host’s project only once the host has answered for it, and reloads when the revision moves on', async () => {
    const g = guest();
    const joined = g.manager.join({ inviteLink: INVITE, displayName: 'Sarah' });
    await until(() => g.sockets.length, 'the socket');
    g.socket().open();
    g.socket().receive(pending);
    await joined;
    g.socket().receive(admitted({ previewTicket: 'ticket-0123456789abcdef' }));
    const ask = g.socket().last('rpc:request')!;
    // A change the host pushed before it answered: kept, not yet shown.
    g.socket().receive({ type: 'rpc:event', event: 'project:changed', payload: { kind: 'snapshot', snapshot: snapshotAt(5) } });
    await flush();
    expect(g.changed).toEqual([]);
    const joinId = (g.manager.state as { joinId: string }).joinId;
    const reading = g.manager.snapshot(joinId);
    g.socket().receive({
      type: 'rpc:response',
      requestId: ask.requestId,
      method: 'project.snapshot',
      ok: true,
      result: { ...snapshotAt(4), previewRevision: 4 }
    });
    expect(await reading).toMatchObject({ revision: 5 });
    expect(g.changed.map((c) => c.snapshot.revision)).toEqual([5]);
    expect(g.manager.state).toMatchObject({ previewRevision: 4 });
    // Asked again after a drop, the host says its preview has moved on: the page shown is loaded again.
    const reloads = g.reloads.length;
    const fresh = g.manager.snapshot(joinId, true);
    const again = g.socket().last('rpc:request')!;
    g.socket().receive({
      type: 'rpc:response',
      requestId: again.requestId,
      method: 'project.snapshot',
      ok: true,
      result: { ...snapshotAt(6), previewRevision: 6 }
    });
    await until(() => g.reloads.length > reloads, 'the reload');
    expect(g.reloads.at(-1)).toEqual({ joinId, revision: 6 });
    expect(await fresh).toMatchObject({ revision: 6 });
  });

  it('opens once the host’s project fits again, after a first answer that it was too large', async () => {
    const g = guest();
    const joined = g.manager.join({ inviteLink: INVITE, displayName: 'Sarah' });
    await until(() => g.sockets.length, 'the socket');
    g.socket().open();
    g.socket().receive(pending);
    await joined;
    g.socket().receive(admitted());
    const ask = g.socket().last('rpc:request')!;
    g.socket().receive({
      type: 'rpc:response',
      requestId: ask.requestId,
      method: 'project.snapshot',
      ok: false,
      error: { code: 'TOO_LARGE', message: 'Too large', recoverable: false }
    });
    await flush();
    expect(g.manager.state).toMatchObject({ tooLarge: true });
    // The host's project shrinks: its next change is pushed, and the guest asks for it whole.
    g.socket().receive({ type: 'rpc:event', event: 'project:changed', payload: { kind: 'snapshot', snapshot: snapshotAt(7) } });
    const again = g.socket().last('rpc:request')!;
    expect(again.requestId).not.toBe(ask.requestId);
    g.socket().receive({ type: 'rpc:response', requestId: again.requestId, method: 'project.snapshot', ok: true, result: snapshotAt(7) });
    await until(() => g.changed.length, 'the project');
    expect(g.changed.map((c) => c.snapshot.revision)).toEqual([7]);
  });

  it('says a fresh read of the host’s project failed, rather than handing back the copy it had', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    const fresh = g.manager.snapshot(joinId, true);
    const ask = g.socket().last('rpc:request')!;
    g.socket().receive({
      type: 'rpc:response',
      requestId: ask.requestId,
      method: 'project.snapshot',
      ok: false,
      error: { code: 'TOO_LARGE', message: 'Too large', recoverable: false }
    });
    expect(await fresh).toBeNull();
  });

  it('gives its place up when the app quits', async () => {
    const g = guest();
    await inRoom(g);
    const socket = g.socket();
    g.manager.dispose();
    expect(socket.last('guest:leave')).toEqual({ type: 'guest:leave' });
    expect(g.preview.closed).toBe(1);
  });
});

describe('presence', () => {
  const presence = { pageId: state.site.homePageId, viewportWidth: 1280, selection: null, previewPath: '/' };

  it('tells the others where a collaborator is, once per change, and nothing of a viewer’s', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    expect(g.manager.presence(joinId, presence)).toBe(true);
    expect(g.manager.presence(joinId, presence)).toBe(true);
    await until(() => g.socket().last('presence:update'), 'the presence');
    await new Promise((r) => setTimeout(r, 20));
    expect(g.socket().sent.filter((f) => f.type === 'presence:update')).toEqual([{ type: 'presence:update', presence }]);
    g.socket().receive(admitted({ role: 'viewer' }));
    const before = g.socket().sent.length;
    g.manager.presence(joinId, { ...presence, viewportWidth: 800 });
    await new Promise((r) => setTimeout(r, 20));
    expect(
      g
        .socket()
        .sent.slice(before)
        .filter((f) => f.type === 'presence:update')
    ).toHaveLength(0);
    // Not a presence the relay would take: refused here.
    expect(g.manager.presence(joinId, { ...presence, viewportWidth: 5 })).toBe(false);
  });

  it('shows where the host and the other collaborators are, and forgets one who is no longer a collaborator', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    g.socket().receive({ type: 'presence:changed', participant: { kind: 'host' }, presence });
    g.socket().receive({ type: 'presence:changed', participant: { kind: 'guest', guestId: 'g-2' }, presence });
    expect(g.presence.at(-1)).toEqual({ joinId, host: presence, guests: { 'g-2': presence }, activity: {}, hostCursor: null, cursors: {} });
    g.socket().receive({
      type: 'room:roster',
      participants: [
        { guestId: 'g-2', displayName: 'Tom', status: 'admitted', role: 'viewer', guestExpiresAt: null, colorSlot: 1, connected: true }
      ]
    });
    expect(g.presence.at(-1)).toEqual({ joinId, host: presence, guests: {}, activity: {}, hostCursor: null, cursors: {} });
    expect(g.manager.state).toMatchObject({ participants: [{ guestId: 'g-2', displayName: 'Tom', role: 'viewer' }] });
  });
});

describe('who is where, in color (#768)', () => {
  const presence = { pageId: state.site.homePageId, viewportWidth: 1280, selection: null, previewPath: '/' };
  const target = { owner: { kind: 'page' as const, id: state.site.homePageId }, instancePath: [], nodeId: 'n_title' };
  const tom = (over: Record<string, unknown> = {}) => ({
    guestId: 'g-2',
    displayName: 'Tom',
    status: 'admitted',
    role: 'collaborator',
    guestExpiresAt: null,
    colorSlot: 1,
    connected: true,
    ...over
  });
  const me = {
    guestId: 'g-1',
    displayName: 'Sarah Lee',
    status: 'admitted',
    role: 'collaborator',
    guestExpiresAt: null,
    colorSlot: 0,
    connected: true
  };

  it('lists each participant with its palette place and whether it is connected', async () => {
    const g = guest();
    await inRoom(g);
    g.socket().receive({ type: 'room:roster', participants: [me, tom({ connected: false })] });
    expect(g.manager.state).toMatchObject({
      participants: [
        { guestId: 'g-1', colorSlot: 0, connected: true },
        { guestId: 'g-2', colorSlot: 1, connected: false }
      ]
    });
  });

  it('stops showing a collaborator whose connection dropped', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    g.socket().receive({ type: 'room:roster', participants: [me, tom()] });
    g.socket().receive({ type: 'presence:changed', participant: { kind: 'guest', guestId: 'g-2' }, presence });
    g.socket().receive({ type: 'activity:edited', guestId: 'g-2', target });
    expect(g.presence.at(-1)).toMatchObject({ joinId, guests: { 'g-2': presence }, activity: { 'g-2': { target } } });
    g.socket().receive({ type: 'room:roster', participants: [me, tom({ connected: false })] });
    expect(g.presence.at(-1)).toEqual({ joinId, host: null, guests: {}, activity: {}, hostCursor: null, cursors: {} });
  });

  it('shows another collaborator’s edit for a while, and none of a viewer, of itself or of one not connected', async () => {
    const g = guest({ activityMs: 40 });
    const joinId = await inRoom(g);
    g.socket().receive({
      type: 'room:roster',
      participants: [
        me,
        tom(),
        tom({ guestId: 'g-3', displayName: 'Ann', role: 'viewer', colorSlot: 2 }),
        tom({ guestId: 'g-4', displayName: 'Lee', colorSlot: 3, connected: false })
      ]
    });
    const shown = g.presence.length;
    for (const guestId of ['g-1', 'g-3', 'g-4', 'g-9']) g.socket().receive({ type: 'activity:edited', guestId, target });
    expect(g.presence.length).toBe(shown);
    g.socket().receive({ type: 'activity:edited', guestId: 'g-2', target: null });
    expect(g.presence.at(-1)).toEqual({
      joinId,
      host: null,
      guests: {},
      activity: { 'g-2': { seq: expect.any(Number), target: null } },
      hostCursor: null,
      cursors: {}
    });
    await until(
      () => Object.keys((g.presence.at(-1) as { activity: object }).activity).length === 0 && g.presence.at(-1),
      'the edit’s cue to go'
    );
  });

  it('shows a viewer nobody’s edits: none once it is made one, and none that arrive after', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    g.socket().receive({ type: 'room:roster', participants: [me, tom()] });
    g.socket().receive({ type: 'activity:edited', guestId: 'g-2', target });
    expect(g.presence.at(-1)).toMatchObject({ activity: { 'g-2': { target } } });
    g.socket().receive(admitted({ role: 'viewer' }));
    expect(g.presence.at(-1)).toEqual({ joinId, host: null, guests: {}, activity: {}, hostCursor: null, cursors: {} });
    const shown = g.presence.length;
    g.socket().receive({ type: 'activity:edited', guestId: 'g-2', target });
    expect(g.presence.length).toBe(shown);
  });

  it('tells someone who arrives or comes back where this collaborator is, and the host on its return', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    g.socket().receive({ type: 'room:roster', participants: [me] });
    g.manager.presence(joinId, presence);
    await until(() => g.socket().last('presence:update'), 'the presence');
    const sent = () => g.socket().sent.filter((f) => f.type === 'presence:update').length;
    const before = sent();
    // Tom arrives: told once, though nothing changed.
    g.socket().receive({ type: 'room:roster', participants: [me, tom()] });
    await until(() => sent() === before + 1, 'the presence again for Tom');
    // The same roster again tells nobody new.
    g.socket().receive({ type: 'room:roster', participants: [me, tom()] });
    await new Promise((r) => setTimeout(r, 30));
    expect(sent()).toBe(before + 1);
    // Tom drops and comes back: told again.
    g.socket().receive({ type: 'room:roster', participants: [me, tom({ connected: false })] });
    g.socket().receive({ type: 'room:roster', participants: [me, tom()] });
    await until(() => sent() === before + 2, 'the presence again for Tom back');
    // The host goes and comes back: told again.
    g.socket().receive({ type: 'host:availability', connected: false });
    g.socket().receive({ type: 'host:availability', connected: true });
    await until(() => sent() === before + 3, 'the presence again for the host');
    // The host takes over from a connection that never dropped as far as this guest knew: told again too.
    g.socket().receive({ type: 'host:availability', connected: true });
    await until(() => sent() === before + 4, 'the presence again for the host’s new connection');
  });
});

describe('the preview ticket', () => {
  it('takes the place back once for a fresh ticket when one could not be redeemed, then says the preview could not open', async () => {
    const g = guest();
    g.answerRedeem(async () => ({ ok: false, message: 'spent' }));
    const joined = g.manager.join({ inviteLink: INVITE, displayName: 'Sarah' });
    await until(() => g.sockets.length, 'the socket');
    g.socket().open();
    g.socket().receive(pending);
    await joined;
    g.socket().receive(admitted({ previewTicket: 'ticket-0123456789abcdef' }));
    await until(() => g.sockets.length === 2, 'the retry');
    g.sockets[1].open();
    g.sockets[1].receive(admitted({ previewTicket: 'ticket-second-0123456789' }));
    await until(() => (g.manager.state as { previewProblem?: string | null }).previewProblem, 'the problem');
    expect(g.sockets).toHaveLength(2);
    expect(g.manager.state).toMatchObject({ phase: 'admitted', previewUrl: null });
  });
});

describe('pointers (#4645)', () => {
  const ref = { owner: { kind: 'page' as const, id: state.site.homePageId }, instancePath: [], nodeId: 'n_title' };
  const cursor = { previewPath: '/', page: { x: 0.5, y: 0.25 }, target: { ref, x: 0.1, y: 0.9 } };
  const tom = (over: Record<string, unknown> = {}) => ({
    guestId: 'g-2',
    displayName: 'Tom',
    status: 'admitted' as const,
    role: 'collaborator' as const,
    guestExpiresAt: null,
    colorSlot: 1,
    connected: true,
    ...over
  });
  const me = { ...tom(), guestId: 'g-1', displayName: 'Sarah Lee', colorSlot: 0 };
  const shown = (g: ReturnType<typeof guest>) => g.presence.at(-1) as { hostCursor: unknown; cursors: Record<string, unknown> };

  it('shows the host’s pointer and each other collaborator’s, and none of a viewer, of itself or of one not connected', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    g.socket().receive({
      type: 'room:roster',
      participants: [
        me,
        tom(),
        tom({ guestId: 'g-3', role: 'viewer', colorSlot: 2 }),
        tom({ guestId: 'g-4', colorSlot: 3, connected: false })
      ]
    });
    const before = g.presence.length;
    for (const guestId of ['g-1', 'g-3', 'g-4', 'g-9'])
      g.socket().receive({ type: 'cursor:changed', participant: { kind: 'guest', guestId }, cursor });
    expect(g.presence.length).toBe(before);
    g.socket().receive({ type: 'cursor:changed', participant: { kind: 'host' }, cursor });
    g.socket().receive({ type: 'cursor:changed', participant: { kind: 'guest', guestId: 'g-2' }, cursor: { ...cursor, target: null } });
    // Moves made together reach the editor together, once their turn comes.
    await until(() => Object.keys(shown(g).cursors).length === 1, 'the collaborator’s pointer');
    expect(g.presence.at(-1)).toEqual({
      joinId,
      host: null,
      guests: {},
      activity: {},
      hostCursor: cursor,
      cursors: { 'g-2': { ...cursor, target: null } }
    });
    // Off its canvas: gone at once.
    g.socket().receive({ type: 'cursor:changed', participant: { kind: 'guest', guestId: 'g-2' }, cursor: null });
    expect(shown(g).cursors).toEqual({});
    expect(shown(g).hostCursor).toEqual(cursor);
    g.socket().receive({ type: 'cursor:changed', participant: { kind: 'host' }, cursor: null });
    expect(shown(g).hostCursor).toBeNull();
  });

  it('shows a burst of moves at most every CURSOR_INTERVAL_MS, the latest last, and a pointer leaving at once', async () => {
    const g = guest();
    await inRoom(g);
    g.socket().receive({ type: 'room:roster', participants: [me, tom()] });
    const before = g.presence.length;
    for (let i = 1; i <= 10; i++)
      g.socket().receive({
        type: 'cursor:changed',
        participant: { kind: 'guest', guestId: 'g-2' },
        cursor: { ...cursor, page: { x: i / 10, y: 0 } }
      });
    expect(g.presence.length - before).toBeLessThanOrEqual(1);
    await until(() => (shown(g).cursors['g-2'] as typeof cursor | undefined)?.page.x === 1, 'the last move');
    expect(g.presence.length - before).toBeLessThanOrEqual(2);
    g.socket().receive({ type: 'cursor:changed', participant: { kind: 'guest', guestId: 'g-2' }, cursor });
    g.socket().receive({ type: 'cursor:changed', participant: { kind: 'guest', guestId: 'g-2' }, cursor: null });
    expect(shown(g).cursors).toEqual({});
  });

  it('shows the host’s cursor chat remark and a collaborator’s, each taken off by itself when its clear never comes (#4646)', async () => {
    const g = guest({ chatTypingMs: 120, chatLingerMs: 200 });
    await inRoom(g);
    g.socket().receive({ type: 'room:roster', participants: [me, tom()] });
    const typing = { ...cursor, chat: { text: 'Look', typing: true, id: 4 } };
    const sent = { ...cursor, chat: { text: 'Look here', typing: false, id: 7 } };
    g.socket().receive({ type: 'cursor:changed', participant: { kind: 'host' }, cursor: typing });
    g.socket().receive({ type: 'cursor:changed', participant: { kind: 'guest', guestId: 'g-2' }, cursor: sent });
    await until(() => shown(g).hostCursor !== null && Object.keys(shown(g).cursors).length === 1, 'both remarks');
    expect(shown(g)).toMatchObject({ hostCursor: typing, cursors: { 'g-2': sent } });
    // The draft whose sender went quiet goes first, the sent remark after its own time, however often it is said
    // again meanwhile; both pointers stay.
    const heardAt = performance.now();
    await until(() => !(shown(g).hostCursor as typeof typing).chat, 'the draft to go');
    expect(shown(g).cursors).toEqual({ 'g-2': sent });
    g.socket().receive({ type: 'cursor:changed', participant: { kind: 'guest', guestId: 'g-2' }, cursor: sent });
    await until(() => !(shown(g).cursors['g-2'] as typeof sent).chat, 'the sent remark to go');
    expect(performance.now() - heardAt).toBeLessThan(200 + 100);
    expect(shown(g)).toMatchObject({ hostCursor: cursor, cursors: { 'g-2': cursor } });
  });

  it('takes a pointer off once it stands still for a while, when its collaborator goes, and when the host does', async () => {
    const g = guest({ cursorMs: 80 });
    await inRoom(g);
    g.socket().receive({ type: 'room:roster', participants: [me, tom()] });
    const movedAt = performance.now();
    g.socket().receive({ type: 'cursor:changed', participant: { kind: 'guest', guestId: 'g-2' }, cursor });
    await until(() => Object.keys(shown(g).cursors).length === 1, 'the pointer to show');
    await until(() => Object.keys(shown(g).cursors).length === 0, 'the pointer to go');
    expect(performance.now() - movedAt).toBeGreaterThanOrEqual(75);
    g.socket().receive({ type: 'cursor:changed', participant: { kind: 'guest', guestId: 'g-2' }, cursor });
    g.socket().receive({ type: 'cursor:changed', participant: { kind: 'host' }, cursor });
    g.socket().receive({ type: 'room:roster', participants: [me, tom({ connected: false })] });
    expect(shown(g).hostCursor).toEqual(cursor);
    expect(shown(g).cursors).toEqual({});
    g.socket().receive({ type: 'host:availability', connected: false });
    expect(shown(g).hostCursor).toBeNull();
    // Not while the host is away.
    const before = g.presence.length;
    g.socket().receive({ type: 'cursor:changed', participant: { kind: 'host' }, cursor });
    expect(g.presence.length).toBe(before);
  });

  it('forgets every pointer when its own connection drops: none shows again until it moves', async () => {
    const g = guest();
    await inRoom(g);
    g.socket().receive({ type: 'room:roster', participants: [me, tom()] });
    g.socket().receive({ type: 'cursor:changed', participant: { kind: 'guest', guestId: 'g-2' }, cursor });
    g.socket().receive({ type: 'cursor:changed', participant: { kind: 'host' }, cursor });
    await until(() => shown(g).hostCursor && Object.keys(shown(g).cursors).length === 1, 'both pointers');
    g.socket().drop(1006);
    expect(shown(g).hostCursor).toBeNull();
    expect(shown(g).cursors).toEqual({});
  });

  it('takes the host’s pointer off when the host takes the room on a new connection while its old one was open', async () => {
    const g = guest();
    await inRoom(g);
    g.socket().receive({ type: 'host:availability', connected: true });
    g.socket().receive({ type: 'cursor:changed', participant: { kind: 'host' }, cursor });
    await until(() => shown(g).hostCursor, 'the host’s pointer');
    // Connected again, on a socket already told the host was: a new connection replaced the one the pointer was on.
    g.socket().receive({ type: 'host:availability', connected: true });
    expect(shown(g).hostCursor).toBeNull();
  });

  it('sends its own pointer at once while a collaborator, never as a viewer, and nothing the relay would refuse', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    expect(g.manager.cursor(joinId, cursor)).toBe(true);
    expect(g.manager.cursor(joinId, null)).toBe(true);
    const sent = () => g.socket().sent.filter((f) => f.type === 'cursor:update');
    expect(sent()).toEqual([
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
    for (const bad of [{ ...cursor, page: { x: Infinity, y: 0 } }, { ...cursor, previewPath: 'about' }, 42, oversized, wide, undefined])
      expect(g.manager.cursor(joinId, bad)).toBe(false);
    // Behind a backlog, no position is queued, nor a remark being typed; a pointer leaving still is, and a remark just
    // sent (#4646), said only once.
    g.socket().bufferedAmount = 1024 * 1024;
    expect(g.manager.cursor(joinId, cursor)).toBe(false);
    expect(g.manager.cursor(joinId, { ...cursor, chat: { text: 'Here', typing: true, id: 1 } })).toBe(false);
    expect(g.manager.cursor(joinId, null)).toBe(true);
    expect(g.manager.cursor(joinId, { ...cursor, chat: { text: 'Here?', typing: false, id: 1 } })).toBe(true);
    g.socket().bufferedAmount = 0;
    expect(g.manager.cursor('another-join', cursor)).toBe(false);
    g.socket().receive(admitted({ role: 'viewer' }));
    expect(g.manager.cursor(joinId, cursor)).toBe(false);
    // The two at first, and the pointer leaving and the remark sent behind the backlog: nothing else.
    expect(sent()).toEqual([
      { type: 'cursor:update', cursor },
      { type: 'cursor:update', cursor: null },
      { type: 'cursor:update', cursor: null },
      { type: 'cursor:update', cursor: { ...cursor, chat: { text: 'Here?', typing: false, id: 1 } } }
    ]);
  });
});

describe('keepalive (#4649)', () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const eventually = async (check: () => unknown, what: string) => {
    for (const end = Date.now() + 5000; Date.now() < end; await wait(5)) if (check()) return;
    throw new Error(`Timed out waiting for ${what}`);
  };
  const presence = { pageId: state.site.homePageId, viewportWidth: 1280, selection: null, previewPath: '/' };
  const pinged = (socket: FakeSocket) => socket.sent.filter((f) => f.type === 'keepalive:ping').length;

  it('gives up a socket the relay has fallen silent on and takes its place back with its token', async () => {
    const g = guest({ keepaliveMs: 50, silenceMs: 600 });
    const joinId = await inRoom(g);
    const first = g.socket();
    first.receive({ type: 'presence:changed', participant: { kind: 'host' }, presence });
    first.receive({ type: 'presence:changed', participant: { kind: 'guest', guestId: 'g-2' }, presence });
    await eventually(() => pinged(first), 'a ping');
    // A pong says the socket is alive: well past the silence allowed, it still holds the place.
    for (let i = 0; i < 14; i++) {
      await wait(50);
      first.receive({ type: 'keepalive:pong' });
    }
    expect(g.sockets).toHaveLength(1);
    expect(g.manager.state).toMatchObject({ phase: 'admitted', reconnecting: false });
    // Then nothing, on a socket that stays open: it is given up, and where the others were is no longer shown.
    await eventually(() => g.sockets.length === 2, 'the reconnect');
    expect(first.closedWith).toBe(4000);
    expect(g.manager.state).toMatchObject({ phase: 'admitted', reconnecting: true, joinId });
    expect(g.presence.at(-1)).toEqual({ joinId, host: null, guests: {}, activity: {}, hostCursor: null, cursors: {} });
    g.sockets[1].open();
    expect(g.sockets[1].sent[0]).toEqual({
      type: 'guest:join',
      version: LIVE_PROTOCOL_VERSION,
      displayName: 'Sarah Lee',
      resumeToken: 'resume-token-0123456789abcd'
    });
    g.sockets[1].receive(admitted());
    expect(g.manager.state).toMatchObject({ phase: 'admitted', reconnecting: false, joinId });
    // What the old socket still says changes nothing.
    first.receive({ type: 'guest:status', status: 'kicked' });
    first.drop(LIVE_CLOSE_CODES.REPLACED);
    expect(g.manager.state).toMatchObject({ phase: 'admitted', reconnecting: false, joinId });
  });

  it('watches a guest still waiting to be let in, each socket of its own, and stops once it leaves', async () => {
    const g = guest({ keepaliveMs: 20, silenceMs: 120 });
    const joined = g.manager.join({ inviteLink: INVITE, displayName: 'Sarah' });
    await until(() => g.sockets.length, 'the socket');
    g.socket().open();
    g.socket().receive(pending);
    expect((await joined).ok).toBe(true);
    await eventually(() => g.sockets.length === 2, 'the reconnect');
    expect(g.sockets[0].closedWith).toBe(4000);
    expect(g.manager.state.phase).toBe('waiting');
    // The new socket is watched once it has its place again.
    g.sockets[1].open();
    g.sockets[1].receive(pending);
    await eventually(() => pinged(g.sockets[1]), 'a ping on the new socket');
    g.manager.leave();
    const sent = g.sockets[1].sent.length;
    await wait(200);
    expect(g.sockets).toHaveLength(2);
    expect(g.sockets[1].sent.length).toBe(sent);
  });

  it('forgets where the host was once the relay says it is away, or on a connection that replaced its old one', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    g.socket().receive({ type: 'host:availability', connected: true });
    for (const next of [false, true]) {
      g.socket().receive({ type: 'presence:changed', participant: { kind: 'host' }, presence });
      expect(g.presence.at(-1)).toMatchObject({ host: presence });
      g.socket().receive({ type: 'host:availability', connected: next });
      expect(g.presence.at(-1)).toEqual({ joinId, host: null, guests: {}, activity: {}, hostCursor: null, cursors: {} });
      if (!next) g.socket().receive({ type: 'host:availability', connected: true });
    }
  });
});

describe('soft edit locks (#4647)', () => {
  const A = { owner: { kind: 'page' as const, id: 'pg_home' }, instancePath: [], nodeId: 'n_title' };
  const select = { kind: 'select' as const, claimId: 'c_mine_0001', ref: A };
  const view = { claimId: 'c_mine_0001', ref: A, own: false, holder: { kind: 'host' as const }, version: 3 };

  it('claims what this app selected at once, and gives back the host’s answer, or null for one it cannot read', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    const asked = g.manager.elementLock(joinId, select);
    const ask = g.socket().last('rpc:request')!;
    expect(ask).toMatchObject({ method: 'live.elementLock', args: [select] });
    g.socket().receive({ type: 'rpc:response', requestId: ask.requestId, method: 'live.elementLock', ok: true, result: view });
    expect(await asked).toEqual(view);
    const unread = g.manager.elementLock(joinId, select);
    const second = g.socket().last('rpc:request')!;
    g.socket().receive({
      type: 'rpc:response',
      requestId: second.requestId,
      method: 'live.elementLock',
      ok: true,
      result: { ...view, holder: null }
    });
    expect(await unread).toBeNull();
    const refused = g.manager.elementLock(joinId, select);
    const third = g.socket().last('rpc:request')!;
    g.socket().receive({
      type: 'rpc:response',
      requestId: third.requestId,
      method: 'live.elementLock',
      ok: false,
      error: { code: 'PERMISSION_DENIED', message: 'No.', recoverable: false }
    });
    expect(await refused).toBeNull();
    // A take is asked the same way; an answer that comes once this app is a viewer is about a claim that no longer counts.
    const take = { kind: 'take' as const, claimId: 'c_mine_0001', version: 3 };
    const taking = g.manager.elementLock(joinId, take);
    const fourth = g.socket().last('rpc:request')!;
    expect(fourth).toMatchObject({ method: 'live.elementLock', args: [take] });
    g.socket().receive(admitted({ role: 'viewer' }));
    g.socket().receive({ type: 'rpc:response', requestId: fourth.requestId, method: 'live.elementLock', ok: true, result: view });
    expect(await taking).toBeNull();
  });

  it('asks nothing for another join, a claim that is not one, while the host is away, or as a viewer', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    const sent = () => g.socket().sent.filter((f) => f.type === 'rpc:request' && f.method === 'live.elementLock').length;
    expect(await g.manager.elementLock('another', select)).toBeNull();
    expect(await g.manager.elementLock(joinId, { ...select, claimId: 'x' })).toBeNull();
    g.socket().receive({ type: 'host:availability', connected: false });
    expect(await g.manager.elementLock(joinId, select)).toBeNull();
    expect(sent()).toBe(0);
    for (const role of ['viewer', 'copy-editor'] as const) {
      const v = guest();
      const join = await inRoom(v, role);
      expect(await v.manager.elementLock(join, select), role).toBeNull();
      expect(
        v.socket().sent.filter((f) => f.type === 'rpc:request' && f.method === 'live.elementLock'),
        role
      ).toEqual([]);
    }
  });

  it('tells the editor its claim changed, while a collaborator, and passes over a payload that is not one', async () => {
    const g = guest();
    const joinId = await inRoom(g);
    const change = { view: { ...view, own: true, holder: null }, takenBy: undefined };
    g.socket().receive({ type: 'rpc:event', event: 'lock:changed', payload: { view: change.view } });
    g.socket().receive({ type: 'rpc:event', event: 'lock:changed', payload: { view, takenBy: { kind: 'host' } } });
    for (const payload of [null, {}, { view: { ...view, holder: null } }, { view, takenBy: { kind: 'guest' } }])
      g.socket().receive({ type: 'rpc:event', event: 'lock:changed', payload });
    expect(g.locks).toEqual([
      { joinId, change: { view: change.view } },
      { joinId, change: { view, takenBy: { kind: 'host' } } }
    ]);
    const v = guest();
    await inRoom(v, 'viewer');
    v.socket().receive({ type: 'rpc:event', event: 'lock:changed', payload: { view } });
    expect(v.locks).toEqual([]);
  });

  it('tells the editor to claim again when the host takes the room on a new connection, which forgot every claim', async () => {
    for (const role of ['collaborator', 'viewer'] as const) {
      const g = guest();
      const joinId = await inRoom(g, role);
      g.socket().receive({ type: 'host:availability', connected: true });
      g.locks.length = 0;
      // Told again on the same socket: a new connection of the host's.
      g.socket().receive({ type: 'host:availability', connected: true });
      expect(g.locks, role).toEqual(role === 'collaborator' ? [{ joinId, change: null }] : []);
    }
  });
});
