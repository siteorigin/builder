/**
 * Put the theme releases the app loads in place: `resources/packs/<id>/` for shipped packs, `resources/packs-dev/<id>/`
 * for development fixtures. Each release is staged, loaded back through the app's own loader, and only then put in
 * place.
 *
 * The bundled themes (BUNDLED_PACKS in src/catalogue/pack.ts: Foundation and its development fixture, foundation-alt,
 * and any other declared there) are authored in siteorigin/builder-themes (private) and committed here, pinned by
 * `resources/packs.lock.json` (scripts/packs/locked-releases.ts). A shipped theme's committed release is the one
 * builder-themes published (scripts/packs/published-release.ts): the signed `.sopack` its release build made, against
 * its pinned Builder, unpacked as it was signed, so the tests run against what people download. A development fixture
 * is never published: it is built from the builder-themes checkout against this checkout's own code. A refresh takes
 * both from one builder-themes commit, the one the release was built from: the checkout (named by
 * SITEORIGIN_BUILDER_THEMES, or a `builder-themes` folder beside this checkout or the main one) must be at it.
 * Without a checkout, or with `--committed`, the committed releases are checked against the lock. Either way, a release
 * of a pack the app no longer ships (a removed theme) is taken out of both folders.
 *
 * Each release's `pack.json` also records the code of the components STATIC_HTML_CHECKS declares checked to render
 * the same without JavaScript (staticHtml), which the generator reads from the loaded release to serve pages as plain
 * HTML. builder-themes writes it into a published release, and a refresh into a fixture it builds; a refresh holds
 * both to the declaration, and stops before replacing anything when the code of a component the committed release
 * records as checked changed: look at that code again, then refresh accepting each by name (or take the component out
 * of STATIC_HTML_CHECKS).
 *
 *   npm run build:packs -- --release-dir=<dir>
 *                                         refresh from builder-themes: <dir> is its release build's output (the
 *                                         Sopack workflow's `sopack-release` artifact, downloaded)
 *   npm run build:packs                   check the committed releases (with a checkout beside this one, it says how
 *                                         to refresh instead)
 *   npm run build:packs -- --committed    never refresh: check the committed releases (dev, build, packaging)
 *   npm run build:packs -- --check-catalogue [--catalogue-url=<url>]
 *                                         before an app release (docs/releasing.md): check the committed releases,
 *                                         then that the live catalogue (the production one unless named) offers this
 *                                         version of the app exactly the shipped ones, and that it installs them from
 *                                         there (packs/catalogue-check.ts)
 *   npm run build:packs -- --release-dir=<dir> --accept-static-html=foundation/hero.split
 *                                         refresh, taking that checked component's changed code as looked at again
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PACK_FORMAT, type AuthoredPack } from '@catalogue/pack';
import { SCHEMA_VERSION } from '@shared/types';
import { buildPack, buildPackMedia, packKitProblems, packTokenProblems, writeRelease } from '../src/main/packs/build';
import { loadPackDir } from '../src/main/packs/loader';
import { renderPreviews } from './packs/previews';
import { stagePublishedRelease } from './packs/published-release';
import { catalogueCheckProblems } from './packs/catalogue-check';
import { safeFetch } from '../src/main/safe-fetch';
import { CATALOGUE_ENV, themeCatalogueSource } from '../src/main/packs/theme-catalogue-source';
import { packManifestProblems } from '../src/main/codecheck';
import {
  LOCKED_RELEASES,
  LOCK_FILE,
  STAGING,
  committedReleaseProblems,
  findCheckout,
  refreshReleases,
  removeUnshipped,
  staticHtmlRecord,
  type LockedRelease,
  type StagedRelease
} from './packs/locked-releases';

const root = process.cwd();
const args = process.argv.slice(2);
// Every flag takes its value after `=`: one spelled otherwise is refused, never taken for a check instead of a refresh.
const unknown = args.filter(
  (a) => a !== '--' && a !== '--committed' && a !== '--check-catalogue' && !/^--(release-dir|accept-static-html|catalogue-url)=/.test(a)
);
if (unknown.length)
  throw new Error(
    `build:packs does not take ${unknown.join(' ')}. It takes --committed, --release-dir=<dir>, --accept-static-html=<pack/component>, and --check-catalogue with an optional --catalogue-url=<url>.`
  );
const committed = args.includes('--committed');
/** builder-themes' release build output, which a shipped theme's release is taken from (`--release-dir=<dir>`). */
const releaseDirs = args.filter((a) => a.startsWith('--release-dir=')).map((a) => a.slice('--release-dir='.length).trim());
if (releaseDirs.length > 1 || releaseDirs.some((d) => !d)) throw new Error('Name one release build output with --release-dir=<dir>.');
const releaseDir = releaseDirs.length ? resolve(releaseDirs[0]) : null;
if (committed && releaseDir) throw new Error('--committed checks the committed releases; --release-dir refreshes them. Give one.');
/** Changed checked components taken as looked at again, as `pack/component` (`--accept-static-html=a/b,c/d`, repeatable). */
const acceptedStaticHtml = new Set(
  args
    .filter((a) => a.startsWith('--accept-static-html='))
    .flatMap((a) =>
      a
        .slice('--accept-static-html='.length)
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
    )
);
const started = Date.now();
const ids = LOCKED_RELEASES.map((r) => r.id).join(', ');

