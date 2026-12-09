/**
 * The theme catalogue's covers the editor has already been given (#5143), kept by SHA-256 so a gallery card that comes
 * back (after a preview, or a filter cleared) draws its cover again without asking the main process for it. Only
 * pictures are kept, never an offline or failed answer, which is asked again; and only within a size cap, past which the
 * ones used longest ago are let go of. A cover drawn from one let go of stays drawn: each picker owns its own blob URL.
 *
 * Asks go to main a few at a time, in the order made, and one no picker wants any more (its card scrolled away) is
 * dropped before it is sent, so cards scrolled past quickly never queue ahead of the ones a person stopped at. The open
 * design's asks (`open`, #5144) take the next turn ahead of every gallery card's still waiting, and go to main as the
 * open design's; like a card's, one whose page was left before its turn is never sent, and one still wanted only by a
 * card or a design's warm-up (#5147) waits as the gallery's again. No more asks are out at once
 * than main fetches at once, so one sent is fetched as soon as a fetch ends.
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
  /** Asked for by the open design: it takes the next turn ahead of the gallery's, and goes to main as the open design's. */
  open: boolean;
  /** How many of its waiters asked as the open design's: once none does, an ask not yet sent waits as the gallery's. */
  opens: number;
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
  /** Digests waiting for a turn, the open design's ahead of the gallery's, each in the order asked. */
  const queue = { open: [] as string[], gallery: [] as string[] };
  const unqueue = (sha256: string) => {
    for (const list of [queue.open, queue.gallery]) {
      const at = list.indexOf(sha256);
      if (at >= 0) list.splice(at, 1);
    }
  };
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

  async function send(sha256: string, p: Pending) {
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
      active--;
    }
    if (answer) settle(sha256, p, answer);
    else if (pending.get(sha256) === p) pending.delete(sha256);
    pump();
  }

  function pump() {
    while (active < asks && (queue.open.length || queue.gallery.length)) {
      const sha256 = (queue.open.shift() ?? queue.gallery.shift()) as string;
      const p = pending.get(sha256);
      if (!p || p.sent) continue;
      p.sent = true;
      active++;
      void send(sha256, p);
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
        p = { waiting: new Set(), sent: false, open: false, opens: 0 };
        pending.set(sha256, p);
      }
      // A callback of its own, so the same picker asking twice is two asks, each cancelled on its own.
      const waiter = (answer: CachedCatalogueImage) => done(answer);
      p.waiting.add(waiter);
      if (priority === 'open') p.opens++;
      if (!p.sent) {
        // The open design's ask moves one a gallery card made up, ahead of every card's still waiting.
        const open = p.open || priority === 'open';
        if (open !== p.open || !queue[open ? 'open' : 'gallery'].includes(sha256)) {
          unqueue(sha256);
          p.open = open;
          queue[open ? 'open' : 'gallery'].push(sha256);
          pump();
        }
      }
      const entry = p;
      let gone = false;
      return () => {
        if (gone) return;
        gone = true;
        entry.waiting.delete(waiter);
        if (priority === 'open') entry.opens--;
        // Nobody wants it before it was sent: it never is. One already sent is let finish, and kept.
        if (!entry.waiting.size && !entry.sent && pending.get(sha256) === entry) {
          pending.delete(sha256);
          unqueue(sha256);
        } else if (!entry.sent && entry.open && entry.opens <= 0 && pending.get(sha256) === entry) {
          // The open design no longer shows it (a page left before its picture came, #5147): only a gallery card or a
          // design's warm-up still wants it, so it waits behind the pictures on show again.
          unqueue(sha256);
          entry.open = false;
          queue.gallery.push(sha256);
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
