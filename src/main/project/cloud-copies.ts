/**
 * A cloud drive's conflict copies of project documents (#3836). Dropbox, OneDrive, Google Drive and iCloud each keep a
 * second copy of a file two computers changed. Reading the project leaves them where they are (documents.ts); here the
 * author compares one with its original, and whichever is not kept goes to the project's recovery folder.
 */
import { promises as fs } from 'node:fs';
import { randomBytes } from 'node:crypto';
import type { CloudCopy } from '@shared/api';
import type { AssetRecord, AssetsDoc, AuthorsDoc, ProjectHandoverDoc, ProjectState, SiteDoc } from '@shared/types';
import { assetUsages } from '@pipeline/apply';
import { keepAuthorArchiveAddresses } from '@engine/collections';
import { sameFontFamily } from '@shared/fonts';
import { sameValue } from '@shared/same';
import { CONTENT_MODE_UNLOCK, contentModeOn } from '@shared/content-mode';
import { AUTHORS_FILE } from '@shared/authors';
import { HANDOVER_FILE, handoverPublication } from '@shared/handover-note';
import { canonicalJson } from '@shared/starter-parts';
import { findMissingAssetFiles } from './asset-files';
import { ASSETS_DOC, copiedDocument, DOC_DIR, isCanonicalPath, MANIFEST_FILE } from './documents';
import { ensureDir, readIfExists, safeJoin, sha, toJson } from './fsutil';

/** Where the copies settled in Project health go, inside the project. */
export const CLOUD_COPIES_DIR = '.siteorigin/recovery/cloud-copies';

/** Whether `copy` is a copy of one file, rather than of a component's or a collection's whole folder. */
export const copiesOneFile = (copy: CloudCopy): boolean => copy.kind !== 'component' && copy.kind !== 'collection';

/**
 * The documents a copy holds, as the project document each stands for, by the copy's file (both project-relative): the
 * one a copied file holds, or each document in a copied folder. Only plain files: a folder that cannot be read whole, or that holds a link or anything but its documents (what a system adds to a folder aside), throws, so a
 * document it holds is never taken as missing.
 */
export async function cloudCopyFiles(dir: string, copy: CloudCopy): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const st = await fs.lstat(safeJoin(dir, copy.path)).catch(() => null);
  if (copiesOneFile(copy)) {
    if (st?.isFile()) files.set(copy.original, copy.path);
    return files;
  }
  if (!st?.isDirectory()) return files;
  const walk = async (rel: string): Promise<void> => {
    const at = rel ? `${copy.path}/${rel}` : copy.path;
    for (const e of await fs.readdir(safeJoin(dir, at), { withFileTypes: true })) {
      const inner = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(inner);
      else if (!e.isFile()) throw new Error(`${at}/${e.name} is not a plain file or folder.`);
      else if (isCanonicalPath(`${copy.original}/${inner}`)) files.set(`${copy.original}/${inner}`, `${copy.path}/${inner}`);
      else if (!e.name.startsWith('.') && !/^(thumbs\.db|desktop\.ini)$/i.test(e.name))
        throw new Error(`${at}/${e.name} is no document of the project.`);
    }
  };
  await walk('');
  return files;
}

/**
 * The text to compare a copied folder by: each of its documents under its name in the folder, in order of name. A
 * copy of one file is compared as it is.
 */
export function comparedText(copy: CloudCopy, docs: Map<string, string>): string {
  if (copiesOneFile(copy)) return docs.get(copy.original) ?? '';
  return [...docs]
    .map(([path, text]) => [path.slice(copy.original.length + 1), text] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, text]) => `── ${name} ──\n${text.replace(/\n$/, '')}\n`)
    .join('\n');
}

/**
 * What a choice between an original and its copy is made against: the two as compared (`original` null when the
 * original is gone).
 */
export function comparedDigest(original: string | null, copy: string): string {
  return sha(`${original ?? ''}\u0000${copy}`);
}

/** An asset record without the details a client may change in Content mode (its name, its words, its groups). */
const assetFile = ({ name, description, altSuggestion, altSuggestionUnchecked, altPending, groups, ...rest }: AssetRecord) => {
  void [name, description, altSuggestion, altSuggestionUnchecked, altPending, groups];
  return canonicalJson(rest);
};
const own = <T>(record: Record<string, T> | undefined, id: string): T | undefined =>
  record && Object.hasOwn(record, id) ? record[id] : undefined;

/**
 * Why Content mode refuses keeping `doc` as the single document `original`, or null: the site's settings and styles are
 * its design, as is what the library's files are; its words, the notes and the author profiles are content.
 */
function contentModeProblem(state: ProjectState, original: string, doc: unknown): string | null {
  if (!contentModeOn(state)) return null;
  const refuse = (what: string) => `${what} changes the site’s design. ${CONTENT_MODE_UNLOCK}`;
  if (original === `${DOC_DIR}/site.json`) return refuse('Keeping a copy of the site settings');
  if (original === `${DOC_DIR}/tokens.json`) return refuse('Keeping a copy of the site styles');
  if (original === ASSETS_DOC) {
    const { assets } = doc as AssetsDoc;
    const now = state.assets.assets;
    const same = (id: string) => {
      const [a, b] = [own(now, id), own(assets, id)];
      // One only the copy has is an addition, which Content mode allows but for a font.
      return a ? !!b && assetFile(a) === assetFile(b) : b!.kind !== 'font';
    };
    if (![...new Set([...Object.keys(now), ...Object.keys(assets)])].every(same))
      return refuse('Keeping a copy of the asset library that has other files or fonts');
  }
  if (original === AUTHORS_FILE) {
    const { authors } = doc as AuthorsDoc;
    const changed = Object.entries(authors).some(
      ([id, a]) => canonicalJson(own(state.authors?.authors, id)?.imported) !== canonicalJson(a.imported)
    );
    if (changed) return refuse('Keeping a copy of the author directory that says where its authors were imported from');
  }
  return null;
}