/**
 * A release built into a staging folder in `dir`, the folder it goes in, recording `declared` as its components checked
 * to render the same without JavaScript, loaded back as the app will load it.
 */
async function stage(authored: AuthoredPack, fontRoot: string, dir: string, declared: LockedRelease['staticHtml']): Promise<StagedRelease> {
  const built = buildPack(authored, fontRoot);
  // Every kit names the kinds of site it is for, which New project and the catalogue show kits by.
  const unsorted = packKitProblems(built.pack);
  if (unsorted.length) throw new Error(`The ${built.pack.id} pack has site kits without a site type:\n${unsorted.join('\n')}`);
  // The theme's sample pictures, made into the WebP files the release ships.
  const { media, bytes: mediaBytes } = await buildPackMedia(authored);
  const { record, problems } = await staticHtmlRecord(built.pack, declared);
  if (problems.length) throw new Error(problems.join(' '));
  const pack = { ...built.pack, ...(media.length ? { media } : {}), ...(Object.keys(record).length ? { staticHtml: record } : {}) };
  const files = built.files;
  // Each code component takes exactly the properties its manifest declares, with the defaults it declares.
  const disagree = await packManifestProblems(pack.components);
  if (disagree.length) throw new Error(`The ${pack.id} pack's code does not match its manifest. ${disagree.join(' ')}`);
  const unknown = packTokenProblems(pack);
  if (unknown.length) throw new Error(`The ${pack.id} pack's code reads CSS variables the theme contract refuses:\n${unknown.join('\n')}`);
  // A committed release ships in every package, so it always carries its thumbnails and its kits' covers.
  const { previews, siteKits, bytes, drawn, covers } = await renderPreviews(pack, files, join(root, '.tmp', 'pack-previews'), {
    require: true,
    media: mediaBytes
  });
  // Named after the pack, as the loader requires, inside a folder the app skips.
  const staged = join(dir, STAGING, pack.id);
  const digest = writeRelease(staged, { ...pack, previews, siteKits }, files, new Map([...bytes, ...mediaBytes]));
  // The release must load exactly as the app will load it, or it is not put in place.
  const loaded = await loadPackDir(staged, { dir, source: 'bundled' }).catch((e: Error) => {
    rmSync(staged, { recursive: true, force: true });
    throw new Error(`The ${pack.id} release does not load: ${e.message}`);
  });
  return {
    pack: loaded.pack,
    digest,
    line: `${pack.id} ${pack.version}: ${files.size} font files, ${bytes.size - covers.count} previews (${drawn} drawn), ${covers.count} covers weighing ${(covers.bytes / 1024).toFixed(0)} KB (${covers.drawn} drawn), ${mediaBytes.size} sample pictures, digest ${digest.slice(0, 12)}`
  };
}

const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/**
 * Take the shipped themes' published releases from `releases` (builder-themes' release build output) and build the
 * development fixtures from a builder-themes checkout at the commit they were built from, then replace the committed
 * releases and the lock.
 */
