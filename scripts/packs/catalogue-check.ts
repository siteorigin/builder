/**
 * Before an app release (docs/releasing.md): is each shipped theme's committed release the one the live catalogue
 * offers this version of the app, and does this version install it from there? `npm run build:packs --
 * --check-catalogue` runs it. The catalogue's signed index is fetched and verified as the app verifies it
 * (theme-catalogue.ts); the newest release of each theme it offers this app must be the one the lock pins, the same
 * manifest digest and archive; and that release is downloaded and installed into an empty themes folder through the
 * app's own catalogue install (install-catalogue.ts), which must leave exactly the committed files. It installs as an
 * app with no committed copy of the theme does (#5017): an app that still ships one uses that copy instead, and never
 * installs over it.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import type { AppCompatibility } from '@catalogue/catalogue-index';
import type { SafeFetch } from '../../src/main/safe-fetch';
import { installCatalogueRelease } from '../../src/main/packs/install-catalogue';
import { INSTALL_ORIGIN_FILE } from '../../src/main/packs/loader';
import { createThemeCatalogue } from '../../src/main/packs/theme-catalogue';
import { memoryCatalogueStore } from '../../src/main/packs/theme-catalogue-cache';
import type { ThemeCatalogueSource } from '../../src/main/packs/theme-catalogue-source';
import { LOCKED_RELEASES, LOCK_FILE, committedReleaseProblems, readLock, type LockedRelease } from './locked-releases';

export interface CatalogueCheckOptions {
  /** The catalogue to check against: the production one, unless another is named (themeCatalogueSource). */
  source: ThemeCatalogueSource;
  fetch: SafeFetch;
  /** The version of the app about to be released, with the pack format and schema it reads. */
  app: AppCompatibility;
  /** The catalogue keys its index may be signed with; the app's own unless given. */
  keys?: () => Readonly<Record<string, string>>;
  now?: () => Date;
}

/** Every file under `dir`, as paths relative to it with forward slashes, sorted. */
const filesUnder = (dir: string) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => !e.isDirectory())
    .map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join('/'))
    .sort();

/** Why the committed releases under `root` are not what the live catalogue offers this app and installs; none when they are. */
export async function catalogueCheckProblems(
  root: string,
  opts: CatalogueCheckOptions,
  releases: readonly LockedRelease[] = LOCKED_RELEASES
): Promise<string[]> {
  const committed = await committedReleaseProblems(root, releases);
  if (committed.length) return committed;
  if (opts.source.kind === 'off') return [`There is no theme catalog to check against: ${opts.source.reason}`];
  const lock = readLock(root, releases);
  const now = opts.now ?? (() => new Date());
  const catalogue = createThemeCatalogue({
    source: opts.source,
    fetch: opts.fetch,
    store: memoryCatalogueStore(),
    app: opts.app,
    loaded: () => ({ packs: [], committed: new Set() }),
    keys: opts.keys,
    now,
    setTimeout: () => null,
    clearTimeout: () => undefined
  });
  const problems: string[] = [];
  const themes = mkdtempSync(join(tmpdir(), 'so-catalogue-check-'));
  try {
    await catalogue.ready();
    await catalogue.check();
    const view = await catalogue.view();
    // Only an index fetched and verified now: a copy kept from before says nothing of what is published today.
    if (view.state !== 'fresh') return [`The theme catalog could not be checked now: ${view.reason}`];
    for (const r of releases.filter((x) => !x.devOnly)) {
      const pin = lock.packs[r.id];
      const label = `${r.id} ${pin.version}`;
      // The releases it offers this app, the newest first: the newest is the one a person installs.
      const newest = view.themes.find((t) => t.id === r.id)?.releases[0];
      if (!newest) {
        problems.push(`The theme catalog offers this version of the app no release of ${r.id}; ${LOCK_FILE} pins ${label}.`);
        continue;
      }
      if (newest.version !== pin.version || newest.digest !== pin.digest) {
        problems.push(
          `The theme catalog offers this version of the app ${r.id} ${newest.version} (digest ${newest.digest}), but the release committed here is ${label} (digest ${pin.digest}).`
        );
        continue;
      }
      const found = catalogue.release({ theme: r.id, version: pin.version, digest: pin.digest });
      if (!found.ok) {
        problems.push(`The theme catalog does not install ${label}: ${found.reason}`);
        continue;
      }
      if (found.release.archive.sha256 !== pin.release?.archiveSha256) {
        problems.push(`The theme catalog's ${label} is another archive (SHA-256 ${found.release.archive.sha256}) than ${LOCK_FILE} pins.`);
        continue;
      }
      const result = await installCatalogueRelease(
        { theme: r.id, version: pin.version, digest: pin.digest },
        { catalogue, fetch: opts.fetch, userDir: themes, reviewed: new Set() }
      );
      if (!result.ok) {
        problems.push(`This version of the app does not install ${label} from the theme catalog: ${result.message}`);
        continue;
      }
      // What the install leaves is what is committed, file for file, beside the note of where it came from.
      const installedDir = join(themes, r.id);
      const committedDir = join(root, r.dir, r.id);
      const installedFiles = filesUnder(installedDir).filter((f) => f !== INSTALL_ORIGIN_FILE);
      const committedFiles = filesUnder(committedDir);
      const differ =
        installedFiles.join('\n') !== committedFiles.join('\n')
          ? ['the files it holds']
          : committedFiles.filter((f) => !readFileSync(join(installedDir, f)).equals(readFileSync(join(committedDir, f))));
      if (differ.length)
        problems.push(
          `${label} as installed from the theme catalog is not the release committed in ${r.dir}/${r.id}: ${differ.slice(0, 5).join(', ')} differ.`
        );
    }
  } finally {
    catalogue.dispose();
    rmSync(themes, { recursive: true, force: true });
  }
  return problems;
}
