/**
 * The font library's files (#1916): the families the app ships under `resources/font-library/`, read and checked
 * against `library.json`, and any other family on Fontsource, downloaded from its pinned npm package on jsDelivr: the
 * variable build when there is one, else the static one, a file for each weight. Either way a family arrives as files
 * with the licence they come with, ready to import into a project; nothing is written here. Downloads go only to
 * Fontsource and jsDelivr, through safeFetch over HTTPS, without credentials or redirects, and are read no further than
 * their caps.
 */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import {
  familyScript,
  FONTSOURCE_ID_RE,
  libraryFamily,
  type FontsourceListing,
  type LibraryFontRef,
  LIBRARY_SAMPLE,
  SCRIPT_SAMPLES
} from '@catalogue/font-library';
import { FONT_SCRIPTS } from '@shared/font-scripts';
import { FONT_FAMILY_RE, isUnicodeRange, unicodeRangeHas } from '@shared/fonts';
import type { FontCategory, FontSource } from '@shared/types';
import { parseFontFaces } from './packs/build';
import { sha } from './project/fsutil';
import { safeFetch, type SafeFetch, type Sniffed } from './safe-fetch';

export const JSDELIVR_NPM = 'https://cdn.jsdelivr.net/npm/';
const RESOLVE = 'https://data.jsdelivr.com/v1/packages/npm/';
const CATALOGUE = 'https://api.fontsource.org/v1/fonts';
/** The only hosts the library asks. */
const HOSTS = new Set(['cdn.jsdelivr.net', 'data.jsdelivr.com', 'api.fontsource.org']);
/** Licences that let a site serve the files: the SIL Open Font License and Apache 2.0. */
const LICENSES = new Set(['OFL-1.1', 'Apache-2.0']);

const FILE_MAX = 8_000_000;
const FAMILY_MAX = 24_000_000;
const TEXT_MAX = 4_000_000;
/** Room for a Chinese, Japanese or Korean family, whose characters come in over a hundred files, upright and italic. */
const MAX_FILES = 256;
/** Files of a family downloaded at once. */
const DOWNLOADS = 4;
const TIMEOUT_MS = 30_000;

/** Something the library can say to the author as it is, with the HTTP status a host answered when that is why. */
export class FontLibraryError extends Error {
  constructor(
    message: string,
    readonly status?: number
  ) {
    super(message);
  }
}

/** A file of a family, as its package's stylesheet declares it. */
export interface LibraryFace {
  file: string;
  style: 'normal' | 'italic';
  weight: string;
  unicodeRange?: string;
}

/** A face in `library.json`, with the content its file must have. */
export interface BundledFace extends LibraryFace {
  bytes: number;
  sha256: string;
}

/** `resources/font-library/library.json`: each shipped family's package, licence and files, by ID. */
export type BundledLibrary = Record<string, { family: string; package: string; license: string; faces: BundledFace[] }>;

/** A family's file, ready to import, and where it came from. */
export interface AcquiredFile {
  name: string;
  bytes: Buffer;
  fontSource: FontSource;
}

/** The folder of the families the app ships, under the app's resources. */
export const libraryDir = (resources: string) => join(resources, 'resources', 'font-library');

/** Why an address is not one the library asks: anything but Fontsource and jsDelivr over HTTPS. */
const notOurs = (u: URL): string | null =>
  u.protocol === 'https:' && HOSTS.has(u.hostname)
    ? null
    : `The font library downloads only from Fontsource and jsDelivr, not ${u.hostname}.`;

/**
 * A file from one of the library's hosts, read no further than `maxBytes` (and, with `expect`, only when its first
 * bytes are one of those kinds), through safeFetch: over HTTPS, following no redirect. Fails with what the author can
 * do about it.
 */
