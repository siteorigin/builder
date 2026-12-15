/**
 * The website as it is published (#1154): a standalone SvelteKit project of the published site alone, committed onto
 * a history of its own (`refs/heads/siteorigin-publish`) in the project's versions repository, which a later push
 * (#1157) sends to a host. Nothing kept back from visitors ever reaches it: not a draft page or entry, not a library
 * file the published pages do not use, not the brief, not an external source's settings or converter, not a credential.
 *
 * The publication is made from the same isolated copy the website export builds (the published site's generated
 * files, no editor markers, the library narrowed to what the pages use, photos without their location), whose
 * canonical documents are then replaced by the published state's own: drafts left out, every collection detached
 * from its source (its entries are the site's own, as synced), no brief and no sources, the library as it ships. The
 * tree is the snapshot allowlist's (snapshotPlace) over that copy, so what a saved version never holds a publication
 * never holds either, less the developer's own setup files and tests (developerOnly), which build no part of the website. Every text file of it is searched for the user's secrets and for addresses that carry a
 * password or token before anything is written.
 *
 * Its history is its own: the first publication is a root commit and each one after it follows the last, never a
 * saved version, so nothing a saved version holds is reachable from it. A tree the same as the last publication's makes
 * no commit. Whether the site differs from what was last published is told by the tree itself, hashed as Git would
 * without writing anything, so an edit to the brief, or an edit undone, changes nothing, and a picture replaced on
 * disk does.
 */
import { todayDate } from '@shared/dates';
import { holdingMode, passwordDeliveryStop, SITE_VISIBILITY_LABELS } from '@shared/site-visibility';
import { PAGE_PASSWORD_GIT_STOP, protectedRoutes } from '@shared/route-protection';
import { namesSvgIcon } from '@shared/asset-icons';
import { isShopifyConnection } from '@shared/shopify/connection';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import type { ComponentDefinition, NodeTree, ProjectState } from '@shared/types';
import { MIN_SECRET_LENGTH } from '@shared/sources';
import { siteTheme } from '@catalogue/index';
import { redirectKey } from '@generator/checks';
import { webMcpFormFile } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { publicationState } from '@engine/publication-state';
import { atScheduleMoment, inGenerationDay, nextScheduledTime, scheduleClock, scheduleNow, thisDay } from '@shared/generation-day';
import { SCHEDULED_KEY, SCHEDULED_WORKFLOW, scheduledMoment, scheduledWorkflow, type ScheduledRecord } from '@shared/scheduled-publish';
import { DRAFT_ASSETS_DIR } from './project/draft-assets';
import { defFile } from '@shared/component-paths';
import { runsOnNode } from '@shared/deploy-target';
import { holdsSecret } from './sources/sync';
import { createMainLane, eachInOrder } from './file-work';
import { openRegularFile } from './regular-file';
import { THREAD_BYTE_BUDGET, ThreadTaskError, type ThreadRun } from './thread-pool';
import {
  blobOid,
  publicationFileWork,
  textProblem,
  type PublicationFileInput,
  type PublicationFileOutput,
  type PublicationProblem
} from './publication-scan';
import { withoutCodeMarkers } from './codecheck';
import {
  BUILDS_ON,
  GIT_LIMITS,
  GitError,
  PUBLISH_BRANCH,
  PUBLISH_EMAIL,
  type GitRepository,
  type Identity,
  type Oid
} from './git/protocol';
import { developerOnly, snapshotPlace } from './project/snapshot-inventory';
import { CUSTOM_SOURCE_RE, isCanonicalPath, isCloudCopyDocument, readState, stateToDocs } from './project/documents';
import { readIfExists, sha, toJson } from './project/fsutil';
import { sameContent } from './project/session';
import {
  answeredAddressFile,
  carriesCodeMarker,
  cleanWebsiteMedia,
  shipFeedSizes,
  cleanWebsitePhotos,
  draftLinksStop,
  importSpecifiers,
  isGeneratedReadme,
  leaveOutDrafts,
  missingAssetsStop,
  missingWebsiteAssets,
  ownNotFoundFileStop,
  projectReadme,
  pruneWebsiteAssets,
  stripCodeMarkers,
  settleServerHook,
  settlePageModules,
  MANIFEST_PATH,
  SYNC_COMMAND,
  SYNC_SCRIPT,
  SYNC_THEME,
  themeNotice,
  componentThemesNotice,
  noticeFilesIn,
  portraitFiles,
  writeSamplePicturesNotice,
  writeStockPhotoCredits,
  uncleanableMessage,
  unusedComponents,
  variantCredits,
  websiteUse,
  withheldRoutes,
  withheldStaticFiles,
  writeScheduledScript
} from './export';

/** The publication's history in the versions repository: a branch of its own, never one with a saved version in it. */
export { PUBLISH_BRANCH };

/** Whether a publication carries the project file at `rel`: what a snapshot holds, but the developer's own setup files and tests. */
const carried = (rel: string) => snapshotPlace(rel).kind === 'tree' && !developerOnly(rel);

/**
 * Who commits a publication: the app, at the time it was made, in UTC, so it carries nothing of the computer. Its
 * author is the person publishing when they said who they are (#2662), at the same time, and the app otherwise.
 */
export const publicationIdentity = (now = Date.now()): Identity => ({
  name: 'SiteOrigin Studio',
  email: PUBLISH_EMAIL,
  timestamp: Math.floor(now / 1000),
  timezoneOffset: 0
});

// ---------------------------------------------------------------------------
// Git's names, worked out without writing anything
// ---------------------------------------------------------------------------

/** Git's name for a blob of these bytes (publication-scan.ts). */
export { blobOid };

/**
 * Git's name for the tree of these files, each a plain file (mode 100644, or 100755 for one that runs, as the
 * repository's writeFiles writes them), its folders made from their paths: the name writeFiles gives the same files,
 * worked out without writing them.
 */
export function treeOid(files: ReadonlyArray<{ path: string; oid: Oid; executable?: boolean }>): Oid {
  type Leaf = { oid: Oid; mode: string };
  type Dir = Map<string, Dir | Leaf>;
  const top: Dir = new Map();
  for (const f of files) {
    const parts = f.path.split('/');
    let dir = top;
    for (const name of parts.slice(0, -1)) {
      let next = dir.get(name);
      if (next === undefined) dir.set(name, (next = new Map()));
      if (!(next instanceof Map)) throw new Error(`${f.path} is inside a file of the publication.`);
      dir = next;
    }
    dir.set(parts[parts.length - 1], { oid: f.oid, mode: f.executable ? '100755' : '100644' });
  }
  const hash = (dir: Dir): Oid => {
    // Git sorts a folder's entries by their names' bytes, each folder's as if it ended in a slash.
    const entries = [...dir].map(([name, v]) =>
      v instanceof Map
        ? { name, mode: '40000', oid: hash(v), key: Buffer.from(`${name}/`) }
        : { name, mode: v.mode, oid: v.oid, key: Buffer.from(name) }
    );
    entries.sort((a, b) => Buffer.compare(a.key, b.key));
    const body = Buffer.concat(entries.flatMap((e) => [Buffer.from(`${e.mode} ${e.name}\0`), Buffer.from(e.oid, 'hex')]));
    return createHash('sha1').update(`tree ${body.length}\0`).update(body).digest('hex');
  };
  return hash(top);
}

// ---------------------------------------------------------------------------
// The published state's canonical documents
// ---------------------------------------------------------------------------

/**
 * The publication's state as its generated files are made from it: its own documents, each entry given back where it
 * came from (`source`, as `live` has it). The documents carry no source, but a page that shows a synced entry's ID in
 * its source (`externalId`) is the published site's as the website export makes it, with the IDs (#3054).
 */
