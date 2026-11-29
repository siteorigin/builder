/**
 * The font library's files (#1916): the families the app ships under `resources/font-library/`, read and checked
 * against `library.json`, and any other variable family on Fontsource, downloaded from its pinned npm package on
 * jsDelivr. Either way a family arrives as files with the licence they come with, ready to import into a project;
 * nothing is written here. Downloads go only to Fontsource and jsDelivr, over HTTPS, without credentials or
 * redirects, and are read no further than their caps.
 */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { FONTSOURCE_ID_RE, libraryFamily, type FontsourceListing, type LibraryFontRef, LIBRARY_SAMPLE } from '@catalogue/font-library';
import { FONT_FAMILY_RE, isUnicodeRange } from '@shared/fonts';
import type { FontCategory, FontSource } from '@shared/types';
import { parseFontFaces } from './packs/build';
import { sha } from './project/fsutil';

export const JSDELIVR_NPM = 'https://cdn.jsdelivr.net/npm/';
const RESOLVE = 'https://data.jsdelivr.com/v1/packages/npm/';
const CATALOGUE = 'https://api.fontsource.org/v1/fonts?variable=true';
/** The only hosts the library asks. */
const HOSTS = new Set(['cdn.jsdelivr.net', 'data.jsdelivr.com', 'api.fontsource.org']);
/** Licences that let a site serve the files: the SIL Open Font License and Apache 2.0. */
const LICENSES = new Set(['OFL-1.1', 'Apache-2.0']);

const FILE_MAX = 8_000_000;
const FAMILY_MAX = 24_000_000;
const TEXT_MAX = 4_000_000;
const MAX_FILES = 48;
const TIMEOUT_MS = 30_000;

/** Something the library can say to the author as it is. */
export class FontLibraryError extends Error {}

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;
const platformFetch: Fetcher = (url, init) => fetch(url, init);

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

/**
 * A file from one of the library's hosts, read no further than `maxBytes`. Fails with what the author can do about it.
 */
export async function fetchLimited(url: string, maxBytes: number, fetcher: Fetcher = platformFetch, signal?: AbortSignal): Promise<Buffer> {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !HOSTS.has(u.hostname)) throw new FontLibraryError(`The font library downloads only from Fontsource and jsDelivr, not ${u.hostname}.`);
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const both = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await fetcher(url, { signal: both, redirect: 'error', credentials: 'omit' });
  } catch {
    if (signal?.aborted) throw new FontLibraryError('The download was stopped.');
    throw new FontLibraryError(timeout.aborted ? 'Fontsource took too long to answer. Check your internet connection and try again.' : 'Fontsource could not be reached. Check your internet connection and try again.');
  }
  const refuse = async (message: string): Promise<never> => {
    await res.body?.cancel().catch(() => undefined);
    throw new FontLibraryError(message);
  };
  if (res.status === 404) return refuse(`Fontsource has no ${u.pathname.split('/').pop()}.`);
  if (!res.ok || !res.body) return refuse(`Fontsource could not send ${u.pathname.split('/').pop()} (error ${res.status}). Try again later.`);
  const length = Number(res.headers.get('content-length'));
  if (Number.isFinite(length) && length > maxBytes) return refuse(`${u.pathname.split('/').pop()} is larger than the font library takes.`);
  const chunks: Uint8Array[] = [];
  let read = 0;
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      read += value.byteLength;
      if (read > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new FontLibraryError(`${u.pathname.split('/').pop()} is larger than the font library takes.`);
      }
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof FontLibraryError) throw e;
    if (signal?.aborted) throw new FontLibraryError('The download was stopped.');
    throw new FontLibraryError(timeout.aborted ? 'Fontsource took too long to send the font. Try again.' : 'The download was cut off. Check your internet connection and try again.');
  }
  return Buffer.concat(chunks);
}

const WOFF2_NAME = /^[a-z0-9][a-z0-9-]*\.woff2$/;

