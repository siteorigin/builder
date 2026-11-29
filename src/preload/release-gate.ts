/**
 * The bridge's calls that open, create or join a project, counted while each is under way, so the editor's renderer
 * never gives memory back in the middle of one (#1941). Opening a project over another closes the first before the
 * second has arrived, and Welcome stands meanwhile, so the renderer's own wait (src/renderer/src/lib/release-memory.ts)
 * cannot tell such an open from an author left on Welcome: the bridge, which every open goes through, can. A close
 * that comes while an open is under way is that open's, and nothing is given back for it, even once the open has
 * answered: its project may still be on its way to the editor.
 */
export interface ReleaseGate {
  /** `call`, counted while it is under way. */
  during<A extends unknown[], R>(call: (...args: A) => Promise<R>): (...args: A) => Promise<R>;
  /** A project closed in this window. */
  closed(): void;
  /** Give the memory back, unless an open, create or join is under way, or the last close was one's. */
  release(): void;
}

export function createReleaseGate(release: () => void): ReleaseGate {
  let under = 0;
  let replaced = false;
  return {
    during:
      <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
      async (...args: A): Promise<R> => {
        under++;
        try {
          return await call(...args);
        } finally {
          under--;
        }
      },
    closed() {
      replaced = under > 0;
    },
    release() {
      if (under === 0 && !replaced) release();
    }
  };
}
