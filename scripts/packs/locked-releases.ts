/**
 * The theme releases from siteorigin/builder-themes committed here for development and tests, so this repository
 * builds, tests and packages without it: one for each pack BUNDLED_PACKS declares (src/catalogue/pack.ts), in
 * `resources/packs/<id>/` for a published theme and `resources/packs-dev/<id>/` for a development fixture. A published
 * theme's release is the one builder-themes published, signed (scripts/packs/published-release.ts): its archive's files
 * exactly, `pack.sig` included, so the tests run against the bytes people download. A development fixture is built from
 * the same builder-themes commit against this checkout's code, and never published.
 *
 * `resources/packs.lock.json` pins each release by version and digest (the SHA-256 of its `pack.json`, which lists the
 * hash of every other file in it and records its components checked to render the same without JavaScript) and names
 * the builder-themes commit they come from; a published release's pin also names the Builder commit it was built
 * against, the key that signed it and its archive's SHA-256. `npm run build:packs` refreshes them from a builder-themes
 * checkout and the release build's output, or checks them against the lock.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  BUNDLED_PACKS,
  PACK_ID_RE,
  STATIC_HTML_CHECK_KINDS,
  PACK_MANIFEST,
  type AuthoredPack,
  type StaticHtmlCheck,
  type StaticHtmlRow,
  type ThemePack
} from '@catalogue/pack';
import { sha256Hex } from '@shared/sha256';
import { kitSheetCases, own } from '@catalogue/kit-sheets';
import { COVER_VIEWPORTS, type CoverViewport } from '@catalogue/content';
import { codeAxisProps } from '@shared/variants';
import { loadPackDir, loadPacks } from '../../src/main/packs/loader';
import { PACK_SIGNATURE, checkPackSignature } from '../../src/main/packs/signing';
import { packManifestProblems, withoutCodeMarkers } from '../../src/main/codecheck';
import { packTokenProblems } from '../../src/main/packs/build';

/** The folders the committed releases live in: published themes and development fixtures, for a checkout alone (packaging copies neither). */
export const RELEASE_FOLDERS = ['resources/packs', 'resources/packs-dev'] as const;

/**
 * Foundation's components checked to render the same without JavaScript (#1754), by component ID. Their imports are
 * the generated runtime's links, images, icons and helpers, none of which needs scripts. `npm run build:packs` records
 * the SHA-256 of each one's code in the release's `pack.json` (staticHtmlRecord), and the generator passes exactly that code, under
 * whatever ID and name (src/generator/static-pages.ts): any edit to it, by the author or a theme update, leaves it
 * unchecked until it is looked at again (a refresh that changes checked code stops until told to accept it).
 */
const FOUNDATION_STATIC_HTML: Readonly<Record<string, StaticHtmlCheck>> = {
  'hero.centered': 'static',
  'hero.split': 'static',
  'hero.screenshot': 'static',
  'intro.page': 'static',
  'content.text': 'static',
  'content.media': 'static',
  'content.steps': 'static',
  'content.schedule': 'static',
  'features.grid': 'static',
  'features.bento': 'static',
  'features.alternating': 'static',
  'stats.row': 'static',
  'testimonials.grid': 'static',
  'team.grid': 'static',
  'cta.banner': 'static',
  'contact.details': 'static',
  'pricing.plans': 'static',
  'pricing.compare': 'static',
  'pricing.menu': 'static',
  // Its table is the runtime Table, which scrolls and pins its row headings by CSS alone.
  'data.table': 'static',
  'faq.list': 'static',
  'blog.featured': 'static',
  'blog.posts': 'static',
  'layout.section': 'static',
  'layout.split': 'static',
  'block.feature': 'static',
  'block.stat': 'static',
  'block.testimonial': 'static',
  'block.callout': 'static',
  'block.download': 'static',
  'block.facts': 'static',
  // The runtime Table it draws scrolls and pins its row headings by CSS alone, and its region needs no script to be reached.
  'block.table': 'static',
  // The browser's own audio player and transcript disclosure (#1945) need no script.
  'media.audio': 'static',
  'block.audio': 'static',
  'shell.footer': 'static',
  // Plain HTML everywhere but a sticky notice: its phone menu is the browser's own disclosure, closed on a page served
  // as plain HTML by HEADER_MENU_SCRIPT, and its submenus open under the pointer or focus (#2256).
  'shell.header': 'header',
  // Plain HTML while it wraps: only its script moves the Ticker and gives visitors its pause button (#3496).
  'logos.strip': 'ticker'
};

/**
 * Each bundled pack's components checked to render the same without JavaScript, by pack ID and then component ID; each
 * release's `pack.json` records their code. A bundled pack not named here has none: its pages are served as plain HTML only when
 * nothing on them is theme code, until its components are read and declared here.
 */
export const STATIC_HTML_CHECKS: Readonly<Record<string, Readonly<Record<string, StaticHtmlCheck>>>> = {
  foundation: FOUNDATION_STATIC_HTML,
  // The fixture ships Foundation's code under its own IDs.
  'foundation-alt': FOUNDATION_STATIC_HTML
};

