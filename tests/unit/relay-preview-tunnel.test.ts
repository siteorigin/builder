import { describe, expect, it } from 'vitest';
import { toBase64Url } from '../../src/shared/live/crypto';
import {
  MAX_GUESTS,
  MAX_PREVIEW_REQUESTS_IN_FLIGHT,
  PREVIEW_CHUNK_BYTES,
  PREVIEW_CHUNK_OVERHEAD_BYTES,
  PREVIEW_RESPONSE_WINDOW
} from '../../src/shared/live/limits';
import type { Frame } from '../../src/shared/live/messages';
import { PREVIEW_CACHE_CONTROL, previewChunkCost } from '../../src/shared/live/preview';
import {
  GUARANTEED_CREDIT_BYTES,
  MAX_UNREAD_BYTES_PER_ROOM,
  PreviewTunnel,
  READ_SLICE_BYTES,
  SHARED_CREDIT_BYTES
} from '../../relay/src/preview-tunnel';

/**
 * The relay's preview tunnel on its own, with the host played directly: what each request holds, when it lets go, and
 * how its body ends, at the points a browser over a real connection cannot be made to stop.
 */

const ROOM = 'abcdefghijkmnpqrstuvwxyz';
const IDLE_MS = 150;
type ToHost = Frame<'relay-to-host', 'preview:request' | 'preview:credit' | 'preview:abort'>;

