/**
 * The theme catalogue's pictures in the main process (#5062): the covers its index lists by address, size and SHA-256,
 * fetched when a picker asks for one, checked against the index, and kept by digest in `userData`, within a size cap
 * that lets go of the pictures used longest ago first. The editor gets them only from here, never from the network.
 *
 * A picture is asked for by its digest alone, and only one the catalogue offers now (ThemeCatalogue.offeredCover) is
 * fetched or served: the editor never names an address. A kept copy is checked again each time it is read, so one that
 * changed on disk is let go of and fetched again. A file whose size or digest is not the index's is never kept.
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
import type { CatalogueFile } from '@catalogue/catalogue-index';
import type { CatalogueImage } from '@catalogue/theme-catalogue';
import { atomicWrite } from '../project/fsutil';
import { sniff, type SafeFetch, type SafeFetchErrorCode, type Sniffed } from '../safe-fetch';
import { FIXTURE_IMAGES_DIR, type ThemeCatalogueSource } from './theme-catalogue-source';

/** The folder in `userData` the pictures are kept in. */
export const CATALOGUE_IMAGES_DIR = 'catalog-images';
/** The most the kept pictures may add up to: past it, the ones used longest ago are let go of. */
export const CATALOGUE_IMAGES_MAX_BYTES = 64 * 1024 * 1024;
/** The largest picture fetched: a cover is a screenshot, and one larger is refused before any of it is fetched. */
export const CATALOGUE_IMAGE_MAX_BYTES = 4 * 1024 * 1024;
/** How long one picture's fetch may take, once it has its turn. */
export const CATALOGUE_IMAGE_TIMEOUT_MS = 30_000;
/**
 * Pictures fetched at once from one server: a picker opening on a cold cache asks for dozens, and the rest wait here
 * for a turn, so none spends its deadline, or the app's shared download queue, waiting behind the others. Each server
 * has turns of its own, so a slow one never holds up another.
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
  /** The cover the catalogue offers now with this digest, as its index lists it (ThemeCatalogue.offeredCover). */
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
  /** The cover with SHA-256 `sha256`: kept, fetched or read from the fixture, checked against the index. */
  get(sha256: string): Promise<CatalogueImage>;
  /** Stop every fetch under way, and keep nothing more: the app is quitting. */
  dispose(): void;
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
  const fetches = new Set<AbortController>();
  /** Each server's fetches under way, and the asks waiting for one of its turns. */
  const hosts = new Map<string, { active: number; waiting: Array<() => void> }>();
  /** Reads, writes and evictions of the kept pictures, one at a time, so a cap is never counted twice. */
  let queue: Promise<unknown> = Promise.resolve();
  let disposed = false;

  function serially<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  }

  const kept = (sha256: string) => join(dir, sha256);

  /** The kept copy of `file`, marked as just used; one that is not exactly it is let go of. */
  const readKept = (file: CatalogueFile) =>
    serially(async (): Promise<CatalogueImage | null> => {
      const path = kept(file.sha256);
      let bytes: Buffer;
      try {
        const info = await stat(path);
        if (!info.isFile()) return null;
        if (info.size !== file.size) throw new Error('size');
        bytes = await readFile(path);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
        bytes = Buffer.alloc(0);
      }
      const image = checked(bytes, file);
      if (!image) {
        log(`A kept theme catalog picture did not match its digest and was removed: ${file.sha256}`);
        await rm(path, { force: true }).catch(() => undefined);
        return null;
      }
      const at = now();
      await utimes(path, at, at).catch(() => undefined);
      return image;
    });

  /** Keep `bytes` as `sha256`, then let go of the pictures used longest ago until the rest fit the cap. */
  const keep = (sha256: string, bytes: Buffer) =>
    serially(async () => {
      if (disposed) return;
      await atomicWrite(kept(sha256), bytes, { mode: 0o600, durable: false, replaceEntry: true });
      const at = now();
      await utimes(kept(sha256), at, at).catch(() => undefined);
      await evict(sha256);
    });

  async function evict(keepIt: string) {
    const entries: { name: string; size: number; used: number }[] = [];
    for (const name of await readdir(dir)) {
      const path = join(dir, name);
      // A temporary file left by a write that never finished: writes go one at a time, so none is under way now.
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
    let total = entries.reduce((sum, e) => sum + e.size, 0);
    // The one used longest ago first; one used at the same moment by its name, so the order never depends on the disk.
    entries.sort((a, b) => a.used - b.used || a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (total <= maxBytes) break;
      if (entry.name === keepIt) continue;
      try {
        await rm(join(dir, entry.name), { force: true });
        total -= entry.size;
      } catch (e) {
        // Held open elsewhere (Windows): the next one goes in its place, so the cap still holds.
        log(`A kept theme catalog picture could not be removed: ${(e as Error).message}`);
      }
    }
  }

  /** Wait for one of `host`'s turns; the answer gives it back. */
  async function turn(host: string): Promise<() => void> {
    let at = hosts.get(host);
    if (!at) hosts.set(host, (at = { active: 0, waiting: [] }));
    const line = at;
    while (line.active >= CATALOGUE_IMAGE_FETCHES && !disposed) await new Promise<void>((go) => line.waiting.push(go));
    line.active++;
    return () => {
      line.active--;
      const next = line.waiting.shift();
      if (next) next();
      else if (!line.active) hosts.delete(host);
    };
  }

  const hostOf = (url: string) => {
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  };

  async function fetchRemote(asked: CatalogueFile): Promise<CatalogueImage> {
    const done = await turn(hostOf(asked.url));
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
    async get(sha256) {
      if (typeof sha256 !== 'string' || !SHA256.test(sha256)) return failed('That is not a picture’s digest.');
      if (disposed) return failed('Canceled.');
      if (source.kind === 'off') return failed(source.reason);
      const under = pending.get(sha256);
      if (under) return under;
      const run = answer(sha256)
        .catch((e: unknown) => {
          log(`A theme catalog picture could not be read: ${(e as Error).message}`);
          return failed('The picture could not be read.');
        })
        .finally(() => pending.delete(sha256));
      pending.set(sha256, run);
      return run;
    },
    dispose() {
      disposed = true;
      for (const line of hosts.values()) for (const go of line.waiting.splice(0)) go();
      for (const controller of fetches) controller.abort();
      fetches.clear();
    }
  };
}