/**
 * A committed release: its pack ID, whether it is a development fixture, the folder it is committed in, and its
 * components checked to render the same without JavaScript (by component ID; its `pack.json` records their code). A
 * shipped theme's release is the one builder-themes published, signed; a development fixture's is built here.
 */
export interface LockedRelease {
  id: string;
  devOnly: boolean;
  dir: (typeof RELEASE_FOLDERS)[number];
  staticHtml: Readonly<Record<string, StaticHtmlCheck>>;
}

/** The committed releases of these bundled packs, each in the folder its kind lives in, with its declared plain-HTML checks. */
export const lockedReleases = (
  packs: readonly { id: string; devOnly: boolean }[],
  checks: Readonly<Record<string, Readonly<Record<string, StaticHtmlCheck>>>> = STATIC_HTML_CHECKS
): readonly LockedRelease[] =>
  packs.map(({ id, devOnly }) => ({
    id,
    devOnly,
    dir: devOnly ? 'resources/packs-dev' : 'resources/packs',
    staticHtml: Object.hasOwn(checks, id) ? checks[id] : {}
  }));

/**
 * Each committed release, one per bundled pack, in BUNDLED_PACKS' order. Paths here are repository paths, written with
 * `/` on every platform for messages; `join` takes them as they are.
 */
export const LOCKED_RELEASES = lockedReleases(BUNDLED_PACKS);

export const LOCK_FILE = 'resources/packs.lock.json';

/** The environment variable naming a builder-themes checkout to build the locked releases from. */
export const CHECKOUT_ENV = 'SITEORIGIN_BUILDER_THEMES';

/** Where a published release came from: what its pin records beside its version and digest. */
export interface PublishedPin {
  /** The Builder commit builder-themes built it against (its pinned `builder/` submodule). */
  builderCommit: string;
  /** The ID of the trusted key that signed it (TRUSTED_PACK_KEYS). */
  keyId: string;
  /** The SHA-256 of its `.sopack`, as published. */
  archiveSha256: string;
}

export interface PackLock {
  /** The builder-themes commit the releases come from. */
  builderThemesCommit: string;
  /** Each release by pack ID; a shipped theme's, which builder-themes published, with where it came from. */
  packs: Record<string, { version: string; digest: string; release?: PublishedPin }>;
}

const SHA256 = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;

/** The lock as committed, checked for shape: exactly the locked releases, each with a version and a digest. */
export function readLock(root: string, releases: readonly LockedRelease[] = LOCKED_RELEASES): PackLock {
  const file = join(root, LOCK_FILE);
  if (!existsSync(file)) throw new Error(`${LOCK_FILE} is missing.`);
  const lock = JSON.parse(readFileSync(file, 'utf8')) as PackLock;
  if (typeof lock?.builderThemesCommit !== 'string' || !COMMIT.test(lock.builderThemesCommit))
    throw new Error(`${LOCK_FILE} names no builder-themes commit.`);
  const ids = Object.keys(lock.packs ?? {}).sort();
  const expected = releases.map((r) => r.id).sort();
  if (ids.length !== expected.length || ids.some((id, i) => id !== expected[i]))
    throw new Error(`${LOCK_FILE} must pin exactly ${expected.join(', ')} (it pins ${ids.join(', ') || 'nothing'}).`);
  for (const id of ids) {
    const p = lock.packs[id];
    if (typeof p?.version !== 'string' || !p.version || typeof p.digest !== 'string' || !SHA256.test(p.digest))
      throw new Error(`${LOCK_FILE}: ${id} needs a version and a SHA-256 digest.`);
    const devOnly = releases.find((r) => r.id === id)!.devOnly;
    if (devOnly && p.release !== undefined)
      throw new Error(`${LOCK_FILE}: ${id} is a development fixture, built here and never published, so it names no published release.`);
    if (!devOnly && !isPublishedPin(p.release))
      throw new Error(
        `${LOCK_FILE}: ${id} must name the published release it is (the Builder commit it was built against, the key that signed it and its archive's SHA-256). Refresh it from builder-themes' release build (CONTRIBUTING.md, "Theme releases").`
      );
  }
  return lock;
}

/** Whether a value is a published release's pin as the lock records it. */
export function isPublishedPin(value: unknown): value is PublishedPin {
  const { builderCommit, keyId, archiveSha256 } = (value && typeof value === 'object' ? value : {}) as Partial<PublishedPin>;
  return (
    typeof builderCommit === 'string' &&
    COMMIT.test(builderCommit) &&
    typeof keyId === 'string' &&
    keyId.length > 0 &&
    keyId.length <= 200 &&
    typeof archiveSha256 === 'string' &&
    SHA256.test(archiveSha256)
  );
}

