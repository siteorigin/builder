/**
 * What a project's files were last found to hold, so a saved version does not read a file left alone since (a library
 * of photos is read once per opening, not once per version). The rule, the same as the publication's digest of
 * hand-written files (session.authoredDigest): a file's SHA-256 is kept only when it was read through one handle whose
 * stat did not move while it was read, and that stat had already settled when it was taken (statTrusted: last changed
 * more than the settle time before, on a disk whose times can tell two changes apart). It is given back only while the
 * file's stat is that same stat, to the nanosecond: the same device and inode, size, modification and change time. Any
 * write to the file, or a file put in its place, changes the change time, which nothing can set back.
 */
import type { BigIntStats } from 'node:fs';
import { stampOf, statTrusted } from './stable-read';

export class HashMemo {
  private known = new Map<string, { stamp: string; sha256: string }>();

  /** `settleMs()`: how long a file must have been left alone for its stat to stand for its bytes. */
  constructor(private readonly settleMs: () => number) {}

  /** The SHA-256 of the file at `abs` (an absolute path), when it was read under exactly the stamp `stamp`; else null. */
  get(abs: string, stamp: string): string | null {
    const k = this.known.get(abs);
    return k && k.stamp === stamp ? k.sha256 : null;
  }

  /**
   * What reading the file at `abs` found: `sha256` of its bytes, read through a handle whose stat was `st` throughout,
   * that stat having been taken at `at` (epoch ms). Kept only when that stat had settled by then; otherwise anything
   * kept for the path is let go.
   */
  keep(abs: string, st: BigIntStats, at: number, sha256: string): void {
    if (statTrusted(st, at, this.settleMs())) this.known.set(abs, { stamp: stampOf(st), sha256 });
    else this.known.delete(abs);
  }

  /** Keep `sha256` for a stamp already judged settled (statTrusted) when it was taken, and read under it. */
  keepSettled(abs: string, stamp: string, sha256: string): void {
    this.known.set(abs, { stamp, sha256 });
  }

  forget(abs: string): void {
    this.known.delete(abs);
  }

  /** Let everything go: a file was found holding other bytes than its kept hash said, with a stat that did not move. */
  clear(): void {
    this.known.clear();
  }
}
