/**
 * The theme catalogue in the main process (#4985): it fetches the signed catalogue index studio-themes publishes,
 * checks it with the index's verifier (catalogue-index.ts), keeps the last one it accepted with the history the next
 * check is held to (theme-catalogue-cache.ts), and tells the editor which themes it could install or update now
 * (catalogue/theme-catalogue.ts).
 *
 * The index is asked for again with its ETag, so an unchanged catalogue costs a 304. The first check waits until launch
 * has settled, as app updates do (app-updates.ts), then the catalogue is checked again every few hours while the app
 * runs. Between those, Welcome shown and the window brought back in front ask for one whenever the last check that
 * worked is more than a few minutes old (checkIfDue, #5138), so a theme published while the app runs reaches it the
 * same day; failed checks hold those back for longer each time. Where it comes from is theme-catalogue-source.ts: an automated launch never touches the network, and reads only
 * a fixture its test names.
 *
 * No Electron import, so a test drives it with its own network, store, clock and timers.
 */
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  catalogueRelease,
  discoveryProblem,
  listedReleases,
  pictureFiles,
  releaseForPin,
  type AppCompatibility,
  type CatalogueFile,
  type CatalogueIndex,
  type CatalogueRelease,
  type CatalogueReleaseProblem
} from '@catalogue/catalogue-index';
import {
  catalogueEntries,
  catalogueRanks,
  type LoadedThemes,
  type ThemeCatalogueState,
  type ThemeCatalogueView
} from '@catalogue/theme-catalogue';
import type { SafeFetch, SafeFetchResult } from '../safe-fetch';
import {
  CATALOGUE_INDEX_LIMITS,
  trustedCatalogueKeys,
  verifyCatalogueIndex,
  type CatalogueIndexSeen,
  type VerifiedCatalogueIndex
} from './catalogue-index';
import type { ThemeCatalogueCacheRecord, ThemeCatalogueStore } from './theme-catalogue-cache';
import { CATALOGUE_INDEX_FILE, FIXTURE_KEY_FILE, FIXTURE_KEY_ID, type ThemeCatalogueSource } from './theme-catalogue-source';

/** The first check waits this long after launch, so it never competes with opening a project. */
export const CATALOGUE_FIRST_CHECK_MS = 30_000;
/** Then the catalogue is checked again this long after each check ends, whether it worked or not. */
export const CATALOGUE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
/** A check Welcome or the window's focus asks for (checkIfDue) waits until the last one that worked is this old. */
export const CATALOGUE_STALE_MS = 10 * 60 * 1000;
/** How long one fetch of the index may take. */
export const CATALOGUE_FETCH_TIMEOUT_MS = 60_000;
/** The longest a Node timer waits: a later moment is reached in steps of this. */
const MAX_TIMER_MS = 2 ** 31 - 1;

export interface ThemeCatalogueOptions {
  source: ThemeCatalogueSource;
  fetch: SafeFetch;
  /** Where the last accepted index is kept between launches. */
  store: ThemeCatalogueStore;
  /** This app's version, release format and document schema: a release must have been built for them. */
  app: AppCompatibility;
  /** The themes loaded now, for each entry's installed state. */
  loaded: () => LoadedThemes;
  /** The catalogue keys a fetched index may be signed with; the app's own unless given. */
  keys?: () => Readonly<Record<string, string>>;
  /** Read a fixture's index file and public key (readCatalogueFixture unless given). */
  readFixture?: (dir: string) => Promise<{ file: Uint8Array; key: string }>;
  now?: () => Date;
  /** Milliseconds on a clock that never goes back (performance.now unless given), which failed checks back off on. */
  uptime?: () => number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
  firstCheckMs?: number;
  intervalMs?: number;
  /** How old the last check that worked must be before checkIfDue checks again; CATALOGUE_STALE_MS unless given. */
  staleMs?: number;
  /** The view changed: a check ended, the installed themes changed, or the index shown expired. */
  onChange?: (view: ThemeCatalogueView) => void;
  /** A line for the main log. */
  log?: (message: string) => void;
}

