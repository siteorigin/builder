/**
 * The previews files of the theme catalogue's releases the editor holds (#5877), by SHA-256: every picture of a release,
 * of which the catalogue's index lists only the ones a gallery opens with. One is asked of main when a surface first
 * wants it (a design opened, a card dwelt on), once however many do, and the same file stands for as long as the index
 * names it, so a release published again with other pictures is another file, asked for afresh.
 *
 * Each theme's is its own: one that can't be had says so to the surfaces that want it and leaves every other as it is.
 * It is asked for again by `retry`, and by the next surface to want it once none does. Files no surface wants are kept,
 * the few used last, so a design looked at again opens as it was.
 *
 * Imports nothing of the editor's store, so a test drives it with its own loader.
 */
import type { CataloguePictures } from '@catalogue/catalogue-index';
import type { CataloguePreviewsAnswer } from '@catalogue/theme-catalogue';

/** Files kept that no surface wants now: one of a large theme is a few megabytes in memory. */
export const PREVIEWS_KEPT = 8;

/** How a previews file stands: not asked for, on its way, held, or why it can't be had, in words a person reads. */
export type PreviewsState =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'ready'; pictures: CataloguePictures }
  | { state: 'offline' | 'failed'; reason: string };

export interface CataloguePreviewsCache {
  /** How the file stands: the same object until that changes. */
  get(sha256: string): PreviewsState;
  /** A surface wants the file: ask for it unless it is held or on its way. Let go of by the function returned. */
  want(sha256: string): () => void;
  /** Ask again for a file that couldn't be had. */
  retry(sha256: string): void;
  /** Called at every change of any file. */
  subscribe(changed: () => void): () => void;
}

const IDLE: PreviewsState = { state: 'idle' };
const LOADING: PreviewsState = { state: 'loading' };

export function createCataloguePreviewsCache({
  load,
  kept = PREVIEWS_KEPT
}: {
  load: (sha256: string) => Promise<CataloguePreviewsAnswer>;
  kept?: number;
}): CataloguePreviewsCache {
  /** The files asked for or held, the one wanted longest ago first, with how many surfaces want each now. */
  const files = new Map<string, { now: PreviewsState; users: number }>();
  const listeners = new Set<() => void>();

  function set(sha256: string, now: PreviewsState) {
    const file = files.get(sha256);
    if (!file) return;
    file.now = now;
    tidy();
    for (const changed of [...listeners]) changed();
  }

  /** Let go of what no surface wants: a file that couldn't be had at once, and those held past the last few. */
  function tidy() {
    let spare = 0;
    for (const [sha256, { now, users }] of [...files].reverse()) {
      if (users || now.state === 'loading') continue;
      if (now.state !== 'ready' || ++spare > kept) files.delete(sha256);
    }
  }

  function ask(sha256: string) {
    set(sha256, LOADING);
    load(sha256).then(
      (answer) =>
        set(sha256, answer.state === 'ready' ? { state: 'ready', pictures: { covers: answer.covers, renders: answer.renders } } : answer),
      () => set(sha256, { state: 'failed', reason: 'The list of previews could not be read.' })
    );
  }

  return {
    get: (sha256) => files.get(sha256)?.now ?? IDLE,
    want(sha256) {
      const file = files.get(sha256) ?? { now: IDLE, users: 0 };
      const first = file.users++ === 0;
      files.delete(sha256);
      files.set(sha256, file);
      if (file.now.state === 'idle' || (first && file.now.state !== 'ready' && file.now.state !== 'loading')) ask(sha256);
      let wanted = true;
      return () => {
        if (!wanted) return;
        wanted = false;
        file.users--;
        tidy();
      };
    },
    retry(sha256) {
      const state = files.get(sha256)?.now.state;
      if (state === 'offline' || state === 'failed') ask(sha256);
    },
    subscribe(changed) {
      listeners.add(changed);
      return () => void listeners.delete(changed);
    }
  };
}