function tunnelWithHost(options: { headMs?: number } = {}) {
  const sent: ToHost[] = [];
  let connected = true;
  const tunnel = new PreviewTunnel({
    sendToHost: (_connection, frame) => connected && (sent.push(frame), true),
    headTimeoutMs: options.headMs ?? IDLE_MS,
    idleTimeoutMs: IDLE_MS
  });
  const open = (guestId = 'ann', method: 'GET' | 'HEAD' = 'GET', signal: AbortSignal | null = null) => {
    const before = sent.length;
    const response = tunnel.open({ roomId: ROOM, guestId, hostConnectionId: 'host-1', method, target: '/', headers: [], signal });
    const request = sent.length > before ? (sent.at(-1) as Frame<'relay-to-host', 'preview:request'>) : null;
    return { response, requestId: request?.requestId ?? '', credit: request?.credit ?? 0, asked: request !== null };
  };
  /** The credit the relay has given a request since it was last asked, in the frames it sent. */
  let taken = 0;
  const credited = (requestId: string) => {
    const grants = sent
      .slice(taken)
      .filter(
        (frame): frame is Frame<'relay-to-host', 'preview:credit'> => frame.type === 'preview:credit' && frame.requestId === requestId
      );
    taken = sent.length;
    return grants.map((frame) => frame.bytes);
  };
  const host = (
    frame: Frame<'host-to-relay', 'preview:response-head' | 'preview:response-chunk' | 'preview:response-end' | 'preview:abort'>,
    connection = 'host-1'
  ) => tunnel.acceptHostFrame(connection, frame);
  const head = (requestId: string, status = 200, headers: Array<[string, string]> = [['content-type', 'text/html']]) =>
    host({ type: 'preview:response-head', requestId, status, headers });
  const chunk = (requestId: string, seq: number, bytes: Uint8Array) =>
    host({ type: 'preview:response-chunk', requestId, seq, data: toBase64Url(bytes) });
  const end = (requestId: string, totalBytes: number) => host({ type: 'preview:response-end', requestId, totalBytes });
  const aborts = () => sent.filter((frame): frame is Frame<'relay-to-host', 'preview:abort'> => frame.type === 'preview:abort');
  /**
   * Send as much of `body` from `at` as `credit` allows, as the host's proxy does; returns where it got to, what is left,
   * and the cost of each chunk it sent.
   */
  const spend = (requestId: string, body: Uint8Array, from: { at: number; seq: number; credit: number }) => {
    let { at, seq, credit } = from;
    const costs: number[] = [];
    while (at < body.length && credit >= previewChunkCost(1)) {
      const part = body.subarray(at, at + Math.min(PREVIEW_CHUNK_BYTES, credit - PREVIEW_CHUNK_OVERHEAD_BYTES));
      chunk(requestId, seq++, part);
      credit -= previewChunkCost(part.length);
      costs.push(previewChunkCost(part.length));
      at += part.length;
    }
    return { at, seq, credit, costs };
  };
  /** Spend `credit` in whole chunks and one last chunk, from `seq` on, leaving exactly `leave` of it. */
  const spendLeaving = (requestId: string, credit: number, leave: number, seq = 0) => {
    for (; credit - leave > previewChunkCost(PREVIEW_CHUNK_BYTES); credit -= previewChunkCost(PREVIEW_CHUNK_BYTES))
      chunk(requestId, seq++, bytes(PREVIEW_CHUNK_BYTES));
    if (credit - leave > PREVIEW_CHUNK_OVERHEAD_BYTES) chunk(requestId, seq++, bytes(credit - leave - PREVIEW_CHUNK_OVERHEAD_BYTES));
    return seq;
  };
  return { tunnel, open, host, head, chunk, end, aborts, credited, spend, spendLeaving, disconnect: () => (connected = false) };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const bytes = (n: number) => new Uint8Array(n).fill(7);
const pattern = (n: number) => new Uint8Array(n).map((_, i) => (i * 7919) % 251);

/**
 * Stream `body` through a request as a host keeping to its credit and a guest taking one read at a time, `pause` ms
 * apart. Resolves with what the guest read, the credit the relay gave back (each grant, in order), the cost of each
 * chunk the host sent, how many grants came after the host's end, and the most the room had committed at once. A grant
 * comes only with the read that finishes a chunk.
 */
async function streamThrough(
  t: ReturnType<typeof tunnelWithHost>,
  req: ReturnType<ReturnType<typeof tunnelWithHost>['open']>,
  body: Uint8Array,
  pause = 0
) {
  t.head(req.requestId);
  const reader = (await req.response).body!.getReader();
  let sending = { at: 0, seq: 0, credit: req.credit };
  let ended = false;
  const parts: Uint8Array[] = [];
  const grants: number[] = [];
  const costs: number[] = [];
  let afterEnd = 0;
  let most = 0;
  let read = 0;
  let sent = 0;
  const chunkEnds = new Set<number>();
  for (;;) {
    const step = t.spend(req.requestId, body, sending);
    sending = step;
    for (const cost of step.costs) {
      sent += cost - PREVIEW_CHUNK_OVERHEAD_BYTES;
      chunkEnds.add(sent);
      costs.push(cost);
    }
    const endedBefore = ended;
    if (sending.at === body.length && !ended) {
      t.end(req.requestId, body.length);
      ended = true;
    }
    most = Math.max(most, t.tunnel.committedBytes);
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    expect(value.byteLength).toBeLessThanOrEqual(READ_SLICE_BYTES);
    read += value.byteLength;
    const given = t.credited(req.requestId);
    if (given.length) expect(chunkEnds.has(read), `a grant at ${read} bytes read`).toBe(true);
    if (endedBefore || ended) afterEnd += given.length;
    grants.push(...given);
    sending.credit += given.reduce((n, b) => n + b, 0);
    if (pause) await wait(pause);
  }
  return { received: Buffer.concat(parts), grants, costs, afterEnd, most };
}

describe('bodies', () => {
  it('answers HEAD and bodyless statuses with no body, and passes on only the headers a guest may see', async () => {
    const t = tunnelWithHost();
    const headReq = t.open('ann', 'HEAD');
    t.head(headReq.requestId, 200, [
      ['content-type', 'text/html'],
      ['content-length', '5120'],
      ['etag', '"x"']
    ]);
    const response = await headReq.response;
    expect(response.body).toBeNull();
    expect(response.headers.get('content-length')).toBeNull();
    expect(response.headers.get('etag')).toBe('"x"');
    expect(response.headers.get('cache-control')).toBe(PREVIEW_CACHE_CONTROL);
    // Its slot is held until the host's end arrives.
    expect(t.tunnel.inFlight('ann')).toBe(1);
    t.end(headReq.requestId, 0);
    expect(t.tunnel.inFlight('ann')).toBe(0);

    const moved = t.open();
    t.head(moved.requestId, 304, [['location', '/next/#top']]);
    const notModified = await moved.response;
    expect(notModified.body).toBeNull();
    // The site is at its preview origin's root: a redirect within it reaches the browser as the host gave it.
    expect(notModified.headers.get('location')).toBe('/next/#top');
  });

  it('lets a response go as soon as the host ends it with nothing left to read', async () => {
    const t = tunnelWithHost();
    const empty = t.open();
    t.head(empty.requestId);
    await empty.response;
    t.end(empty.requestId, 0);
    expect(t.tunnel.inFlight('ann')).toBe(0);
  });

  it('holds what is unread, with each chunk’s overhead, and lets it go as the guest reads it', async () => {
    const t = tunnelWithHost();
    const req = t.open();
    t.head(req.requestId);
    t.chunk(req.requestId, 0, bytes(100));
    t.chunk(req.requestId, 1, bytes(50));
    t.end(req.requestId, 150);
    expect(t.tunnel.heldBytes).toBe(150 + 2 * PREVIEW_CHUNK_OVERHEAD_BYTES);
    const body = new Uint8Array(await (await req.response).arrayBuffer());
    expect(body.byteLength).toBe(150);
    expect(t.tunnel.heldBytes).toBe(0);
    expect(t.tunnel.inFlight('ann')).toBe(0);
    // The host had ended: reading gave it nothing back.
    expect(t.credited(req.requestId)).toEqual([]);
  });

  it('ends the body as soon as its last chunk is read, with no further read', async () => {
    const t = tunnelWithHost();
    const req = t.open();
    t.head(req.requestId);
    t.chunk(req.requestId, 0, bytes(10));
    t.end(req.requestId, 10);
    const reader = (await req.response).body!.getReader();
    expect((await reader.read()).value!.byteLength).toBe(10);
    await reader.closed;
    expect(t.tunnel.inFlight('ann')).toBe(0);
  });

  it('lets an ended body that is never read go after the idle deadline, slot and bytes', async () => {
    const t = tunnelWithHost();
    const req = t.open();
    t.head(req.requestId);
    t.chunk(req.requestId, 0, bytes(1000));
    t.end(req.requestId, 1000);
    const response = await req.response;
    expect(t.tunnel.inFlight('ann')).toBe(1);
    await wait(IDLE_MS * 2);
    expect(t.tunnel.inFlight('ann')).toBe(0);
    expect(t.tunnel.heldBytes).toBe(0);
    await expect(response.arrayBuffer()).rejects.toThrow();
    // The host had already finished; it is not told to stop.
    expect(t.aborts()).toEqual([]);
  });

  it('fails a body between reads, so a reader waiting on it is told at once', async () => {
    const t = tunnelWithHost();
    const req = t.open();
    t.head(req.requestId);
    t.chunk(req.requestId, 0, bytes(10));
    const reader = (await req.response).body!.getReader();
    expect((await reader.read()).value!.byteLength).toBe(10);
    t.tunnel.abortGuest('ann');
    await expect(reader.closed).rejects.toThrow();
    expect(t.aborts()).toEqual([{ type: 'preview:abort', requestId: req.requestId, code: 'CANCELLED' }]);
    expect(t.tunnel.heldBytes).toBe(0);
  });

  it('stops a host that sends past its credit, counting many small chunks by their overhead, and keeps none of it', async () => {
    const t = tunnelWithHost();
    const req = t.open();
    expect(req.credit).toBe(PREVIEW_RESPONSE_WINDOW);
    t.head(req.requestId);
    const response = await req.response;
    // A thousand one-byte chunks spend a thousand overheads; whole chunks and one last one spend the rest exactly.
    for (let seq = 0; seq < 1000; seq++) t.chunk(req.requestId, seq, bytes(1));
    const next = t.spendLeaving(req.requestId, req.credit - 1000 * previewChunkCost(1), 0, 1000);
    expect(t.aborts()).toEqual([]);
    expect(t.tunnel.heldBytes).toBe(PREVIEW_RESPONSE_WINDOW);
    t.chunk(req.requestId, next, bytes(1));
    expect(t.aborts()).toEqual([{ type: 'preview:abort', requestId: req.requestId, code: 'INVALID_RESPONSE' }]);
    expect(t.tunnel.heldBytes).toBe(0);
    expect(t.tunnel.committedBytes).toBe(0);
    expect(t.tunnel.inFlight('ann')).toBe(0);
    await expect(response.arrayBuffer()).rejects.toThrow();

    // With credit left, a chunk costing one byte more than it is refused all the same.
    const other = t.open();
    t.head(other.requestId);
    const seq = t.spendLeaving(other.requestId, other.credit, 600);
    t.chunk(other.requestId, seq, bytes(600 - PREVIEW_CHUNK_OVERHEAD_BYTES + 1));
    expect(t.aborts()).toEqual([
      { type: 'preview:abort', requestId: req.requestId, code: 'INVALID_RESPONSE' },
      { type: 'preview:abort', requestId: other.requestId, code: 'INVALID_RESPONSE' }
    ]);
    expect(t.tunnel.committedBytes).toBe(0);
  });
});

describe('flow control', () => {
  it('paces a body far past its window by the guest’s reading, giving each chunk’s cost back once it is read', async () => {
    const t = tunnelWithHost();
    const req = t.open();
    const body = pattern(3 * PREVIEW_RESPONSE_WINDOW + 12_345);
    const { received, grants, costs, afterEnd, most } = await streamThrough(t, req, body);
    expect(Buffer.compare(received, Buffer.from(body))).toBe(0);
    expect(t.aborts()).toEqual([]);
    // Never more than one window held and owed at once. The response was at its whole window from the start, so each
    // grant gave back exactly what one chunk, read to its end, had spent, in the order they were sent.
    expect(most).toBeLessThanOrEqual(PREVIEW_RESPONSE_WINDOW);
    expect(grants.length).toBeGreaterThan(8);
    expect(grants).toEqual(costs.slice(0, grants.length));
    // Once the host had sent its end, reading gave nothing back.
    expect(afterEnd).toBe(0);
    expect(t.tunnel.heldBytes).toBe(0);
    expect(t.tunnel.committedBytes).toBe(0);
    expect(t.tunnel.inFlight('ann')).toBe(0);
  });

  it('gives no credit for a response with no body, and takes back what a host did not spend once it ends', async () => {
    const t = tunnelWithHost();
    const head = t.open('ann', 'HEAD');
    expect(head.credit).toBe(0);
    t.head(head.requestId);
    await head.response;
    t.end(head.requestId, 0);
    for (const status of [204, 304]) {
      const empty = t.open();
      expect(empty.credit).toBe(PREVIEW_RESPONSE_WINDOW);
      t.head(empty.requestId, status, []);
      await empty.response;
      expect(t.tunnel.committedBytes, String(status)).toBe(0);
      t.end(empty.requestId, 0);
    }

    const short = t.open();
    t.head(short.requestId);
    t.chunk(short.requestId, 0, bytes(1000));
    expect(t.tunnel.committedBytes).toBe(PREVIEW_RESPONSE_WINDOW);
    t.end(short.requestId, 1000);
    // Ended and unread: only what it holds still counts.
    expect(t.tunnel.committedBytes).toBe(previewChunkCost(1000));
    expect(new Uint8Array(await (await short.response).arrayBuffer())).toEqual(bytes(1000));
    expect(t.tunnel.committedBytes).toBe(0);
    expect(t.tunnel.inFlight('ann')).toBe(0);
  });

  it('shares the room’s pool, so a response whose guest reads is never stalled behind ones whose guests do not', async () => {
    const t = tunnelWithHost({ headMs: 60_000 });
    // The first two take the whole pool between them, the next what is left of it, and the one after only what every
    // request is sure of.
    const [a, b, c, d] = [t.open('ann'), t.open('ann'), t.open('bea'), t.open('bea')];
    expect([a.credit, b.credit]).toEqual([PREVIEW_RESPONSE_WINDOW, PREVIEW_RESPONSE_WINDOW]);
    expect(c.credit).toBe(GUARANTEED_CREDIT_BYTES + SHARED_CREDIT_BYTES - 2 * (PREVIEW_RESPONSE_WINDOW - GUARANTEED_CREDIT_BYTES));
    expect(d.credit).toBe(GUARANTEED_CREDIT_BYTES);
    // a's guest never reads, and its host spends all its credit.
    t.head(a.requestId);
    const aBody = await a.response;
    t.spend(a.requestId, pattern(2 * PREVIEW_RESPONSE_WINDOW), { at: 0, seq: 0, credit: a.credit });
    expect(t.tunnel.heldBytes).toBe(PREVIEW_RESPONSE_WINDOW);

    // d's guest reads: a body many times its window still comes through, a window at a time, each grant giving back
    // exactly what was read, since the pool has nothing to spare.
    const body = pattern(6 * GUARANTEED_CREDIT_BYTES + 99);
    const { received, grants, costs, most } = await streamThrough(t, d, body);
    expect(Buffer.compare(received, Buffer.from(body))).toBe(0);
    expect(grants.length).toBeGreaterThan(3);
    expect(grants).toEqual(costs.slice(0, grants.length));
    expect(most).toBeLessThanOrEqual(MAX_UNREAD_BYTES_PER_ROOM);

    // e opens while the pool is still full; then b's host sends a little and ends, and what it did not spend goes back
    // to the pool. e's next read grows it into that, to its whole window.
    const e = t.open('bea');
    expect(e.credit).toBe(GUARANTEED_CREDIT_BYTES);
    t.head(b.requestId);
    t.chunk(b.requestId, 0, bytes(1000));
    t.end(b.requestId, 1000);
    t.head(e.requestId);
    const reader = (await e.response).body!.getReader();
    t.chunk(e.requestId, 0, bytes(1000));
    await reader.read();
    const [grown] = t.credited(e.requestId);
    expect(e.credit - previewChunkCost(1000) + grown).toBe(PREVIEW_RESPONSE_WINDOW);
    expect(t.tunnel.committedBytes).toBeLessThanOrEqual(MAX_UNREAD_BYTES_PER_ROOM);

    // Cancelling a's body lets go of everything it held.
    const before = t.tunnel.committedBytes;
    await aBody.body!.cancel();
    expect(t.tunnel.committedBytes).toBe(before - PREVIEW_RESPONSE_WINDOW);
    t.tunnel.abortAll();
    expect(t.tunnel.committedBytes).toBe(0);
  });

  it('keeps the room within its budget with every request a room can have open, and turns away one more', async () => {
    const t = tunnelWithHost({ headMs: 60_000 });
    const opened = [];
    for (let guest = 0; guest < MAX_GUESTS; guest++)
      for (let i = 0; i < MAX_PREVIEW_REQUESTS_IN_FLIGHT; i++) opened.push(t.open(`g${guest}`));
    for (const req of opened) expect(req.credit).toBeGreaterThanOrEqual(GUARANTEED_CREDIT_BYTES);
    expect(t.tunnel.committedBytes).toBe(MAX_UNREAD_BYTES_PER_ROOM);
    const extra = t.open('g9');
    expect(extra.asked).toBe(false);
    const refused = await extra.response;
    expect(refused.status).toBe(503);
    expect(refused.headers.get('retry-after')).toBe('1');
    t.tunnel.abortAll();
  });

  it('times out a guest that stops reading once its host has too little credit to send a byte, and tells the host', async () => {
    const t = tunnelWithHost();
    const req = t.open();
    t.head(req.requestId);
    const response = await req.response;
    // 512 left: not enough for a chunk's overhead and one byte.
    t.spendLeaving(req.requestId, req.credit, PREVIEW_CHUNK_OVERHEAD_BYTES);
    await wait(IDLE_MS * 2);
    expect(t.aborts()).toEqual([{ type: 'preview:abort', requestId: req.requestId, code: 'TIMEOUT' }]);
    await expect(response.arrayBuffer()).rejects.toThrow('The preview was not read in time.');
    expect(t.tunnel.committedBytes).toBe(0);
  });

  it('times out a host that stops sending while it can still send a byte, however its guest reads meanwhile', async () => {
    const t = tunnelWithHost();
    const req = t.open();
    t.head(req.requestId);
    // 513 left: a chunk's overhead and one byte.
    t.spendLeaving(req.requestId, req.credit, previewChunkCost(1));
    const reader = (await req.response).body!.getReader();
    const started = Date.now();
    // The guest reads what is waiting, a slice at a time well inside the deadline, and that never renews the host's.
    const reading = (async () => {
      for (;;) {
        if ((await reader.read()).done) return;
        await wait(IDLE_MS / 3);
      }
    })();
    await expect(reading).rejects.toThrow('The host stopped sending.');
    // Reading all it holds at that pace would take over twelve seconds.
    expect(Date.now() - started).toBeLessThan(IDLE_MS * 10);
    expect(t.aborts()).toEqual([{ type: 'preview:abort', requestId: req.requestId, code: 'TIMEOUT' }]);
  });

  it('gives a slow reader a fresh deadline with every read, however long the whole body takes', async () => {
    const t = tunnelWithHost({ headMs: 60_000 });
    // Three requests whose heads never come take the room's pool, so this one has only its guaranteed window. Its host
    // spends that at once each time, and the guest takes several slices, each half a deadline apart, to read it.
    for (let i = 0; i < 3; i++) t.open('bea');
    const req = t.open();
    expect(req.credit).toBe(GUARANTEED_CREDIT_BYTES);
    const body = pattern(3 * GUARANTEED_CREDIT_BYTES);
    const started = Date.now();
    const { received } = await streamThrough(t, req, body, IDLE_MS / 2);
    expect(Date.now() - started).toBeGreaterThan(IDLE_MS * 4);
    expect(Buffer.compare(received, Buffer.from(body))).toBe(0);
    expect(t.aborts()).toEqual([]);
    t.tunnel.abortAll();
  });

  it('fails a body when its credit cannot reach the host', async () => {
    const t = tunnelWithHost();
    const req = t.open();
    t.head(req.requestId);
    t.chunk(req.requestId, 0, bytes(10));
    const reader = (await req.response).body!.getReader();
    t.disconnect();
    await expect(reader.read().then(() => reader.read())).rejects.toThrow('The host disconnected.');
    expect(t.tunnel.inFlight('ann')).toBe(0);
    expect(t.tunnel.committedBytes).toBe(0);
  });
});

describe('ending requests', () => {
  it('answers the host’s own aborts with the matching status', async () => {
    const t = tunnelWithHost();
    const statuses: Record<string, number> = {};
    for (const code of ['TIMEOUT', 'UNAVAILABLE', 'TOO_LARGE'] as const) {
      const req = t.open();
      t.host({ type: 'preview:abort', requestId: req.requestId, code });
      statuses[code] = (await req.response).status;
    }
    expect(statuses).toEqual({ TIMEOUT: 504, UNAVAILABLE: 503, TOO_LARGE: 502 });
    expect(t.aborts()).toEqual([]);
  });

  it('fails a body whose end does not match what arrived, and tells the host why', async () => {
    const t = tunnelWithHost();
    const req = t.open();
    t.head(req.requestId);
    t.chunk(req.requestId, 0, bytes(10));
    const response = await req.response;
    t.end(req.requestId, 11);
    await expect(response.arrayBuffer()).rejects.toThrow();
    expect(t.aborts()).toEqual([{ type: 'preview:abort', requestId: req.requestId, code: 'INVALID_RESPONSE' }]);
  });

  it('times out a head that never comes, and tells the host', async () => {
    const t = tunnelWithHost();
    const req = t.open();
    expect((await req.response).status).toBe(504);
    expect(t.aborts()).toEqual([{ type: 'preview:abort', requestId: req.requestId, code: 'TIMEOUT' }]);
  });

  it('stops one guest’s requests without touching another’s', async () => {
    const t = tunnelWithHost();
    const ann = [t.open('ann'), t.open('ann')];
    const bea = t.open('bea');
    expect(t.tunnel.inFlight('ann')).toBe(2);
    expect(t.tunnel.inFlight('bea')).toBe(1);
    t.head(ann[0].requestId);
    t.head(bea.requestId);
    t.tunnel.abortGuest('ann');
    expect((await ann[1].response).status).toBe(403);
    await expect((await ann[0].response).arrayBuffer()).rejects.toThrow();
    t.chunk(bea.requestId, 0, bytes(3));
    t.end(bea.requestId, 3);
    expect(new Uint8Array(await (await bea.response).arrayBuffer())).toEqual(bytes(3));
  });

  it('ignores another host connection’s frames, and fails a replaced host’s requests', async () => {
    const t = tunnelWithHost();
    const req = t.open();
    t.head(req.requestId, 200, []);
    t.host({ type: 'preview:response-chunk', requestId: req.requestId, seq: 0, data: toBase64Url(bytes(5)) }, 'host-2');
    expect(t.tunnel.heldBytes).toBe(0);
    const waiting = t.open();
    t.tunnel.abortHost('host-1');
    expect((await waiting.response).status).toBe(503);
    await expect((await req.response).arrayBuffer()).rejects.toThrow();
  });

  it('lets a cancelled request go, and tells the host only while it is still sending', async () => {
    const t = tunnelWithHost();
    const before = new AbortController();
    const early = t.open('ann', 'GET', before.signal);
    before.abort();
    await early.response;
    expect(t.aborts()).toEqual([{ type: 'preview:abort', requestId: early.requestId, code: 'CANCELLED' }]);

    const after = new AbortController();
    const late = t.open('ann', 'GET', after.signal);
    t.head(late.requestId);
    t.chunk(late.requestId, 0, bytes(10));
    t.end(late.requestId, 10);
    await late.response;
    after.abort();
    expect(t.tunnel.inFlight('ann')).toBe(0);
    expect(t.tunnel.heldBytes).toBe(0);
    expect(t.aborts()).toHaveLength(1);
  });
});
