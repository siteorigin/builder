/**
 * A live snapshot too large for one frame, cut into parts and put back together (#3888): every part's frame fits, the
 * whole comes back exactly, and parts out of order, missing, of another snapshot, or over the limits are refused.
 */
import { describe, expect, it } from 'vitest';
import { MAX_FRAME_BYTES, MAX_SNAPSHOT_BYTES, MAX_SNAPSHOT_CHUNKS, SNAPSHOT_CHUNK_BYTES } from '../../src/shared/live/limits';
import { encodeFrame } from '../../src/shared/live/messages';
import type { LiveSnapshotChunk } from '../../src/shared/live/snapshot';
import { readSnapshotChunk, SnapshotAssembly, snapshotChunks } from '../../src/main/live/snapshot-chunks';

/** A value whose JSON is `bytes` UTF-8 bytes long, with multi-byte characters across the parts' edges. */
function sized(bytes: number): { pad: string } {
  const overhead = JSON.stringify({ pad: '' }).length;
  // 'é' is two bytes and '😀' four: neither lines up with a part's edge, so some are cut in two.
  const unit = 'aé😀';
  const unitBytes = Buffer.byteLength(unit);
  const body = bytes - overhead;
  const pad = unit.repeat(Math.floor(body / unitBytes)) + 'x'.repeat(body % unitBytes);
  expect(Buffer.byteLength(JSON.stringify({ pad }))).toBe(bytes);
  return { pad };
}

/** Put parts back together in the order given: the value, or why not. */
function assemble(parts: readonly unknown[]): { value: unknown } | { reason: string } | 'incomplete' {
  const assembly = SnapshotAssembly.start(parts[0]);
  if (!assembly) return { reason: 'no first part' };
  for (const part of parts) {
    const step = assembly.add(part);
    if (!step.ok) return { reason: step.reason };
    if (step.done) return { value: step.value };
  }
  return 'incomplete';
}