/** Whether a value is a plain-HTML record as a release's `pack.json` holds it: rows of a check and two SHA-256 digests. */
function isStaticHtmlRecord(rows: unknown): rows is Record<string, StaticHtmlRow> {
  const row = (r: unknown) => {
    const { check, shipped, unmarked } = (r && typeof r === 'object' ? r : {}) as Partial<StaticHtmlRow>;
    return (
      STATIC_HTML_CHECK_KINDS.includes(check!) &&
      typeof shipped === 'string' &&
      SHA256.test(shipped) &&
      typeof unmarked === 'string' &&
      SHA256.test(unmarked)
    );
  };
  return !!rows && typeof rows === 'object' && !Array.isArray(rows) && Object.values(rows).every(row);
}

/** The lock, serialized as it is committed. */
export function lockJson(lock: PackLock, releases: readonly LockedRelease[] = LOCKED_RELEASES): string {
  const packs = Object.fromEntries(
    releases.map(({ id }) => {
      const { version, digest, release } = lock.packs[id];
      return [
        id,
        release
          ? {
              version,
              digest,
              release: { builderCommit: release.builderCommit, keyId: release.keyId, archiveSha256: release.archiveSha256 }
            }
          : { version, digest }
      ];
    })
  );
  return JSON.stringify({ builderThemesCommit: lock.builderThemesCommit, packs }, null, '\t') + '\n';
}

/**
 * A release's plain-HTML record: each component its locked release declares checked (LockedRelease.staticHtml), with
 * the SHA-256 of its code as the release ships it and without the editor's markers, in the order declared. A declared
 * component the release does not ship as code is a problem, never a row.
 */
export async function staticHtmlRecord(
  pack: ThemePack,
  declared: LockedRelease['staticHtml']
): Promise<{ record: Record<string, StaticHtmlRow>; problems: string[] }> {
  const record: Record<string, StaticHtmlRow> = {};
  const problems: string[] = [];
  for (const [componentId, check] of Object.entries(declared)) {
    const def = pack.components.find((c) => c.componentId === componentId);
    if (def?.kind !== 'code' || typeof def.source !== 'string') {
      problems.push(`${pack.id} ships no code component ${componentId}, which LOCKED_RELEASES checks for plain HTML.`);
      continue;
    }
    // The placement checks read Foundation's contracts: a header's notice and sticking and its phone menu's markup,
    // a logo strip's layout passed as `variant_layout`. Code with another contract can only be a `static` check.
    if (
      check === 'header' &&
      !(
        Object.hasOwn(def.properties, 'notice') &&
        Object.hasOwn(def.properties, 'sticky') &&
        HEADER_MARKUP.every((m) => m.test(markupOf(def.source!)))
      )
    ) {
      problems.push(
        `${pack.id}'s ${componentId} is not a header the plain-HTML header check reads (a notice, sticking, and the so-header markup HEADER_MENU_SCRIPT selects).`
      );
      continue;
    }
    if (check === 'ticker' && !tickerAxis(def)) {
      problems.push(
        `${pack.id}'s ${componentId} is not a strip the plain-HTML ticker check reads (a layout axis of wrap and ticker passed as variant_layout).`
      );
      continue;
    }
    record[componentId] = { check, shipped: sha256Hex(def.source), unmarked: sha256Hex(await withoutCodeMarkers(def.source)) };
  }
  return { record, problems };
}

/**
 * The checked components whose code or check a refresh changes, as `pack/component`: rows the committed release (by
 * pack ID, its plain-HTML record as committedStaticHtml reads it, or null when nothing proves it) records differently
 * from the staged ones. A theme with no committed release yet (not in `previous`), or a component
 * its release records no row for, is checked for the first time by its declaration. A release whose record does not
 * read gives no proof of what was checked, so each of its rows counts as changed.
 */
export function changedStaticHtml(
  previous: Readonly<Record<string, unknown>>,
  staged: Readonly<Record<string, Record<string, StaticHtmlRow>>>
): string[] {
  const out: string[] = [];
  for (const [packId, rows] of Object.entries(staged)) {
    if (!Object.hasOwn(previous, packId)) continue;
    const before = previous[packId];
    const known = isStaticHtmlRecord(before);
    for (const [id, row] of Object.entries(rows)) {
      if (!known) {
        out.push(`${packId}/${id}`);
        continue;
      }
      const was = Object.hasOwn(before, id) ? before[id] : undefined;
      if (was && (was.check !== row.check || was.shipped !== row.shipped || was.unmarked !== row.unmarked)) out.push(`${packId}/${id}`);
    }
  }
  return out;
}

/** The markup of Foundation's header that HEADER_MENU_SCRIPT (src/generator/static-pages.ts) selects. */
const HEADER_MARKUP = ['', '__menu', '__nav', '__notice', '__sub', '__search'].map(
  (part) => new RegExp(`["'\`\\s]so-header${part}["'\`\\s]`)
);
/** A component's markup: its source without its script and style blocks, where a class name can be only a selector. */
const markupOf = (source: string) => source.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, '');

/** Whether a component's layout is the Logo strip's: an axis of `wrap` and `ticker`, passed as `variant_layout` (tickerLayout). */
function tickerAxis(def: ThemePack['components'][number]): boolean {
  return codeAxisProps(def).some(
    ([axis, prop]) =>
      prop === 'variant_layout' &&
      Object.keys(def.variantAxes?.[axis]?.options ?? {})
        .sort()
        .join() === 'ticker,wrap'
  );
}

