/**
 * `siteorigin theme fetch` (#5063): get the theme release a project pins from the theme catalogue, on a machine that
 * doesn't have it (CI, a fresh clone, a second computer), with or without SiteOrigin Builder installed.
 *
 * The project's theme lock names the release: its theme, version and manifest digest. That exact release is fetched,
 * listed or archived, unless SiteOrigin withdrew it; with `--newest`, the newest release the catalogue offers that the
 * pin takes (the pinned release, or a newer one) is fetched instead. Either way it goes through the app's own catalogue
 * install (packs/install-catalogue.ts): the index verified against the catalogue keys, the archive held to the size and
 * SHA-256 its record gives, then installed through the staged path, which must find the very release the record names,
 * signed by SiteOrigin. It lands in the folder the CLI reads themes from (themes.ts): the app's installed themes, or the
 * folder named with `--themes-dir`.
 *
 * The app's own folder is only added to, never changed under it: SiteOrigin Builder may be running with another release
 * of the theme open, and its own install queue and open-project guards don't reach this process. A release of the theme
 * already there is left to the app, or to a folder named with `--themes-dir`, where the fetch may replace it.
 *
 * The CLI keeps the history of the indexes it accepted (theme-catalogue-cache.ts), apart from the app's, so an older
 * index served again on a later run (a stale cache) can't bring back a release a newer one withdrew; the app's own saved
 * history for the same catalogue is a floor too.
 */
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { findTheme } from '@catalogue/index';
import { comparePackVersions, PACK_FORMAT, PACK_VERSION_RE } from '@catalogue/pack';
import type { ThemeInstallResult } from '@catalogue/theme-catalogue';
import { SCHEMA_VERSION } from '@shared/types';
import { safeFetch, type SafeFetch, type SafeFetchErrorCode } from '../safe-fetch';
import { installCatalogueRelease } from '../packs/install-catalogue';
import type { InstallResult } from '../packs/install-file';
import { packCode } from '../packs/loader';
import { createThemeCatalogue } from '../packs/theme-catalogue';
import { CATALOGUE_CACHE_FILE, fileCatalogueStore, type ThemeCatalogueStore } from '../packs/theme-catalogue-cache';
import { themeCatalogueSource, type ThemeCatalogueSource } from '../packs/theme-catalogue-source';
import { CliError, okEnvelope, type Envelope } from './envelope';
import { cliThemeProblem, readSnapshot } from './plan';
import { appUserData, cliThemesLoaded } from './themes';

/** The command's name, as the envelope names it. */
export const FETCH_COMMAND = 'theme.fetch';

/** A release of `id` the app set aside while it installs another (install-recovery.ts asideName). */
const ASIDE_OF = (id: string) => new RegExp(`^\\.old-${id}-[0-9a-f]{12}$`);

/** A fetch that failed for these could not reach the server at all: the computer is offline, or the server is down. */
const UNREACHABLE: ReadonlySet<SafeFetchErrorCode> = new Set(['network', 'not-found', 'timeout', 'unverifiable']);

export interface FetchThemeArgs {
  project: string;
  /** Fetch the newest release the catalogue offers that the pin takes, in place of the exact one. */
  newest: boolean;
}

export interface FetchThemeDeps {
  /** This CLI's version: a release must have been built for it. */
  version: string;
  env: NodeJS.ProcessEnv;
  /** Load the CLI's themes again (themes.ts loadCliThemes, as the command loaded them), to check what was fetched. */
  reload: () => Promise<void>;
  /** Where the catalogue is read from: the production catalogue, or the one SITEORIGIN_CATALOGUE_URL names. */
  source?: ThemeCatalogueSource;
  fetch?: SafeFetch;
  /** The catalogue keys an index may be signed with; the app's own unless given. */
  keys?: () => Readonly<Record<string, string>>;
  now?: () => Date;
  signal?: AbortSignal;
}

