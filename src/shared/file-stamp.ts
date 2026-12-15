/**
 * What a file's stat says about its bytes, and when it can stand for them: shared by the editor's own reads
 * (main/project/stable-read.ts) and the preview server's, which keeps the digests of generated files it verified
 * (runtime/dev-plugin.ts, #4401). Read by the editor's page too, so it names no Node type.
 */

/** The parts of a file's stat, taken with bigint values (Node's BigIntStats), that say whether its bytes changed. */
interface FileStat {
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
}

/** What a file's stat says about its bytes: any write to it, or a new file in its place, changes this. */
export function stampOf(st: FileStat): string {
  return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
}

/** Compare two stats directly. Only a stamp kept beyond this read needs a string. */
export function sameStamp(a: FileStat, b: FileStat): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

/**
 * Whether a file's stat, taken at `now` (ms), can stand for its bytes later. It must have been last changed more
 * than `settleMs` before, so a later change cannot share its timestamps. A change time that only repeats a
 * whole-second modification time (SSHFS, FAT) is no change time at all: an edit that puts the old modification time
 * back would go unseen, so such files are always read.
 */
export function statTrusted(st: Pick<FileStat, 'mtimeNs' | 'ctimeNs'>, now: number, settleMs: number): boolean {
  if (st.mtimeNs === st.ctimeNs && st.mtimeNs % 1_000_000_000n === 0n) return false;
  const settled = (ns: bigint) => now - Number(ns / 1_000_000n) > settleMs;
  return settled(st.mtimeNs) && settled(st.ctimeNs);
}