/**
 * How the plain-HTML record a release's `pack.json` holds (`recorded`) differs from the one its declared checks give
 * (`actual`, staticHtmlRecord), one line per component.
 */
export function staticHtmlDifferences(
  where: string,
  recorded: Record<string, StaticHtmlRow>,
  actual: Record<string, StaticHtmlRow>
): string[] {
  const out: string[] = [];
  const manifest = `${where}/${PACK_MANIFEST}`;
  for (const id of new Set([...Object.keys(actual), ...Object.keys(recorded)])) {
    const want = Object.hasOwn(recorded, id) ? recorded[id] : undefined;
    const got = Object.hasOwn(actual, id) ? actual[id] : undefined;
    if (!want) out.push(`${manifest} records no plain-HTML check of ${id}.`);
    else if (!got) out.push(`${manifest} records a plain-HTML check of ${id}, which STATIC_HTML_CHECKS does not declare.`);
    else if (want.check !== got.check)
      out.push(`${manifest} records ${id} as a ${want.check} check; STATIC_HTML_CHECKS declares ${got.check}.`);
    else if (want.shipped !== got.shipped || want.unmarked !== got.unmarked)
      out.push(`${where}'s ${id} is not the code ${manifest} records as checked for plain HTML.`);
  }
  return out;
}

/**
 * The thumbnails a release lacks: every component the Insert panel offers (all but the shell) needs one of its
 * defaults and one per option of each variant axis other than the default, every look a site kit's pages show in
 * New project needs one in each of the theme's style variations, and every page of every site kit needs a cover on
 * each of COVER_VIEWPORTS, as the pack build draws them.
 */
export function missingPreviews(pack: ThemePack): string[] {
  const out: string[] = [];
  for (const def of pack.components) {
    if (def.category === 'shell') continue;
    const p = pack.previews?.[def.componentId];
    if (!p?.default) out.push(def.componentId);
    for (const [axis, a] of Object.entries(def.variantAxes ?? {}))
      for (const option of Object.keys(a.options))
        if (option !== a.default && !own(own(p?.variants, axis), option)) out.push(`${def.componentId} ${axis}=${option}`);
  }
  for (const v of pack.styleVariations ?? [])
    for (const c of kitSheetCases(pack)) {
      const styled = own(pack.previews?.[c.componentId]?.variations, v.id);
      if (!(c.axis ? own(own(styled?.variants, c.axis), c.option!) : styled?.default))
        out.push(`${c.componentId}${c.axis ? ` ${c.axis}=${c.option}` : ''} in ${v.id}`);
    }
  for (const kit of pack.siteKits ?? [])
    for (const page of kit.pages)
      for (const viewport of Object.keys(COVER_VIEWPORTS) as CoverViewport[])
        if (!kit.covers?.some((c) => c.page === page.key && c.viewport === viewport))
          out.push(`the ${kit.id} kit's ${page.key} page on a ${viewport}`);
  return out;
}

/**
 * What is wrong with the committed releases under `root`: each must load as the app loads it, be the release the
 * lock pins (its ID, version and digest), sit where the app looks for it, carry every thumbnail, hold nothing its
 * pack.json doesn't list (the loader reads only what it lists, but packaging copies the whole folder) but, for a
 * published release, the `pack.sig` a key this app trusts made over it under the key ID its pin names, record in its
 * pack.json exactly the plain-HTML checks STATIC_HTML_CHECKS declares, of the code it ships, and have code that takes
 * exactly what its manifests declare and reads the theme's CSS variables as the theme contract allows (the loader
 * holds a bundled pack to that only when it is built).
 */
export async function committedReleaseProblems(root: string, releases: readonly LockedRelease[] = LOCKED_RELEASES): Promise<string[]> {
  let lock: PackLock;
  try {
    lock = readLock(root, releases);
  } catch (e) {
    return [(e as Error).message];
  }
  const problems: string[] = [];
  for (const r of releases) {
    const dir = join(root, r.dir, r.id);
    const where = `${r.dir}/${r.id}`;
    const loaded = await loadPackDir(dir, { dir: join(root, r.dir), source: 'bundled' }).catch((e: Error) => e);
    if (loaded instanceof Error) {
      problems.push(`${where} does not load: ${loaded.message}`);
      continue;
    }
    const { pack, files } = loaded;
    const want = lock.packs[r.id];
    const extra = readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => !e.isDirectory())
      .map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join('/'))
      .filter((rel) => rel !== PACK_MANIFEST && !files.has(rel) && !(want.release && rel === PACK_SIGNATURE))
      .sort();
    if (extra.length) problems.push(`${where} holds ${extra.join(', ')}, which its ${PACK_MANIFEST} does not list.`);
    if (want.release) problems.push(...signatureProblems(dir, where, want.release.keyId));
    if (pack.version !== want.version) problems.push(`${where} is version ${pack.version}; ${LOCK_FILE} pins ${want.version}.`);
    if (pack.digest !== want.digest) problems.push(`${where} has digest ${pack.digest}; ${LOCK_FILE} pins ${want.digest}.`);
    if (Boolean(pack.devOnly) !== r.devOnly) problems.push(`${where} ${r.devOnly ? 'must' : 'must not'} be a development fixture.`);
    const disagree = await packManifestProblems(pack.components);
    if (disagree.length) problems.push(`${where}: its code does not match its manifest. ${disagree.join(' ')}`);
    const reads = packTokenProblems(pack);
    if (reads.length) problems.push(`${where}: its code reads CSS variables the theme contract refuses. ${reads.join(' ')}`);
    const { record, problems: undeclared } = await staticHtmlRecord(pack, r.staticHtml);
    problems.push(...undeclared.map((p) => `${where}: ${p}`), ...staticHtmlDifferences(where, pack.staticHtml ?? {}, record));
    const missing = missingPreviews(pack);
    if (missing.length)
      problems.push(
        `${where} has no thumbnail or cover for ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ` and ${missing.length - 5} more` : ''}.`
      );
  }
  return problems;
}