export async function fetchLimited(
  url: string,
  maxBytes: number,
  fetcher: SafeFetch = safeFetch,
  signal?: AbortSignal,
  expect?: readonly Sniffed[]
): Promise<Buffer> {
  const u = new URL(url);
  const refused = notOurs(u);
  if (refused) throw new FontLibraryError(refused);
  const name = u.pathname.split('/').pop();
  const got = await fetcher(url, {
    maxBytes,
    timeoutMs: TIMEOUT_MS,
    signal,
    httpsOnly: true,
    redirects: 'refuse',
    expect
  });
  if (got.ok) {
    // A reply with no content is none of the files the library asks for.
    if (got.status === 204 || got.status === 205)
      throw new FontLibraryError(`Fontsource could not send ${name} (error ${got.status}). Try again later.`);
    return got.bytes ?? Buffer.alloc(0);
  }
  switch (got.code) {
    case 'cancelled':
      throw new FontLibraryError('The download was stopped.');
    case 'refused':
      // The one address asked is the library's own (checked above), so this is a redirect.
      throw new FontLibraryError(`Fontsource sent ${name} from another address, which the font library does not follow. Try again later.`);
    case 'http-status':
      throw new FontLibraryError(
        got.status === 404 ? `Fontsource has no ${name}.` : `Fontsource could not send ${name} (error ${got.status}). Try again later.`,
        got.status
      );
    case 'too-large':
    case 'compression-ratio':
      throw new FontLibraryError(`${name} is larger than the font library takes.`);
    case 'unsupported-content':
      throw new FontLibraryError(`${name} is not a font file the library can add.`);
    case 'timeout':
      throw new FontLibraryError('Fontsource took too long to answer. Check your internet connection and try again.');
    case 'blocked-address':
      throw new FontLibraryError('Fontsource’s address leads to this computer or a private network here, so nothing was downloaded.');
    case 'tls':
      throw new FontLibraryError('Fontsource’s security certificate could not be verified, so nothing was downloaded.');
    case 'busy':
      throw new FontLibraryError(got.message);
    default:
      throw new FontLibraryError('Fontsource could not be reached. Check your internet connection and try again.');
  }
}

/** A font file is a WOFF2 one by its first bytes, whatever its server says. */
const FONT_FILE: readonly Sniffed[] = ['woff2'];

const WOFF2_NAME = /^[a-z0-9][a-z0-9-]*\.woff2$/;

/** The subset a Fontsource file is of, from its name: `latin-ext` in `jetbrains-mono-latin-ext-wght-normal.woff2`. */
export function subsetOf(id: string, file: string): string | null {
  const m = file.match(/^(.*)-(?:wght|\d{3})-(?:normal|italic)\.woff2$/);
  return m && m[1].startsWith(`${id}-`) ? m[1].slice(id.length + 1) : null;
}

/**
 * The faces a Fontsource stylesheet declares, of the `subsets` named, or every one when absent: the named subsets and
 * the numbered pieces Chinese, Japanese and Korean characters are split into, each for its own characters.
 */
export function facesFromCss(id: string, css: string, subsets?: readonly string[]): LibraryFace[] {
  const faces: LibraryFace[] = [];
  for (const f of parseFontFaces(css)) {
    const file = f.url.replace(/^\.\/files\//, '');
    if (!WOFF2_NAME.test(file) || (f.format !== 'woff2' && f.format !== 'woff2-variations')) continue;
    if (f.style !== 'normal' && f.style !== 'italic') continue;
    const subset = subsetOf(id, file);
    if (!subset) continue;
    if (subsets && !subsets.includes(subset)) continue;
    // A numbered piece is a slice of a script's characters: without its range it would claim every character.
    if ((f.unicodeRange || /^\d+$/.test(subset)) && !isUnicodeRange(f.unicodeRange ?? ''))
      throw new FontLibraryError(`${id} declares a character range the library cannot read.`);
    faces.push({
      file,
      style: f.style,
      weight: f.weight.replace(/\s+/g, ' '),
      ...(f.unicodeRange ? { unicodeRange: f.unicodeRange } : {})
    });
  }
  return faces;
}

/** The pieces of a family on jsDelivr: its package (pinned), licence and faces. */
export interface FamilyPlan {
  id: string;
  family: string;
  /** The kind of face Fontsource says it is, when it is one a fallback is chosen by. */
  category?: FontCategory;
  package: string;
  license: string;
  faces: LibraryFace[];
  /** The scripts Fontsource says the family covers (`latin`, `japanese`, ...), in its order. */
  subsets: string[];
  /** What the family arrives without, for the author: the weights a static family brings when not all of them fit. */
  note?: string;
}

/** The newest release of an npm package on jsDelivr, or null when there is none of that name. */
async function newestRelease(name: string, fetcher: SafeFetch, signal?: AbortSignal): Promise<string | null> {
  let text: string;
  try {
    text = (await fetchLimited(`${RESOLVE}${name}/resolved`, TEXT_MAX, fetcher, signal)).toString('utf8');
  } catch (e) {
    // Only an answer that there is no such package says so: a failure to ask is not one.
    if (e instanceof FontLibraryError && e.status === 404) return null;
    throw e;
  }
  let version: unknown;
  try {
    version = (JSON.parse(text) as { version?: unknown } | null)?.version;
  } catch {
    throw new FontLibraryError('Fontsource sent an answer the font library cannot read. Try again later.');
  }
  return typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version) ? version : null;
}

/**
 * Run `fn` on each item, `limit` at a time, the results in the items' order. The first failure stops the rest from
 * starting, and is the one thrown once those running have settled.
 */
