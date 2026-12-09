/**
 * The theme catalogue's pictures in the main process (#5062): the covers and full-length page renders (#5139) its index
 * lists by address, size and SHA-256, fetched when a picker asks for one, checked against the index, and kept by digest
 * in `userData`, within a size cap that lets go of the pictures used longest ago first. The editor gets them only from
 * here, never from the network.
 *
 * A picture is asked for by its digest alone, and only one the catalogue offers now (ThemeCatalogue.offeredPicture) is
 * fetched or served: the editor never names an address. A kept copy is checked again each time it is read, so one that
 * changed on disk is let go of and fetched again. A file whose size or digest is not the index's is never kept.
 *
 * Fetches take turns, and the design a person has open goes first (#5144): its pictures wait only behind each other's,
 * never behind the gallery cards asked for before it. Kept copies are read as they are asked for, each without waiting
 * on another, and which to let go of is counted in memory, so neither grows with the number kept.
 *
 * Where pictures come from follows the index (theme-catalogue-source.ts): a remote catalogue's from its server, a
 * test's fixture's from the fixture's `images` folder, without the network or the cache, and none for a launch with
 * no catalogue. So an automated launch fetches nothing.
 *
 * No Electron import, so a test drives it with its own network, folder and clock.
 */
import { createHash } from 'node:crypto';
import { readdir, readFile, rm, stat, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { CATALOGUE_PICTURE_LIMITS, type CatalogueFile } from '@catalogue/catalogue-index';
import { COVER_VIEWPORTS } from '@catalogue/content';
import type { CatalogueImage, CatalogueImagePriority } from '@catalogue/theme-catalogue';
import { atomicWrite } from '../project/fsutil';
import { sniff, type SafeFetch, type SafeFetchErrorCode, type Sniffed } from '../safe-fetch';
import { FIXTURE_IMAGES_DIR, type ThemeCatalogueSource } from './theme-catalogue-source';

/** The folder in `userData` the pictures are kept in. */
export const CATALOGUE_IMAGES_DIR = 'catalog-images';
/**
 * The most the kept pictures may add up to: past it, the ones used longest ago are let go of. Room for a catalogue of
 * 150 site kits of nine pages each, every page's desktop and phone cover at the most the pack build lets one weigh
 * (COVER_VIEWPORTS), 506 MB (#5144). Real covers weigh far less, so kits of more pages fit too.
 */
export const CATALOGUE_IMAGES_MAX_BYTES = 512 * 1024 * 1024;
/** What the cap is sized for: 150 kits of nine pages, each cover at its largest. */
export const CATALOGUE_IMAGES_SIZED_FOR = 150 * 9 * (COVER_VIEWPORTS.desktop.maxBytes + COVER_VIEWPORTS.phone.maxBytes);
/**
 * The largest picture fetched, a cover or a render: one larger is refused before any of it is fetched. The index's own
 * limit (CATALOGUE_PICTURE_LIMITS), so a render the index accepts is never too heavy for this to fetch.
 */
export const CATALOGUE_IMAGE_MAX_BYTES = CATALOGUE_PICTURE_LIMITS.bytes;
/** How long one picture's fetch may take, once it has its turn. */
export const CATALOGUE_IMAGE_TIMEOUT_MS = 30_000;
/**
 * Pictures fetched at once: a picker opening on a cold cache asks for dozens, and the rest wait here for a turn, so
 * none spends its deadline waiting behind the others, and covers never fill the app's shared download slots. One queue
 * for every server: a catalogue publishes its covers beside its index, from one bucket.
 */
export const CATALOGUE_IMAGE_FETCHES = 4;

/** The kinds of picture taken, by their first bytes, with the MIME type each is handed over as. */
const IMAGE_TYPES: Partial<Record<Sniffed, string>> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif'
};
const ACCEPTED = Object.keys(IMAGE_TYPES) as Sniffed[];

/** A fetch that failed for these could not reach the catalogue's server: it is offline, not the picture that failed. */
const OFFLINE: ReadonlySet<SafeFetchErrorCode> = new Set(['network', 'not-found', 'timeout', 'unverifiable']);

const SHA256 = /^[0-9a-f]{64}$/;

export interface CatalogueImagesOptions {
  source: ThemeCatalogueSource;
  /** The picture the catalogue offers now with this digest, as its index lists it (ThemeCatalogue.offeredPicture). */
  offered: (sha256: string) => Promise<CatalogueFile | null>;
  fetch: SafeFetch;
  /** The folder a remote catalogue's pictures are kept in. */
  dir: string;
  maxBytes?: number;
  maxImageBytes?: number;
  now?: () => Date;
  /** A line for the main log. */
  log?: (message: string) => void;
}