/**
 * Why the release in `dir` is not signed, over its `pack.json`'s exact bytes, by a key this app trusts under `keyId`:
 * the bundled loader reads no signature, so a published release committed here is checked for one by this.
 */
function signatureProblems(dir: string, where: string, keyId: string): string[] {
  let manifest: Buffer;
  let sig: string;
  try {
    // A plain file, as it was unpacked: never a link to a signature somewhere else.
    if (!lstatSync(join(dir, PACK_SIGNATURE)).isFile()) throw new Error('not a file');
    manifest = readFileSync(join(dir, PACK_MANIFEST));
    sig = readFileSync(join(dir, PACK_SIGNATURE), 'utf8');
  } catch {
    return [`${where} has no ${PACK_SIGNATURE}: a published release is committed as it was signed.`];
  }
  const checked = checkPackSignature(manifest, sig);
  if (!checked.ok) return [`${where}: ${checked.reason}`];
  if (checked.keyId !== keyId) return [`${where} is signed with the key ${checked.keyId}; ${LOCK_FILE} names ${keyId}.`];
  return [];
}

/** This run's staging folder in each releases folder: the app skips folders named with a dot, and other runs leave it be. */
export const STAGING = `.staging-${process.pid}`;

/** A release built or unpacked and staged in `<dir>/STAGING/<id>`, loaded back as the app will load it. */
export interface StagedRelease {
  pack: ThemePack;
  digest: string;
  /** A published release's provenance, which its pin records: every shipped theme has one, no development fixture does. */
  release?: PublishedPin;
  /** What the build made, for the log. */
  line: string;
}

/**
 * Stage every locked release from builder-themes' bundled themes, then replace the committed releases and the lock.
 * `themes` must be exactly the packs BUNDLED_PACKS declares, each a development fixture or not as declared. `stage`
 * puts one in `<dir>/STAGING/<id>`, where `dir` is the absolute folder it goes in: a shipped theme's published release,
 * unpacked as it was signed and with its provenance (published-release.ts), or a development fixture built from the
 * checkout, recording in its `pack.json` the plain-HTML checks it is given (staticHtmlRecord). Nothing is replaced
 * until every release has staged and loaded with all its thumbnails and exactly its declared checks, and the lock is
 * written last, whole or not at all.
 *
 * A published release whose theme and version the lock already pinned to another published release's digest, in the
 * working tree or in any commit git has (publishedPinConflicts), is refused: one version of a theme is one release.
 *
 * A refresh that changes the code or check of a component the committed release records as checked
 * (changedStaticHtml) stops before replacing anything, unless each is named in `acceptedStaticHtml` as
 * `pack/component`: its code was looked at again.
 */