async function pooled<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const i = next++;
      try {
        out[i] = await fn(items[i]);
      } catch (e) {
        failed = true;
        throw e;
      }
    }
  };
  const settled = await Promise.allSettled(Array.from({ length: Math.min(limit, items.length) }, worker));
  const failure = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failure) throw failure.reason;
  return out;
}

/**
 * The order a static family's weights are taken in when not all fit: the weight nearest Regular (the lighter of two as
 * near), the one nearest Bold of the rest (the heavier of two, as a browser picks for bold), then the others by how
 * near they are to either, lighter first.
 */
export function weightPriority(weights: readonly number[]): number[] {
  const rest = [...new Set(weights)].sort((a, b) => a - b);
  const take = (target: number, heavier: boolean) => {
    if (!rest.length) return [];
    let best = 0;
    for (let i = 1; i < rest.length; i++) {
      const d = Math.abs(rest[i] - target) - Math.abs(rest[best] - target);
      if (d < 0 || (d === 0 && heavier)) best = i;
    }
    return rest.splice(best, 1);
  };
  const first = [...take(400, false), ...take(700, true)];
  const near = (w: number) => Math.min(Math.abs(w - 400), Math.abs(w - 700));
  return [...first, ...rest.sort((a, b) => near(a) - near(b) || a - b)];
}

/** A static family's faces cut to the library's caps, and what was kept: each weight's upright, and its italic. */
export interface FittedFaces {
  faces: LibraryFace[];
  upright: number[];
  italic: number[];
  /** Whether a face of the family was left out. */
  cut: boolean;
}

/**
 * The faces of a static family that fit the library's caps (`MAX_FILES` files, `FAMILY_MAX` bytes), every subset of a
 * weight and style together: all of them when they fit; otherwise the uprights of the two weights nearest Regular and
 * Bold, then their italics, then each other weight by `weightPriority`, upright before italic. An italic comes only
 * with its upright, when the family has one. `size` is a file's size in bytes, as its package lists it.
 */
export function fitFaces(faces: readonly LibraryFace[], size: (file: string) => number): FittedFaces {
  const groups = new Map<string, LibraryFace[]>();
  const key = (w: number, style: string) => `${w} ${style}`;
  for (const f of faces) {
    const w = Number(f.weight);
    if (!Number.isInteger(w)) continue;
    groups.set(key(w, f.style), [...(groups.get(key(w, f.style)) ?? []), f]);
  }
  const order = weightPriority([...new Set([...groups.keys()].map((k) => Number(k.split(' ')[0])))]);
  const units: Array<[number, 'normal' | 'italic']> = [
    ...order.slice(0, 2).map((w): [number, 'normal'] => [w, 'normal']),
    ...order.slice(0, 2).map((w): [number, 'italic'] => [w, 'italic']),
    ...order.slice(2).flatMap((w): Array<[number, 'normal' | 'italic']> => [
      [w, 'normal'],
      [w, 'italic']
    ])
  ];
  const kept = new Set<string>();
  let files = 0;
  let bytes = 0;
  let cut = false;
  for (const [w, style] of units) {
    const group = groups.get(key(w, style));
    if (!group) continue;
    const more = group.reduce((n, f) => n + size(f.file), 0);
    const orphan = style === 'italic' && groups.has(key(w, 'normal')) && !kept.has(key(w, 'normal'));
    if (!orphan && files + group.length <= MAX_FILES && bytes + more <= FAMILY_MAX) {
      kept.add(key(w, style));
      files += group.length;
      bytes += more;
    } else cut = true;
  }
  const weightsOf = (style: string) =>
    [...kept]
      .filter((k) => k.endsWith(` ${style}`))
      .map((k) => Number(k.split(' ')[0]))
      .sort((x, y) => x - y);
  return {
    // The stylesheets' order is kept for the faces that came.
    faces: faces.filter((f) => kept.has(key(Number(f.weight), f.style))),
    upright: weightsOf('normal'),
    italic: weightsOf('italic'),
    cut: cut || faces.some((f) => !Number.isInteger(Number(f.weight)))
  };
}

/** Weights by number, as a sentence holds them: "weight 400", "weights 400 and 700", "weights 300, 400 and 700". */
const listWeights = (ws: readonly number[]) => `${ws.length > 1 ? 'weights' : 'weight'} ${andList(ws)}`;

/** Numbers as a sentence lists them: "400", "400 and 700", "300, 400 and 700". */
const andList = (ns: readonly number[]) => (ns.length > 1 ? `${ns.slice(0, -1).join(', ')} and ${ns[ns.length - 1]}` : String(ns[0]));

