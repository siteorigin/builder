/**
 * History's file in a session that opened without one (#6424). Nothing tells a list never written from one moved away
 * for a moment, so the session starts History again and knows each list it writes by its content: any other file found in
 * its place is one that came back, which may hold every earlier step and is never written over.
 */
import { promises as fs } from 'node:fs';
import { sha } from './fsutil';
import { historyRevision } from './session-shared';
import type { HistoryFile } from './session-types';
import { SETTLE_MS } from './settled-scan';
import { lookAt, readFileAt, stampOf, statTrusted } from './stable-read';

/** How many of the lists it wrote last a save's journal names: the one on disk, and any a write that failed may have left. */
const KNOWN_LISTS = 8;

export class OwnList {
  /** The hash of every list this session wrote, oldest first: an earlier one of its own is never one that came back. */
  private readonly written = new Set<string>();
  /** The hash of the file last found in the list's place, so no number of writes that fail leaves it out of `hashes`. */
  private there: string | null = null;
  /** The stat of the file last read as this session's own, once it can stand for its bytes. */
  private seen: string | null = null;

  /**
   * `known`: the revision of the latest list the project recorded, and `awaited` that of the one that may come back, each
   * null for none (SavedDocuments).
   */
  constructor(
    private readonly path: string,
    readonly known: number | null,
    private readonly awaited: number | null
  ) {}

  /** Whether a list was found back: the session is read-only from then on. */
  returned = false;
  private returnedAt: number | null = null;

  /**
   * The revision to record as awaited by a session whose own list was last written at `listed`: that of the list found
   * back, where it is one the project had (the last recorded, or any where none was), for the next opening to take up.
   * With none written, that list is the latest known as it is, and tells of documents this session never had.
   */
  awaits(listed: number | null): number | null {
    const back = this.returnedAt;
    return back !== null && listed !== null && (this.awaited === null || back === this.known) ? back : this.awaited;
  }

  /** The hashes of this session's lists that may be in place, for a save's journal (Journal.ownLists). */
  get hashes(): readonly string[] {
    const last = [...this.written].slice(-KNOWN_LISTS);
    return this.there === null || last.includes(this.there) ? last : [this.there, ...last];
  }

  /** Told before `text` takes the list's place, so a look while it lands knows it too. */
  writing(text: string): void {
    const hash = sha(text);
    // Written again, it is the latest.
    this.written.delete(hash);
    this.written.add(hash);
  }

  /** Whether the list is this session's (or not there), one that came back, or can't be read to tell just now. */
  async look(): Promise<'own' | 'back' | 'unknown'> {
    const now = Date.now();
    const st = await lookAt(this.path);
    if (st === 'missing') return 'own';
    if (st === 'failed') return 'unknown';
    if (stampOf(st) === this.seen) return 'own';
    const read = await readFileAt(this.path);
    if (read === 'missing') return 'own';
    if (typeof read === 'string') return 'unknown';
    // Emptied, it is no list, as opening reads it (readHistoryFile).
    if (!read.bytes.toString('utf8').trim()) return 'unknown';
    const hash = sha(read.bytes);
    if (!this.written.has(hash)) {
      this.returned = true;
      this.returnedAt = revisionOf(read.bytes);
      return 'back';
    }
    this.there = hash;
    this.seen = read.stamp === stampOf(st) && statTrusted(st, now, SETTLE_MS) ? read.stamp : null;
    return 'own';
  }
}

/** The revision the list in `bytes` was written at, or null when it can't be read as one. */
function revisionOf(bytes: Buffer): number | null {
  try {
    return historyRevision(JSON.parse(bytes.toString('utf8')) as HistoryFile);
  } catch {
    return null;
  }
}

/**
 * What the project held as it opened with no list naming it (#6424): the versions in History's store, by hash, and the
 * imported files in static/assets/, by name. Any may be a step's of a list moved away or set aside, so none is collected
 * or freed. Null where the folder could not be listed: everything in it is kept.
 */
export interface Unlisted {
  blobs: ReadonlySet<string> | null;
  assets: ReadonlySet<string> | null;
}

export async function unlistedIn(blobDir: string, assetDir: string): Promise<Unlisted> {
  const names = (dir: string) => fs.readdir(dir).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? [] : null));
  const [blobs, assets] = await Promise.all([names(blobDir), names(assetDir)]);
  return {
    blobs: blobs && new Set(blobs.flatMap((n) => /^([a-f0-9]{64})\.json$/.exec(n)?.[1] ?? [])),
    assets: assets && new Set(assets)
  };
}

/** Whether `name` is one of those kept in case a list that isn't here names it. */
export function keptUnlisted(unlisted: Unlisted | null, kind: keyof Unlisted, name: string): boolean {
  return !!unlisted && (unlisted[kind]?.has(name) ?? true);
}