export async function refreshReleases(
  root: string,
  commit: string,
  themes: readonly AuthoredPack[],
  stage: (authored: AuthoredPack, dir: string, staticHtml: LockedRelease['staticHtml']) => Promise<StagedRelease>,
  releases: readonly LockedRelease[] = LOCKED_RELEASES,
  acceptedStaticHtml: ReadonlySet<string> = new Set()
): Promise<StagedRelease[]> {
  const ids = themes.map((t) => t.id);
  const expected = releases.map((r) => r.id);
  // Checked before anything is written: an ID names the folder a release is staged in and replaces.
  for (const list of [ids, expected]) {
    const bad = list.filter((id, i) => typeof id !== 'string' || !PACK_ID_RE.test(id) || list.indexOf(id) !== i);
    if (bad.length)
      throw new Error(
        `The bundled theme IDs ${bad.map((id) => JSON.stringify(id)).join(', ')} are not valid pack IDs, or are listed twice.`
      );
  }
  if ([...ids].sort().join() !== [...expected].sort().join())
    throw new Error(
      `builder-themes bundles ${ids.join(', ') || 'nothing'}; this repository locks ${expected.join(', ')}. Declare each bundled theme in BUNDLED_PACKS (src/catalogue/pack.ts), and build from a builder-themes commit whose BUNDLED_THEMES lists exactly those.`
    );
  // What the releases committed before this refresh record as checked, read before anything is staged or replaced.
  const previous = committedStaticHtml(root, releases);
  const staged: Array<StagedRelease & { dir: string }> = [];
  let changed: string[] = [];
  // Staging left by an earlier run that stopped (whose process ID this one now has) is not this run's.
  for (const folder of RELEASE_FOLDERS) rmSync(join(root, folder, STAGING), { recursive: true, force: true });
  try {
    for (const r of releases) {
      const authored = themes.find((t) => t.id === r.id)!;
      if (Boolean(authored.devOnly) !== r.devOnly)
        throw new Error(
          `builder-themes' ${r.id} ${r.devOnly ? 'must' : 'must not'} be a development fixture, as BUNDLED_PACKS declares it.`
        );
      const dir = join(root, r.dir);
      const s = await stage(authored, dir, r.staticHtml);
      staged.push({ ...s, dir });
      if (s.pack.id !== r.id) throw new Error(`builder-themes' ${r.id} built a release of ${s.pack.id}.`);
      if (r.devOnly && s.release)
        throw new Error(`${r.id} is a development fixture: it is built here, never taken from a published release.`);
      if (!r.devOnly && !isPublishedPin(s.release))
        throw new Error(`${r.id} ships, so its committed release must be the one builder-themes published, signed.`);
      const missing = missingPreviews(s.pack);
      if (missing.length) throw new Error(`The ${r.id} release has no thumbnail for ${missing.join(', ')}.`);
      // The release records exactly the checks declared for it, of the code it ships.
      const { record, problems } = await staticHtmlRecord(s.pack, r.staticHtml);
      problems.push(...staticHtmlDifferences(`${r.dir}/${STAGING}/${r.id}`, s.pack.staticHtml ?? {}, record));
      if (problems.length) throw new Error(problems.join(' '));
    }
    // Each loads alone; they must also load together, as the app loads them, before any is put in place.
    const together = await loadPacks(
      RELEASE_FOLDERS.map((folder) => ({ dir: join(root, folder, STAGING), source: 'bundled' as const })),
      releases.map((r) => r.id)
    );
    if (together.refused.length)
      throw new Error(
        `The bundled releases do not load together: ${together.refused.map((f) => `${f.packId ?? f.dir}: ${f.reason}`).join(' ')}`
      );
    const loadedIds = together.packs.map((p) => p.pack.id);
    if (loadedIds.join() !== expected.join())
      throw new Error(`The bundled releases load together as ${loadedIds.join(', ') || 'nothing'}, not as ${expected.join(', ')}.`);
    // One version of a published theme is one release: never a second digest under a version already pinned.
    const reused = publishedPinConflicts(
      root,
      staged.filter((s) => s.release).map((s) => ({ id: s.pack.id, version: s.pack.version, digest: s.digest }))
    );
    if (reused.length) throw new Error(`${reused.join(' ')} Publish it under a new version. Nothing was replaced.`);
    // Checked code that changed is looked at again before it counts: each changed component must be accepted by name.
    changed = changedStaticHtml(previous, Object.fromEntries(staged.map((s) => [s.pack.id, s.pack.staticHtml ?? {}])));
    const unaccepted = changed.filter((id) => !acceptedStaticHtml.has(id));
    if (unaccepted.length) {
      throw new Error(
        `The code or check of components checked to render the same without JavaScript changed: ${unaccepted.join(', ')}. Read each one's code again, then refresh with --accept-static-html=${changed.join(',')}, or take the ones that now need scripts out of STATIC_HTML_CHECKS (scripts/packs/locked-releases.ts). Nothing was replaced.`
      );
    }
  } catch (e) {
    for (const folder of RELEASE_FOLDERS) rmSync(join(root, folder, STAGING), { recursive: true, force: true });
    throw e;
  }
  // Every release built and loaded: only now is any replaced, and the lock last. Nothing is kept to roll back to: the
  // committed releases are in git, and a refresh that stops part way leaves releases that no longer match the lock,
  // which the next check reports with how to restore them.
  for (const s of staged) {
    rmSync(join(s.dir, s.pack.id), { recursive: true, force: true });
    renameSync(join(s.dir, STAGING, s.pack.id), join(s.dir, s.pack.id));
  }
  for (const folder of RELEASE_FOLDERS) rmSync(join(root, folder, STAGING), { recursive: true, force: true });
  const lock: PackLock = {
    builderThemesCommit: commit,
    packs: Object.fromEntries(
      staged.map((s) => [s.pack.id, { version: s.pack.version, digest: s.digest, ...(s.release ? { release: s.release } : {}) }])
    )
  };
  const lockFile = join(root, LOCK_FILE);
  writeFileSync(`${lockFile}.${process.pid}.tmp`, lockJson(lock, releases));
  renameSync(`${lockFile}.${process.pid}.tmp`, lockFile);
  if (changed.length) console.log(`Accepted changed code checked for plain HTML: ${changed.join(', ')}.`);
  return staged.map(({ dir: _dir, ...s }) => s);
}

