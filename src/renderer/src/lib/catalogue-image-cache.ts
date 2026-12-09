/**
 * The theme catalogue's covers the editor has already been given (#5143), kept by SHA-256 so a gallery card that comes
 * back (after a preview, or a filter cleared) draws its cover again without asking the main process for it. Only
 * pictures are kept, never an offline or failed answer, which is asked again; and only within a size cap, past which the
 * ones used longest ago are let go of. A cover drawn from one let go of stays drawn: each picker owns its own blob URL.
 *
 * Asks go to main a few at a time, in the order made, and one no picker wants any more (its card scrolled away) is
 * dropped before it is sent, so cards scrolled past quickly never queue ahead of the ones a person stopped at.
 *
 * Imports nothing of the editor's store, so a test drives it with its own loader.
 */
import type { CatalogueImage } from '@catalogue/theme-catalogue';

/** What the editor's kept covers may add up to, as their blobs count it. */
export const CATALOGUE_COVERS_MAX_BYTES = 48 * 1024 * 1024;
/** Covers asked of main at once; the rest wait here, where they can still be dropped. */
export const CATALOGUE_COVER_ASKS = 4;

/** An answer as a picker takes it: a picture's blob, or why there is none. */
export type CachedCatalogueImage = { state: 'ready'; blob: Blob } | Exclude<CatalogueImage, { state: 'ready' }>;

export interface CatalogueImageCache {
  /** The kept picture with this digest, marked as just used; undefined when none is kept. */
  take(sha256: string): Blob | undefined;
  /** Whether a picture with this digest is kept, without marking it used. */
  has(sha256: string): boolean;
  /** Ask for the picture: `done` is called once with its answer, unless `cancel` (the returned function) is called first. */
  ask(sha256: string, done: (answer: CachedCatalogueImage) => void): () => void;
  /** Let go of the kept picture with this digest, so the next ask reads it again (it couldn't be drawn). */
  forget(sha256: string): void;
}

export interface CatalogueImageCacheOptions {
  load: (sha256: string) => Promise<CatalogueImage>;
  maxBytes?: number;
  asks?: number;
}

interface Pending {
  waiting: Set<(answer: CachedCatalogueImage) => void>;
  sent: boolean;
}

export function createCatalogueImageCache({
  load,
  maxBytes = CATALOGUE_COVERS_MAX_BYTES,
  asks = CATALOGUE_COVER_ASKS
}: CatalogueImageCacheOptions): CatalogueImageCache {
  /** Kept pictures, the one used longest ago first. */
  const kept = new Map<string, Blob>();
  let bytes = 0;
  const pending = new Map<string, Pending>();
  /** Digests waiting for a turn, in the order asked. */
  const queue: string[] = [];
  let active = 0;

  function keep(sha256: string, blob: Blob) {
    const was = kept.get(sha256);
    if (was) {
      bytes -= was.size;
      kept.delete(sha256);
    }
    // One larger than the whole cap is drawn but never kept.
    if (blob.size > maxBytes) return;
    kept.set(sha256, blob);
    bytes += blob.size;
    for (const [key, old] of kept) {
      if (bytes <= maxBytes) break;
      kept.delete(key);
      bytes -= old.size;
    }
  }

  function settle(sha256: string, answer: CachedCatalogueImage) {
    const p = pending.get(sha256);
    pending.delete(sha256);
    if (answer.state === 'ready') keep(sha256, answer.blob);
    for (const done of p?.waiting ?? []) done(answer);
  }

  function pump() {
    while (active < asks && queue.length) {
      const sha256 = queue.shift() as string;
      const p = pending.get(sha256);
      if (!p || p.sent) continue;
      p.sent = true;
      active++;
      void Promise.resolve()
        .then(() => load(sha256))
        .then(
          (image): CachedCatalogueImage =>
            image.state === 'ready'
              ? { state: 'ready', blob: new Blob([image.bytes as Uint8Array<ArrayBuffer>], { type: image.type }) }
              : image,
          (e: unknown): CachedCatalogueImage => ({ state: 'failed', reason: (e as Error)?.message || 'The picture could not be read.' })
        )
        .then((answer) => {
          active--;
          settle(sha256, answer);
          pump();
        });
    }
  }

  return {
    take(sha256) {
      const blob = kept.get(sha256);
      if (blob) {
        kept.delete(sha256);
        kept.set(sha256, blob);
      }
      return blob;
    },
    has: (sha256) => kept.has(sha256),
    ask(sha256, done) {
      let p = pending.get(sha256);
      if (!p) {
        p = { waiting: new Set(), sent: false };
        pending.set(sha256, p);
      }
      // A callback of its own, so the same picker asking twice is two asks, each cancelled on its own.
      const waiter = (answer: CachedCatalogueImage) => done(answer);
      p.waiting.add(waiter);
      if (!p.sent && !queue.includes(sha256)) {
        queue.push(sha256);
        pump();
      }
      const entry = p;
      return () => {
        entry.waiting.delete(waiter);
        // Nobody wants it before it was sent: it never is. One already sent is let finish, and kept.
        if (!entry.waiting.size && !entry.sent && pending.get(sha256) === entry) {
          pending.delete(sha256);
          const at = queue.indexOf(sha256);
          if (at >= 0) queue.splice(at, 1);
        }
      };
    },
    forget(sha256) {
      const blob = kept.get(sha256);
      if (!blob) return;
      kept.delete(sha256);
      bytes -= blob.size;
    }
  };
}