export interface ThemeCatalogue {
  /** Read the saved copy (or the fixture), then check the catalogue after `firstCheckMs` and every `intervalMs` after. */
  start(): void;
  /** The catalogue as it is now, once the saved copy has been read: never waits for the network. */
  view(): Promise<ThemeCatalogueView>;
  /** Settles once the saved copy (or the fixture) has been read, so `release` answers from it. */
  ready(): Promise<void>;
  /**
   * The release the catalogue may install now for `want` (catalogueRelease), from the newest index this launch verified
   * and at this moment, or why not. Answered at once, so an install asks again just before it puts the release in place:
   * an index accepted while it downloaded may have withdrawn it, or the one it had may have expired.
   */
  release(want: { theme: string; version: string; digest?: string }): CatalogueReleaseLookup;
  /**
   * The release that repairs a project whose theme is not installed (releaseForPin: the exact one it pins first, else a
   * newer one), with the theme's name, from the newest index this launch verified; or why none, `no-catalog` when there
   * is no index. Answered at once, never waiting for the network.
   */
  forPin(pin: { theme: string; version: string; digest?: string }): PinnedReleaseLookup;
  /** Check the catalogue now, or join the check under way. Nothing for a launch that fetches nothing. */
  check(): Promise<void>;
  /**
   * Check the catalogue in the background when the last check that worked is older than `staleMs` (#5138): Welcome
   * shown, or the app's window brought back in front. Nothing while a check is under way, before `start`, while the app
   * quits, or sooner than failed checks allow: after each failure in a row, twice as long (from `staleMs`, at most
   * `intervalMs`) from when it ended. A focus never brings this launch's first check forward, since a project may be
   * opening; `early` (Welcome, where none is) makes it at once, however recently the saved copy was checked.
   */
  checkIfDue(options?: { early?: boolean }): Promise<void>;
  /**
   * The picture with SHA-256 `sha256` among the releases the catalogue offers now, a cover (#5062) or a full-length
   * render (#5139) in any of its sizes (#5652), as the index lists it, or null: none offered lists it, or two list it
   * with different sizes. Never waits for the network.
   */
  offeredPicture(sha256: string): Promise<CatalogueFile | null>;
  /**
   * The release the catalogue offers now whose previews file (#5877, `offers.previews`) has SHA-256 `sha256`, with the ID
   * of its theme, or null when none names that file: withdrawn, or published again with other pictures. Never waits for
   * the network.
   */
  offeredPreviews(sha256: string): Promise<PreviewsRelease | null>;
  /** The installed themes changed: tell the editor each entry's installed state as it now is. */
  installedChanged(): void;
  /**
   * Whether a check or a save is under way: a quit waits for it (`quiesce`), or an index just accepted, and the history
   * the next launch is held to, could be lost.
   */
  busy(): boolean;
  /** Settles once the check and the save under way, if any, have ended. */
  settled(): Promise<void>;
  /** The app is quitting: start no more checks, and settle once the one under way has saved what it accepted. */
  quiesce(): Promise<void>;
  /** The quit did not happen after all (an update the installer could not take): checks go on as before. */
  resume(): void;
  /** Stop the timers and the fetch under way, and say nothing more: the app is quitting. */
  dispose(): void;
}

/** A release whose pictures are in a previews file, and the theme it is of. */
export interface PreviewsRelease {
  theme: string;
  release: CatalogueRelease;
}

/** The release the catalogue may install, or why not: catalogueRelease's answer, or `no-catalog` when there is no index. */
export type CatalogueReleaseLookup =
  | { ok: true; release: CatalogueRelease; /** The theme's name, as the index lists it. */ name?: string }
  | { ok: false; code: CatalogueReleaseProblem | 'no-catalog'; reason: string };

/** The release that repairs a project's missing theme, or why none: releaseForPin's answer, or `no-catalog`. */
export type PinnedReleaseLookup =
  Exclude<ReturnType<typeof releaseForPin>, { ok: false }> | { ok: false; code: CatalogueReleaseProblem | 'no-catalog'; reason: string };

/** The index shown: the last one accepted, with where and when it was fetched. */
interface Shown {
  verified: Extract<VerifiedCatalogueIndex, { ok: true }>;
  /** The signed file, exactly as fetched. */
  file: Uint8Array;
  url: string;
  etag?: string;
  fetchedAt: string;
  checkedAt: string;
}