/** What `theme fetch` did. */
export interface FetchThemeResult {
  /** `fetched`: the release was downloaded and installed; `installed`: a release the project takes was already there. */
  status: 'fetched' | 'installed';
  theme: string;
  version: string;
  /** The manifest digest of the release now there, when the catalogue or the release says it. */
  digest: string | null;
  /** Whether the catalogue lists the release fetched as archived: kept only for the projects that pin it. */
  archived: boolean;
  /** The folder the release is in, when it is an installed one (not a release the app ships). */
  folder: string | null;
}

/**
 * Where the CLI reads the catalogue from: the production catalogue, or the one SITEORIGIN_CATALOGUE_URL names. The CLI
 * is never a test's automated launch, so it reads no fixture.
 */
export function cliCatalogueSource(env: NodeJS.ProcessEnv): ThemeCatalogueSource {
  return themeCatalogueSource(env, { packaged: true, automated: false });
}

/**
 * The CLI's saved catalogue history for the index at `url`, in a file of its own in the app's user data (one per
 * catalogue, so another catalogue's history never refuses this one's), written only by the CLI. The app's saved record
 * of the same catalogue is read as well, never written, and whichever has seen the newer index is the one read.
 */
export function cliCatalogueStore(userData: string, url: string): ThemeCatalogueStore {
  const key = createHash('sha256').update(url).digest('hex').slice(0, 16);
  const own = fileCatalogueStore(join(userData, `cli-theme-catalog-${key}.json`));
  const app = fileCatalogueStore(join(userData, CATALOGUE_CACHE_FILE));
  return {
    async read() {
      const mine = await own.read();
      const theirs = await app.read();
      // The app's record is another catalogue's history unless its copy came from this one.
      const other = theirs.record?.copy?.url === url ? theirs.record : null;
      if (other && (!mine.record || other.seen.sequence > mine.record.seen.sequence)) return { record: other };
      return mine;
    },
    async write(record) {
      await fs.mkdir(userData, { recursive: true });
      await own.write(record);
    }
  };
}

/** Run a catalogue check's network requests through `fetch`, noting how the last one that failed failed. */
function noting(fetch: SafeFetch): { fetch: SafeFetch; last: () => { code: SafeFetchErrorCode; message: string } | null } {
  let last: { code: SafeFetchErrorCode; message: string } | null = null;
  return {
    fetch: async (url, options) => {
      const r = await fetch(url, options);
      last = r.ok ? null : { code: r.code, message: r.message };
      return r;
    },
    last: () => last
  };
}

const offline = (what: string, message: string) =>
  new CliError(
    'OFFLINE',
    `${what} could not be reached: this computer may be offline. ${message} Connect to the internet and run the command again.`
  );