export interface CatalogueImages {
  /**
   * The picture with SHA-256 `sha256`: kept, fetched or read from the fixture, checked against the index. One the open
   * design shows (`open`) is fetched ahead of the gallery's (the default), and an ask that joins one still waiting for
   * its turn moves it up.
   */
  get(sha256: string, priority?: CatalogueImagePriority): Promise<CatalogueImage>;
  /** Stop every fetch under way, and keep nothing more: the app is quitting. */
  dispose(): void;
}

/** A fetch waiting for its turn, and whether the open design asked for it. */
interface Waiter {
  sha256: string;
  go: () => void;
  open: boolean;
  /** Handed a turn, rather than woken by dispose. */
  granted: boolean;
}

const failed = (reason: string): CatalogueImage => ({ state: 'failed', reason });
const NOT_OFFERED = failed('The theme catalog does not offer this picture.');

const digestOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** The picture as handed over, when `bytes` are exactly `file` and a kind of picture taken; else null. */
function checked(bytes: Buffer, file: CatalogueFile): CatalogueImage | null {
  if (bytes.length !== file.size || digestOf(bytes) !== file.sha256) return null;
  const type = IMAGE_TYPES[sniff(bytes)];
  return type ? { state: 'ready', type, bytes: new Uint8Array(bytes) } : null;
}

