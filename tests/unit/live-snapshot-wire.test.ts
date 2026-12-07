/**
 * A live snapshot's JSON, written once however it is sent (#4296): whole in a frame whose own fields are checked as any
 * frame's, or in parts, with or without the preview's revision, and its smaller stand-ins in turn.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_FRAME_BYTES, MAX_SNAPSHOT_BYTES } from '../../src/shared/live/limits';
import { encodeFrame, parseFrame, type HostToRelay } from '../../src/shared/live/messages';
import type { LiveProjectSnapshot } from '../../src/shared/live/snapshot';
import { snapshotChunks } from '../../src/main/live/snapshot-chunks';
import {
  chunkJson,
  encodeWith,
  MAX_WIRE_SNAPSHOT_BYTES,
  PREVIEW_REVISION_ROOM_BYTES,
  SnapshotWire,
  WireCandidate
} from '../../src/main/live/snapshot-wire';

const SNAPSHOT: LiveProjectSnapshot = {
  revision: 3,
  state: { pad: 'Ünïcödé 🙂' } as never,
  readOnly: false,
  aiBusy: false,
  runtime: { state: 'ready' },
  copyEditable: {},
  shipped: { 'foundation.hero': 'abc' },
  diagnostics: [{ severity: 'warning', code: 'IMAGE_UNFILLED', message: 'Home: an empty picture.' }]
};

/** Whether `v` is `value` or holds it a few levels down, as a frame holds a snapshot. */
const reaches = (v: unknown, value: unknown, depth = 3): boolean =>
  v === value || (depth > 0 && !!v && typeof v === 'object' && Object.values(v).some((x) => reaches(x, value, depth - 1)));

/** Counts JSON.stringify calls that write `value`, and JSON.parse calls that read text at least `longest` long. */
function countWrites(value: unknown, longest = Infinity) {
  const stringify = JSON.stringify;
  const parse = JSON.parse;
  const counter = { writes: 0, reads: 0 };
  vi.spyOn(JSON, 'stringify').mockImplementation(((...args: Parameters<typeof JSON.stringify>) => {
    if (reaches(args[0], value)) counter.writes++;
    return stringify.apply(JSON, args);
  }) as typeof JSON.stringify);
  vi.spyOn(JSON, 'parse').mockImplementation(((...args: Parameters<typeof JSON.parse>) => {
    if (typeof args[0] === 'string' && args[0].length >= longest) counter.reads++;
    return parse.apply(JSON, args);
  }) as typeof JSON.parse);
  return counter;
}

afterEach(() => vi.restoreAllMocks());

describe('encodeWith', () => {
  const event = (guestId?: string): HostToRelay => ({
    type: 'rpc:event',
    event: 'project:changed',
    payload: null,
    ...(guestId ? { guestId } : {})
  });
  const response: HostToRelay = {
    type: 'rpc:response',
    guestId: 'g1',
    requestId: 'q1',
    method: 'project.snapshot',
    ok: true,
    result: null
  };

  it('writes the frame encodeFrame writes, without writing the value again or reading it back', () => {
    const value = { kind: 'snapshot', snapshot: SNAPSHOT };
    const json = JSON.stringify(value);
    const bytes = Buffer.byteLength(json);
    const cases = [
      [event(), 'payload'],
      [event('g1'), 'payload'],
      [response, 'result']
    ] as const;
    const expected = cases.map(([frame, field]) => encodeFrame('host-to-relay', { ...frame, [field]: value } as HostToRelay));
    const counter = countWrites(value, json.length);
    const spliced = cases.map(([frame, field]) => encodeWith(frame, field, json, bytes));
    expect(counter).toEqual({ writes: 0, reads: 0 });
    vi.restoreAllMocks();
    for (const [i, [frame, field]] of cases.entries()) {
      expect(spliced[i]).toEqual(expected[i]);
      expect(expected[i].ok).toBe(true);
      // And read as the relay reads it.
      expect(parseFrame('host-to-relay', (spliced[i] as { frame: string }).frame)).toEqual({
        ok: true,
        frame: { ...frame, [field]: value }
      });
    }
  });

  it('measures the frame as it is sent, to the byte, and checks the frame’s own fields', () => {
    const head = encodeFrame('host-to-relay', event('g1')) as { frame: string };
    const room = MAX_FRAME_BYTES - (Buffer.byteLength(head.frame) - 'null'.length);
    // A string value of exactly the room left, mostly two bytes a character, its quotes included.
    const filler = `${'é'.repeat(Math.floor((room - 2) / 2))}${'x'.repeat((room - 2) % 2)}`;
    const fits = JSON.stringify(filler);
    expect(Buffer.byteLength(fits)).toBe(room);
    const sent = encodeWith(event('g1'), 'payload', fits, room);
    expect(sent.ok).toBe(true);
    expect(Buffer.byteLength((sent as { frame: string }).frame)).toBe(MAX_FRAME_BYTES);
    const over = JSON.stringify(`${filler}x`);
    expect(encodeWith(event('g1'), 'payload', over, room + 1)).toMatchObject({ ok: false, error: { code: 'TOO_LARGE' } });
    // A longer guest ID leaves less room for the same value.
    expect(encodeWith(event('g12'), 'payload', fits, room)).toMatchObject({ ok: false, error: { code: 'TOO_LARGE' } });
    // Its own fields are checked as any frame's: an event about one guest alone goes to no one unnamed.
    expect(encodeWith({ type: 'rpc:event', event: 'ai:turn', payload: null } as HostToRelay, 'payload', '{}', 2)).toMatchObject({
      ok: false,
      error: { code: 'INVALID' }
    });
  });
});