/**
 * What each committed release under `root` records as checked for plain HTML (its `pack.json`'s staticHtml), by pack
 * ID, as proven by a pin: the release in the working tree when its `pack.json`'s bytes are the ones the working tree's
 * lock pins (a refresh already accepted, not yet committed), else the one committed in git with the lock committed
 * beside it, in either release folder. A release that neither lock pins and neither has a `pack.json` of is left out
 * (none is committed yet). Any other that no pin proves, or whose `pack.json` is not a manifest, is null: nothing proves
 * what was checked. A proven manifest that records no checks has none ({}).
 */
export function committedStaticHtml(
  root: string,
  releases: readonly LockedRelease[] = LOCKED_RELEASES
): Record<string, Record<string, StaticHtmlRow> | null> {
  const atHead = (path: string): Buffer | null => {
    try {
      // A release's pack.json is larger than the default buffer holds.
      return execFileSync('git', ['show', `HEAD:${path}`], {
        cwd: root,
        maxBuffer: 256 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore']
      });
    } catch {
      return null;
    }
  };
  const inTree = (path: string): Buffer | null => {
    try {
      return readFileSync(join(root, path));
    } catch {
      return null;
    }
  };
  const pinsOf = (bytes: Buffer | null): Record<string, unknown> => {
    try {
      const packs: unknown = bytes === null ? null : (JSON.parse(bytes.toString('utf8')) as { packs?: unknown })?.packs;
      return packs && typeof packs === 'object' && !Array.isArray(packs) ? (packs as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  };
  const pinned = { tree: pinsOf(inTree(LOCK_FILE)), head: pinsOf(atHead(LOCK_FILE)) };
  const pinOf = (lock: Record<string, unknown>, id: string): unknown => {
    const pin: unknown = Object.hasOwn(lock, id) ? lock[id] : undefined;
    return pin && typeof pin === 'object' ? (pin as { digest?: unknown }).digest : undefined;
  };
  const out: Record<string, Record<string, StaticHtmlRow> | null> = {};
  for (const r of releases) {
    // Wherever it was committed: a release that moved between the folders is the same release.
    const paths = [r.dir, ...RELEASE_FOLDERS.filter((f) => f !== r.dir)].map((dir) => `${dir}/${r.id}/${PACK_MANIFEST}`);
    const tree = paths.map(inTree).filter((b): b is Buffer => b !== null);
    const head = paths.map(atHead).filter((b): b is Buffer => b !== null);
    const want = [pinOf(pinned.tree, r.id), pinOf(pinned.head, r.id)];
    if (!tree.length && !head.length && want.every((p) => p === undefined)) continue;
    const text = tree.find((b) => sha256Bytes(b) === want[0]) ?? head.find((b) => sha256Bytes(b) === want[1]) ?? null;
    let record: Record<string, StaticHtmlRow> | null = null;
    try {
      const manifest: unknown = text === null ? null : JSON.parse(text.toString('utf8'));
      if (manifest && typeof manifest === 'object' && !Array.isArray(manifest)) {
        const rows = Object.hasOwn(manifest, 'staticHtml') ? (manifest as { staticHtml: unknown }).staticHtml : {};
        record = isStaticHtmlRecord(rows) ? rows : null;
      }
    } catch {
      record = null;
    }
    out[r.id] = record;
  }
  return out;
}

const sha256Bytes = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

/** A published release's pin seen before, and where: the working tree's lock, or a commit's. */
interface SeenPin {
  digest: string;
  where: string;
}

/**
 * Every published release's pin the lock has held, by `id@version`: in the working tree, then in every commit git has
 * of LOCK_FILE (every branch and tag, each commit's lock read whole). A pin without a published release's provenance
 * (a release built here before Foundation came from its published release) proves nothing published, and is left out.
 * A shallow clone lacks the history the check needs, and is refused; a folder outside git has only its working tree.
 */
export function publishedPinsSeen(root: string): Map<string, SeenPin[]> {
  const seen = new Map<string, SeenPin[]>();
  const add = (text: string, where: string) => {
    let packs: unknown;
    try {
      packs = (JSON.parse(text) as { packs?: unknown })?.packs;
    } catch {
      return;
    }
    if (!packs || typeof packs !== 'object' || Array.isArray(packs)) return;
    for (const [id, pin] of Object.entries(packs as Record<string, unknown>)) {
      const { version, digest, release } = (pin && typeof pin === 'object' ? pin : {}) as Partial<PackLock['packs'][string]>;
      if (typeof version !== 'string' || typeof digest !== 'string' || !SHA256.test(digest) || !isPublishedPin(release)) continue;
      const key = `${id}@${version}`;
      const list = seen.get(key) ?? [];
      if (!list.some((p) => p.digest === digest)) list.push({ digest, where });
      seen.set(key, list);
    }
  };
  try {
    add(readFileSync(join(root, LOCK_FILE), 'utf8'), `the working tree's ${LOCK_FILE}`);
  } catch {
    // No lock in the working tree yet.
  }
  const git = (args: string[], input?: string) =>
    execFileSync('git', args, { cwd: root, input, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
  let shallow: string;
  try {
    shallow = git(['rev-parse', '--is-shallow-repository']).trim();
  } catch (e) {
    // Outside git there is no history to read; any other failure (git missing, a checkout it refuses) stops the check.
    if (/not a git repository/i.test(String((e as { stderr?: unknown }).stderr ?? ''))) return seen;
    throw new Error(`The versions ${LOCK_FILE} pinned before could not be read from git: ${(e as Error).message}`);
  }
  if (shallow !== 'false')
    throw new Error(
      `This checkout is a shallow clone, so the versions ${LOCK_FILE} pinned before can't all be read. Fetch its whole history (git fetch --unshallow) and refresh again.`
    );
  // Every commit that changed it, merged side branches included: path simplification would skip a branch's lock.
  const commits = git(['rev-list', '--all', '--full-history', '--', LOCK_FILE]).split('\n').filter(Boolean);
  if (!commits.length) return seen;
  // Every commit's lock in one read: `<object> <type> <size>\n<content>\n`, or `<name> missing\n`.
  const out = execFileSync('git', ['cat-file', '--batch'], {
    cwd: root,
    input: commits.map((c) => `${c}:${LOCK_FILE}`).join('\n') + '\n',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe']
  });
  let at = 0;
  for (const commit of commits) {
    const eol = out.indexOf(0x0a, at);
    const header = out.subarray(at, eol).toString('utf8');
    at = eol + 1;
    const [, type, size] = header.split(' ');
    // A `missing` reply is its header alone; any object found is followed by its content, which is passed over whatever it is.
    if (type === 'missing' || size === undefined) continue;
    const length = Number(size);
    if (type === 'blob') add(out.subarray(at, at + length).toString('utf8'), `commit ${commit.slice(0, 12)}`);
    at += length + 1;
  }
  return seen;
}

/**
 * Why each published release (its ID, version and digest) is one the lock already pinned under another digest at the
 * same version (publishedPinsSeen). The same release again is no conflict.
 */
export function publishedPinConflicts(root: string, releases: readonly { id: string; version: string; digest: string }[]): string[] {
  if (!releases.length) return [];
  const seen = publishedPinsSeen(root);
  const out: string[] = [];
  for (const { id, version, digest } of releases) {
    const other = (seen.get(`${id}@${version}`) ?? []).find((p) => p.digest !== digest);
    if (other)
      out.push(
        `${id} ${version} is already pinned to the published release with digest ${other.digest} (${other.where}); this release of it has digest ${digest}.`
      );
  }
  return out;
}

/**
 * Take out of both release folders every pack the app no longer ships (a removed theme): both are packaged whole, and
 * the app loads whatever valid pack it finds in them. A locked release is kept only in its own folder, where it is
 * checked: a copy in the other would ship unchecked. Dot folders (a build's staging) are left be.
 */
export function removeUnshipped(root: string, releases: readonly LockedRelease[] = LOCKED_RELEASES): string[] {
  const removed: string[] = [];
  for (const folder of RELEASE_FOLDERS) {
    const dir = join(root, folder);
    if (!existsSync(dir)) continue;
    const shipped = new Set(releases.filter((r) => r.dir === folder).map((r) => r.id));
    for (const name of readdirSync(dir).sort())
      if (!name.startsWith('.') && !shipped.has(name)) {
        rmSync(join(dir, name), { recursive: true, force: true });
        removed.push(`${folder}/${name}`);
      }
  }
  return removed;
}

const isCheckout = (dir: string) => existsSync(join(dir, 'themes', 'bundled.ts'));

/** The first worktree git lists for this checkout, its main one; null outside git. */
function mainWorktree(root: string): string | null {
  try {
    const out = execFileSync('git', ['worktree', 'list', '--porcelain', '-z'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });
    const first = out.split('\0').find((l) => l.startsWith('worktree '));
    return first ? first.slice('worktree '.length) : null;
  } catch {
    return null;
  }
}

/**
 * The builder-themes checkout to build the locked releases from: the one the environment names, else a
 * `builder-themes` (or `BuilderThemes`) folder beside this checkout, or beside the main checkout when this is one of its worktrees.
 * Null when there is none. A checkout the environment names that is not one is an error, never a silent fallback.
 */
export function findCheckout(root: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const named = env[CHECKOUT_ENV]?.trim();
  if (named) {
    const dir = isAbsolute(named) ? named : resolve(root, named);
    if (!isCheckout(dir))
      throw new Error(`${CHECKOUT_ENV} names ${dir}, which is not a builder-themes checkout (it has no themes/bundled.ts).`);
    return dir;
  }
  const main = mainWorktree(root);
  for (const dir of ['builder-themes', 'BuilderThemes'].flatMap((name) => [
    join(root, '..', name),
    ...(main ? [join(dirname(main), name)] : [])
  ])) {
    if (isCheckout(dir)) return resolve(dir);
  }
  return null;
}