export function generatedWithSources(projected: ProjectState, live: ProjectState): ProjectState {
  const collections = Object.fromEntries(
    Object.entries(projected.collections ?? {}).map(([id, c]) => {
      const was = Object.hasOwn(live.collections ?? {}, id) ? live.collections[id].entries : {};
      const entries = Object.fromEntries(
        Object.entries(c.entries).map(([eid, e]) => [
          eid,
          Object.hasOwn(was, eid) && was[eid].source ? { ...e, source: was[eid].source } : e
        ])
      );
      return [id, { ...c, entries }];
    })
  );
  return { ...projected, collections };
}

/** The project as it is published (publicationState): kept in the engine, for the script a publication runs (#5510). */
export { publicationState };

/**
 * The text of `state`'s canonical documents other than its library's, where a record in use is named by its ID. The
 * sample pictures a starter gave the project (`starterSite.pictures`, by asset ID) are bookkeeping, never a use (#6514).
 */
const namingDocsText = (state: ProjectState) =>
  [...stateToDocs({ ...withStarterPictures(state, new Set()), assets: { ...state.assets, assets: {} } })].map(([, t]) => t).join('\n');

/** `state` with its starter's record of sample pictures (`starterSite.pictures`) holding only those `ids` names. */
function withStarterPictures(state: ProjectState, ids: ReadonlySet<string>): ProjectState {
  const mark = state.manifest.starterSite;
  const pictures = mark?.pictures;
  if (!mark || !pictures || typeof pictures !== 'object') return state;
  const kept = Object.fromEntries(Object.entries(pictures).filter(([id]) => ids.has(id)));
  if (Object.keys(kept).length === Object.keys(pictures).length) return state;
  const { pictures: _pictures, ...rest } = mark;
  void _pictures;
  return { ...state, manifest: { ...state.manifest, starterSite: Object.keys(kept).length ? { ...rest, pictures: kept } : rest } };
}

/**
 * `state`'s library as the publication has it: the records its other canonical documents name (a page's picture, an
 * entry's image, the site's logo), and the fonts whose files the website in `dir` ships (styles name a font by its
 * family, never its record); a picture only a draft showed, or one deleted and kept for undo, leaves no name,
 * description or file name behind. A record whose original ships says what the website has of it: a photo cleaned of
 * its location is another file, of another size. The author's groups of images (#4223) are left out of a website's
 * publication; an editable project handed over (`keepGroups`) keeps them on the records it keeps, as it keeps their notes.
 */
export async function libraryAsShipped(dir: string, state: ProjectState, { keepGroups = false } = {}): Promise<ProjectState> {
  const text = namingDocsText(state);
  // Only a plain file of the publication's, of a size it can hold, is read: never a path that leads elsewhere.
  const files = new Set((await stagedFiles(dir)).filter((rel) => rel.startsWith('static/') && snapshotPlace(rel).kind === 'tree'));
  const readShipped = async (rel: unknown) =>
    typeof rel === 'string' && files.has(rel) && (await fs.stat(join(dir, rel))).size <= GIT_LIMITS.maxBlobBytes
      ? fs.readFile(join(dir, rel))
      : null;
  const assets: ProjectState['assets']['assets'] = {};
  for (const [id, record] of Object.entries(state.assets.assets)) {
    // A cropped picture's source (#1932) is no file of the website's: the publication has the picture its uses show.
    // The author's groups (#4223) only sort the library in Assets, and never go out either.
    const { edit, groups, ...rest } = record;
    const dropGroups = !keepGroups && Object.hasOwn(record, 'groups');
    const a = edit || dropGroups ? { ...rest, ...(keepGroups && groups !== undefined ? { groups } : {}) } : record;
    const shipped = await readShipped(a.file);
    // An SVG shown as an icon (#2112) is named as `asset:<id>`.
    if (!text.includes(JSON.stringify(id)) && !namesSvgIcon(text, id) && !(a.kind === 'font' && shipped)) continue;
    assets[id] =
      shipped && (shipped.length !== a.bytes || sha(shipped) !== a.hash) ? { ...a, bytes: shipped.length, hash: sha(shipped) } : a;
  }
  // The starter's record of its sample pictures keeps only those the publication has (#6514).
  return withStarterPictures({ ...state, assets: { ...state.assets, assets } }, new Set(Object.keys(assets)));
}

/**
 * The components the published state places: on its pages, in its header and footer, in every collection's layouts
 * (an entry's page and the archive's, whether or not they have pages now), inside those, and what code among them
 * declares it needs or was made from. Their documents name each other, so none of them can go.
 */
function placedComponents(state: ProjectState): Set<string> {
  const placed = new Set<string>();
  const take = (id: string) => {
    if (placed.has(id) || !Object.hasOwn(state.components, id)) return;
    placed.add(id);
    const def = state.components[id];
    if (def.kind === 'managed' && def.tree) walk(def.tree);
    if (def.kind === 'code') for (const dep of [...(def.dependencies ?? []), ...(def.generatedFrom ? [def.generatedFrom] : [])]) take(dep);
  };
  const walk = (tree: NodeTree | undefined) => {
    for (const n of Object.values(tree?.nodes ?? {})) if (n.kind === 'instance') take(n.definitionId);
  };
  for (const page of Object.values(state.pages)) walk(page);
  walk(state.site.shell.header);
  walk(state.site.shell.footer);
  for (const c of Object.values(state.collections ?? {})) {
    walk(c.settings.template);
    walk(c.settings.archiveTemplate);
  }
  return placed;
}

/** `state` without the components `ids` names, and the theme's record of them. */
function withoutComponents(state: ProjectState, ids: ReadonlySet<string>): ProjectState {
  if (!ids.size) return state;
  const keep = <T>(rec: Record<string, T>) => Object.fromEntries(Object.entries(rec).filter(([id]) => !ids.has(id)));
  return { ...state, components: keep(state.components), themeLock: { ...state.themeLock, components: keep(state.themeLock.components) } };
}

/**
 * `state` with the editor's markers taken out of every code component's code (see stripCodeMarkers): a component's
 * canonical document holds a theme's code itself, and an authored component's source is written from it. The name of
 * one whose code could not be read to take them out (it does not parse), which would carry them, or null. With
 * `keepTheme`, a theme's code keeps them, as an editable copy needs them to edit its text on the canvas (#6515).
 */
async function withoutEditorMarkers(
  state: ProjectState,
  { keepTheme = false } = {}
): Promise<{ state: ProjectState; marked: ComponentDefinition | null }> {
  const components = { ...state.components };
  for (const [id, def] of Object.entries(components)) {
    if (def.kind !== 'code' || typeof def.source !== 'string') continue;
    const clean = await withoutCodeMarkers(def.source);
    // Kept or not, they must come out of the generated website source, which is written from this code.
    if (carriesCodeMarker(clean)) return { state, marked: def };
    if (clean !== def.source && !(keepTheme && def.owner === 'theme')) components[id] = { ...def, source: clean };
  }
  return { state: { ...state, components }, marked: null };
}

/**
 * Put the canonical documents of `projected` (publicationState) in place of the staged copy's in `dir`: each one it
 * has written as it has it (an authored code component's source among them, its markers taken out), and every other
 * canonical document there (a draft's page, a source's settings, the brief, a component left out) removed.
 */
export async function writePublicationDocs(dir: string, projected: ProjectState): Promise<void> {
  const docs = stateToDocs(projected);
  // A source no component names stays: it is a module of the site's (a dropped component's went with it).
  for (const rel of await stagedFiles(dir))
    if (isCanonicalPath(rel) && !docs.has(rel) && !CUSTOM_SOURCE_RE.test(rel)) await fs.rm(join(dir, rel), { force: true });
  for (const [rel, text] of docs) {
    await fs.mkdir(dirname(join(dir, rel)), { recursive: true });
    await fs.writeFile(join(dir, rel), text);
  }
}

