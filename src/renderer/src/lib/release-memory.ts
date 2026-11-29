/**
 * What a closed project leaves in the editor's renderer, given back once Welcome has stood for a while after the close
 * (#1941). The editor drops the project's state, tree and preview frame when it closes, but the renderer keeps the
 * memory they used: garbage not collected yet, emptied allocator pages, the page's memory cache. Welcome needs none of
 * it. So once Welcome has stood, uncovered and with no open, create or join begun, for `RELEASE_AFTER_MS` after a close,
 * the renderer is asked to give it back (Electron's webFrame.clearCache, `api.app.releaseMemory`): once per close,
 * never at a fresh launch, never while a project is open or opening, and never in the moments a reopen made at once
 * needs (#1808). An open that closes the project before it (File > Open Project… over an open project) goes through
 * the bridge, which gives nothing back while it is under way (src/preload/release-gate.ts). The editor window's own
 * is `memoryRelease` (store.ts).
 */

/**
 * How long Welcome stands after a close before the memory goes back: long past a reopen made at once (the benchmark's
 * comes within 2 s), and before anything reads Welcome as settled (the benchmark reads it 20 s after a close).
 */
export const RELEASE_AFTER_MS = 10_000;

export interface MemoryRelease {
  /** A project has closed in this window: what it left is owed back, once Welcome has stood long enough from now. */
  owed(): void;
  /** An open, create or join has begun: nothing is given back for the close before it. */
  forgone(): void;
  /** Welcome stands, uncovered: counting down to the release while one is owed. Returns what ends its standing. */
  stands(): () => void;
}

export function createMemoryRelease(release: () => void, afterMs = RELEASE_AFTER_MS): MemoryRelease {
  let owing = false;
  let standing = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  /** The countdown from now, while something is owed and Welcome stands; none otherwise. */
  const restart = () => {
    stop();
    if (!owing || standing === 0) return;
    timer = setTimeout(() => {
      timer = null;
      owing = false;
      release();
    }, afterMs);
  };
  return {
    owed() {
      owing = true;
      restart();
    },
    forgone() {
      owing = false;
      stop();
    },
    stands() {
      // Only Welcome's coming and going counts: a second standing while it already stands moves nothing.
      if (standing++ === 0) restart();
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        if (--standing === 0) stop();
      };
    }
  };
}