/**
 * The documents to write to keep `text`, what a conflict copy of the single document `original` holds (#6446), in place of
 * the project's own: that document, fitted to the rest of the project where the app keeps the two in step, and the
 * manifest when the site's name changes with it. A `problem` instead when the rest of the project cannot take it. What
 * the project's own validation finds is left to it.
 */
export async function keptDocument(
  dir: string,
  state: ProjectState,
  original: string,
  text: string
): Promise<{ docs: Map<string, string>; problem?: undefined } | { problem: string }> {
  const doc = copiedDocument(original, text);
  if (doc === null) return { problem: 'It is not a whole document of this project.' };
  const locked = contentModeProblem(state, original, doc);
  if (locked) return { problem: locked };
  if (original === `${DOC_DIR}/site.json`) {
    const site = doc as SiteDoc;
    if (site.themeId !== state.site.themeId)
      return { problem: 'It was made with another theme. Switch the project to that theme first, or keep the original.' };
    // The pages are files of their own, which the drive syncs. One the copy lists that came since is held out of the
    // project while the original does not list it, so it comes in with the copy; one not here yet is waited for.
    const docs = new Map<string, string>();
    for (const page of site.pageOrder.filter((id) => !own(state.pages, id)).map((id) => `${DOC_DIR}/pages/${id}.json`)) {
      const held = isCanonicalPath(page) ? await readIfExists(safeJoin(dir, page)) : null;
      if (held === null)
        return {
          problem: 'It lists a page that is not in the project folder. Wait for the drive to sync that page, or keep the original.'
        };
      docs.set(page, held);
    }
    // Those the copy did not know of keep their place after its own.
    const pageOrder = [...new Set([...site.pageOrder, ...state.site.pageOrder])];
    docs.set(original, toJson({ ...site, pageOrder }));
    // The project's own file names it as the site is called (#2755).
    if (site.name !== state.manifest.name) docs.set(MANIFEST_FILE, toJson({ ...state.manifest, name: site.name }));
    return { docs };
  }
  if (original === ASSETS_DOC) {
    const { assets } = doc as AssetsDoc;
    const now = state.assets.assets;
    const used = Object.entries(assetUsages(state)).flatMap(([id, n]) => (n > 0 ? [id] : []));
    const named = (ids: string[], from: Record<string, AssetRecord>) =>
      `“${own(from, ids[0])!.name}”${ids.length > 1 ? ` and ${ids.length - 1} more` : ''}`;
    // A font is used by its family's name, which another record of it may not have.
    const gone = used.filter(
      (id) => own(now, id) && (!own(assets, id) || (own(now, id)!.font && !sameFontFamily(own(now, id)!, own(assets, id)!)))
    );
    if (gone.length) return { problem: `It does not have ${named(gone, now)}, which the site uses.` };
    // A record the site uses that names another file than now needs that file here: the drive may not have brought it yet.
    const moved = Object.fromEntries(
      used.flatMap((id) => (own(assets, id) && own(assets, id)!.file !== own(now, id)?.file ? [[id, assets[id]]] : []))
    );
    const missing = (await findMissingAssetFiles(dir, moved)).filter((m) => m.original).map((m) => m.assetId);
    if (missing.length)
      return {
        problem: `The file of ${named(missing, assets)}, which the site uses, is not in the project folder. Wait for the drive to sync it.`
      };
  }
  if (original === HANDOVER_FILE) {
    // Where the site is published stays as the project records it: only the note is the author's.
    const { published: _theirs, ...note } = doc as ProjectHandoverDoc;
    void _theirs;
    const published = handoverPublication(state.handover) ?? handoverPublication(doc as ProjectHandoverDoc);
    return { docs: new Map([[original, toJson({ ...note, ...(published ? { published } : {}) })]]) };
  }
  const docs = new Map([[original, text]]);
  if (original === AUTHORS_FILE) {
    // A new slug moves the author's archive pages: the addresses an export delivered keep working, as on an edit (#4333).
    const next = { ...state, authors: doc as AuthorsDoc, site: structuredClone(state.site) };
    for (const [id, a] of Object.entries(next.authors.authors)) {
      const was = own(state.authors?.authors, id);
      // Moved one by one, the addresses kept for one author would follow the other.
      if (was && Object.values(state.authors!.authors).some((o) => o.id !== id && o.slug.toLowerCase() === a.slug.toLowerCase()))
        return { problem: `${a.name} has another author’s slug in it. Change the slugs in the project first, or keep the original.` };
      if (was) keepAuthorArchiveAddresses(next, id, was.slug, a.slug);
    }
    if (!sameValue(next.site, state.site)) docs.set(`${DOC_DIR}/site.json`, toJson(next.site));
  }
  return { docs };
}

/**
 * Move a settled copy, whole, into the recovery folder under a name of its own: the file or folder as the drive left it.
 * Gives where it went, project-relative.
 */
export async function archiveCloudCopy(dir: string, copy: CloudCopy): Promise<string> {
  await ensureDir(safeJoin(dir, CLOUD_COPIES_DIR));
  const name = copy.path
    .slice(copy.path.lastIndexOf('/') + 1)
    .replace(/[^A-Za-z0-9._ ()-]+/g, '_')
    .slice(-80);
  const to = `${CLOUD_COPIES_DIR}/${Date.now()}-${randomBytes(4).toString('hex')}-${name}`;
  await fs.rename(safeJoin(dir, copy.path), safeJoin(dir, to));
  return to;
}
