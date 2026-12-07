/**
 * The theme releases built from siteorigin/builder-themes (private) and committed here, so this public repository
 * builds, tests and packages without it: one for each pack BUNDLED_PACKS declares (src/catalogue/pack.ts), in
 * `resources/packs/<id>/` for a shipped theme and `resources/packs-dev/<id>/` for a development fixture.
 * `resources/packs.lock.json` pins each release by version and digest (the SHA-256 of its `pack.json`, which lists the
 * hash of every other file in it) and names the builder-themes commit they were built from. `npm run build:packs`
 * refreshes them from a builder-themes checkout, or checks them against the lock when there is none.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  BUNDLED_PACKS,
  PACK_ID_RE,
  PACK_MANIFEST,
  type AuthoredPack,
  type StaticHtmlCheck,
  type StaticHtmlRow,
  type ThemePack
} from '@catalogue/pack';
import { sha256Hex } from '@shared/sha256';
import { kitSheetCases, own } from '@catalogue/kit-sheets';
import { codeAxisProps } from '@shared/variants';
import { loadPackDir, loadPacks } from '../../src/main/packs/loader';
import { packManifestProblems, withoutCodeMarkers } from '../../src/main/codecheck';
import { packTokenProblems } from '../../src/main/packs/build';

/** The folders the committed releases live in: shipped themes, which packaging copies whole, and development fixtures, which never ship. */
export const RELEASE_FOLDERS = ['resources/packs', 'resources/packs-dev'] as const;

/**
 * Foundation's components checked to render the same without JavaScript (#1754), by component ID. Their imports are
 * the generated runtime's links, images, icons and helpers, none of which needs scripts. `npm run build:packs` records
 * the SHA-256 of each one's code in the lock (staticHtmlRecord), and the generator passes exactly that code, under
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
 * Each bundled pack's components checked to render the same without JavaScript, by pack ID and then component ID; the
 * lock records their code. A bundled pack not named here has none: its pages are served as plain HTML only when
 * nothing on them is theme code, until its components are read and declared here.
 */
export const STATIC_HTML_CHECKS: Readonly<Record<string, Readonly<Record<string, StaticHtmlCheck>>>> = {
  foundation: FOUNDATION_STATIC_HTML,
  // The fixture ships Foundation's code under its own IDs.
  'foundation-alt': FOUNDATION_STATIC_HTML
};

/**
 * A committed release: its pack ID, whether it is a development fixture, the folder it is committed in, and its
 * components checked to render the same without JavaScript (by component ID; the lock records their code).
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

export interface PackLock {
  /** The builder-themes commit the releases were built from. */
  builderThemesCommit: string;
  packs: Record<string, { version: string; digest: string; staticHtml: Record<string, StaticHtmlRow> }>;
}

const SHA256 = /^[0-9a-f]{64}$/;
const CHECKS: readonly StaticHtmlCheck[] = ['static', 'header', 'ticker'];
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
    if (!isStaticHtmlRecord(p.staticHtml))
      throw new Error(`${LOCK_FILE}: ${id} needs a plain-HTML record (staticHtml), each row a check and two SHA-256 digests.`);
  }
  return lock;
}