describe('a snapshot’s wire', () => {
  it('writes the snapshot once, as every guest is sent it and as each answer adds the preview’s revision', () => {
    const revisions = [null, 4, 5] as const;
    const expected = revisions.map((r) => JSON.stringify(r === null ? SNAPSHOT : { ...SNAPSHOT, previewRevision: r }));
    // Watched by its documents, which every copy of it (an answer's spread) still holds.
    const counter = countWrites(SNAPSHOT.state);
    const candidate = new WireCandidate(SNAPSHOT);
    const json = candidate.json();
    const answers = revisions.map((r) => candidate.answer(r) as { text: string; bytes: number });
    candidate.chunks(null);
    candidate.chunks(4);
    expect(candidate.json()).toBe(json);
    expect(counter.writes).toBe(1);
    vi.restoreAllMocks();
    expect(json).toEqual({ ok: true, text: expected[0], bytes: Buffer.byteLength(expected[0]) });
    for (const [i, answer] of answers.entries()) {
      expect(answer.text).toBe(expected[i]);
      expect(answer.bytes).toBe(Buffer.byteLength(expected[i]));
    }
  });

  it('cuts the same parts as snapshotChunks, within the same room for the preview’s revision, made once for each', () => {
    const big = { ...SNAPSHOT, state: { pad: 'é'.repeat(700 * 1024) } as never };
    const candidate = new WireCandidate(big);
    const base = candidate.chunks(null);
    expect(base).toEqual(snapshotChunks(big, big.revision, MAX_SNAPSHOT_BYTES - PREVIEW_REVISION_ROOM_BYTES));
    expect(base).toHaveLength(3);
    const suffix = ',"previewRevision":12'.length;
    const answered = candidate.chunks(12);
    expect(answered).toEqual(
      snapshotChunks({ ...big, previewRevision: 12 }, big.revision, MAX_SNAPSHOT_BYTES - PREVIEW_REVISION_ROOM_BYTES + suffix)
    );
    // Kept: the same parts again, every guest's beside the latest answer's.
    expect(candidate.chunks(null)).toBe(base);
    expect(candidate.chunks(12)).toBe(answered);
    const next = candidate.chunks(13);
    expect(next).not.toBe(answered);
    expect(candidate.chunks(null)).toBe(base);
    expect(candidate.chunks(13)).toBe(next);
    // A newer preview revision's parts replace the older's, which are cut again if ever asked for.
    expect(candidate.chunks(12)).not.toBe(answered);
    expect(candidate.chunks(12)).toEqual(answered);
    // Each part's JSON, made without writing its data again, is what JSON.stringify writes.
    for (const part of [...base!, ...answered!]) expect(chunkJson(part)).toBe(JSON.stringify(part));
  });

  it('keeps an answer’s parts when every guest’s are cut after them, as a request before the first change does', () => {
    const big = { ...SNAPSHOT, state: { pad: 'é'.repeat(700 * 1024) } as never };
    const candidate = new WireCandidate(big);
    const answered = candidate.chunks(8);
    const base = candidate.chunks(null);
    expect(answered).toHaveLength(3);
    expect(base).toHaveLength(3);
    expect(candidate.chunks(8)).toBe(answered);
    expect(candidate.chunks(null)).toBe(base);
  });

  it('keeps the room for the preview’s revision: a snapshot that fills it is sent in parts, one byte more is not', () => {
    const limit = MAX_SNAPSHOT_BYTES - PREVIEW_REVISION_ROOM_BYTES;
    const sized = (bytes: number) => {
      const shell = JSON.stringify({ ...SNAPSHOT, diagnostics: undefined, shipped: undefined, state: { pad: '' } });
      return { ...SNAPSHOT, diagnostics: undefined, shipped: undefined, state: { pad: 'x'.repeat(bytes - shell.length) } as never };
    };
    const full = new WireCandidate(sized(limit));
    expect((full.json() as { bytes: number }).bytes).toBe(limit);
    expect(full.chunks(null)).not.toBeNull();
    expect(full.chunks(99_999)).not.toBeNull();
    const over = new WireCandidate(sized(limit + 1));
    expect(over.json()).toMatchObject({ ok: false, error: { code: 'TOO_LARGE' } });
    expect(over.chunks(null)).toBeNull();
    expect(over.chunks(99_999)).toBeNull();
  });

  it('lets go of a snapshot too large to send even in parts, and refuses one JSON cannot hold', () => {
    const huge = new WireCandidate({ ...SNAPSHOT, state: { pad: 'x'.repeat(MAX_SNAPSHOT_BYTES) } as never });
    expect(huge.json()).toMatchObject({ ok: false, error: { code: 'TOO_LARGE' } });
    expect(huge.answer(3)).toMatchObject({ ok: false, error: { code: 'TOO_LARGE' } });
    expect(huge.chunks(null)).toBeNull();
    // Within the snapshot limit, but without room for the preview's revision: never sent, so never kept either.
    const shell = JSON.stringify({ ...SNAPSHOT, state: { pad: '' } }).length;
    const close = new WireCandidate({ ...SNAPSHOT, state: { pad: 'x'.repeat(MAX_WIRE_SNAPSHOT_BYTES + 1 - shell) } as never });
    expect(close.json()).toMatchObject({ ok: false, error: { code: 'TOO_LARGE' } });
    // Short enough in characters, too large in bytes.
    const wide = new WireCandidate({
      ...SNAPSHOT,
      state: { pad: 'é'.repeat(Math.floor((MAX_WIRE_SNAPSHOT_BYTES - shell) / 2) + 1) } as never
    });
    expect(JSON.stringify(wide.snapshot).length).toBeLessThan(MAX_WIRE_SNAPSHOT_BYTES);
    expect(wide.json()).toMatchObject({ ok: false, error: { code: 'TOO_LARGE' } });
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const unwritable = new WireCandidate({ ...SNAPSHOT, state: cyclic as never });
    expect(unwritable.json()).toMatchObject({ ok: false, error: { code: 'INVALID' } });
    expect(unwritable.chunks(null)).toBeNull();
  });

  it('tries the whole snapshot, then without its findings, then without the sections vouched for, each made once', () => {
    const wire = new SnapshotWire(SNAPSHOT);
    const first = [...wire.candidates()];
    const { diagnostics: _diagnostics, ...withoutFindings } = SNAPSHOT;
    const { shipped: _shipped, ...withoutEither } = withoutFindings;
    expect(first.map((c) => c.snapshot)).toEqual([SNAPSHOT, withoutFindings, withoutEither]);
    expect(first[0].snapshot).toBe(SNAPSHOT);
    const again = [...wire.candidates()];
    for (const [i, c] of again.entries()) expect(c).toBe(first[i]);
    // Stopped at the whole one, the smaller ones are never made.
    const lazy = new SnapshotWire(SNAPSHOT);
    const made = vi.fn();
    for (const c of lazy.candidates()) {
      made(c);
      break;
    }
    expect(made).toHaveBeenCalledTimes(1);
    expect((lazy as unknown as { smaller?: unknown }).smaller).toBeUndefined();
  });
});