/** Every file in `dir`, by its path relative to it with forward slashes, sorted. Links and anything not a file are left out. */
export async function stagedFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string) => {
    for (const e of await fs.readdir(rel ? join(dir, rel) : dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(r);
      else if (e.isFile()) out.push(r);
    }
  };
  await walk('');
  return out.map((p) => p.split(sep).join('/')).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** What an editor or a file manager leaves beside a file it changed: a backup, a swap file, an autosave. */
const EDITOR_COPY = /(?:~|\.(?:bak|old|orig|rej|swp|swo|sav))$|^#.*#$|^\.#/i;

/** Take the sync script an exported project carries for its sources out of the copy in `dir`, and `npm run sync` with it. */
async function leaveOutSyncScript(dir: string): Promise<void> {
  await fs.rm(join(dir, SYNC_SCRIPT), { force: true });
  await fs.rmdir(dirname(join(dir, SYNC_SCRIPT))).catch(() => undefined);
  const path = join(dir, 'package.json');
  const text = await readIfExists(path);
  let pkg: { scripts?: Record<string, unknown> } | null = null;
  try {
    pkg = text === null ? null : (JSON.parse(text) as { scripts?: Record<string, unknown> });
  } catch {
    return;
  }
  const scripts = pkg?.scripts;
  if (!scripts || typeof scripts !== 'object' || scripts.sync !== SYNC_COMMAND) return;
  const { sync: _sync, ...rest } = scripts;
  void _sync;
  // Written as it was: its own indentation, its line ends, and a line end after.
  const indent = text!.match(/^\{\r?\n([ \t]+)"/)?.[1] ?? '\t';
  await fs.writeFile(
    path,
    `${JSON.stringify({ ...pkg, scripts: rest }, null, indent)}\n`.replace(/\n/g, text!.includes('\r\n') ? '\r\n' : '\n')
  );
}

/** The words a top-level canonical document's name is made of (siteorigin/site.json, theme-lock.json, ...). */
const DOCUMENT_WORDS = new Set(['site', 'tokens', 'assets', 'theme', 'lock', 'brief', 'tasks', 'published', 'authors']);

/**
 * Whether `rel` in the staged copy `dir` is a copy of a canonical document that is no document itself, which may still
 * say what a draft or the brief did: any other file in the documents' own folders (pages/, components/, collections/,
 * sources/), or a file at the top of siteorigin/ named after a document (`Copy of brief.json`, `site (1).json`) that
 * reads as one, with its schema version. Other files of the author's own there (data a component imports) stay.
 */
async function strayDocumentCopy(dir: string, rel: string): Promise<boolean> {
  const parts = rel.split('/');
  if (parts[0] !== 'siteorigin' || snapshotPlace(rel).kind === 'tree') return false;
  if (parts.length > 2) return ['pages', 'components', 'collections', 'sources'].includes(parts[1].toLowerCase());
  // Or after the marked code an export holds (CODE_MARKERS_FILE), which may be a removed component's.
  if (
    !/code[^a-z0-9]+markers/i.test(parts[1]) &&
    !parts[1]
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .some((w) => DOCUMENT_WORDS.has(w))
  )
    return false;
  try {
    const doc: unknown = JSON.parse((await readIfExists(join(dir, rel))) ?? '');
    return !!doc && typeof doc === 'object' && Object.hasOwn(doc, 'schemaVersion');
  } catch {
    return false;
  }
}

/**
 * The stop for a picture the website uses, or whose file is in `kept`, when its original is damaged or changed (#6386):
 * its record would go out as whatever the file now holds (libraryAsShipped). Null when there is none.
 */
async function suspectOriginalsStop(dir: string, state: ProjectState, kept: ReadonlySet<string>) {
  const found = (await missingWebsiteAssets(dir, state)).filter((m) => m.missing.originalProblem && (m.used || kept.has(m.asset.file)));
  return found.length ? { ok: false as const, ...missingAssetsStop(found), assetId: found[0].asset.id } : null;
}

/** What `projectPublishedOnly` made of a staged editable project, or why it stopped. */
export type PublishedOnlyProjection =
  | { ok: true; state: ProjectState; located: string[]; mediaLocated: string[] }
  | { ok: false; message: string; warnings: string[]; assetId?: string };

/**
 * Turn the staged editable project in `dir` (snapshotSource's, from `state`) into a published-only handoff (#2140):
 * the project a recipient can go on editing, holding nothing the website keeps back from visitors. Published pages
 * that link to drafts stop it, as they stop the website, and so does a file of the author's own at a draft's address.
 * Then: the published state's documents (publicationState: no drafts, no reference to one, detached from external
 * sources, no brief), Content mode kept, as it travels with every editable project; the published site's generated
 * files; the library narrowed to the files the website names and those of the records the documents still name (a
 * collection's layout with no entry published yet keeps its pictures), so an unused file and a cropped picture's
 * source go; every photo, video and recording without where it was made and the device that made it; and the library
 * as it then ships, with no crop to go back to. `day` is the one its generated files list dated entries on (#4227).
 */
export async function projectPublishedOnly(dir: string, state: ProjectState, day?: string): Promise<PublishedOnlyProjection> {
  const stop = (message: string, warnings: string[] = []): PublishedOnlyProjection => ({ ok: false, message, warnings });
  const draftStop = draftLinksStop(state);
  if (draftStop) return stop(draftStop.message, draftStop.warnings);
  const withheld = withheldStaticFiles(dir, state)[0];
  if (withheld)
    return stop(
      withheld.markdown
        ? `${withheld.file} is served at ${withheld.route} as the Markdown copy of the draft ${withheld.draft}, so the published content would still carry it. Remove or move the file, then export again.`
        : `${withheld.file} is served at ${withheld.route}, the address of the draft ${withheld.draft}, so the published content would still carry it. Remove or move the file, then export again.`
    );
  // A copy an editor left beside a file (a draft page's document saved as `.bak`, say) carries what it said.
  for (const rel of await stagedFiles(dir))
    if (EDITOR_COPY.test(rel.slice(rel.lastIndexOf('/') + 1))) await fs.rm(join(dir, rel), { force: true });
  const live = publishedState(state);
  // An editable project still, so the handover note for whoever receives it (#2406) goes too, as the project holds it.
  const shown = { ...publicationState(state), ...(state.handover ? { handover: state.handover } : {}) };
  // How the project opens for editing, and whether its writer updates the live site, go with it to whoever receives it.
  const { editingMode, publishPostsLive } = state.manifest;
  const handed =
    editingMode || publishPostsLive
      ? {
          ...shown,
          manifest: { ...shown.manifest, ...(editingMode ? { editingMode } : {}), ...(publishPostsLive ? { publishPostsLive } : {}) }
        }
      : shown;
  // An editable project still: a theme's canonical code keeps the markers its text is edited through on the canvas,
  // and only the generated website source is cleaned of them, below (#6515).
  const cleaned = await withoutEditorMarkers(handed, { keepTheme: true });
  if (cleaned.marked)
    return stop(
      `The code of ${cleaned.marked.name} could not be read, so the editor's markers could not be taken out of it. Fix its code, then export again.`
    );
  let projected = cleaned.state;
  await leaveOutDrafts(dir, live, generatedWithSources(projected, live), undefined, { made: day, built: day });
  await settleServerHook(dir);
  await settlePageModules(dir);
  const atDraft = await draftAddressFileStop(dir, state, live, 'the published content would still carry it', 'export again');
  if (atDraft) return stop(atDraft);
  // The files of every record the documents still name stay, a cropped picture's source apart: it is no file of theirs.
  const text = namingDocsText(projected);
  const keep = new Set(
    Object.values(projected.assets.assets).flatMap((a) =>
      text.includes(JSON.stringify(a.id)) ? [a.file, ...(a.variants ?? []).map((v) => v.file)] : []
    )
  );
  const suspect = await suspectOriginalsStop(dir, projected, keep);
  if (suspect) return suspect;
  const credits = await variantCredits(dir, projected);
  await pruneWebsiteAssets(dir, projected, keep);
  // A cropped or rotated picture's original the website itself uses by its path is not left out, and the handoff never
  // carries one: the author changes that use first.
  // Only a record the documents still name shows a file in its own right: an unused one is pruned with the rest.
  const shownFiles = new Set([...keep].map((f) => f.toLowerCase()));
  for (const a of Object.values(projected.assets.assets)) {
    const source = a.edit?.source.file;
    if (
      typeof source !== 'string' ||
      shownFiles.has(source.toLowerCase()) ||
      !(await fs.lstat(join(dir, source)).then(
        (st) => st.isFile(),
        () => false
      ))
    )
      continue;
    return stop(
      `The website uses the original of ${a.name.trim() || basename(a.file)} from before it was cropped or rotated (${source}), so the published content would still carry it. Change what uses ${basename(source)} to the edited picture, then export again.`
    );
  }
  // Every photo, video and recording the handoff carries, wherever it is: one the author's own code imports from
  // outside src/ and static/ is handed over too (#2140).
  const photos = await cleanWebsitePhotos(dir, projected, credits, ['']);
  const media = await cleanWebsiteMedia(dir, projected, ['']);
  const unclean = uncleanableMessage(photos, media, 'the published content');
  if (unclean) return stop(unclean);
  await shipFeedSizes(dir, projected);
  // An editable project: the author's groups of the images it keeps go with them (#4223).
  projected = await libraryAsShipped(dir, projected, { keepGroups: true });
  // A theme component's code is in its document, where every editable project keeps the editor's markers: the copy's
  // first opening generates its file from there, so its text can be typed over on the canvas (#6503).
  const components = { ...projected.components };
  for (const def of Object.values(components)) {
    const marked = def.sourcePath === undefined ? state.components[def.id]?.source : undefined;
    // Only markers are put back: anything else the projection took out of the code stays out.
    if (marked !== undefined && marked !== def.source && (await withoutCodeMarkers(marked)) === def.source)
      components[def.id] = { ...def, source: marked };
  }
  projected = { ...projected, components };
  await writePublicationDocs(dir, projected);
  // As the source export ships it: no marker in the generated files, which opening the copy writes back from the
  // canonical code (stripCodeMarkers).
  await stripCodeMarkers(dir, projected);
  // Nothing else under siteorigin/ that a saved version would not hold: no stray copy of a document left out.
  // A document the handoff holds stays, whatever a saved version would make of its path.
  const docs = stateToDocs(projected);
  for (const rel of await stagedFiles(dir))
    if (!docs.has(rel) && (await strayDocumentCopy(dir, rel))) await fs.rm(join(dir, rel), { force: true });
  return { ok: true, state: projected, located: photos.located, mediaLocated: media.located };
}

/**
 * Why a copy whose generated files are `live`'s cannot go out, or null: a route file the generator does not own (one of
 * the author's own beside a draft's page, or a page it no longer lists as its own) would still answer at an address
 * kept back, or a layout of the author's own would show around the website's page there. A route group's folder
 * (`(shop)`) is no part of the address. An archive's own page at such an address, or an old address's kept working
 * there, is the generator's; any other route file there is not. `consequence` and `again` finish the sentence.
 */
async function draftAddressFileStop(
  dir: string,
  state: ProjectState,
  live: ProjectState,
  consequence: string,
  again: string
): Promise<string | null> {
  const owned = new Set(
    Object.keys(
      (JSON.parse((await readIfExists(join(dir, 'siteorigin/generated-manifest.json'))) ?? '{}') as { files?: Record<string, string> })
        .files ?? {}
    )
  );
  const answering = new Map<string, string[]>();
  for (const f of await stagedFiles(dir)) {
    const m = /^src\/routes\/(?:(.*)\/)?\+(?:page|server)\b[^/]*$/.exec(f);
    if (!m) continue;
    const url = `/${(m[1] ?? '')
      .split('/')
      .filter((seg) => seg && !/^\(.*\)$/.test(seg))
      .join('/')}/`
      .replace(/^\/\/$/, '/')
      .toLowerCase();
    answering.set(url, [...(answering.get(url) ?? []), f]);
  }
  for (const { route, draft, answered } of withheldRoutes(state, live)) {
    const file = (answering.get(redirectKey(route)) ?? []).find((f) => !answered || !owned.has(f));
    if (file)
      return `${file} answers at ${route}, the address of the draft ${draft}, so ${consequence}. Remove or move the file, then ${again}.`;
  }
  const around = await answeredAddressFile(dir, state, live);
  return around
    ? `${around.file} is at ${around.route}, the address of the draft ${around.draft}, so ${consequence}. Remove or move the file, then ${again}.`
    : null;
}

/**
 * A publication that publishes its scheduled entries itself (#5510): pushed to `branch`, with `cli` the sync script it
 * runs (scripts/sync-cli.ts); none in a build that has no script, which then stops a publication with entries waiting.
 */
export interface ScheduledPublication {
  branch: string;
  cli: string | null;
}

/** A library file's path in static/assets/ by plain names: one held back goes to the same path below draft-assets/. */
const heldLibraryPath = (f: unknown): f is string =>
  typeof f === 'string' &&
  f.startsWith('static/assets/') &&
  f.split('/').every((p) => p !== '' && p !== '.' && p !== '..' && !/[\\:\0]/.test(p));

/**
 * The library files in static/assets/ (originals and copies) that the scheduled entries `approved` keeps call for and
 * the website now makes no use of (`used`, its portraits among them): those of every record its documents name by ID
 * or as an icon, as libraryAsShipped keeps one, and the portraits of the authors they credit.
 */
function waitingFiles(approved: ProjectState, used: ReadonlySet<string>): Set<string> {
  const text = namingDocsText(approved);
  const out = new Set(portraitFiles(approved));
  for (const [id, a] of Object.entries(approved.assets.assets))
    if (text.includes(JSON.stringify(id)) || namesSvgIcon(text, id))
      for (const f of [a.file, ...(a.variants ?? []).map((v) => v.file)]) out.add(f);
  return new Set([...out].filter((f) => heldLibraryPath(f) && !used.has(f)));
}

/** The ID each synced entry of `state` that `approved` keeps has in its source, by entry ID: what a template can show of it. */
function externalIdsOf(state: ProjectState, approved: ProjectState): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [cid, c] of Object.entries(approved.collections ?? {}))
    for (const eid of Object.keys(c.entries)) {
      const id = state.collections?.[cid]?.entries?.[eid]?.source?.externalId;
      if (typeof id === 'string') out[eid] = id;
    }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * Give the staged publication in `dir` what publishes its scheduled entries (#5510), its documents written: the
 * library files `waiting` names held in siteorigin/draft-assets/ (out of static/, which the host serves), the sync
 * script and the theme it makes pages with, the workflow that runs it every hour, and what its files show recorded in
 * generated-manifest.json (ScheduledRecord): the scheduled entries on the website at `at`, and the hash of each file
 * the generator makes of those documents for it on `day`, as the script works them out. The paths it adds beyond what a
 * publication carries; or, when a file the website uses (`used`) or a waiting one is reached by a spelling other than its
 * own on the disk, so that two paths could be one file (`taken`), nothing, for the publication to stop.
 */
async function carryScheduled(
  dir: string,
  waiting: ReadonlySet<string>,
  used: ReadonlySet<string>,
  scheduled: ScheduledPublication,
  externalIds: Record<string, string>,
  at: number,
  day: string
): Promise<{ extra: string[] } | { taken: string }> {
  const extra: string[] = [];
  // Every file below static/ by its own spelling on the disk. A path that reaches a file under another spelling (a disk
  // that ignores case or Unicode form) may be one file with another path: a waiting one can't be held back safely, and a
  // used one would go out under the disk's spelling alone, so the website would ask for it by a name the host doesn't
  // have. Either stops the publication before anything moves.
  const spelled = new Set(
    (await fs.readdir(join(dir, 'static'), { recursive: true, withFileTypes: true }).catch(() => []))
      .filter((e) => e.isFile())
      .map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join('/'))
  );
  const reaches = async (rel: string) => (await fs.lstat(join(dir, rel)).catch(() => null)) !== null;
  const otherwise = async (rels: Iterable<string>) => {
    const out: string[] = [];
    for (const rel of [...rels].sort())
      if (rel.normalize('NFKC').toLowerCase().startsWith('static/') && !spelled.has(rel) && (await reaches(rel))) out.push(rel);
    return out;
  };
  const [alias] = await otherwise(new Set([...waiting, ...used]));
  if (alias !== undefined) return { taken: alias };
  for (const rel of [...waiting].sort()) {
    const from = join(dir, rel);
    const st = await fs.lstat(from).catch(() => null);
    if (!st?.isFile()) continue;
    const held = `${DRAFT_ASSETS_DIR}/${rel.slice('static/assets/'.length)}`;
    await fs.mkdir(dirname(join(dir, held)), { recursive: true });
    await fs.rename(from, join(dir, held));
    extra.push(held);
  }
  // The documents as the script reads them back.
  const docs = await readState(dir);
  await writeScheduledScript(dir, docs, scheduled.cli!);
  extra.push(SYNC_THEME);
  await fs.mkdir(dirname(join(dir, SCHEDULED_WORKFLOW)), { recursive: true });
  await fs.writeFile(join(dir, SCHEDULED_WORKFLOW), scheduledWorkflow(scheduled.branch));
  extra.push(SCHEDULED_WORKFLOW);
  const clock = scheduleClock(docs, at);
  const record: ScheduledRecord = {
    live: clock ? clock.split(',') : [],
    at: scheduledMoment(docs, at),
    day,
    ...(Object.keys(externalIds).length ? { externalIds } : {})
  };
  const path = join(dir, MANIFEST_PATH);
  const manifest = JSON.parse((await readIfExists(path)) ?? '{}') as Record<string, unknown>;
  await fs.writeFile(path, toJson({ ...manifest, [SCHEDULED_KEY]: record }));
  return { extra };
}

export type Projection =
  { ok: true; state: ProjectState; files: StagedFile[] } | { ok: false; message: string; warnings: string[]; assetId?: string };

/** The settings files at the project's top that a build runs, and the modules they load. */
const BUILD_CONFIGS = ['vite.config.js', 'vite.config.ts', 'svelte.config.js'];
const MODULE_ENDINGS = ['', '.js', '.mjs', '.cjs', '.ts', '.mts', '.json', '/index.js', '/index.ts'];

/**
 * Why a build of the publication could not run where it is published, or null: a build setting at the project's top
 * loads a file of the project's (`./build-options.js`) that a publication does not carry. `staged` is every file of the
 * copy, before what a publication does not carry is taken out.
 */
async function buildInputProblem(dir: string, staged: readonly string[]): Promise<string | null> {
  const have = new Set(staged);
  for (const config of BUILD_CONFIGS) {
    if (!have.has(config)) continue;
    for (const spec of importSpecifiers((await readIfExists(join(dir, config))) ?? '', { runtime: true })) {
      if (!spec.startsWith('./') && !spec.startsWith('../')) continue;
      const base = spec
        .split('/')
        .reduce<string[]>((parts, part) => (part === '..' ? parts.slice(0, -1) : part === '.' || !part ? parts : [...parts, part]), [])
        .join('/');
      const found = MODULE_ENDINGS.map((end) => base + end).find((rel) => have.has(rel));
      if (found && !carried(found))
        return `${config} loads ${found}, which a publication does not carry. Move it into src/, then prepare the publication again.`;
    }
  }
  return null;
}

/**
 * Why the canonical documents copied are not the ones the project holds (an edit made outside the app that it has not
 * read yet), or null. The session's own rule for a document on disk (sameContent); an authored component's source as
 * the copy has it, its markers taken out.
 */
async function documentsUnread(dir: string, state: ProjectState): Promise<boolean> {
  // The handover note (#2406) and the WordPress migration record (#5770) are the project's but never the website's: the
  // build's copy leaves them out.
  const { handover: _handover, wordpressMigration: _migration, ...built } = state;
  void _handover;
  void _migration;
  const docs = stateToDocs(built);
  const paths = new Set([
    ...(await stagedFiles(dir)).filter(isCanonicalPath),
    ...[...docs.keys()].filter((p) => snapshotPlace(p).kind === 'tree')
  ]);
  for (const p of paths) {
    let mine = docs.get(p) ?? null;
    // A cloud drive's conflict copy (#3836) is no document the project reads either.
    if (mine === null && (await isCloudCopyDocument(p, (at) => readIfExists(join(dir, at))))) continue;
    // A source there that no component names (a helper beside the components) is no document the project reads.
    if (mine === null && CUSTOM_SOURCE_RE.test(p)) continue;
    if (mine !== null && CUSTOM_SOURCE_RE.test(p)) mine = await withoutCodeMarkers(mine);
    if (!sameContent(p, await readIfExists(join(dir, p)), mine)) return true;
  }
  return false;
}

/**
 * Turn the staged copy of the project in `dir` (the website build's: snapshotSource with forBuild, from `state`) into
 * the publication, and list its files. In order: a build setting that loads a file a publication cannot carry stops;
 * everything a snapshot never holds, and every copy an editor left beside a file, goes, so nothing of theirs decides
 * what the website uses; documents the project has not read yet stop; the stops a website export makes (links to
 * drafts, a file at a draft's address, a not-found page of the author's own); the published state's components, without
 * those it neither places nor imports (their files going with them), and its generated files; a route file still
 * answering at a draft's address stops, as does a used library file that is missing; the library narrowed to what the
 * website uses and its photos cleaned; then the published state's canonical documents, the sync script gone, and the
 * README for a site without drafts. `day` is the one its generated files list dated entries on (#4227).
 */
export async function projectPublication(
  dir: string,
  state: ProjectState,
  day?: string,
  scheduled?: ScheduledPublication
): Promise<Projection> {
  const stop = (message: string, warnings: string[] = []): Projection => ({ ok: false, message, warnings });
  // A publication carries the whole website's source for a host to build, which a holding page can't keep visitors out
  // of (#2616): it waits until the site is Public again.
  const held = holdingMode(state.site);
  if (held)
    return stop(
      `${SITE_VISIBILITY_LABELS[held]} is on, and a publication carries the whole website for its host to build. Set Who can see the site back to Public in Site visibility, or export or publish the website instead, then prepare the publication again.`
    );
  // Password protected (#2618): a host that builds the source would put the whole website live with no password.
  const locked = passwordDeliveryStop(state.site, 'git');
  if (locked) return stop(locked);
  // Password protected pages (#5515) likewise: the source carries them, and the host's build checks no password.
  if (protectedRoutes(publishedState(state)).length) return stop(PAGE_PASSWORD_GIT_STOP);
  const staged = await stagedFiles(dir);
  const input = await buildInputProblem(dir, staged);
  if (input) return stop(input);
  for (const rel of staged)
    if (!carried(rel) || EDITOR_COPY.test(rel.slice(rel.lastIndexOf('/') + 1))) await fs.rm(join(dir, rel), { force: true });
  if (await documentsUnread(dir, state))
    return stop('The project changed on disk while the publication was being prepared. Prepare the publication again in a moment.');
  const draftStop = draftLinksStop(state);
  if (draftStop) return { ok: false, ...draftStop };
  const withheld = withheldStaticFiles(dir, state)[0];
  if (withheld)
    return stop(
      withheld.markdown
        ? `${withheld.file} is served at ${withheld.route} as the Markdown copy of the draft ${withheld.draft}, so publishing the website would publish it there. Remove or move the file, then prepare the publication again.`
        : `${withheld.file} is served at ${withheld.route}, the address of the draft ${withheld.draft}, so publishing the website would publish it there. Remove or move the file, then prepare the publication again.`
    );
  const ownNotFound = ownNotFoundFileStop(dir);
  if (ownNotFound) return stop(ownNotFound);
  // The copy's generated files are the published site's (leaveOutDrafts): what they import is what the website uses.
  const live = publishedState(state);
  let projected = publicationState(state);
  // Publishing its scheduled entries itself (#5510), the publication's documents are those the author approved: the
  // entries out of drafts, each whatever its time (one that can't be read still kept back), while its files show the
  // website as it is now. Only while one of them is still waiting for its time, with the script to publish it.
  const at = scheduleNow();
  let approved: ProjectState | null = scheduled ? atScheduleMoment(Infinity, () => publicationState(state)) : null;
  if (approved && nextScheduledTime(approved, at) === undefined) approved = null;
  // Never quietly without it: the publication would take the workflow off the branch while the switch still says it publishes them.
  if (approved && !scheduled?.cli)
    return stop(
      'The script that publishes scheduled posts from the repository is missing from this copy of SiteOrigin Studio. Reinstall it, or turn off publishing scheduled posts while the app is closed, then push again.'
    );
  // An old address the website keeps now that an entry still waiting would take over stays among them, for the script to
  // let go of once that entry is published.
  if (approved) {
    // Those it keeps between two entries' times too. The generator leaves out, at any moment, one a page or an entry
    // holds the address of then, or that leads nowhere then.
    const times: number[] = [];
    for (let t = nextScheduledTime(approved, at); t !== undefined; t = nextScheduledTime(approved, t)) times.push(t);
    const redirects = new Map((approved.site.redirects ?? []).map((r) => [r.from, r] as const));
    // Each on the day of its time, as a run then makes it (an archive of what's coming reads the day).
    const onItsDay = (t: number) => inGenerationDay(todayDate(new Date(t)), () => publicationState(state), t);
    for (const site of [projected, ...times.map(onItsDay)])
      for (const r of site.site.redirects ?? []) if (!redirects.has(r.from)) redirects.set(r.from, r);
    approved = { ...approved, site: { ...approved.site, ...(redirects.size ? { redirects: [...redirects.values()] } : {}) } };
  }
  const placed = placedComponents(approved ?? projected);
  const dropped = new Set((await unusedComponents(dir, live, approved ? placed : [])).filter((id) => !placed.has(id)));
  // Their files go before anything reads the copy for what the website uses: a picture only their code named goes too.
  for (const id of dropped)
    for (const rel of new Set([defFile(live.components[id]), webMcpFormFile(live.components[id])]))
      await fs.rm(join(dir, rel), { force: true });
  const cleaned = await withoutEditorMarkers(withoutComponents(projected, dropped));
  if (cleaned.marked)
    return stop(
      `The code of ${cleaned.marked.name} could not be read, so the editor's markers could not be taken out of it. Fix its code, then prepare the publication again.`
    );
  projected = cleaned.state;
  if (approved) {
    const kept = await withoutEditorMarkers(withoutComponents(approved, dropped));
    if (kept.marked)
      return stop(
        `The code of ${kept.marked.name} could not be read, so the editor's markers could not be taken out of it. Fix its code, then prepare the publication again.`
      );
    approved = kept.state;
  }
  await leaveOutDrafts(dir, live, generatedWithSources(projected, live), undefined, { made: day, built: day });
  await settleServerHook(dir);
  await settlePageModules(dir);
  const atDraft = await draftAddressFileStop(
    dir,
    state,
    live,
    'publishing the website would publish it there',
    'prepare the publication again'
  );
  if (atDraft) return stop(atDraft);
  const missing = (await missingWebsiteAssets(dir, projected)).filter((m) => m.used);
  if (missing.length) return { ok: false, ...missingAssetsStop(missing), assetId: missing[0].asset.id };
  // Scheduled entries waiting for their time keep the library files only they show (#5510): cleaned as the website's
  // are, and then held out of static/, where the host would serve them before their entries are published.
  const portraits = portraitFiles(projected);
  const used = approved ? new Set([...(await websiteUse(dir, projected)).used, ...portraits]) : new Set<string>();
  const waiting = approved ? waitingFiles(approved, used) : new Set<string>();
  const shown = approved ?? projected;
  const suspect = await suspectOriginalsStop(dir, shown, new Set([...portraits, ...waiting]));
  if (suspect) return suspect;
  const credits = await variantCredits(dir, shown);
  // The author directory goes with the site, as the published posts credit it (#4327), so their portraits do too,
  // though no page shows one yet (#4325); one only a pruned profile showed goes unless the site uses it elsewhere.
  await pruneWebsiteAssets(dir, projected, new Set([...portraits, ...waiting]));
  const photos = await cleanWebsitePhotos(dir, shown, credits);
  const unclean = uncleanableMessage(photos, await cleanWebsiteMedia(dir, shown));
  if (unclean) return stop(unclean);
  // The feed says each episode's size as its recording now ships (#2207), as the library below does.
  await shipFeedSizes(dir, projected);
  projected = await libraryAsShipped(dir, projected);
  if (approved) approved = await libraryAsShipped(dir, approved);
  await writePublicationDocs(dir, approved ?? projected);
  await leaveOutSyncScript(dir);
  const scheduledFiles = approved
    ? await carryScheduled(dir, waiting, used, scheduled!, externalIdsOf(state, approved), at, day ?? thisDay())
    : { extra: [] };
  if ('taken' in scheduledFiles)
    return stop(
      `${scheduledFiles.taken} is stored on this computer under another spelling of its name, so it could be the same file as another of the website's, and the scheduled entries' files could not be held back until their time. Replace ${basename(scheduledFiles.taken)} in Assets, or give the file the spelling the website uses, then prepare the publication again.`
    );
  const { extra } = scheduledFiles;
  // The sample pictures' notice the library as shipped calls for (#3803), before the README that names it.
  await writeSamplePicturesNotice(dir, projected);
  // And the stock photos' credits (#5205), for the photos that ship.
  await writeStockPhotoCredits(dir, projected);
  const readme = await readIfExists(join(dir, 'README.md'));
  if (readme !== null && isGeneratedReadme(readme))
    await fs.writeFile(
      join(dir, 'README.md'),
      projectReadme(
        projected.site.name,
        false,
        themeNotice(siteTheme(projected), noticeFilesIn(dir), componentThemesNotice(projected)),
        false,
        false,
        null,
        runsOnNode(projected.site),
        false,
        '',
        isShopifyConnection(projected.site.shopify)
      )
    );
  const listed = await publicationFiles(dir, extra);
  if (!listed.ok) return stop(listed.message);
  return { ok: true, state: projected, files: listed.files };
}

// ---------------------------------------------------------------------------
// The tree and what is checked in it
// ---------------------------------------------------------------------------

/** One file of the staged publication as listed, before any of it is read: its path in the tree, where it is, its size. */
export interface StagedFile {
  path: string;
  /** Where it is in the staged copy. */
  abs: string;
  size: number;
  /** A file that runs (a script a build step calls), as the copy has it; never on Windows, which has no such bit. */
  executable: boolean;
  /** The file listed, so the one read is known to be it. */
  ino: number;
  dev: number;
}

/** One file of a publication: its path in the tree, its size and blob's name, and its bytes read again when wanted. */
export interface PublicationFile {
  path: string;
  size: number;
  oid: Oid;
  /** A file that runs (a script a build step calls), as the copy has it; never on Windows, which has no such bit. */
  executable: boolean;
  read(): Promise<Uint8Array>;
}

const executableMode = (mode: number) => process.platform !== 'win32' && (mode & 0o111) !== 0;

/**
 * The files of the staged publication in `dir` the snapshot allowlist takes, listed by their stat alone; or why they
 * cannot be one (too large, or too many), told by their sizes before any is read. publicationContents reads and names
 * each.
 */
export async function publicationFiles(
  dir: string,
  extra: readonly string[] = []
): Promise<{ ok: true; files: StagedFile[] } | { ok: false; message: string }> {
  const listed: StagedFile[] = [];
  const also = new Set(extra);
  for (const path of await stagedFiles(dir)) {
    if (!carried(path) && !also.has(path)) continue;
    const abs = join(dir, path);
    const st = await fs.lstat(abs);
    if (!st.isFile()) return { ok: false, message: changedMessage(path) };
    listed.push({ path, abs, size: st.size, executable: executableMode(st.mode), ino: st.ino, dev: st.dev });
  }
  const big = listed.find((f) => f.size > GIT_LIMITS.maxBlobBytes);
  if (big)
    return {
      ok: false,
      message: `${big.path} is larger than a publication can hold (${GIT_LIMITS.maxBlobBytes / 1024 / 1024} MB). Make it smaller or take it out of the website, then prepare the publication again.`
    };
  if (listed.reduce((n, f) => n + f.size, 0) > GIT_LIMITS.maxTotalBytes)
    return {
      ok: false,
      message: `The website is larger than a publication can hold (${GIT_LIMITS.maxTotalBytes / 1024 / 1024 / 1024} GB). Take some files out of it, then prepare the publication again.`
    };
  if (listed.length > GIT_LIMITS.maxEntries)
    return { ok: false, message: `The website has more files than a publication can hold (${GIT_LIMITS.maxEntries}).` };
  return { ok: true, files: listed };
}

const changedMessage = (path: string) => `${path} changed while the publication was being prepared. Prepare the publication again.`;
const NAMED_MESSAGE = 'A file of the website is named with one of your secrets. Rename it, then prepare the publication again.';
const problemMessage = (path: string, problem: Exclude<PublicationProblem, null>) =>
  problem === 'secret'
    ? `${path} holds one of your secrets. Take it out, then prepare the publication again.`
    : `${path} holds a web address or setting with a password or access token in it. Take the credential out, then prepare the publication again.`;

/** The secrets worth looking for: each once, and long enough to tell from ordinary text. */
const searchable = (values: readonly string[]) => [
  ...new Set(values.filter((v) => typeof v === 'string' && v.length >= MIN_SECRET_LENGTH))
];

/** Why a publication's file stops it: the message says which file without ever saying what was found. */
class PublicationStop extends Error {}

/**
 * Runs one file's work (publication-scan.ts publicationFileWork): in the app, on the main process's task threads
 * (thread-client.ts, set by index.ts); otherwise here.
 */
export type PublicationFileRunner = (run: ThreadRun<PublicationFileInput>) => Promise<PublicationFileOutput>;

/** The lane a publication's files are worked on in, on the main process, one at a time (file-work.ts createMainLane). */
const mainLane = createMainLane();

/** A file's work done on the main process, one at a time. */
export const publicationOnMainProcess: PublicationFileRunner = (run) =>
  mainLane(run.signal, async (signal) => {
    const { value } = await run.prepare(signal);
    if (signal.aborted) throw signal.reason;
    return publicationFileWork(value);
  });

let fileRunner: PublicationFileRunner = publicationOnMainProcess;

/** Where each file's work runs from now on: the task threads (index.ts), or null for the main process. */
export function setPublicationFileRunner(runner: PublicationFileRunner | null): void {
  fileRunner = runner ?? publicationOnMainProcess;
}

/** A file's work on the task threads, or on the main process when they would not take it or failed it. */
async function runFileWork(run: ThreadRun<PublicationFileInput>): Promise<PublicationFileOutput> {
  try {
    return await fileRunner(run);
  } catch (e) {
    // The caller's abort, or the file's own failure (it changed) stands; only the threads' refusal or failure is
    // worked around, the same work done here instead.
    if (run.signal?.aborted || !(e instanceof ThreadTaskError)) throw e;
    return publicationOnMainProcess(run);
  }
}

/** How many files are worked on at once: enough to keep every task thread busy, far fewer than may wait for one. */
const PUBLICATION_WINDOW = 8;
/** What working on a file holds beside its bytes and text: its request, its answer, the hash state. */
const TASK_OVERHEAD = 64 * 1024;

/**
 * The most memory a file's work holds (ThreadRun.bytes): its bytes (read with one more, to tell a file that grew), and
 * when its text is searched, that text and the two copies made of it to read escaped addresses (each up to twice its
 * bytes, as UTF-16), with the secrets searched for in every form they are written.
 */
function workBytes(size: number, searched: boolean, secrets: readonly string[]): number {
  const read = size + 1 + TASK_OVERHEAD;
  if (!searched) return read;
  return read + 7 * (size + 1) + 16 * secrets.reduce((n, v) => n + v.length, 0);
}

/**
 * The bytes of the staged file `f`, still the file listed, a plain file of the size it was listed at and with the same
 * mode, reached through no link, read into a buffer of their own to move to a task thread or the Git worker.
 */
async function readStaged(f: StagedFile): Promise<{ bytes: Uint8Array; length: number }> {
  const opened = await openRegularFile(f.abs).catch(() => null);
  if (!opened) throw new PublicationStop(changedMessage(f.path));
  try {
    const { stat, handle } = opened;
    if (stat.size !== f.size || stat.ino !== f.ino || stat.dev !== f.dev || executableMode(stat.mode) !== f.executable)
      throw new PublicationStop(changedMessage(f.path));
    // A buffer of its own, exactly its size, so it moves to a thread or the Git worker as it is, never copied.
    const bytes = new Uint8Array(f.size);
    for (let n = 0; n < f.size;) {
      const { bytesRead } = await handle.read(bytes, n, f.size - n, n);
      // Cut short while it was read.
      if (bytesRead === 0) throw new PublicationStop(changedMessage(f.path));
      n += bytesRead;
    }
    // Grown while it was read.
    if ((await handle.read(new Uint8Array(1), 0, 1, f.size)).bytesRead > 0) throw new PublicationStop(changedMessage(f.path));
    return { bytes, length: f.size };
  } finally {
    await opened.handle.close().catch(() => undefined);
  }
}

/**
 * The staged file `f` read again to be written, held to the same checks as its first read: one grown or made to run
 * since, or replaced, is a file that changed (its bytes the repository checks itself, against the name they were given).
 */
async function readForCommit(f: StagedFile): Promise<Uint8Array> {
  try {
    return (await readStaged(f)).bytes;
  } catch (e) {
    if (e instanceof PublicationStop) throw new GitError('changed', `${f.path} changed while the publication was being prepared.`);
    throw e;
  }
}

/**
 * The staged files `files` (publicationFiles), each read once, a few at once, on the main process's task threads: its
 * blob named as Git names it and, with `secrets`, its text searched for them and for an address or setting with a
 * password or token in it, whose file stops the publication (an empty list still searches for those). The bytes named
 * are the bytes searched. Whether a file's name holds a secret is asked here, before its bytes are read. The first
 * file in order that stops it is the one said, never saying what was found; one that changed since it was listed
 * stops it too. `signal` stops it with a `cancelled` GitError.
 */
export async function publicationContents(
  files: readonly StagedFile[],
  opts: { secrets?: readonly string[]; signal?: AbortSignal } = {}
): Promise<{ ok: true; files: PublicationFile[] } | { ok: false; message: string }> {
  const scan = opts.secrets !== undefined;
  const secrets = searchable(opts.secrets ?? []);
  try {
    const named = await eachInOrder(
      files,
      opts.signal,
      async (f, signal): Promise<PublicationFile> => {
        // Its name first, here: what the engine or the library would make of a secret in it too (holdsSecret).
        if (secrets.length && holdsSecret(f.path, secrets)) throw new PublicationStop(NAMED_MESSAGE);
        const fits = workBytes(f.size, scan, secrets) <= THREAD_BYTE_BUDGET;
        const run = (maxText: number): ThreadRun<PublicationFileInput> => ({
          bytes: workBytes(f.size, scan && maxText > 0, secrets),
          signal,
          prepare: async () => {
            const read = await readStaged(f);
            // The secrets go only where the text is searched: a file only named carries none (nor counts them).
            const searched = scan && maxText > 0;
            return { value: { ...read, path: f.path, scan, secrets: searched ? secrets : [], maxText }, transfer: [read.bytes] };
          }
        });
        // Text too large to search within the task threads' memory is named there, then searched here (as a file the
        // threads refuse is): a picture or video of any size is named on a thread alone.
        let out = await runFileWork(run(fits ? Number.MAX_SAFE_INTEGER : 0));
        if (out.unscanned) {
          const searched = await publicationOnMainProcess(run(Number.MAX_SAFE_INTEGER));
          // Read again to be searched: other bytes than those named are a file that changed in between.
          if (searched.oid !== out.oid) throw new PublicationStop(changedMessage(f.path));
          out = searched;
        }
        if (out.problem) throw new PublicationStop(problemMessage(f.path, out.problem));
        return { path: f.path, size: f.size, oid: out.oid, executable: f.executable, read: () => readForCommit(f) };
      },
      { window: PUBLICATION_WINDOW, cancelled: () => new GitError('cancelled', 'Preparing the publication was stopped.') }
    );
    return { ok: true, files: named };
  } catch (e) {
    if (e instanceof PublicationStop) return { ok: false, message: e.message };
    throw e;
  }
}

/**
 * Why files outside a publication cannot go out (a Node.js server's package files, export.ts), by a publication's
 * rules: one of them holds one of the user's secret `values`, or an address with a password or token in it (a
 * lockfile's with a token in its query too), or its name holds a secret. Says which file without ever saying what was
 * found (a file named with a secret is not named). Null when nothing was found.
 */
export async function credentialProblem(
  files: ReadonlyArray<{ path: string; read(): Promise<Uint8Array> }>,
  values: readonly string[]
): Promise<string | null> {
  const secrets = searchable(values);
  for (const f of files) {
    if (secrets.length && holdsSecret(f.path, secrets)) return NAMED_MESSAGE;
    const problem = textProblem(f.path, await f.read(), secrets);
    if (problem) return problemMessage(f.path, problem);
  }
  return null;
}

// ---------------------------------------------------------------------------
// The publication's history
// ---------------------------------------------------------------------------

/** The tree of the last publication, or null when there is none (or no repository yet). Writes nothing. */
export async function publishedTree(repo: GitRepository): Promise<{ commit: Oid; tree: Oid } | null> {
  if (!(await repo.exists())) return null;
  const commit = await repo.resolveRef(PUBLISH_BRANCH);
  if (!commit) return null;
  return { commit, tree: (await repo.readCommit(commit)).tree };
}

export interface CommittedPublication {
  commit: Oid;
  tree: Oid;
  /** False when the tree was the last publication's, so no commit was made. */
  changed: boolean;
}

/**
 * Why a publication stopped. `code`, only when doing it again may be all it takes (#4625): another Git held the
 * publication branch (`locked`), or the Git worker ran out of time (`timeout`).
 */
type Failed = { ok: false; message: string; warnings: string[]; assetId?: string; code?: 'locked' | 'timeout' };
/** What preparing a publication did: its commit, or why it stopped (having moved nothing). */
export type PreparedPublication = ({ ok: true } & CommittedPublication) | Failed;
/**
 * Whether the website differs from its last publication: `prepared` is that publication's commit (null when none has
 * been prepared, which `changed` then always says), or why the website cannot be published as it is.
 */
export type PublicationStatus = { ok: true; prepared: Oid | null; changed: boolean } | Failed;

/**
 * Commit `files` (named and checked: publicationContents) onto the publication's history after `last` (publishedTree, read before
 * the files were made), making the repository first if the project has none. Each file is written as a blob of its
 * own, so no request carries more than one file, then the tree from their names, then a commit that follows `last`
 * (none: the first is a root commit), and the branch is moved only from `last`, so a publication made meanwhile is a
 * conflict rather than one built on unseen. A tree the same as `last`'s writes and moves nothing, once the branch is
 * seen to be at `last` still. A move whose outcome the worker lost is read back: it happened if the branch is at the
 * new commit, and is said as unknown otherwise.
 *
 * `after`, when given, is the publication the new one follows in place of `last` (#2289): the one the host holds (null:
 * none), so publications prepared here and never sent (a publish stopped or refused) are left out of its history, and
 * never reach the host with whatever they held. The branch still moves only from `last`; a tree the same as `after`'s
 * moves it back to `after`, which the host already holds.
 *
 * `after.adopted` (#3896): `after` is the host's own history, which the author chose to publish over, not a publication.
 * The new one is always a commit of its own, naming that commit as what it builds on (BUILDS_ON), even with the same
 * files, so the publication branch never points at the host's commit itself.
 *
 * `author`, when given, is who the new commit names as its author (#2662): the person publishing. Its committer is the
 * app's publication marker all the same, which a push checks. An author changed alone makes no new commit.
 */
export async function commitPublication(
  repo: GitRepository,
  files: readonly PublicationFile[],
  last: { commit: Oid; tree: Oid } | null,
  opts: {
    message?: string;
    now?: number;
    signal?: AbortSignal;
    after?: { commit: Oid; tree: Oid; adopted?: boolean } | null;
    author?: { name: string; email: string };
  } = {}
): Promise<CommittedPublication> {
  const call = opts.signal ? { signal: opts.signal } : {};
  const base = opts.after === undefined ? last : opts.after;
  const adopted = !!opts.after?.adopted;
  const unchanged = async (tree: Oid): Promise<CommittedPublication> => {
    if (base!.commit !== last?.commit) {
      await repo.advanceRef(PUBLISH_BRANCH, base!.commit, last?.commit ?? null, call);
      return { commit: base!.commit, tree, changed: true };
    }
    const at = await repo.resolveRef(PUBLISH_BRANCH, call);
    if (at !== last!.commit) throw new GitError('conflict', 'The publication branch moved while this one was being prepared.', at);
    return { commit: last!.commit, tree, changed: false };
  };
  if (!adopted && base?.tree === treeOid(files)) return unchanged(base.tree);
  await repo.init(call);
  for (const f of files) {
    // Checked by the repository before it is written, against the name its bytes were given when they were searched,
    // so bytes other than those searched are never stored.
    const bytes = await f.read();
    let written: Oid;
    try {
      written = await repo.writeBlob({ bytes, oid: f.oid }, call);
    } catch (e) {
      if (e instanceof GitError && e.code === 'changed')
        throw new GitError('changed', `${f.path} changed while the publication was being prepared.`);
      throw e;
    }
    if (written !== f.oid) throw new GitError('corrupt', `The versions repository stored ${f.path} as something else.`);
  }
  const tree = await repo.writeFiles(
    files.map((f) => ({ path: f.path, oid: f.oid, ...(f.executable ? { mode: '100755' as const } : {}) })),
    call
  );
  // The tree as the repository named it: a name worked out here that differs (a name Git spells another way) only
  // costs a status that says the site changed.
  if (!adopted && tree === base?.tree) return unchanged(tree);
  const who = publicationIdentity(opts.now);
  const author = opts.author ? { ...who, name: opts.author.name, email: opts.author.email } : who;
  const message = opts.message ?? 'Publish the website';
  const commit = await repo.writeCommit(
    {
      tree,
      parents: base ? [base.commit] : [],
      author,
      committer: who,
      message: adopted ? `${message}\n\n${BUILDS_ON}: ${base!.commit}\n` : message
    },
    call
  );
  try {
    await repo.advanceRef(PUBLISH_BRANCH, commit, last?.commit ?? null, call);
  } catch (e) {
    // The worker lost track of whether the branch moved: it did if it is at this commit now. If even that cannot be
    // read, the outcome is said as unknown.
    if (!(e instanceof GitError && e.code === 'outcome-unknown')) throw e;
    const at = await repo.resolveRef(PUBLISH_BRANCH, call).catch(() => undefined);
    if (at !== commit) throw e;
  }
  return { commit, tree, changed: true };
}