/** Fetch the theme release the project in `args.project` pins (the module's comment). */
export async function fetchPinnedTheme(args: FetchThemeArgs, deps: FetchThemeDeps): Promise<Envelope> {
  const dir = resolve(args.project);
  const { state } = await readSnapshot(dir);
  const loaded = cliThemesLoaded();
  if (!loaded) throw new CliError('INTERNAL', 'The themes the CLI checks projects with were not read.');
  const id = state.site.themeId;
  const lock = state.themeLock?.theme?.id === id ? state.themeLock.theme : undefined;
  const there = (): FetchThemeResult | null => {
    const pack = findTheme(id);
    if (!pack || cliThemeProblem(state)) return null;
    return {
      status: 'installed',
      theme: id,
      version: pack.version,
      digest: pack.digest ?? null,
      archived: false,
      folder: pack.source === 'user' ? join(loaded.installed, id) : null
    };
  };
  // Already here and taken by the pin: nothing to fetch, and nothing asked of the network, so a run offline still passes.
  const already = there();
  if (already && !args.newest) return okEnvelope(FETCH_COMMAND, already);
  if (!lock?.digest || typeof lock.version !== 'string' || !PACK_VERSION_RE.test(lock.version))
    throw new CliError(
      'THEME_UNAVAILABLE',
      `This project's theme lock (siteorigin/theme-lock.json) does not pin a release of the theme "${id}" by its version and digest, so there is no release to fetch for it. Open the project in SiteOrigin Builder with the theme installed, which records the release it uses.`,
      { paths: ['siteorigin/theme-lock.json'] }
    );
  const pin = { theme: id, version: lock.version, digest: lock.digest };

  const source = deps.source ?? cliCatalogueSource(deps.env);
  if (source.kind === 'off') throw new CliError('CATALOG_UNAVAILABLE', `The theme catalog can't be read. ${source.reason}`);
  if (source.kind !== 'remote') throw new CliError('CATALOG_UNAVAILABLE', 'The siteorigin CLI reads only a theme catalog on the web.');
  const net = noting(deps.fetch ?? safeFetch);
  const clock = deps.now ?? (() => new Date());
  const catalogue = createThemeCatalogue({
    source,
    fetch: net.fetch,
    store: cliCatalogueStore(appUserData(deps.env), source.url),
    app: { version: deps.version, format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION },
    loaded: () => ({ packs: loaded.packs, committed: loaded.committed }),
    ...(deps.keys ? { keys: deps.keys } : {}),
    now: clock,
    // One check and done: the next one a check schedules never runs.
    setTimeout: () => null,
    clearTimeout: () => undefined
  });
  // A signal stops the index's request too: disposing the catalogue aborts the fetch under way.
  const stop = () => catalogue.dispose();
  deps.signal?.addEventListener('abort', stop, { once: true });
  try {
    const started = clock().getTime();
    if (!deps.signal?.aborted) await catalogue.check();
    if (deps.signal?.aborted) throw new CliError('INTERNAL', 'Canceled: the theme was not installed.');
    const view = await catalogue.view();
    const failed = net.last();
    // Only a catalogue confirmed by this run's own check (a 200 that verified, or a 304 for the copy saved): a saved copy
    // may miss a release withdrawn since, and a check that failed part way leaves the saved copy's time as it was.
    const confirmed = view.state === 'fresh' && Date.parse(view.checkedAt) >= started;
    if (!confirmed || failed) {
      if (failed && UNREACHABLE.has(failed.code)) throw offline('The theme catalog', failed.message);
      const reason = view.state === 'fresh' ? `The theme catalog could not be checked. ${failed?.message ?? ''}` : view.reason;
      throw new CliError('CATALOG_UNAVAILABLE', reason.trim());
    }

    let want = pin;
    if (args.newest) {
      const entry = view.themes.find((t) => t.id === id);
      // Newest first: the first the pin takes is the newest it takes, and once one is older than the pin, so are the rest.
      const newest = entry?.releases.find(
        (r) => comparePackVersions(r.version, pin.version) > 0 || (r.version === pin.version && r.digest === pin.digest)
      );
      if (!newest) {
        // The pinned release withdrawn, with nothing to take its place: said as the withdrawal it is.
        const own = catalogue.release(pin);
        if (!own.ok && own.code === 'withdrawn')
          throw new CliError('THEME_WITHDRAWN', `${own.reason} The theme catalog offers no newer release of "${id}" for it.`);
        throw new CliError(
          'THEME_UNAVAILABLE',
          `The theme catalog offers no release of "${id}" that this project can use: it needs ${pin.version} or newer, built for this version of the siteorigin CLI.`
        );
      }
      // The release here is the newest, or newer still: nothing older is fetched in its place.
      const order = already ? comparePackVersions(already.version, newest.version) : -1;
      if (already && (order > 0 || (order === 0 && already.digest === newest.digest))) {
        // Kept only while the catalogue just checked has not withdrawn it.
        const local = already.digest ? catalogue.release({ theme: id, version: already.version, digest: already.digest }) : null;
        if (local && !local.ok && local.code === 'withdrawn')
          throw new CliError(
            'THEME_WITHDRAWN',
            `${local.reason} It is the release${already.folder ? ` in ${already.folder}` : ' here'}: remove it, then run the command again to fetch one this project can use.`
          );
        return okEnvelope(FETCH_COMMAND, already);
      }
      want = { theme: id, version: newest.version, digest: newest.digest };
    }

    const found = catalogue.release(want);
    if (!found.ok) {
      const instead = args.newest ? '' : ' Run the command again with --newest to fetch the newest release this project can use instead.';
      if (found.code === 'withdrawn') throw new CliError('THEME_WITHDRAWN', `${found.reason}${instead}`);
      if (found.code === 'not-current' || found.code === 'no-catalog') throw new CliError('CATALOG_UNAVAILABLE', found.reason);
      throw new CliError('THEME_UNAVAILABLE', `${found.reason}${instead}`);
    }

    const folder = join(loaded.installed, id);
    // The app's folder, however it was named (--themes-dir may name it too), is only added to: whatever is there under
    // the theme's ID, or set aside while the app installs a release of it, is the app's to replace.
    const real = (path: string) => fs.realpath(path).catch(() => resolve(path));
    const inApp = !loaded.named || (await real(loaded.installed)) === (await real(join(appUserData(deps.env), 'packs')));
    const taken = async (): Promise<string | null> => {
      if (!inApp) return null;
      // Looked up by its path, so a folder under another case on a volume that ignores case is found as the installer will.
      const there = await fs.lstat(folder).then(
        () => true,
        (e: NodeJS.ErrnoException) => e.code !== 'ENOENT'
      );
      // A folder that can't be read is never taken to be empty.
      const names = await fs.readdir(loaded.installed).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? [] : null));
      const aside = names === null || names.some((n) => ASIDE_OF(id).test(n.toLowerCase()));
      if (!there && !aside) return null;
      const pack = loaded.packs.find((p) => p.id === id && p.source === 'user');
      return `SiteOrigin Builder has ${pack ? `release ${pack.version} of "${id}"` : `a copy of "${id}"`} installed already, which the siteorigin CLI does not replace. Install ${want.version} in SiteOrigin Builder, or fetch it into a folder of its own with --themes-dir <folder>.`;
    };
    const before = await taken();
    if (before) throw new CliError('REFUSED', before);

    const done: ThemeInstallResult = await installCatalogueRelease(want, {
      catalogue,
      fetch: net.fetch,
      userDir: loaded.installed,
      reviewed: loaded.shipped,
      install: {
        committed: loaded.committed,
        // What stays reviewed once the installed release of `theme` is replaced: every other first-party release's code.
        reviewedWithout: (theme) =>
          new Set(loaded.packs.filter((p) => p.firstParty && !(p.source === 'user' && p.id === theme)).flatMap(packCode)),
        installedVersion: (theme) => loaded.packs.find((p) => p.id === theme && p.source === 'user')?.version,
        // Asked again just before the release goes in place: the app may have installed one meanwhile.
        whileQuiet: async (swap): Promise<InstallResult> => {
          const late = await taken();
          return late ? { ok: false, reason: 'in-use', message: late } : swap();
        }
      },
      signal: deps.signal
    });
    if (!done.ok) {
      if ('canceled' in done) throw new CliError('INTERNAL', 'Canceled: the theme was not installed.');
      const failed = net.last();
      if (done.reason === 'download' && failed && UNREACHABLE.has(failed.code)) throw offline('The theme’s download', failed.message);
      if (done.reason === 'withdrawn') throw new CliError('THEME_WITHDRAWN', done.message);
      if (done.reason === 'not-current' || done.reason === 'no-catalog') throw new CliError('CATALOG_UNAVAILABLE', done.message);
      if (done.reason === 'download' || done.reason === 'failed') throw new CliError('INTERNAL', done.message);
      throw new CliError('REFUSED', done.message);
    }

    // Read back as every other command will read it: the project's pin must take it now.
    await deps.reload();
    const now = there();
    if (!now)
      throw new CliError(
        'INTERNAL',
        `${done.name} ${done.version} was installed in ${dirname(folder)}, but the siteorigin CLI still can't use it for this project: ${cliThemeProblem(state) ?? 'it did not load.'}`
      );
    const result: FetchThemeResult = {
      status: 'fetched',
      theme: id,
      version: done.version,
      digest: want.digest,
      archived: found.release.status === 'archived',
      folder
    };
    return okEnvelope(FETCH_COMMAND, result);
  } finally {
    deps.signal?.removeEventListener('abort', stop);
    catalogue.dispose();
  }
}