/** The subset a Fontsource file is of, from its name: `latin-ext` in `jetbrains-mono-latin-ext-wght-normal.woff2`. */
export function subsetOf(id: string, file: string): string | null {
  const m = file.match(/^(.*)-(?:wght|\d{3})-(?:normal|italic)\.woff2$/);
  return m && m[1].startsWith(`${id}-`) ? m[1].slice(id.length + 1) : null;
}

/**
 * The faces a Fontsource stylesheet declares, of the `subsets` named (every named subset when absent: a family split
 * into numbered pieces, as Japanese is, leaves those out, and `left` counts them).
 */
export function facesFromCss(id: string, css: string, subsets?: readonly string[]): { faces: LibraryFace[]; left: number } {
  const faces: LibraryFace[] = [];
  let left = 0;
  for (const f of parseFontFaces(css)) {
    const file = f.url.replace(/^\.\/files\//, '');
    if (!WOFF2_NAME.test(file) || (f.format !== 'woff2' && f.format !== 'woff2-variations')) continue;
    if (f.style !== 'normal' && f.style !== 'italic') continue;
    const subset = subsetOf(id, file);
    if (!subset) continue;
    if (subsets ? !subsets.includes(subset) : /^\d+$/.test(subset)) {
      left++;
      continue;
    }
    if (f.unicodeRange && !isUnicodeRange(f.unicodeRange)) throw new FontLibraryError(`${id} declares a character range the library cannot read.`);
    faces.push({ file, style: f.style, weight: f.weight.replace(/\s+/g, ' '), ...(f.unicodeRange ? { unicodeRange: f.unicodeRange } : {}) });
  }
  return { faces, left };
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
  /** Files of numbered subsets the family has that are left out. */
  left: number;
}

/**
 * Work out a family from its package on jsDelivr: the shipped families from their pinned package and stylesheets
 * (`npm run fonts:library`), any other from the newest @fontsource-variable release, with every named subset.
 */
export async function planFamily(
  pick: { id: string; package?: string; css?: readonly string[]; subsets?: readonly string[] },
  fetcher: Fetcher = platformFetch,
  signal?: AbortSignal
): Promise<FamilyPlan> {
  const { id } = pick;
  if (!FONTSOURCE_ID_RE.test(id)) throw new FontLibraryError('That is not a Fontsource font.');
  let pkg = pick.package;
  if (!pkg) {
    const resolved = JSON.parse((await fetchLimited(`${RESOLVE}@fontsource-variable/${id}/resolved`, TEXT_MAX, fetcher, signal)).toString('utf8')) as { version?: unknown };
    if (typeof resolved?.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(resolved.version)) throw new FontLibraryError(`Fontsource has no variable version of ${id}.`);
    pkg = `@fontsource-variable/${id}@${resolved.version}`;
  }
  const base = `${JSDELIVR_NPM}${pkg}/`;
  const meta = JSON.parse((await fetchLimited(`${base}metadata.json`, TEXT_MAX, fetcher, signal)).toString('utf8')) as { family?: unknown; category?: unknown; styles?: unknown; license?: { type?: unknown } };
  const license = meta?.license?.type;
  if (typeof license !== 'string' || !LICENSES.has(license)) throw new FontLibraryError(`${typeof meta?.family === 'string' ? meta.family : id} is not under a licence the font library can add (${typeof license === 'string' ? license : 'none given'}).`);
  if (typeof meta.family !== 'string') throw new FontLibraryError(`Fontsource does not name the family of ${id}.`);
  // The family becomes a quoted CSS name in the generated site, so it must be one the project can hold.
  if (!FONT_FAMILY_RE.test(meta.family)) throw new FontLibraryError(`${meta.family.slice(0, 80)} has a name the site’s styles cannot use, so the font library cannot add it. Download its files and add them under another name.`);
  const sheets = pick.css ?? ['index.css', ...(Array.isArray(meta.styles) && meta.styles.includes('italic') ? ['wght-italic.css'] : [])];
  const faces: LibraryFace[] = [];
  let left = 0;
  for (const sheet of sheets) {
    const css = (await fetchLimited(`${base}${sheet}`, TEXT_MAX, fetcher, signal)).toString('utf8');
    const got = facesFromCss(id, css, pick.subsets);
    for (const f of got.faces) if (!faces.some((x) => x.file === f.file)) faces.push(f);
    left += got.left;
  }
  if (!faces.length) throw new FontLibraryError(`${meta.family} has no files the font library can add.`);
  if (faces.length > MAX_FILES) throw new FontLibraryError(`${meta.family} has more files than the font library adds at once.`);
  const category = meta.category === 'serif' || meta.category === 'sans-serif' || meta.category === 'monospace' ? meta.category : undefined;
  return { id, family: meta.family, ...(category ? { category } : {}), package: pkg, license, faces, left };
}

const sourceOf = (plan: { package: string; license: string }, notice: string, face: LibraryFace): FontSource => ({
  package: plan.package,
  license: plan.license,
  notice,
  ...(face.unicodeRange ? { unicodeRange: face.unicodeRange } : {})
});

/** Download every file of a planned family, and its licence. */
export async function downloadFamily(plan: FamilyPlan, fetcher: Fetcher = platformFetch, signal?: AbortSignal): Promise<AcquiredFile[]> {
  const base = `${JSDELIVR_NPM}${plan.package}/`;
  const notice = (await fetchLimited(`${base}LICENSE`, TEXT_MAX, fetcher, signal)).toString('utf8');
  if (!notice.trim()) throw new FontLibraryError(`${plan.family} comes with no licence text.`);
  const out: AcquiredFile[] = [];
  let total = 0;
  for (const face of plan.faces) {
    const bytes = await fetchLimited(`${base}files/${face.file}`, FILE_MAX, fetcher, signal);
    total += bytes.length;
    if (total > FAMILY_MAX) throw new FontLibraryError(`${plan.family} is larger than the font library adds at once.`);
    out.push({ name: face.file, bytes, fontSource: sourceOf(plan, notice, face) });
  }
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
    if (!WOFF2_NAME.test(face.file)) throw new FontLibraryError(`${family.name} is damaged in the font library. Reinstall SiteOrigin Builder to restore it.`);
    const bytes = await fs.readFile(join(dir, id, face.file)).catch(() => null);
    if (!bytes || sha(bytes) !== face.sha256 || !notice.trim()) throw new FontLibraryError(`${family.name} is damaged in the font library. Reinstall SiteOrigin Builder to restore it.`);
    files.push({ name: face.file, bytes, fontSource: sourceOf(entry, notice, face) });
  }
  return { family: family.name, category: family.category, files };
}