describe('live snapshot parts', () => {
  it('cut a large snapshot into parts whose every frame fits, and put it back exactly', () => {
    const value = { revision: 4, ...sized(3 * SNAPSHOT_CHUNK_BYTES + 12_345) };
    const parts = snapshotChunks(value, 4)!;
    expect(parts.map((p) => [p.seq, p.count, p.revision])).toEqual([0, 1, 2, 3].map((seq) => [seq, 4, 4]));
    expect(parts.every((p) => p.bytes === Buffer.byteLength(JSON.stringify(value)))).toBe(true);
    // Each part, in the largest frame that carries one, is within the limit.
    for (const part of parts) {
      const frame = encodeFrame('host-to-relay', {
        type: 'rpc:response',
        guestId: 'g'.repeat(64),
        requestId: 'r'.repeat(64),
        method: 'project.snapshot',
        ok: true,
        result: part
      });
      expect(frame.ok).toBe(true);
      expect(Buffer.byteLength((frame as { frame: string }).frame)).toBeLessThanOrEqual(MAX_FRAME_BYTES);
    }
    expect(assemble(parts)).toEqual({ value });
  });

  it('take a snapshot up to the limit and refuse one a byte over', () => {
    const atLimit = sized(MAX_SNAPSHOT_BYTES);
    const parts = snapshotChunks(atLimit, 1)!;
    expect(parts).toHaveLength(MAX_SNAPSHOT_CHUNKS);
    expect(assemble(parts)).toEqual({ value: atLimit });
    expect(snapshotChunks(sized(MAX_SNAPSHOT_BYTES + 1), 1)).toBeNull();
    // Nothing JSON cannot hold.
    expect(snapshotChunks(undefined, 1)).toBeNull();
    expect(snapshotChunks({ n: 1n }, 1)).toBeNull();
  });

  it('refuse parts out of order, repeated, missing or of another snapshot', () => {
    const parts = snapshotChunks(sized(3 * SNAPSHOT_CHUNK_BYTES - 7), 9)!;
    expect(parts).toHaveLength(3);
    const [a, b, c] = parts;
    expect(assemble([a, c, b])).toEqual({ reason: expect.stringMatching(/Part 3 .* part 2 was due/) });
    expect(assemble([a, a, b, c])).toEqual({ reason: expect.stringMatching(/Part 1 .* part 2 was due/) });
    expect(assemble([a, b])).toBe('incomplete');
    // Not begun by a later part.
    expect(SnapshotAssembly.start(b)).toBeNull();
    // A part of another revision, count or total, though it reads as a part.
    const other = snapshotChunks(sized(3 * SNAPSHOT_CHUNK_BYTES - 8), 9)!;
    expect(assemble([a, other[1], c])).toEqual({ reason: 'A part of another snapshot arrived.' });
    expect(assemble([a, { ...b, revision: 10 }, c])).toEqual({ reason: 'A part of another snapshot arrived.' });
    // Once refused, it takes no more, not even the part that was due.
    const assembly = SnapshotAssembly.start(a)!;
    expect(assembly.add(a).ok).toBe(true);
    expect(assembly.add(c).ok).toBe(false);
    expect(assembly.open).toBe(false);
    expect(assembly.add(b)).toMatchObject({ ok: false });
  });

  it('read only parts whose every field adds up, within the limits', () => {
    const parts = snapshotChunks(sized(2 * SNAPSHOT_CHUNK_BYTES + 100), 3)!;
    const [first, , last] = parts;
    expect(readSnapshotChunk(first)).toMatchObject({ seq: 0, count: 3 });
    const bad: Array<[string, unknown]> = [
      ['no part', { ...first, kind: 'snapshot' }],
      ['a negative revision', { ...first, revision: -1 }],
      ['a fractional revision', { ...first, revision: 1.5 }],
      ['an unsafe revision', { ...first, revision: 2 ** 53 }],
      ['a fractional seq', { ...first, seq: 0.5 }],
      ['a seq past the count', { ...first, seq: 3 }],
      ['a count the total does not take', { ...first, count: 4 }],
      ['a total over the limit', { ...first, bytes: MAX_SNAPSHOT_BYTES + 1, count: MAX_SNAPSHOT_CHUNKS + 1 }],
      ['more parts than the limit', { ...first, count: MAX_SNAPSHOT_CHUNKS + 1 }],
      ['no bytes', { ...first, bytes: 0 }],
      ['data one byte short', { ...first, data: first.data.slice(0, -4) }],
      ['data not base64url', { ...first, data: `${first.data.slice(0, -1)}+` }],
      ['data with padding', { ...last, data: `${last.data.slice(0, -2)}==` }],
      ['a last part as long as a full one', { ...last, data: first.data }],
      ['data that is not text', { ...first, data: 42 }]
    ];
    for (const [what, part] of bad) expect(readSnapshotChunk(part), what).toBeNull();
    // Stray bits after the last byte spell the same bytes another way: refused.
    const short: LiveSnapshotChunk = snapshotChunks({ a: 1 }, 1)![0];
    expect(short.data.length % 4).not.toBe(0);
    const stray = short.data.slice(0, -1) + String.fromCharCode(short.data.charCodeAt(short.data.length - 1) + 1);
    expect(readSnapshotChunk({ ...short, data: stray })).toBeNull();
  });

  it('refuse parts that do not make a whole snapshot', () => {
    // Bytes that are not UTF-8, or not JSON, though every part reads.
    const bytes = 1000;
    const notText = { kind: 'chunk', revision: 1, seq: 0, count: 1, bytes, data: Buffer.alloc(bytes, 0xff).toString('base64url') };
    expect(assemble([notText])).toEqual({ reason: 'The snapshot’s parts did not make a whole.' });
    const notJson = { ...notText, data: Buffer.alloc(bytes, 0x61).toString('base64url') };
    expect(assemble([notJson])).toEqual({ reason: 'The snapshot’s parts did not make a whole.' });
    // A byte that is not UTF-8 inside an otherwise good JSON string: never read as a replacement character.
    const quoted = Buffer.concat([Buffer.from('{"a":"'), Buffer.from([0xff]), Buffer.from('"}')]);
    const stray = { kind: 'chunk', revision: 1, seq: 0, count: 1, bytes: quoted.length, data: quoted.toString('base64url') };
    expect(assemble([stray])).toEqual({ reason: 'The snapshot’s parts did not make a whole.' });
  });

  it('take no more parts once the snapshot is whole', () => {
    const parts = snapshotChunks({ a: 1 }, 1)!;
    const assembly = SnapshotAssembly.start(parts[0])!;
    expect(assembly.add(parts[0])).toEqual({ ok: true, done: true, value: { a: 1 } });
    expect(assembly.open).toBe(false);
    expect(assembly.add(parts[0])).toMatchObject({ ok: false });
    // A tighter limit than the protocol's, as the host uses for a change it sends.
    expect(snapshotChunks({ a: 'x'.repeat(100) }, 1, 50)).toBeNull();
  });
});