export function createCatalogueImages(options: CatalogueImagesOptions): CatalogueImages {
  const { source, offered, dir } = options;
  const maxBytes = options.maxBytes ?? CATALOGUE_IMAGES_MAX_BYTES;
  const maxImageBytes = options.maxImageBytes ?? CATALOGUE_IMAGE_MAX_BYTES;
  const now = options.now ?? (() => new Date());
  const log = options.log ?? (() => undefined);

  /** One answer per digest under way: a second ask for it joins the first. */
  const pending = new Map<string, Promise<CatalogueImage>>();
  /** The digests under way that the open design asked for, whose fetch goes ahead of the gallery's. */
  const opened = new Set<string>();
  const fetches = new Set<AbortController>();
  /** Fetches under way, at most CATALOGUE_IMAGE_FETCHES. */
  let active = 0;
  /** The fetches waiting for a turn: the open design's, then the gallery's, each in the order it came to wait. */
  const waiting = { open: [] as Waiter[], gallery: [] as Waiter[] };
  /** Each waiting fetch by its digest, so an ask from the open design can move it up. */
  const waiters = new Map<string, Waiter>();
  /** Writes and evictions of the kept pictures, one at a time, so a cap is never counted twice. Reads never wait. */
  let queue: Promise<unknown> = Promise.resolve();
  /**
   * The kept pictures and their sizes, in the order they were last used, the one used longest ago first: listed from
   * the folder when the first picture is kept, then kept in step with it, so a save never lists it again. Null before.
   */
  let used: Map<string, number> | null = null;
  /** What the pictures in `used` add up to. */
  let usedBytes = 0;
  /**
   * What happened to kept pictures before `used` was listed, in the order it happened: read (it counts as just used,
   * though the listing may have seen its time before the read moved it) or gone (removed, or found missing, though the
   * listing may have seen it first). Replayed onto the listing.
   */
  const beforeListed = new Map<string, 'read' | 'gone'>();
  let disposed = false;

  function serially<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  }

  const kept = (sha256: string) => join(dir, sha256);

  /** `name`, kept at `size` bytes, was just used: it goes last in line to be let go of. */
  function touch(name: string, size: number) {
    if (!used) return;
    usedBytes += size - (used.get(name) ?? 0);
    used.delete(name);
    used.set(name, size);
  }

  /** `name`, already counted, was just read: it goes last in line. One let go of meanwhile is not counted again. */
  function readNow(name: string) {
    if (!used) return void noteBeforeListed(name, 'read');
    const size = used.get(name);
    if (size !== undefined) touch(name, size);
  }

  /** `name` is no longer kept. */
  function forget(name: string) {
    if (!used) return void noteBeforeListed(name, 'gone');
    const size = used.get(name);
    if (size === undefined) return;
    usedBytes -= size;
    used.delete(name);
  }

  function noteBeforeListed(name: string, what: 'read' | 'gone') {
    beforeListed.delete(name);
    beforeListed.set(name, what);
  }

  /** The kept copy of `file`, marked as just used; one that is not exactly it is let go of. Waits on nothing else. */
  async function readKept(file: CatalogueFile): Promise<CatalogueImage | null> {
    const path = kept(file.sha256);
    let bytes: Buffer;
    try {
      const info = await stat(path);
      if (!info.isFile()) return null;
      if (info.size !== file.size) throw new Error('size');
      bytes = await readFile(path);
    } catch (e) {
      // Never kept, let go of to make room while this read it, or removed by hand: fetched again, and not counted. Before
      // the folder is listed there is nothing to stop counting: the listing can't see a file that isn't there.
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
        if (used) forget(file.sha256);
        return null;
      }
      bytes = Buffer.alloc(0);
    }
    const image = checked(bytes, file);
    if (!image) {
      log(`A kept theme catalog picture did not match its digest and was removed: ${file.sha256}`);
      try {
        await rm(path, { force: true });
        forget(file.sha256);
      } catch {
        // Held open elsewhere (Windows): still there, so still counted, and the next save may let go of it.
      }
      return null;
    }
    const at = now();
    await utimes(path, at, at).catch(() => undefined);
    readNow(file.sha256);
    return image;
  }

  /** Keep `bytes` as `sha256`, then let go of the pictures used longest ago until the rest fit the cap. */
  const keep = (sha256: string, bytes: Buffer) =>
    serially(async () => {
      if (disposed) return;
      await atomicWrite(kept(sha256), bytes, { mode: 0o600, durable: false, replaceEntry: true });
      const at = now();
      await utimes(kept(sha256), at, at).catch(() => undefined);
      if (!used) {
        // Kept now, whatever happened to it before: so a listing that fails leaves it to be counted by the next.
        noteBeforeListed(sha256, 'read');
        const listed = await listKept();
        // What happened while it was listed, in the order it happened: one read is used since, one gone not counted.
        for (const [name, what] of beforeListed) {
          const size = listed.get(name);
          if (size === undefined) continue;
          listed.delete(name);
          if (what === 'gone') usedBytes -= size;
          else listed.set(name, size);
        }
        beforeListed.clear();
        used = listed;
      }
      touch(sha256, bytes.length);
      await evict(sha256);
    });

  /**
   * The kept pictures as the folder holds them, the one used longest ago first: listed once, when the first picture is
   * kept. A temporary file a write left behind is cleared then: writes go one at a time, so none is under way.
   */
  async function listKept(): Promise<Map<string, number>> {
    const entries: { name: string; size: number; used: number }[] = [];
    for (const name of await readdir(dir)) {
      const path = join(dir, name);
      if (name.endsWith('.tmp')) {
        await rm(path, { force: true }).catch(() => undefined);
        continue;
      }
      if (!SHA256.test(name)) continue;
      try {
        const info = await stat(path);
        if (info.isFile()) entries.push({ name, size: info.size, used: info.mtimeMs });
      } catch {
        // Gone meanwhile.
      }
    }
    // One used at the same moment by its name, so the order never depends on the disk.
    entries.sort((a, b) => a.used - b.used || a.name.localeCompare(b.name));
    usedBytes = entries.reduce((sum, e) => sum + e.size, 0);
    return new Map(entries.map((e) => [e.name, e.size]));
  }

  /**
   * Let go of the pictures used longest ago, never `keepIt`, until the rest fit the cap. It walks from the one used
   * longest ago and stops once they fit, so a save that needs no room looks at none.
   */
  async function evict(keepIt: string) {
    if (!used) return;
    // Each tried once: one that can't be removed and is read meanwhile comes round again at the end of the line.
    const tried = new Set([keepIt]);
    for (const name of used.keys()) {
      if (usedBytes <= maxBytes) break;
      if (tried.has(name)) continue;
      tried.add(name);
      try {
        await rm(join(dir, name), { force: true });
        forget(name);
      } catch (e) {
        // Held open elsewhere (Windows): the next one goes in its place, so the cap still holds. It stays counted, so
        // the next save tries it again.
        log(`A kept theme catalog picture could not be removed: ${(e as Error).message}`);
      }
    }
  }

  /** Hand the turn `done` gave back to the fetch waiting longest at the highest priority, else free it. */
  function handBack() {
    const next = waiting.open.shift() ?? waiting.gallery.shift();
    if (!next) return void active--;
    waiters.delete(next.sha256);
    next.granted = true;
    next.go();
  }

  /**
   * Wait for one of the fetches' turns, ahead of the gallery's when the open design asked for `sha256`; the answer
   * gives it back. A turn given back goes straight to the next in line, so a later ask never takes it first.
   */
  async function turn(sha256: string): Promise<() => void> {
    if (disposed) return () => undefined;
    if (active < CATALOGUE_IMAGE_FETCHES) {
      active++;
      return handBack;
    }
    const waiter: Waiter = { sha256, go: () => undefined, open: opened.has(sha256), granted: false };
    await new Promise<void>((go) => {
      waiter.go = go;
      waiters.set(sha256, waiter);
      waiting[waiter.open ? 'open' : 'gallery'].push(waiter);
    });
    // Woken by dispose has no turn to give back; one handed a turn gives it back, disposed meanwhile or not.
    return waiter.granted ? handBack : () => undefined;
  }

  /** The open design asked for `sha256`: a fetch of it still waiting for a turn goes ahead of the gallery's. */
  function moveUp(sha256: string) {
    const waiter = waiters.get(sha256);
    if (!waiter || waiter.open) return;
    waiting.gallery.splice(waiting.gallery.indexOf(waiter), 1);
    waiter.open = true;
    waiting.open.push(waiter);
  }

  async function fetchRemote(asked: CatalogueFile): Promise<CatalogueImage> {
    const done = await turn(asked.sha256);
    let r: Awaited<ReturnType<SafeFetch>>;
    let file = asked;
    const controller = new AbortController();
    try {
      if (disposed) return failed('Canceled.');
      // The index may have changed while this waited: fetch only what it lists now, from where it lists it now.
      const current = await offered(asked.sha256);
      if (!current || current.size !== asked.size) return NOT_OFFERED;
      if (disposed) return failed('Canceled.');
      file = current;
      fetches.add(controller);
      r = await options.fetch(file.url, {
        maxBytes: file.size,
        timeoutMs: CATALOGUE_IMAGE_TIMEOUT_MS,
        signal: controller.signal,
        httpsOnly: true,
        // At the address the signed index lists only: a redirect would send the request, and who is asking, to a
        // server the index never named, even though what came back would still be checked.
        redirects: 'refuse',
        expect: ACCEPTED,
        accept: 'image/avif,image/webp,image/png,image/jpeg'
      });
    } finally {
      fetches.delete(controller);
      done();
    }
    if (!r.ok) {
      if (OFFLINE.has(r.code)) return { state: 'offline', reason: `The theme catalog could not be reached. ${r.message}` };
      return failed(`The picture could not be fetched. ${r.message}`);
    }
    if (r.status !== 200 || !r.bytes) return failed(`The picture could not be fetched. Its server answered ${r.status}.`);
    const image = checked(r.bytes, file);
    // Never kept: the next ask fetches it again.
    if (!image) return failed('The picture the theme catalog sent is not the one its index lists, so it was discarded.');
    if (disposed) return failed('Canceled.');
    // Withdrawn while it was fetched (a newer index revoked its release): not kept.
    const still = await offered(file.sha256);
    if (!still || still.size !== file.size) return NOT_OFFERED;
    try {
      await keep(file.sha256, r.bytes);
    } catch (e) {
      // Shown all the same: only the next launch has to fetch it again.
      log(`A theme catalog picture could not be kept: ${(e as Error).message}`);
    }
    return disposed ? failed('Canceled.') : image;
  }

  async function readFixture(fixtureDir: string, file: CatalogueFile): Promise<CatalogueImage> {
    const path = join(fixtureDir, FIXTURE_IMAGES_DIR, file.sha256);
    try {
      if ((await stat(path)).size !== file.size) return failed('The fixture’s picture is not the one its index lists.');
      return checked(await readFile(path), file) ?? failed('The fixture’s picture is not the one its index lists.');
    } catch {
      return { state: 'offline', reason: 'The theme catalog fixture has no copy of this picture.' };
    }
  }

  async function answer(sha256: string): Promise<CatalogueImage> {
    const file = await offered(sha256);
    if (!file) return NOT_OFFERED;
    if (file.size > maxImageBytes)
      return failed(`The picture is larger than ${Math.round(maxImageBytes / 1024 / 1024)} MB, so it was not fetched.`);
    if (source.kind === 'fixture') return readFixture(source.dir, file);
    if (source.kind !== 'remote') return NOT_OFFERED;
    const image = (await readKept(file)) ?? (disposed ? failed('Canceled.') : await fetchRemote(file));
    if (image.state !== 'ready') return image;
    // Withdrawn while it was read or fetched (a newer index revoked its release): not shown. A copy kept meanwhile is
    // never served again, since every ask is checked against the index first.
    const still = await offered(sha256);
    return still && still.size === file.size ? image : NOT_OFFERED;
  }

  return {
    async get(sha256, priority = 'gallery') {
      if (typeof sha256 !== 'string' || !SHA256.test(sha256)) return failed('That is not a picture’s digest.');
      if (disposed) return failed('Canceled.');
      if (source.kind === 'off') return failed(source.reason);
      const open = priority === 'open';
      const under = pending.get(sha256);
      if (under) {
        if (open && !opened.has(sha256)) {
          opened.add(sha256);
          moveUp(sha256);
        }
        return under;
      }
      if (open) opened.add(sha256);
      const run = answer(sha256)
        .catch((e: unknown) => {
          log(`A theme catalog picture could not be read: ${(e as Error).message}`);
          return failed('The picture could not be read.');
        })
        .finally(() => {
          pending.delete(sha256);
          opened.delete(sha256);
        });
      pending.set(sha256, run);
      return run;
    },
    dispose() {
      disposed = true;
      waiters.clear();
      for (const waiter of [...waiting.open.splice(0), ...waiting.gallery.splice(0)]) waiter.go();
      for (const controller of fetches) controller.abort();
      fetches.clear();
    }
  };
}