/** Plans of Fontsource families looked at this session, by ID, so a preview and an Add ask once. */
const plans = new Map<string, Promise<FamilyPlan>>();
function cachedPlan(id: string, fetcher: Fetcher): Promise<FamilyPlan> {
  let p = plans.get(id);
  if (!p) {
    p = planFamily({ id }, fetcher);
    plans.set(id, p);
    p.catch(() => plans.delete(id));
    if (plans.size > 64) plans.delete(plans.keys().next().value!);
  }
  return p;
}

/**
 * A family's files to import into a project: shipped with the app, or downloaded from Fontsource. `family` is the
 * name the package gives it, which the import uses: a variable file's own tables often name only its default instance
 * ("Fira Code Light", "Newsreader 16pt 16pt").
 */
export async function acquireFamily(ref: LibraryFontRef, opts: { resources: string; fetch?: Fetcher; signal?: AbortSignal }): Promise<{ family: string; category?: FontCategory; files: AcquiredFile[]; note?: string }> {
  if (ref.source === 'bundled') return bundledFamily(libraryDir(opts.resources), ref.id);
  const fetcher = opts.fetch ?? platformFetch;
  const plan = await cachedPlan(ref.id, fetcher);
  const files = await downloadFamily(plan, fetcher, opts.signal);
  const note = leftOutNote(plan);
  return { family: plan.family, ...(plan.category ? { category: plan.category } : {}), files, ...(note ? { note } : {}) };
}

