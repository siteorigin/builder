/**
 * The format scan's settled texts: what it read from files left alone long enough that their stat can stand for their
 * bytes (statTrusted), kept for the read that follows (the open's, session-lock.ts) or carried from a warm start's scan to
 * the open that takes its lease over (#4400).
 */
import type { DocReader } from './documents';
import { perf } from '../perf';
import { handleStamp, readTextAt, stampOf, statTrusted } from './stable-read';

/** A document's text as the format scan read it, with the stat of the file it was read from (stampOf). */
export interface ScannedDoc {
  text: string;
  stamp: string;
}

/**
 * How long a file must have been left alone before its stat alone is trusted to show a later change: well past the
 * coarsest timestamps (two seconds on FAT), so a change in the same tick as the last one is never missed.
 */
export const SETTLE_MS = 3000;

/** How much of the documents' text a warm start's format scan keeps for the open that may follow (KeptScan). */
export const KEPT_SCAN_BYTES = 16 * 1024 * 1024;

/**
 * The texts a warm start's format scan read from settled files (#4400), kept for the open that takes over its lease so
 * that open need not read them again: at most `cap` bytes of them, and nothing at all once that is passed. Given to one
 * open at most (`take`), and dropped as soon as the warm start ends without one, so Welcome holds none once the pointer
 * has moved on.
 */
export class KeptScan {
  private docs: Map<string, ScannedDoc> | null = new Map();
  private bytes = 0;
  /** As ProjectSession.settleMs: how long a file must have been left alone for its text to be kept. */
  settleMs = SETTLE_MS;
  constructor(private readonly cap = KEPT_SCAN_BYTES) {}

  /** The scan's reader, keeping here what it reads from settled files. */
  reader(): DocReader {
    return settledReader(this.settleMs, (rel, doc, bytes) => this.keep(rel, doc, bytes));
  }

  /** Keep one document's text, unless this has been dropped or taken, or keeping it would pass the cap. */
  keep(rel: string, doc: ScannedDoc, bytes: number): void {
    if (!this.docs) return;
    this.bytes += bytes;
    if (this.bytes > this.cap) return this.drop();
    this.docs.set(rel, doc);
  }

  /** The texts kept, handed over once: null after that, after a drop, or when the scan passed the cap. */
  take(): Map<string, ScannedDoc> | null {
    const docs = this.docs;
    this.docs = null;
    return docs;
  }

  drop(): void {
    this.docs = null;
    this.bytes = 0;
  }

  /** How many texts are kept now (for the tests). */
  get size(): number {
    return this.docs?.size ?? 0;
  }
}

/**
 * A format scan's reader: each document read through one handle, its text passed to `keep` when its stat can stand for
 * it (statTrusted, `settleMs`). A document in `held` (an earlier scan's, KeptScan) whose file a new handle still finds
 * with the stat its text was read under is not read again: that text stands for the file still, and is kept again.
 */
export function settledReader(
  settleMs: number,
  keep: (rel: string, doc: ScannedDoc, bytes: number) => void,
  held?: Map<string, ScannedDoc> | null
): DocReader {
  return async (abs, rel) => {
    const was = held?.get(rel);
    if (was) {
      held!.delete(rel);
      // Through a handle, as the read was: opening it is what makes a network drive look at the file again (NFS's
      // close-to-open), where a stat by path may answer from what it cached, and its stat has the read's form.
      if ((await handleStamp(abs)) === was.stamp) {
        perf.count('docs.reused');
        keep(rel, was, was.text.length);
        return was.text;
      }
    }
    const started = Date.now();
    const read = await readTextAt(abs);
    if (!read) return null;
    perf.count('files.read');
    perf.count('docs.read');
    // Only a file left alone long enough that a later change cannot share its timestamps (statTrusted).
    if (read.st && statTrusted(read.st, started, settleMs)) keep(rel, { text: read.text, stamp: stampOf(read.st) }, Number(read.st.size));
    return read.text;
  };
}
