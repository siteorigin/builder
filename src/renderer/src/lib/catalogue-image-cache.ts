/**
 * The theme catalogue's covers the editor has already been given (#5143), kept by SHA-256 so a gallery card that comes
 * back (after a preview, or a filter cleared) draws its cover again without asking the main process for it. Only
 * pictures are kept, never an offline or failed answer, which is asked again; and only within a size cap, past which the
 * ones used longest ago are let go of. A cover drawn from one let go of stays drawn: each picker owns its own blob URL.
 *
 * Asks go to main a few at a time, in the order made, and one no picker wants any more (its card scrolled away) is
 * dropped before it is sent, so cards scrolled past quickly never queue ahead of the ones a person stopped at. The open
 * design's asks (`open`, #5144) go at once, outside that pace, where main fetches them ahead of the gallery's; one a
 * gallery card already sent is asked for again as `open`, which main joins to the first and moves up.
 *
 * Imports nothing of the editor's store, so a test drives it with its own loader.
 */
import type { CatalogueImage, CatalogueImagePriority } from '@catalogue/theme-catalogue';

/** What the editor's kept covers may add up to, as their blobs count it: in memory, so far less than main keeps on disk. */
export const CATALOGUE_COVERS_MAX_BYTES = 64 * 1024 * 1024;
/** Covers asked of main at once; the rest wait here, where they can still be dropped. */
export const CATALOGUE_COVER_ASKS = 4;

/** An answer as a picker takes it: a picture's blob, or why there is none. */
export type CachedCatalogueImage = { state: 'ready'; blob: Blob } | Exclude<CatalogueImage, { state: 'ready' }>;

export interface CatalogueImageCache {
  /** The kept picture with this digest, marked as just used; undefined when none is kept. */
  take(sha256: string): Blob | undefined;
  /** Whether a picture with this digest is kept, without marking it used. */
  has(sha256: string): boolean;
  /**
   * Ask for the picture, at `priority` (a gallery card's unless said): `done` is called once with its answer, unless
   * `cancel` (the returned function) is called first.
   */
  ask(sha256: string, done: (answer: CachedCatalogueImage) => void, priority?: CatalogueImagePriority): () => void;
  /** Let go of the kept picture with this digest, so the next ask reads it again (it couldn't be drawn). */
  forget(sha256: string): void;
}

export interface CatalogueImageCacheOptions {
  load: (sha256: string, priority: CatalogueImagePriority) => Promise<CatalogueImage>;
  maxBytes?: number;
  asks?: number;
}

interface Pending {
  waiting: Set<(answer: CachedCatalogueImage) => void>;
  sent: boolean;
  /** Asked for by the open design: sent at once, outside the pace, and at its priority. */
  open: boolean;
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

  function settle(sha256: string, p: Pending, answer: CachedCatalogueImage) {
    if (pending.get(sha256) === p) pending.delete(sha256);
    if (answer.state === 'ready') keep(sha256, answer.blob);
    for (const done of p.waiting) {
      // One picker that throws never keeps the answer from the others.
      try {
        done(answer);
      } catch (e) {
        console.error(e);
      }
    }
  }

  /** Send `p`'s ask; `paced` when it took one of the turns, given back once it is answered. */
  async function send(sha256: string, p: Pending, paced: boolean) {
    let answer: CachedCatalogueImage | null = null;
    try {
      await Promise.resolve();
      // Every picker let go of it before it went out (its card scrolled away at once): it never goes.
      if (p.waiting.size) {
        const image = await load(sha256, p.open ? 'open' : 'gallery');
        answer =
          image.state === 'ready'
            ? { state: 'ready', blob: new Blob([image.bytes as Uint8Array<ArrayBuffer>], { type: image.type }) }
            : { state: image.state, reason: image.reason };
      }
    } catch (e) {
      answer = { state: 'failed', reason: (e as Error)?.message || 'The picture could not be read.' };
    } finally {
      if (paced) active--;
    }
    if (answer) settle(sha256, p, answer);
    else if (pending.get(sha256) === p) pending.delete(sha256);
    pump();
  }

  function pump() {
    while (active < asks && queue.length) {
      const sha256 = queue.shift() as string;
      const p = pending.get(sha256);
      if (!p || p.sent) continue;
      p.sent = true;
      active++;
      void send(sha256, p, true);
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
    ask(sha256, done, priority = 'gallery') {
      let p = pending.get(sha256);
      if (!p) {
        p = { waiting: new Set(), sent: false, open: false };
        pending.set(sha256, p);
      }
      // A callback of its own, so the same picker asking twice is two asks, each cancelled on its own.
      const waiter = (answer: CachedCatalogueImage) => done(answer);
      p.waiting.add(waiter);
      if (priority === 'open' && !p.open) {
        p.open = true;
        if (!p.sent) {
          // Out of the queue, and sent now.
          const at = queue.indexOf(sha256);
          if (at >= 0) queue.splice(at, 1);
          p.sent = true;
          void send(sha256, p, false);
        } else {
          // Already sent as a gallery card's: main joins this ask to that one, and moves it up.
          void load(sha256, 'open').catch(() => undefined);
        }
      } else if (!p.sent && !queue.includes(sha256)) {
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