/** Whether two entity tags name the same version, weakly compared (RFC 9110): a `W/` prefix aside. */
const sameTag = (a: string, b: string) => a.replace(/^W\//, '') === b.replace(/^W\//, '');

/** A moment as ISO 8601, or the epoch when the clock can't be read (discovery is refused then anyway). */
const iso = (at: Date) => (Number.isFinite(at.getTime()) ? at.toISOString() : new Date(0).toISOString());
const minute = (stamp: string) => `${stamp.slice(0, 16).replace('T', ' ')} UTC`;

/**
 * The pictures (covers #5062 and full-length renders #5139, each in every size it is published in, #5652) of the
 * releases `index` offers an app like `app`, by digest, as the index lists them: the newest release's
 * address for one listed more than once, and null for one listed with two sizes. Made once per index, so asking for a
 * picture never walks the catalogue. Whether the index may be used at all is the caller's (discoveryProblem).
 */
export function offeredPictures(index: CatalogueIndex, app: AppCompatibility): ReadonlyMap<string, CatalogueFile | null> {
  const found = new Map<string, CatalogueFile | null>();
  for (const { releases } of listedReleases(index, app))
    for (const release of releases)
      for (const picture of pictureFiles(release.offers)) {
        if (!found.has(picture.sha256)) found.set(picture.sha256, picture);
        // One picture is one size: an index that says otherwise says nothing it can be checked against.
        else if (found.get(picture.sha256)?.size !== picture.size) found.set(picture.sha256, null);
      }
  return found;
}

/** The releases `index` offers an app like `app` whose pictures are in a previews file (#5877), by that file's digest. */
function previewsReleases(index: CatalogueIndex, app: AppCompatibility): ReadonlyMap<string, PreviewsRelease> {
  return new Map(
    listedReleases(index, app).flatMap(({ theme, releases }) =>
      releases.flatMap((release) =>
        release.offers.previews ? [[release.offers.previews.sha256, { theme: theme.id, release }] as const] : []
      )
    )
  );
}

/** A test's fixture: the signed index and the public key beside it, each read only within its limit. */
export async function readCatalogueFixture(dir: string): Promise<{ file: Uint8Array; key: string }> {
  const read = async (name: string, max: number) => {
    const path = join(dir, name);
    if ((await stat(path)).size > max) throw new Error(`${name} is too large.`);
    return readFile(path);
  };
  const file = await read(CATALOGUE_INDEX_FILE, CATALOGUE_INDEX_LIMITS.bytes);
  const key = (await read(FIXTURE_KEY_FILE, 16 * 1024)).toString('utf8');
  return { file, key };
}

export function createThemeCatalogue(options: ThemeCatalogueOptions): ThemeCatalogue {
  const { source, store, app, loaded } = options;
  const keys = options.keys ?? trustedCatalogueKeys;
  const readFixture = options.readFixture ?? readCatalogueFixture;
  const now = options.now ?? (() => new Date());
  const uptime = options.uptime ?? (() => performance.now());
  const later = options.setTimeout ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const cancel = options.clearTimeout ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const firstCheckMs = options.firstCheckMs ?? CATALOGUE_FIRST_CHECK_MS;
  const intervalMs = options.intervalMs ?? CATALOGUE_CHECK_INTERVAL_MS;
  const staleMs = options.staleMs ?? CATALOGUE_STALE_MS;
  const log = options.log ?? (() => undefined);

  let shown: Shown | null = null;
  /** What every index accepted adds up to, which the next is held to: kept even when the saved copy can't be shown. */
  let seen: CatalogueIndexSeen | null = null;
  /** The index or history in memory has not reached the store yet: the next check saves it first. */
  let unsaved = false;
  /** How this launch's last check ended; null before it has made one. */
  let lastCheck: { ok: true } | { ok: false; reason: string; unreachable: boolean } | null = null;
  /** Why there is no catalogue at all this launch: none named, or its fixture was refused. */
  let unavailable: string | null = source.kind === 'off' ? source.reason : null;
  let loading: Promise<void> | null = null;
  let ready = false;
  let started = false;
  let running: Promise<void> | null = null;
  let fetching: AbortController | null = null;
  let timer: unknown = null;
  let expiry: unknown = null;
  let disposed = false;
  /** The app is quitting: no check starts from now on. */
  let quiet = false;
  /** The save under way, until it ends. */
  let saving: Promise<void> | null = null;
  /** Whether this launch has begun a check: until it has, only an `early` checkIfDue brings the first one forward. */
  let begun = false;
  /** The checks in a row that failed, and when the last of them ended (uptime), which checkIfDue backs off from. */
  let failures = 0;
  let failedAt = 0;

  /** Each index's offered pictures by digest, made once the first picture of it is asked for (offeredPictures). */
  const covers = new WeakMap<CatalogueIndex, ReadonlyMap<string, CatalogueFile | null>>();
  /** Each index's previews files by digest, made once the first is asked for (previewsReleases). */
  const previews = new WeakMap<CatalogueIndex, ReadonlyMap<string, PreviewsRelease>>();

  /** Why there is no index to show, or null when there is one. */
  const missing = (): string | null =>
    unavailable ?? (shown ? null : lastCheck && !lastCheck.ok ? lastCheck.reason : 'The theme catalog has not been fetched yet.');

  /** Whether a check can fetch anything: only a launch that names a catalogue to fetch (a fixture is read once). */
  const canCheck = source.kind === 'remote';
  // Until this launch's first check has answered, a surface waiting on it is told so (#5151).
  const compute = (at: Date): ThemeCatalogueView => ({
    ...shownAt(at),
    canCheck,
    ...(lastCheck && !lastCheck.ok && lastCheck.unreachable ? { unreachable: true } : {}),
    ...(canCheck && lastCheck === null ? { unanswered: true } : {})
  });

  function shownAt(at: Date): ThemeCatalogueState & Pick<ThemeCatalogueView, 'index' | 'themes' | 'revoked' | 'featured' | 'ranked'> {
    const none = missing();
    if (none || !shown) return { state: 'unavailable', reason: none ?? '', index: null, themes: [], revoked: [], featured: [] };
    const { index } = shown.verified;
    const head = { sequence: index.sequence, issuedAt: index.issuedAt, expiresAt: index.expiresAt };
    // Its revocations apply whatever else it may be used for (#4997): an installed release they name is flagged.
    const revoked = index.revoked.map((r) => ({ ...r }));
    const problem = discoveryProblem(index, at);
    // Nothing is offered from it.
    if (problem && at.getTime() >= Date.parse(index.expiresAt))
      return { state: 'expired', reason: problem, index: head, themes: [], revoked, featured: [] };
    if (problem) return { state: 'unavailable', reason: problem, index: head, themes: [], revoked, featured: [] };
    const themes = catalogueEntries(index, app, at, loaded());
    // In SiteOrigin's order, whatever this app can offer of it: a picker passes over a design it doesn't show.
    const featured = (index.featured ?? []).map((f) => ({ ...f }));
    // Every theme it lists, in its order, with its rating (#5566): one this app can't install keeps its place for a
    // release of it installed already.
    const ranked = catalogueRanks(index);
    const checkedAt = shown.checkedAt;
    if (lastCheck?.ok) return { state: 'fresh', checkedAt, index: head, themes, revoked, featured, ranked };
    if (lastCheck) return { state: 'stale', checkedAt, reason: lastCheck.reason, index: head, themes, revoked, featured, ranked };
    // Not checked yet this launch: a copy confirmed within the last interval is as fresh as a check would make it.
    const age = at.getTime() - Date.parse(checkedAt);
    if (age >= 0 && age < intervalMs) return { state: 'fresh', checkedAt, index: head, themes, revoked, featured, ranked };
    return {
      state: 'stale',
      checkedAt,
      reason: `This is the copy of the theme catalog saved at ${minute(checkedAt)}. It has not been checked since.`,
      index: head,
      themes,
      revoked,
      featured,
      ranked
    };
  }

  /** Tell the editor the view as it is now, and wake again when the index shown expires. */
  function emit() {
    if (disposed || !ready) return;
    const at = now();
    if (expiry !== null) cancel(expiry);
    expiry = null;
    const ends = shown ? Date.parse(shown.verified.index.expiresAt) - at.getTime() : NaN;
    if (ends > 0)
      expiry = later(
        () => {
          expiry = null;
          emit();
        },
        Math.min(ends, MAX_TIMER_MS)
      );
    options.onChange?.(compute(at));
  }

  async function save() {
    if (!seen || disposed) return;
    const record: ThemeCatalogueCacheRecord = {
      seen,
      ...(shown
        ? {
            copy: {
              file: Buffer.from(shown.file).toString('base64'),
              url: shown.url,
              ...(shown.etag ? { etag: shown.etag } : {}),
              fetchedAt: shown.fetchedAt,
              checkedAt: shown.checkedAt
            }
          }
        : {})
    };
    const write = (async () => {
      try {
        await store.write(record);
        unsaved = false;
      } catch (e) {
        // Kept in memory, so this launch never goes back to the older copy on disk; the next check saves it again.
        log(`The theme catalog could not be saved: ${(e as Error).message}`);
      }
    })();
    saving = write;
    await write;
    if (saving === write) saving = null;
  }

  async function loadSaved() {
    const { record, problem } = await store.read();
    if (problem) log(`${problem} It is set aside: the next catalog that verifies replaces it.`);
    if (!record) return;
    seen = record.seen;
    const copy = record.copy;
    if (!copy) return;
    const file = Buffer.from(copy.file, 'base64');
    const v = verifyCatalogueIndex(file, { seen: record.seen, now: now(), keys: keys() });
    // Only the copy the history was saved with: another file, even a genuine one, is not that copy.
    if (!v.ok || v.seen.sequence !== record.seen.sequence || v.digest !== record.seen.digest) {
      log(`The saved theme catalog is set aside: ${v.ok ? 'it is not the index its history was saved with.' : v.reason}`);
      return;
    }
    shown = { verified: v, file, url: copy.url, etag: copy.etag, fetchedAt: copy.fetchedAt, checkedAt: copy.checkedAt };
    seen = v.seen;
  }

  async function loadFixture(dir: string) {
    let fixture: { file: Uint8Array; key: string };
    try {
      fixture = await readFixture(dir);
    } catch (e) {
      unavailable = `The theme catalog fixture could not be read: ${(e as Error).message}`;
      return;
    }
    const at = now();
    const v = verifyCatalogueIndex(fixture.file, { seen: null, now: at, keys: { [FIXTURE_KEY_ID]: fixture.key } });
    if (!v.ok) {
      unavailable = v.reason;
      return;
    }
    shown = { verified: v, file: fixture.file, url: `file:${dir}`, fetchedAt: iso(at), checkedAt: iso(at) };
    seen = v.seen;
    lastCheck = { ok: true };
  }

  function load(): Promise<void> {
    loading ??= (async () => {
      try {
        if (source.kind === 'remote') await loadSaved();
        else if (source.kind === 'fixture') await loadFixture(source.dir);
      } catch (e) {
        log(`The theme catalog could not be loaded: ${(e as Error).message}`);
      }
      ready = true;
    })();
    return loading;
  }

  const fail = (reason: string, unreachable = false) => {
    lastCheck = { ok: false, reason, unreachable };
    log(reason);
  };

  /** How a check ended, for checkIfDue's backoff: a failure in a row waits twice as long as the one before. */
  const ended = (ok: boolean) => {
    if (ok) failures = 0;
    else {
      failures++;
      failedAt = uptime();
    }
  };

  /** One check: fetch the index (with the ETag of the copy shown), verify it, keep it, and say what changed. */
  async function run(url: string): Promise<void> {
    if (unsaved) await save();
    if (disposed) return;
    const asked = shown && shown.url === url ? shown.etag : undefined;
    const controller = new AbortController();
    fetching = controller;
    let r: SafeFetchResult;
    try {
      r = await options.fetch(url, {
        maxBytes: CATALOGUE_INDEX_LIMITS.bytes,
        timeoutMs: CATALOGUE_FETCH_TIMEOUT_MS,
        signal: controller.signal,
        httpsOnly: true,
        // At the address asked only: an ETag means one version of one resource, and a redirect that moved to another
        // could answer a 304 for a version this app never had.
        redirects: 'refuse',
        statuses: 'any',
        accept: 'application/json',
        ...(asked ? { headers: { 'if-none-match': asked } } : {})
      });
    } finally {
      if (fetching === controller) fetching = null;
    }
    if (disposed) return;
    const at = now();
    if (!r.ok)
      fail(`The theme catalog could not be checked. ${r.message}`, ['network', 'timeout', 'not-found', 'unverifiable'].includes(r.code));
    else if (r.status === 304) {
      // A 304 carries the ETag its 200 would have (RFC 9110): one that names no version, or another, confirms nothing.
      if (!asked || !shown)
        fail('The theme catalog could not be checked. Its server answered that nothing had changed, though it was not asked.');
      else if (r.etag === undefined)
        fail('The theme catalog could not be checked. Its server answered that nothing had changed, without naming the version.');
      else if (!sameTag(r.etag, asked))
        fail('The theme catalog could not be checked. Its server answered that nothing had changed, for another version.');
      else {
        // Unchanged since the copy shown was fetched: confirmed, and its expiry is still its own.
        shown = { ...shown, checkedAt: iso(at) };
        lastCheck = { ok: true };
        unsaved = true;
        await save();
      }
    } else if (r.status !== 200 || !r.bytes) fail(`The theme catalog could not be checked. Its server answered ${r.status}.`);
    else {
      const v = verifyCatalogueIndex(r.bytes, { seen, now: at, keys: keys() });
      // A refused index changes nothing: the copy shown, its history and its ETag stay as they were.
      if (!v.ok) fail(v.reason);
      else {
        shown = { verified: v, file: r.bytes, url, ...(r.etag ? { etag: r.etag } : {}), fetchedAt: iso(at), checkedAt: iso(at) };
        seen = v.seen;
        lastCheck = { ok: true };
        unsaved = true;
        await save();
      }
    }
    emit();
  }

  const schedule = (ms: number) => {
    if (timer !== null) cancel(timer);
    timer = null;
    if (disposed || quiet || source.kind !== 'remote') return;
    timer = later(() => {
      timer = null;
      void check();
    }, ms);
  };

  async function check(): Promise<void> {
    if (disposed || source.kind !== 'remote') return;
    await load();
    if (disposed) return;
    if (running) return running;
    if (quiet) return;
    begun = true;
    const op = run(source.url)
      .then(
        () => ended(lastCheck?.ok === true),
        (e: unknown) => {
          // Said as any other failed check is, so the copy shown is no longer called fresh.
          fail(`The theme catalog check failed: ${(e as Error).message}`);
          ended(false);
          emit();
        }
      )
      .finally(() => {
        if (running === op) running = null;
        schedule(intervalMs);
      });
    running = op;
    return op;
  }

  /** Whether checkIfDue should check now: the last check that worked is old enough, and failures don't hold it back. */
  function due(early: boolean): boolean {
    // This launch's first check: Welcome's at once, a focus's not before launch has settled.
    if (!begun) return early;
    if (failures > 0 && uptime() - failedAt < Math.min(staleMs * 2 ** (failures - 1), intervalMs)) return false;
    // When it was last checked, not whether the copy counts as fresh: a clock moved back makes it due.
    const at = now().getTime();
    const checked = shown ? Date.parse(shown.checkedAt) : NaN;
    return !(Number.isFinite(checked) && at >= checked && at - checked < staleMs);
  }

  async function checkIfDue(options?: { early?: boolean }): Promise<void> {
    if (!started || disposed || quiet || source.kind !== 'remote') return;
    // The saved copy says when it was last checked.
    await load();
    if (disposed || quiet || running) return;
    if (!due(options?.early === true)) return;
    return check();
  }

  /**
   * The index pictures may be shown from now, once the saved copy has been read, or null. Whether it may be used is the
   * only part that moves with the clock: what it offers is worked out once per index.
   */
  async function usable(): Promise<CatalogueIndex | null> {
    await load();
    if (unavailable || !shown) return null;
    const { index } = shown.verified;
    return discoveryProblem(index, now()) ? null : index;
  }

  async function settled(): Promise<void> {
    while (running || saving) await (running ?? saving);
  }

  return {
    start() {
      if (started || disposed) return;
      started = true;
      void load().then(emit);
      schedule(firstCheckMs);
    },
    async view() {
      await load();
      return compute(now());
    },
    ready: load,
    release(want) {
      const none = missing();
      if (none || !shown || !ready) return { ok: false, code: 'no-catalog', reason: none ?? 'The theme catalog has not been read yet.' };
      const found = catalogueRelease(shown.verified.index, want, app, now());
      return found.ok ? { ok: true, release: found.release, name: found.theme.name } : found;
    },
    forPin(pin) {
      const none = missing();
      if (none || !shown || !ready) return { ok: false, code: 'no-catalog', reason: none ?? 'The theme catalog has not been read yet.' };
      return releaseForPin(shown.verified.index, pin, app, now());
    },
    check,
    checkIfDue,
    async offeredPicture(sha256) {
      const index = await usable();
      if (!index) return null;
      let found = covers.get(index);
      if (!found) covers.set(index, (found = offeredPictures(index, app)));
      return found.get(sha256) ?? null;
    },
    async offeredPreviews(sha256) {
      const index = await usable();
      if (!index) return null;
      let found = previews.get(index);
      if (!found) previews.set(index, (found = previewsReleases(index, app)));
      return found.get(sha256) ?? null;
    },
    installedChanged: () => emit(),
    busy: () => running !== null || saving !== null,
    settled,
    quiesce() {
      quiet = true;
      if (timer !== null) cancel(timer);
      timer = null;
      return settled();
    },
    resume() {
      if (!quiet || disposed) return;
      quiet = false;
      // A quit called off before this launch's first check: it is still due once launch has settled.
      if (started) schedule(begun ? intervalMs : firstCheckMs);
    },
    dispose() {
      disposed = true;
      if (timer !== null) cancel(timer);
      if (expiry !== null) cancel(expiry);
      timer = expiry = null;
      fetching?.abort();
      fetching = null;
    }
  };
}
