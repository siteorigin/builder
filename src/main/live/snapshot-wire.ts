import { MAX_SNAPSHOT_BYTES } from '@shared/live/limits';
import { encodeFrame, frameLimit, utf8Length, type FrameError, type FrameResult, type HostToRelay } from '@shared/live/messages';
import { smallerSnapshots, type LiveProjectSnapshot, type LiveSnapshotChunk } from '@shared/live/snapshot';
import { snapshotChunksOf } from './snapshot-chunks';

/**
 * A live snapshot as the host sends it (#4296): its JSON written once, however many guests, frames and requests carry
 * it, whole or in parts. guestSnapshot gives the same object while nothing a guest sees has changed (the opening, the
 * revision, the themes, the sample content kept, the preview's state), so a snapshot's wire is kept by that object and
 * goes with it.
 */

/** What a snapshot sent as an answer may add to its JSON: the preview's revision (`,"previewRevision":` and a number). */
export const PREVIEW_REVISION_ROOM_BYTES = 64;

/**
 * The most a snapshot's own JSON may be to be sent at all: whole in a frame (far smaller), or in parts with room left for
 * the preview's revision an answer adds. A change sent to every guest is held to the same, so a guest let in next can
 * always be answered with what the guests already in were sent.
 */
export const MAX_WIRE_SNAPSHOT_BYTES = MAX_SNAPSHOT_BYTES - PREVIEW_REVISION_ROOM_BYTES;

/** A snapshot's JSON as written, with its size in UTF-8 bytes; or why it cannot be sent at all. */
export type WrittenSnapshot = { ok: true; text: string; bytes: number } | { ok: false; error: FrameError };

const TOO_LARGE: WrittenSnapshot = {
  ok: false,
  error: { code: 'TOO_LARGE', message: `Snapshots are at most ${MAX_WIRE_SNAPSHOT_BYTES} bytes as written.` }
};
const UNWRITABLE: WrittenSnapshot = { ok: false, error: { code: 'INVALID', message: 'The snapshot cannot be written as JSON.' } };

/** What an answer adds to a snapshot's JSON: the preview's revision, when there is one. */
const previewSuffix = (previewRevision: number | null) =>
  previewRevision === null ? '' : `,"previewRevision":${JSON.stringify(previewRevision)}`;

/** One snapshot a guest may be sent: the whole one, or one of the smaller ones sent in its place (smallerSnapshots). */
export class WireCandidate {
  readonly snapshot: LiveProjectSnapshot;
  private written: WrittenSnapshot | undefined;
  /** Its parts, by what was added to its JSON: '' as every guest is sent it, and the latest preview revision's. */
  private readonly parts = new Map<string, LiveSnapshotChunk[] | null>();

  constructor(snapshot: LiveProjectSnapshot) {
    this.snapshot = snapshot;
  }

  /**
   * Its JSON, written the first time it is asked for. One larger than any snapshot is sent (MAX_WIRE_SNAPSHOT_BYTES) is
   * too large however it would go, and its text is let go.
   */
  json(): WrittenSnapshot {
    if (this.written) return this.written;
    let text: string | undefined;
    try {
      text = JSON.stringify(this.snapshot);
    } catch {
      return (this.written = UNWRITABLE);
    }
    // An object's JSON, so an answer's preview revision goes in before its last brace.
    if (typeof text !== 'string' || !text.startsWith('{')) return (this.written = UNWRITABLE);
    // Every UTF-16 unit is at least one byte, so a string longer than the limit is too large without counting.
    if (text.length > MAX_WIRE_SNAPSHOT_BYTES) return (this.written = TOO_LARGE);
    const bytes = Buffer.byteLength(text, 'utf8');
    return (this.written = bytes > MAX_WIRE_SNAPSHOT_BYTES ? TOO_LARGE : { ok: true, text, bytes });
  }

  /** Its JSON as a `project.snapshot` answer's result: the preview's revision added after its own fields. */
  answer(previewRevision: number | null): WrittenSnapshot {
    const json = this.json();
    const suffix = previewSuffix(previewRevision);
    if (!json.ok || !suffix) return json;
    return { ok: true, text: `${json.text.slice(0, -1)}${suffix}}`, bytes: json.bytes + suffix.length };
  }

  /**
   * Its parts (#3888), as every guest is sent them (`previewRevision` null) or as an answer with the preview's revision,
   * or null when it is too large even in parts (MAX_WIRE_SNAPSHOT_BYTES, the answer's preview revision on top). Made once
   * for each: every guest's kept beside the answer's for the latest preview revision.
   */
  chunks(previewRevision: number | null): LiveSnapshotChunk[] | null {
    const suffix = previewSuffix(previewRevision);
    const kept = this.parts.get(suffix);
    if (kept !== undefined) return kept;
    const json = this.answer(previewRevision);
    const chunks = json.ok ? snapshotChunksOf(json.text, this.snapshot.revision, MAX_WIRE_SNAPSHOT_BYTES + suffix.length) : null;
    // A newer preview revision's answer replaces the one before; every guest's parts stay whatever the answers do.
    if (suffix) for (const key of this.parts.keys()) if (key) this.parts.delete(key);
    this.parts.set(suffix, chunks);
    return chunks;
  }
}

/** A snapshot's candidates in the order they are tried: the whole one, then the smaller ones, made once when reached. */
export class SnapshotWire {
  private readonly whole: WireCandidate;
  private smaller: WireCandidate[] | undefined;

  constructor(snapshot: LiveProjectSnapshot) {
    this.whole = new WireCandidate(snapshot);
  }

  *candidates(): Generator<WireCandidate> {
    yield this.whole;
    this.smaller ??= smallerSnapshots(this.whole.snapshot).map((s) => new WireCandidate(s));
    yield* this.smaller;
  }
}

/**
 * A part's JSON as JSON.stringify writes it, made without writing its data again: numbers, and base64url data, which
 * JSON holds as it is.
 */
export const chunkJson = (chunk: LiveSnapshotChunk): string =>
  `{"kind":"chunk","revision":${chunk.revision},"seq":${chunk.seq},"count":${chunk.count},"bytes":${chunk.bytes},"data":"${chunk.data}"}`;

/**
 * `frame` as encodeFrame writes it, with `json` (a value's JSON, `bytes` long, written once already) as its last field,
 * which `frame` holds as null: the frame's own fields are checked as any frame's are, and the large value is neither
 * written again nor read back. Its size is the whole frame's as it is sent.
 */
export function encodeWith(frame: HostToRelay, field: 'payload' | 'result', json: string, bytes: number): FrameResult<string> {
  const outer = encodeFrame('host-to-relay', frame);
  if (!outer.ok) return outer;
  const tail = `,"${field}":null}`;
  // The checked frame lists its fields as its schema does, this one last: anything else is written whole.
  if (!outer.frame.endsWith(tail)) return encodeFrame('host-to-relay', { ...frame, [field]: JSON.parse(json) } as HostToRelay);
  const limit = frameLimit('host-to-relay');
  // Counted before the frame is made: the value's own bytes for the null it stands in for.
  if (utf8Length(outer.frame) - 'null'.length + bytes > limit)
    return { ok: false, error: { code: 'TOO_LARGE', message: `Frames are at most ${limit} bytes as written.` } };
  return { ok: true, frame: `${outer.frame.slice(0, -'null}'.length)}${json}}` };
}