/** What adding a family leaves out: the numbered pieces Chinese, Japanese and Korean characters are split into. */
const leftOutNote = (plan: FamilyPlan) =>
  plan.left ? `${plan.family}’s ${plan.left} files of Chinese, Japanese or Korean characters are left out: those characters use a fallback font.` : undefined;

/** The file a preview draws with: the face of the family's own script when it has one, else upright Latin. */
function previewFace<T extends LibraryFace>(faces: readonly T[], id: string, script?: string): T | undefined {
  const upright = faces.filter((f) => f.style === 'normal');
  const of = (subset: string) => upright.find((f) => subsetOf(id, f.file) === subset);
  return (script && of(script)) || of('latin') || upright[0] || faces[0];
}

/** Preview files fetched this session, by package and file. */
const previews = new Map<string, Promise<Buffer>>();

/** One file of a family to draw a preview with, and the words to draw. */
export async function previewFamily(ref: LibraryFontRef, opts: { resources: string; fetch?: Fetcher }): Promise<{ bytes: Buffer; sample: string; note?: string }> {
  if (ref.source === 'bundled') {
    const family = libraryFamily(ref.id);
    const dir = libraryDir(opts.resources);
    const entry = family && (await readBundledLibrary(dir).catch(() => null))?.[ref.id];
    if (!family || !entry) throw new FontLibraryError('That font is not in the font library.');
    const script = family.sample ? family.subsets[0] : undefined;
    const face = previewFace(entry.faces, ref.id, script);
    if (!face || !WOFF2_NAME.test(face.file) || face.bytes > FILE_MAX) throw new FontLibraryError(`${family.name} has no file to preview.`);
    // Checked as an Add checks it: a damaged file is never sent to be drawn.
    const bytes = await fs.readFile(join(dir, ref.id, face.file)).catch(() => null);
    if (!bytes || sha(bytes) !== face.sha256) throw new FontLibraryError(`${family.name} is damaged in the font library. Reinstall SiteOrigin Builder to restore it.`);
    return { bytes, sample: family.sample ?? LIBRARY_SAMPLE };
  }
  const fetcher = opts.fetch ?? platformFetch;
  const plan = await cachedPlan(ref.id, fetcher);
  const face = previewFace(plan.faces, ref.id);
  if (!face) throw new FontLibraryError(`${plan.family} has no file to preview.`);
  const key = `${plan.package}/${face.file}`;
  let p = previews.get(key);
  if (!p) {
    p = fetchLimited(`${JSDELIVR_NPM}${plan.package}/files/${face.file}`, FILE_MAX, fetcher);
    previews.set(key, p);
    p.catch(() => previews.delete(key));
    if (previews.size > 32) previews.delete(previews.keys().next().value!);
  }
  const note = leftOutNote(plan);
  return { bytes: await p, sample: LIBRARY_SAMPLE, ...(note ? { note } : {}) };
}

/** Fontsource's variable families, fetched once a session (again after a failure). */
let listing: Promise<FontsourceListing[]> | null = null;
export function fontsourceListing(fetcher: Fetcher = platformFetch): Promise<FontsourceListing[]> {
  if (!listing) {
    listing = fetchLimited(CATALOGUE, TEXT_MAX, fetcher).then((buf) => parseListing(buf.toString('utf8')));
    listing.catch(() => (listing = null));
  }
  return listing;
}

/** Fontsource's list of families, kept to the variable ones under a licence the library takes, sorted by name. */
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
    if (!r || typeof r.id !== 'string' || !FONTSOURCE_ID_RE.test(r.id) || typeof r.family !== 'string' || !FONT_FAMILY_RE.test(r.family.trim())) continue;
    if (r.variable !== true || typeof r.license !== 'string' || !LICENSES.has(r.license) || r.category === 'icons') continue;
    const subsets = Array.isArray(r.subsets) ? r.subsets.filter((s): s is string => typeof s === 'string') : [];
    out.push({ id: r.id, family: r.family.trim().slice(0, 80), category: typeof r.category === 'string' ? r.category : 'other', subsets, italic: Array.isArray(r.styles) && r.styles.includes('italic') });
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