async function refresh(checkout: string, releases: string): Promise<void> {
  let commit: string;
  try {
    // The lock names the commit the releases came from, so they must come from exactly that commit, of that checkout
    // (not of a repository it happens to sit inside).
    if (realpathSync(git(checkout, 'rev-parse', '--show-toplevel')) !== realpathSync(checkout))
      throw new Error(`${checkout} is not the top of a git checkout: ${LOCK_FILE} records the commit the releases are built from.`);
    if (git(checkout, 'status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none'))
      throw new Error(
        `${checkout} has uncommitted changes. Commit them first: ${LOCK_FILE} records the commit the releases are built from.`
      );
    commit = git(checkout, 'rev-parse', 'HEAD');
  } catch (e) {
    throw new Error(`builder-themes at ${checkout}: ${(e as Error).message}`);
  }
  if (!existsSync(join(checkout, 'node_modules')))
    throw new Error(`builder-themes at ${checkout} has no dependencies installed (its fonts come from them). Run npm ci there.`);
  console.log(`Refreshing ${ids} from builder-themes at ${checkout} (${commit.slice(0, 12)}) and its release build in ${releases}.`);
  // Its bundled themes import this checkout's DSL and types through this run's path aliases, so they build against
  // this code. Only the bundled list is read: the repository's private themes are never built into this one.
  const { BUNDLED_THEMES } = (await import(pathToFileURL(join(checkout, 'themes', 'bundled.ts')).href)) as {
    BUNDLED_THEMES: AuthoredPack[];
  };
  const staged = await refreshReleases(
    root,
    commit,
    BUNDLED_THEMES,
    (authored, dir, declared) =>
      authored.devOnly ? stage(authored, checkout, dir, declared) : stagePublishedRelease(releases, authored.id, dir, commit),
    LOCKED_RELEASES,
    acceptedStaticHtml
  );
  for (const s of staged) console.log(s.line);
  console.log(`Refreshed the committed releases and ${LOCK_FILE}: commit them together.`);
}

if (!args.includes('--check-catalogue') && args.some((a) => a.startsWith('--catalogue-url=')))
  throw new Error('--catalogue-url names the catalogue --check-catalogue checks: give it with --check-catalogue.');
if (args.includes('--check-catalogue')) {
  if (committed || releaseDir)
    throw new Error('--check-catalogue checks the committed releases against the live catalogue: give it alone.');
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
  // The production catalogue a packaged app reads, unless another is named here: never one a shell's
  // SITEORIGIN_CATALOGUE_URL names, which a person's packaged app would not read.
  const named = args.find((a) => a.startsWith('--catalogue-url='))?.slice('--catalogue-url='.length);
  const source = themeCatalogueSource(named ? { [CATALOGUE_ENV.url]: named } : {}, { packaged: true, automated: false });
  console.log(`Checking ${ids} against ${source.kind === 'remote' ? source.url : 'the theme catalog'}, for SiteOrigin Builder ${version}.`);
  const problems = await catalogueCheckProblems(root, {
    source,
    fetch: safeFetch,
    app: { version, format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION }
  });
  if (problems.length) {
    console.error(
      `The committed theme releases are not the ones the live catalogue offers and installs:\n${problems.map((p) => `  - ${p}`).join('\n')}`
    );
    process.exit(1);
  }
  console.log(`The live catalogue offers SiteOrigin Builder ${version} exactly the committed releases, and it installs them.`);
  process.exit(0);
}

const checkout = committed ? null : findCheckout(root);
if (releaseDir && !checkout)
  throw new Error(
    `--release-dir needs a builder-themes checkout at the commit the release was built from, to build the development fixtures: name it with SITEORIGIN_BUILDER_THEMES, or put it beside this checkout.`
  );
if (checkout && releaseDir) await refresh(checkout, releaseDir);
else {
  if (checkout)
    console.log(
      `A builder-themes checkout is at ${checkout}. A shipped theme's committed release is the one builder-themes published, so a refresh needs its release build's output: download the Sopack workflow's production run (gh run download <run> -R siteorigin/builder-themes -n sopack-release -D <dir>), check out the commit it was built from, and run npm run build:packs -- --release-dir=<dir>. Checking the committed releases instead.`
    );
  const problems = await committedReleaseProblems(root);
  if (problems.length) {
    const releases = LOCKED_RELEASES.map((r) => `${r.dir}/${r.id}`).join(' ');
    console.error(`The committed theme releases do not match ${LOCK_FILE}:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    console.error(
      `Restore them (git checkout -- ${releases} ${LOCK_FILE} && git clean -fdx -- ${releases}), or rebuild them from a builder-themes checkout (CONTRIBUTING.md, "Theme releases").`
    );
    process.exit(1);
  }
  console.log(`${ids}: the committed releases match ${LOCK_FILE}.`);
}

for (const folder of removeUnshipped(root)) console.log(`Removed ${folder}, a release of a pack the app no longer ships.`);
console.log(`Theme packs ready in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