/** What the author is told of a static family cut to the caps: the faces it came with. */
function cutNote(family: string, fit: FittedFaces, italic: boolean): string {
  const { upright, italic: italics } = fit;
  const same = italics.length === upright.length && italics.every((w) => upright.includes(w));
  const within = italics.every((w) => upright.includes(w));
  const faces = !upright.length
    ? `italic ${listWeights(italics)}`
    : !italics.length
      ? `${listWeights(upright)}${italic ? ', without italics' : ''}`
      : same
        ? `${listWeights(upright)}, with italics`
        : within
          ? `${listWeights(upright)}, with italics for ${andList(italics)} only`
          : `${listWeights(upright)}, and italic ${listWeights(italics)}`;
  return `${family} came with ${faces}: its other faces are more than the font library adds at once.`;
}

/** The size of each file of a package, by its path in the package (`files/lato-latin-400-normal.woff2`). */
async function packageSizes(pkg: string, fetcher: SafeFetch, signal?: AbortSignal): Promise<Map<string, number>> {
  let listed: unknown;
  try {
    listed = JSON.parse((await fetchLimited(`${RESOLVE}${pkg}?structure=flat`, TEXT_MAX, fetcher, signal)).toString('utf8'));
  } catch (e) {
    if (e instanceof FontLibraryError) throw e;
    throw new FontLibraryError('Fontsource sent a list of files the font library cannot read. Try again later.');
  }
  const sizes = new Map<string, number>();
  const files = (listed as { files?: unknown } | null)?.files;
  if (Array.isArray(files))
    for (const f of files as Array<{ name?: unknown; size?: unknown }>)
      if (typeof f?.name === 'string' && typeof f.size === 'number' && f.size >= 0) sizes.set(f.name.replace(/^\//, ''), f.size);
  return sizes;
}

/**
 * Work out a family from its package on jsDelivr: the shipped families from their pinned package and stylesheets
 * (`npm run fonts:library`), any other from its newest Fontsource release: the variable build when there is one, with
 * every named subset, else the static one, with each weight and italic it has that fits the library's caps.
 */
export async function planFamily(
  pick: { id: string; package?: string; css?: readonly string[]; subsets?: readonly string[] },
  fetcher: SafeFetch = safeFetch,
  signal?: AbortSignal
): Promise<FamilyPlan> {
  const { id } = pick;
  if (!FONTSOURCE_ID_RE.test(id)) throw new FontLibraryError('That is not a Fontsource font.');
  let pkg = pick.package;
  let fixed = false;
  if (!pkg) {
    // A family Fontsource offers both ways comes as its variable build, which draws every weight from one file.
    const variable = await newestRelease(`@fontsource-variable/${id}`, fetcher, signal);
    const version = variable ?? (await newestRelease(`@fontsource/${id}`, fetcher, signal));
    if (!version) throw new FontLibraryError(`Fontsource has no ${id}.`);
    pkg = `${variable ? '@fontsource-variable' : '@fontsource'}/${id}@${version}`;
    fixed = !variable;
  }
  const base = `${JSDELIVR_NPM}${pkg}/`;
  const meta = JSON.parse((await fetchLimited(`${base}metadata.json`, TEXT_MAX, fetcher, signal)).toString('utf8')) as {
    family?: unknown;
    category?: unknown;
    weights?: unknown;
    styles?: unknown;
    subsets?: unknown;
    license?: { type?: unknown };
  };
  const license = meta?.license?.type;
  if (typeof license !== 'string' || !LICENSES.has(license))
    throw new FontLibraryError(
      `${typeof meta?.family === 'string' ? meta.family : id} is not under a license the font library can add (${typeof license === 'string' ? license : 'none given'}).`
    );
  if (typeof meta.family !== 'string') throw new FontLibraryError(`Fontsource does not name the family of ${id}.`);
  // The family becomes a quoted CSS name in the generated site, so it must be one the project can hold.
  if (!FONT_FAMILY_RE.test(meta.family))
    throw new FontLibraryError(
      `${meta.family.slice(0, 80)} has a name the site’s styles cannot use, so the font library cannot add it. Download its files and add them under another name.`
    );
  const italic = Array.isArray(meta.styles) && meta.styles.includes('italic');
  const weights = Array.isArray(meta.weights)
    ? [...new Set(meta.weights.filter((w): w is number => Number.isInteger(w) && w >= 1 && w <= 1000))].sort((a, b) => a - b)
    : [];
  if (fixed && !weights.length) throw new FontLibraryError(`${meta.family} has no files the font library can add.`);
  // A static family has a stylesheet for each weight and style it has, which its package's list of files says: not
  // every weight has an italic (Cardo's 700 has none). A variable one has one stylesheet for each style.
  const sizes = fixed ? await packageSizes(pkg, fetcher, signal) : null;
  const sheets =
    pick.css ??
    (sizes
      ? weights.flatMap((w) => [`${w}.css`, ...(italic ? [`${w}-italic.css`] : [])]).filter((sheet) => sizes.has(sheet))
      : ['index.css', ...(italic ? ['wght-italic.css'] : [])]);
  const css = await pooled(sheets, DOWNLOADS, async (sheet) =>
    (await fetchLimited(`${base}${sheet}`, TEXT_MAX, fetcher, signal)).toString('utf8')
  );
  let faces: LibraryFace[] = [];
  for (const text of css) for (const f of facesFromCss(id, text, pick.subsets)) if (!faces.some((x) => x.file === f.file)) faces.push(f);
  if (!faces.length) throw new FontLibraryError(`${meta.family} has no files the font library can add.`);
  let note: string | undefined;
  if (sizes) {
    // Every weight comes when they all fit; otherwise those nearest Regular and Bold, and the author is told which.
    const missing = faces.find((f) => !sizes.has(`files/${f.file}`));
    if (missing) throw new FontLibraryError(`Fontsource does not say how large ${missing.file} is. Try again later.`);
    const fit = fitFaces(faces, (file) => sizes.get(`files/${file}`)!);
    if (!fit.faces.length) throw new FontLibraryError(`${meta.family} is larger than the font library adds at once.`);
    if (fit.cut)
      note = cutNote(
        meta.family,
        fit,
        faces.some((f) => f.style === 'italic')
      );
    faces = fit.faces;
  }
  if (faces.length > MAX_FILES) throw new FontLibraryError(`${meta.family} has more files than the font library adds at once.`);
  const category = meta.category === 'serif' || meta.category === 'sans-serif' || meta.category === 'monospace' ? meta.category : undefined;
  const subsets = Array.isArray(meta.subsets) ? meta.subsets.filter((s): s is string => typeof s === 'string').slice(0, 64) : [];
  return { id, family: meta.family, ...(category ? { category } : {}), package: pkg, license, faces, subsets, ...(note ? { note } : {}) };
}

const sourceOf = (plan: { package: string; license: string }, notice: string, face: LibraryFace): FontSource => ({
  package: plan.package,
  license: plan.license,
  notice,
  ...(face.unicodeRange ? { unicodeRange: face.unicodeRange } : {})
});

/**
 * Download every file of a planned family, a few at a time, and its licence. The files come back in the plan's order;
 * the first that fails stops the rest.
 */
export async function downloadFamily(plan: FamilyPlan, fetcher: SafeFetch = safeFetch, signal?: AbortSignal): Promise<AcquiredFile[]> {
  const base = `${JSDELIVR_NPM}${plan.package}/`;
  const notice = (await fetchLimited(`${base}LICENSE`, TEXT_MAX, fetcher, signal)).toString('utf8');
  if (!notice.trim()) throw new FontLibraryError(`${plan.family} comes with no license text.`);
  const stop = new AbortController();
  const both = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  const out: AcquiredFile[] = new Array(plan.faces.length);
  let next = 0;
  let total = 0;
  let failure: unknown = null;
  const worker = async () => {
    while (failure === null && next < plan.faces.length) {
      const i = next++;
      const face = plan.faces[i];
      try {
        const bytes = await fetchLimited(`${base}files/${face.file}`, FILE_MAX, fetcher, both, FONT_FILE);
        total += bytes.length;
        if (total > FAMILY_MAX) throw new FontLibraryError(`${plan.family} is larger than the font library adds at once.`);
        out[i] = { name: face.file, bytes, fontSource: sourceOf(plan, notice, face) };
      } catch (e) {
        // The first failure is the one to report: the downloads it stops fail only because it did.
        if (failure === null) {
          failure = e;
          stop.abort();
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(DOWNLOADS, plan.faces.length) }, worker));
  if (failure !== null) throw failure;
  return out;
}

/** The shipped families' record, read once. */
let bundled: { dir: string; library: Promise<BundledLibrary> } | null = null;
export function readBundledLibrary(dir: string): Promise<BundledLibrary> {
  if (bundled?.dir !== dir) {
    const library = fs.readFile(join(dir, 'library.json'), 'utf8').then((t) => JSON.parse(t) as BundledLibrary);
    bundled = { dir, library };
    library.catch(() => (bundled = null));
  }
  return bundled.library;
}

/** A shipped family's files and licence, each checked against library.json. */
export async function bundledFamily(dir: string, id: string): Promise<{ family: string; category?: FontCategory; files: AcquiredFile[] }> {
  const family = libraryFamily(id);
  const entry = family && (await readBundledLibrary(dir).catch(() => null))?.[id];
  if (!family || !entry) throw new FontLibraryError('That font is not in the font library. Reinstall SiteOrigin Builder to restore it.');
  const notice = await fs.readFile(join(dir, id, 'LICENSE'), 'utf8').catch(() => '');
  const files: AcquiredFile[] = [];
  for (const face of entry.faces) {
    if (!WOFF2_NAME.test(face.file))
      throw new FontLibraryError(`${family.name} is damaged in the font library. Reinstall SiteOrigin Builder to restore it.`);
    const bytes = await fs.readFile(join(dir, id, face.file)).catch(() => null);
    if (!bytes || sha(bytes) !== face.sha256 || !notice.trim())
      throw new FontLibraryError(`${family.name} is damaged in the font library. Reinstall SiteOrigin Builder to restore it.`);
    files.push({ name: face.file, bytes, fontSource: sourceOf(entry, notice, face) });
  }
  return { family: family.name, category: family.category, files };
}

/** Plans of Fontsource families looked at this session, by ID, so a preview and an Add ask once. */
const plans = new Map<string, Promise<FamilyPlan>>();
function cachedPlan(id: string, fetcher: SafeFetch): Promise<FamilyPlan> {
  let p = plans.get(id);
  if (!p) {
    p = planFamily({ id }, fetcher);
    plans.set(id, p);
    // Forgotten when it fails, unless a newer plan has taken its place since.
    p.catch(() => plans.get(id) === p && plans.delete(id));
    if (plans.size > 64) plans.delete(plans.keys().next().value!);
  }
  return p;
}

/**
 * What a shared fetch answers, waited for only until `signal` stops (#5569): the fetch itself goes on, for whoever else
 * waits for it (the dialog's preview of the same family), and is kept as it would be.
 */
export function untilStopped<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(new FontLibraryError('The download was stopped.'));
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new FontLibraryError('The download was stopped.'));
    signal.addEventListener('abort', stop, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/**
 * A family's files to import into a project: shipped with the app, or downloaded from Fontsource. `family` is the
 * name the package gives it, which the import uses: a variable file's own tables often name only its default instance
 * ("Fira Code Light", "Newsreader 16pt 16pt"). `signal` stops a download (an AI run stopped, #5569).
 */
export async function acquireFamily(
  ref: LibraryFontRef,
  opts: { resources: string; fetch?: SafeFetch; signal?: AbortSignal }
): Promise<{ family: string; category?: FontCategory; files: AcquiredFile[]; note?: string }> {
  if (opts.signal?.aborted) throw new FontLibraryError('The download was stopped.');
  if (ref.source === 'bundled') return bundledFamily(libraryDir(opts.resources), ref.id);
  const fetcher = opts.fetch ?? safeFetch;
  // One that can be stopped plans by itself, unless a preview has planned the family already: stopping it then stops
  // only what it asked for, never a plan a preview waits for. The plan it made is kept as a preview's would be, so the
  // family's next preview or Add reads the same release.
  let plan: FamilyPlan;
  if (opts.signal && !plans.has(ref.id)) {
    plan = await planFamily({ id: ref.id }, fetcher, opts.signal);
    if (!plans.has(ref.id)) {
      plans.set(ref.id, Promise.resolve(plan));
      if (plans.size > 64) plans.delete(plans.keys().next().value!);
    }
  } else plan = await untilStopped(cachedPlan(ref.id, fetcher), opts.signal);
  if (opts.signal?.aborted) throw new FontLibraryError('The download was stopped.');
  const files = await downloadFamily(plan, fetcher, opts.signal);
  return { family: plan.family, ...(plan.category ? { category: plan.category } : {}), files, ...(plan.note ? { note: plan.note } : {}) };
}

/** Words in a script, by its Fontsource subset name, when the library has some. */
const scriptSample = (subset: string) => SCRIPT_SAMPLES[subset] ?? FONT_SCRIPTS.find((s) => s.id === subset)?.sample;

/**
 * The words to preview a family in, from the scripts it covers: those of the script it is for (Japanese, Arabic; see
 * `familyScript`), else Latin's, else those of the first script it has.
 */
export function previewSample(subsets: readonly string[], family = ''): string {
  const own =
    familyScript(subsets, family, (s) => !!scriptSample(s)) ??
    (subsets.includes('latin') || !subsets.length ? undefined : subsets.find(scriptSample));
  return (own && scriptSample(own)) || LIBRARY_SAMPLE;
}

/** At most this many files are drawn in a preview, its Latin file among them. */
const PREVIEW_FILES = 12;

/**
 * The files a preview draws with: its Latin face, for figures and names, and the upright faces that have the
 * characters of the sample and then of the author's own words (a few of a family whose script is split into numbered
 * pieces). A character no face has is drawn in a fallback font, as on the site.
 */
export function previewFaces<T extends LibraryFace>(faces: readonly T[], id: string, text: string): T[] {
  const upright = faces.filter((f) => f.style === 'normal');
  // A static family is drawn in its Regular, or the weight nearest it: a variable file draws Regular whatever it covers.
  const from400 = (f: LibraryFace) => {
    const [lo, hi = lo] = f.weight.split(' ').map(Number);
    return lo > 400 ? lo - 400 : hi < 400 ? 400 - hi : 0;
  };
  const pool = (upright.length ? upright : faces).slice().sort((a, b) => from400(a) - from400(b));
  const has = (f: LibraryFace, cp: number) => !f.unicodeRange || unicodeRangeHas(f.unicodeRange, cp);
  const latin = pool.find((f) => subsetOf(id, f.file) === 'latin');
  const out: T[] = [];
  for (const ch of new Set(text.replace(/\s+/g, ''))) {
    if (out.length >= PREVIEW_FILES - (latin && !out.includes(latin) ? 1 : 0)) break;
    const cp = ch.codePointAt(0)!;
    if (out.some((f) => has(f, cp)) || (latin?.unicodeRange && unicodeRangeHas(latin.unicodeRange, cp))) continue;
    const face = pool.find((f) => has(f, cp));
    if (face) out.push(face);
  }
  if (latin && !out.includes(latin)) out.push(latin);
  return out.length ? out : pool.slice(0, 1);
}

/**
 * The characters of `text` none of a family's files has, at most a dozen, so a preview can say they show in a fallback
 * font rather than pass them off as the family's. A file that names no characters is taken to have them all.
 */
export function missingCharacters(faces: readonly LibraryFace[], text: string): string {
  const has = (f: LibraryFace, cp: number) => !f.unicodeRange || unicodeRangeHas(f.unicodeRange, cp);
  const out: string[] = [];
  for (const ch of new Set(text.replace(/[\s\p{Cc}]+/gu, ''))) {
    if (out.length >= 12) break;
    if (!faces.some((f) => has(f, ch.codePointAt(0)!))) out.push(ch);
  }
  return out.join('');
}

/** A file to draw a preview with, and the characters it is for. */
export interface PreviewFile {
  file: string;
  bytes: Buffer;
  unicodeRange?: string;
  /** The weight or range of weights the file draws ("300 700"), so a variable file draws each of them. */
  weight: string;
}

/** What a preview says about the whole family beside its files: the weights it draws, whether it has italics, its licence. */
export interface PreviewFacts {
  /** The lightest and heaviest weight of its upright files ("100 900"), or one weight ("400"). */
  weights: string;
  /** Each weight it has, when its files are each one weight (Noto Sans JP's 400 and 700), not a range. */
  steps?: number[];
  italic: boolean;
  license: string;
}

/** The facts of a family, from all of its faces. */
function previewFacts(faces: readonly LibraryFace[], license: string): PreviewFacts {
  const upright = faces.filter((f) => f.style === 'normal');
  const ws = (upright.length ? upright : faces).flatMap((f) => f.weight.split(' ').map(Number)).filter((n) => Number.isFinite(n));
  const lo = ws.length ? Math.min(...ws) : 400;
  const hi = ws.length ? Math.max(...ws) : 400;
  const fixed = (upright.length ? upright : faces).every((f) => !f.weight.includes(' '));
  const steps = fixed ? [...new Set(ws)].sort((a, b) => a - b) : [];
  return {
    weights: lo === hi ? String(lo) : `${lo} ${hi}`,
    ...(steps.length > 1 ? { steps } : {}),
    italic: faces.some((f) => f.style === 'italic'),
    license
  };
}

/** Preview files fetched this session, by package and file. */
const previews = new Map<string, Promise<Buffer>>();

/**
 * The files of a family to draw a preview with, and the words to draw: its sample's files, or with `text`, the
 * author's own words, the files those need (the editor has the sample's already), every one of the twelve for them.
 */
export async function previewFamily(
  ref: LibraryFontRef,
  opts: { resources: string; fetch?: SafeFetch; text?: string }
): Promise<{
  files: PreviewFile[];
  sample: string;
  facts: PreviewFacts;
  /** The author's characters the family has no file for. */ missing: string;
  /** Whether a file the preview needed could not be fetched, so some characters draw in a fallback. */ partial: boolean;
}> {
  const own = (opts.text ?? '').slice(0, 200);
  const range = (f: LibraryFace) => ({ weight: f.weight, ...(f.unicodeRange ? { unicodeRange: f.unicodeRange } : {}) });
  if (ref.source === 'bundled') {
    const family = libraryFamily(ref.id);
    const dir = libraryDir(opts.resources);
    const entry = family && (await readBundledLibrary(dir).catch(() => null))?.[ref.id];
    if (!family || !entry) throw new FontLibraryError('That font is not in the font library.');
    const sample = previewSample(family.subsets, family.name);
    const faces = previewFaces(entry.faces, ref.id, own || sample);
    if (!faces.length || faces.some((f) => !WOFF2_NAME.test(f.file) || f.bytes > FILE_MAX))
      throw new FontLibraryError(`${family.name} has no file to preview.`);
    const files: PreviewFile[] = [];
    for (const face of faces) {
      // Checked as an Add checks it: a damaged file is never sent to be drawn.
      const bytes = await fs.readFile(join(dir, ref.id, face.file)).catch(() => null);
      if (!bytes || sha(bytes) !== face.sha256)
        throw new FontLibraryError(`${family.name} is damaged in the font library. Reinstall SiteOrigin Builder to restore it.`);
      files.push({ file: face.file, bytes, ...range(face) });
    }
    return {
      files,
      sample,
      facts: previewFacts(entry.faces, entry.license),
      missing: own ? missingCharacters(entry.faces, own) : '',
      partial: false
    };
  }
  const fetcher = opts.fetch ?? safeFetch;
  const plan = await cachedPlan(ref.id, fetcher);
  const sample = previewSample(plan.subsets, plan.family);
  const faces = previewFaces(plan.faces, ref.id, own || sample);
  if (!faces.length) throw new FontLibraryError(`${plan.family} has no file to preview.`);
  // The files that arrive draw what they can: one that fails leaves its characters to a fallback, not the rest.
  const got = await Promise.allSettled(
    faces.map(async (face) => {
      const key = `${plan.package}/${face.file}`;
      let p = previews.get(key);
      if (!p) {
        p = fetchLimited(`${JSDELIVR_NPM}${plan.package}/files/${face.file}`, FILE_MAX, fetcher, undefined, FONT_FILE);
        previews.set(key, p);
        const mine = p;
        p.catch(() => previews.get(key) === mine && previews.delete(key));
        if (previews.size > 32) previews.delete(previews.keys().next().value!);
      }
      return { file: face.file, bytes: await p, ...range(face) };
    })
  );
  const files = got.flatMap((g) => (g.status === 'fulfilled' ? [g.value] : []));
  if (!files.length) throw (got.find((g) => g.status === 'rejected') as PromiseRejectedResult).reason;
  return {
    files,
    sample,
    facts: previewFacts(plan.faces, plan.license),
    missing: own ? missingCharacters(plan.faces, own) : '',
    partial: got.some((g) => g.status === 'rejected')
  };
}

/** Fontsource's families, fetched once a session (again after a failure). */
let listing: Promise<FontsourceListing[]> | null = null;
export function fontsourceListing(fetcher: SafeFetch = safeFetch): Promise<FontsourceListing[]> {
  if (!listing) {
    listing = fetchLimited(CATALOGUE, TEXT_MAX, fetcher).then((buf) => parseListing(buf.toString('utf8')));
    listing.catch(() => (listing = null));
  }
  return listing;
}

/**
 * Fontsource's list of families, variable and static, kept to those under a licence the library takes, sorted by name.
 */
export function parseListing(text: string): FontsourceListing[] {
  let rows: unknown;
  try {
    rows = JSON.parse(text);
  } catch {
    throw new FontLibraryError('Fontsource sent a list of fonts the library cannot read. Try again later.');
  }
  if (!Array.isArray(rows)) throw new FontLibraryError('Fontsource sent a list of fonts the library cannot read. Try again later.');
  const out: FontsourceListing[] = [];
  for (const r of rows as Array<Record<string, unknown>>) {
    if (
      !r ||
      typeof r.id !== 'string' ||
      !FONTSOURCE_ID_RE.test(r.id) ||
      typeof r.family !== 'string' ||
      !FONT_FAMILY_RE.test(r.family.trim())
    )
      continue;
    if (typeof r.license !== 'string' || !LICENSES.has(r.license) || r.category === 'icons') continue;
    const subsets = Array.isArray(r.subsets) ? r.subsets.filter((s): s is string => typeof s === 'string') : [];
    const weights = Array.isArray(r.weights)
      ? [...new Set(r.weights.filter((w): w is number => typeof w === 'number' && w >= 1 && w <= 1000))].sort((a, b) => a - b)
      : [];
    out.push({
      id: r.id,
      family: r.family.trim().slice(0, 80),
      category: typeof r.category === 'string' ? r.category : 'other',
      subsets,
      italic: Array.isArray(r.styles) && r.styles.includes('italic'),
      weights,
      variable: r.variable === true
    });
  }
  return out.sort((a, b) => (a.family < b.family ? -1 : a.family > b.family ? 1 : 0));
}

/** Forget what this session fetched (tests). */
export function resetFontLibraryCaches(): void {
  plans.clear();
  previews.clear();
  listing = null;
  bundled = null;
}