/** Whether a value is a plain-HTML record as the lock writes it: rows of a check and two SHA-256 digests. */
function isStaticHtmlRecord(rows: unknown): rows is Record<string, StaticHtmlRow> {
  const row = (r: unknown) => {
    const { check, shipped, unmarked } = (r && typeof r === 'object' ? r : {}) as Partial<StaticHtmlRow>;
    return (
      CHECKS.includes(check!) &&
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
      const { version, digest, staticHtml } = lock.packs[id];
      const rows = Object.fromEntries(
        Object.entries(staticHtml).map(([componentId, r]) => [componentId, { check: r.check, shipped: r.shipped, unmarked: r.unmarked }])
      );
      return [id, { version, digest, staticHtml: rows }];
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
 * The checked components whose code or check a refresh changes, as `pack/component`: rows the lock as it was (parsed,
 * or null when it does not read) records differently from the staged ones. A theme with no committed release yet
 * (not in `shipped`) that the lock does not pin, or a component it records no row for, is checked for the first time by
 * its declaration. A theme with a release whose record the lock does not hold, or a lock that does not read, gives no
 * proof of what was checked, so each of its rows counts as changed.
 */
export function changedStaticHtml(
  previous: unknown,
  staged: Readonly<Record<string, Record<string, StaticHtmlRow>>>,
  shipped: ReadonlySet<string>
): string[] {
  const packs: unknown = previous && typeof previous === 'object' ? (previous as { packs?: unknown }).packs : undefined;
  const readable = !!packs && typeof packs === 'object' && !Array.isArray(packs);
  const out: string[] = [];
  for (const [packId, rows] of Object.entries(staged)) {
    // A theme new to this checkout (no release committed yet) is checked by its declaration; one with a release must
    // have its record in the lock, whatever packs the lock pins.
    if (readable && !shipped.has(packId) && !Object.hasOwn(packs, packId)) continue;
    const pinned: unknown = readable ? (packs as Record<string, unknown>)[packId] : undefined;
    const before = pinned && typeof pinned === 'object' ? (pinned as { staticHtml?: unknown }).staticHtml : undefined;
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

/** How a recorded plain-HTML record differs from the one a release gives, one line per component. */
export function staticHtmlDifferences(
  where: string,
  recorded: Record<string, StaticHtmlRow>,
  actual: Record<string, StaticHtmlRow>
): string[] {
  const out: string[] = [];
  for (const id of new Set([...Object.keys(actual), ...Object.keys(recorded)])) {
    const want = Object.hasOwn(recorded, id) ? recorded[id] : undefined;
    const got = Object.hasOwn(actual, id) ? actual[id] : undefined;
    if (!want) out.push(`${LOCK_FILE} records no plain-HTML check of ${where}'s ${id}.`);
    else if (!got) out.push(`${LOCK_FILE} records a plain-HTML check of ${where}'s ${id}, which LOCKED_RELEASES does not declare.`);
    else if (want.check !== got.check)
      out.push(`${LOCK_FILE} records ${where}'s ${id} as a ${want.check} check; LOCKED_RELEASES declares ${got.check}.`);
    else if (want.shipped !== got.shipped || want.unmarked !== got.unmarked)
      out.push(`${where}'s ${id} is not the code ${LOCK_FILE} records as checked for plain HTML.`);
  }
  return out;
}

/**
 * The thumbnails a release lacks: every component the Insert panel offers (all but the shell) needs one of its
 * defaults and one per option of each variant axis other than the default, and every look a site kit's pages show in
 * New project needs one in each of the theme's style variations, as the pack build draws them.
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
  return out;
}

/**
 * What is wrong with the committed releases under `root`: each must load as the app loads it, be the release the
 * lock pins (its ID, version and digest), sit where the app looks for it, carry every thumbnail, hold nothing its
 * pack.json doesn't list (the loader reads only what it lists, but packaging copies the whole folder), and have code
 * that takes exactly what its manifests declare and reads the theme's CSS variables as the theme contract allows (the loader holds a bundled pack to that only when it is built).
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
    const extra = readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => !e.isDirectory())
      .map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join('/'))
      .filter((rel) => rel !== PACK_MANIFEST && !files.has(rel))
      .sort();
    if (extra.length) problems.push(`${where} holds ${extra.join(', ')}, which its ${PACK_MANIFEST} does not list.`);
    const want = lock.packs[r.id];
    if (pack.version !== want.version) problems.push(`${where} is version ${pack.version}; ${LOCK_FILE} pins ${want.version}.`);
    if (pack.digest !== want.digest) problems.push(`${where} has digest ${pack.digest}; ${LOCK_FILE} pins ${want.digest}.`);
    if (Boolean(pack.devOnly) !== r.devOnly) problems.push(`${where} ${r.devOnly ? 'must' : 'must not'} be a development fixture.`);
    const disagree = await packManifestProblems(pack.components);
    if (disagree.length) problems.push(`${where}: its code does not match its manifest. ${disagree.join(' ')}`);
    const reads = packTokenProblems(pack);
    if (reads.length) problems.push(`${where}: its code reads CSS variables the theme contract refuses. ${reads.join(' ')}`);
    const { record, problems: undeclared } = await staticHtmlRecord(pack, r.staticHtml);
    problems.push(...undeclared.map((p) => `${where}: ${p}`), ...staticHtmlDifferences(where, want.staticHtml, record));
    const missing = missingPreviews(pack);
    if (missing.length)
      problems.push(
        `${where} has no thumbnail for ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ` and ${missing.length - 5} more` : ''}.`
      );
  }
  return problems;
}

/** This run's staging folder in each releases folder: the app skips folders named with a dot, and other runs leave it be. */
export const STAGING = `.staging-${process.pid}`;

/** A release built and staged in `<dir>/STAGING/<id>`, loaded back as the app will load it. */
export interface StagedRelease {
  pack: ThemePack;
  digest: string;
  /** What the build made, for the log. */
  line: string;
}

/**
 * Build every locked release from builder-themes' bundled themes, then replace the committed releases and the lock.
 * `themes` must be exactly the packs BUNDLED_PACKS declares, each a development fixture or not as declared. `stage`
 * builds one into `<dir>/STAGING/<id>`, where `dir` is the absolute folder it goes in. Nothing is replaced until every
 * release has built and loaded with all its thumbnails, and the lock is written last, whole or not at all.
 *
 * The lock also records each release's plain-HTML checks (staticHtmlRecord), rewritten from the new releases. A refresh
 * that changes the code or check of an already checked component (changedStaticHtml) stops before replacing anything,
 * unless each is named in `acceptedStaticHtml` as `pack/component`: its code was looked at again.
 */
export async function refreshReleases(
  root: string,
  commit: string,
  themes: readonly AuthoredPack[],
  stage: (authored: AuthoredPack, dir: string) => Promise<StagedRelease>,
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
  // The releases committed before this refresh (in the working tree, or in git though taken out of it): their records
  // must be in the lock, or nothing proves what was checked.
  const committedRelease = (path: string) => {
    try {
      execFileSync('git', ['cat-file', '-e', `HEAD:${path}`], { cwd: root, stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  };
  const shipped = new Set(
    releases
      .filter((r) => existsSync(join(root, r.dir, r.id, PACK_MANIFEST)) || committedRelease(`${r.dir}/${r.id}/${PACK_MANIFEST}`))
      .map((r) => r.id)
  );
  const staged: Array<StagedRelease & { dir: string; staticHtml: Record<string, StaticHtmlRow> }> = [];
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
      const s = await stage(authored, dir);
      const entry = { ...s, dir, staticHtml: {} as Record<string, StaticHtmlRow> };
      staged.push(entry);
      if (s.pack.id !== r.id) throw new Error(`builder-themes' ${r.id} built a release of ${s.pack.id}.`);
      const missing = missingPreviews(s.pack);
      if (missing.length) throw new Error(`The ${r.id} release has no thumbnail for ${missing.join(', ')}.`);
      const { record, problems } = await staticHtmlRecord(s.pack, r.staticHtml);
      if (problems.length) throw new Error(problems.join(' '));
      entry.staticHtml = record;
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
    // Checked code that changed is looked at again before it counts: each changed component must be accepted by name.
    changed = changedStaticHtml(previousLock(root), Object.fromEntries(staged.map((s) => [s.pack.id, s.staticHtml])), shipped);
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
    packs: Object.fromEntries(staged.map((s) => [s.pack.id, { version: s.pack.version, digest: s.digest, staticHtml: s.staticHtml }]))
  };
  const lockFile = join(root, LOCK_FILE);
  writeFileSync(`${lockFile}.${process.pid}.tmp`, lockJson(lock, releases));
  renameSync(`${lockFile}.${process.pid}.tmp`, lockFile);
  if (changed.length) console.log(`Accepted changed code checked for plain HTML: ${changed.join(', ')}.`);
  return staged.map(({ dir: _dir, staticHtml: _staticHtml, ...s }) => s);
}

/** The lock under `root` as it is, parsed, for what it records as checked; null when it is missing or does not parse. */
function previousLock(root: string): unknown {
  try {
    return JSON.parse(readFileSync(join(root, LOCK_FILE), 'utf8'));
  } catch {
    return null;
  }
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
