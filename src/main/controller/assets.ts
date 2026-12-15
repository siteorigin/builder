/**
 * The open project's assets, moved out of the Controller (#3716): importing files, the smaller copies made of images,
 * image edits and web copies, finding a file that moved, and the fences every write into the project goes through.
 */
import { dialog } from 'electron';
import { constants as fsConstants, promises as fs } from 'node:fs';
import { basename, isAbsolute, join, relative } from 'node:path';
import type {
  DescriberRoute,
  FontFileData,
  ImportAssetsResult,
  ImportChoices,
  ImportReview,
  ImportReviewRow,
  SavedAltReview,
  WebCopyPlan
} from '@shared/api';
import { originalUnusable } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import type { AltReview, AssetRecord, FontSource } from '@shared/types';
import { altUnchecked } from '@shared/asset-alt';
import { linksNow, mediaUsesPhrase } from '@shared/media-uses';
import { mediaUses } from '@pipeline/apply';
import type { Diagnostic } from '@pipeline/validate';
import { readLibraryImage, listNames } from '../export';
import { ProjectSession } from '../project/session';
import {
  AUDIO_EXTENSIONS,
  DOCUMENT_EXTENSIONS,
  FONT_EXTENSIONS,
  IMAGE_EXTENSIONS,
  IMPORT_IMAGE_EXTENSIONS,
  VIDEO_EXTENSIONS,
  fontName,
  importAssetBatch,
  makePendingCopies,
  MEDIA_PARALLEL,
  isAssetOfKind,
  inspectLibraryImage,
  isOpaquePicture,
  libraryWebCopyPlan,
  locateAssetFile,
  measuredWebCopyPlan,
  originalNameOf,
  restoreAssetFiles,
  restoreEditSource,
  reviewAudioFile,
  reviewImportFile,
  MovingPicture,
  storeImageEdit,
  storeImageConversion,
  storeLibraryWebCopy,
  type StoredFile,
  type WriteFence
} from '../project/assets';
import { editSourceOf, fitEdit, sameEdit, settleEdit, type ImageEdit } from '@shared/image-edit';
import { CONVERT_LABELS, isConvertMime, isCopyMime, type ConvertMime } from '@shared/picture-formats';
import { CONTENT_MODE_UNLOCK, contentModeOn } from '@shared/content-mode';
import { heicDecoder, type PhotoDecoder } from '../project/photo-convert';
import { findMissingAssetFiles, missingFileDiagnostics, missingParts } from '../project/asset-files';
import { safeJoin } from '../project/fsutil';
import { fontCoverage, fontTypography } from '../project/media';
import type { FaceTypography, FamilyTypography, FontTypography } from '@shared/font-features';
import { familyKey, installedFonts } from '@catalogue/fonts';
import { createHash } from 'node:crypto';
import { readAtMost } from '../regular-file';
import { FONT_FAMILY_RE, isValidFontAsset } from '@shared/fonts';
import { themeFontSampleFace } from '@catalogue/fonts';
import { siteTheme, packFileDigest, type OnTheme } from '@catalogue/index';
import { readPackFile } from '../packs/files';
import { LibraryImageReader } from '../project/library-image';
import { perf, timed } from '../perf';
import type { ControllerContext, Coordinators } from './context';
import type { AutoAlt } from '../auto-alt';
import type { LibraryImport, StockImport } from './support';

/** The image a recovery was made for changed (relinked, removed) before its files could be written. */
class AssetChanged extends Error {}

/**
 * A library record is still as it was: its file and hash, and for an image its crop and turn and the source they are
 * made of (#4640): two crops of one picture can make the very same file.
 */
const asItWas = (now: AssetRecord, was: AssetRecord) =>
  now.file === was.file && now.hash === was.hash && sameEdit(now.edit, was.edit) && now.edit?.source.hash === was.edit?.source.hash;

/**
 * A project font file's bytes: only a file really inside the project, wherever a link in its path leads, and no larger
 * than a font is read at. Null when it can't be read.
 */
async function readProjectFont(dir: string, a: AssetRecord): Promise<Buffer | null> {
  try {
    const [root, path] = await Promise.all([fs.realpath(dir), fs.realpath(join(dir, a.file))]);
    const rel = relative(root, path);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
    // Opened without waiting, so a pipe at the path can never hold the read up; it is no file and is refused.
    const fh = await fs.open(path, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0));
    try {
      const st = await fh.stat();
      if (!st.isFile() || st.size > MAX_FONT_FILE) return null;
      // Never more than the cap, though the file grow after its stat.
      return await readAtMost(fh, st.size, MAX_FONT_FILE);
    } finally {
      await fh.close();
    }
  } catch {
    return null;
  }
}

const sameFontSource = (a: FontSource | undefined, b: FontSource) =>
  !!a && a.package === b.package && a.license === b.license && a.notice === b.notice && a.unicodeRange === b.unicodeRange;

/** Real web fonts are far smaller; a font file is read whole for the editor's samples. */
const MAX_FONT_FILE = 32 * 1024 * 1024;

/**
 * How often an import gives the pictures it added the copies made of them so far (#979), besides once at its end: each
 * time is one change, so the library is written and the editor sent the project once rather than once a picture.
 */
const COPIES_FILL_MS = 5000;

/** What font files offer (#4527), by their bytes' SHA-256: the same file is unpacked once however often it is asked about. */
const typographyCache = new Map<string, Promise<FontTypography | null>>();
const TYPOGRAPHY_CACHE_MAX = 256;
function typographyOf(bytes: Buffer): Promise<FontTypography | null> {
  const key = createHash('sha256').update(bytes).digest('hex');
  let hit = typographyCache.get(key);
  if (hit) {
    // Most recently used last, so the oldest is the one let go.
    typographyCache.delete(key);
    typographyCache.set(key, hit);
    return hit;
  }
  hit = fontTypography(bytes);
  typographyCache.set(key, hit);
  // A file that could not be read is asked about afresh next time, unless a newer ask has taken its place.
  const asking = hit;
  void hit.then((r) => r ?? (typographyCache.get(key) === asking && typographyCache.delete(key)));
  if (typographyCache.size > TYPOGRAPHY_CACHE_MAX) typographyCache.delete(typographyCache.keys().next().value!);
  return hit;
}

/** Each kind of library file, as "it is not …" names it. */
const KIND_NOUN: Record<AssetRecord['kind'], string> = {
  image: 'an image',
  font: 'a font',
  document: 'a document',
  video: 'a video',
  audio: 'a recording'
};

/** An import's answer, with the operations an AI run's font family made, for that run (library.ts). */
export type ImportAssetsAnswer = ImportAssetsResult & { ops?: EditOperation[] };

/** The open project's assets and the writes into its folder. */
export class AssetCoordinator {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  /** What Assets asks about the library images it shows, read once for both questions and remembered under each file's stat. */
  private libraryImages = new LibraryImageReader(
    () => this.context.session?.settleMs ?? 3000,
    (path, a, early) => inspectLibraryImage(path, a, true, early)
  );

  /**
   * Project health's entries for library files missing from the project folder, from a look at the folder now. Nothing
   * is kept or published: Project health keeps its own look, which the folder watch refreshes.
   */
  async fileDiagnostics(): Promise<Diagnostic[]> {
    const session = this.context.session;
    if (!session) return [];
    const state = session.state;
    try {
      return missingFileDiagnostics(state, await findMissingAssetFiles(session.dir, state.assets.assets));
    } catch {
      return [];
    }
  }

  /** What private metadata an image asset's original carries. Only a library file inside the project is read. */
  photoMetadata(assetId: string): Promise<{ location: boolean; device: boolean } | null> {
    return timed(
      'controller.photoMetadata',
      () => this.photoMetadataNow(assetId),
      (r) => ({ answered: !!r, location: r?.location ?? false, device: r?.device ?? false })
    )();
  }

  private async photoMetadataNow(assetId: string): Promise<{ location: boolean; device: boolean } | null> {
    const s = this.context.session;
    const a = s?.state.assets.assets[assetId];
    return (s && a && (await this.libraryImages.facts(s.dir, a))?.metadata) || null;
  }

  /** The file chooser for importing: images (HEIC photos and TIFF files included), fonts, documents, videos, audio, or all of them. Null when it was closed. */
  private async chooseImportFiles(only?: AssetRecord['kind'], single = false): Promise<string[] | null> {
    const groups = {
      image: { name: 'Images', extensions: IMPORT_IMAGE_EXTENSIONS },
      font: { name: 'Fonts', extensions: FONT_EXTENSIONS },
      document: { name: 'Documents', extensions: DOCUMENT_EXTENSIONS },
      video: { name: 'Videos', extensions: VIDEO_EXTENSIONS },
      audio: { name: 'Audio', extensions: AUDIO_EXTENSIONS }
    };
    const r = await dialog.showOpenDialog(this.context.getWindow()!, {
      title: only === 'audio' ? 'Import audio' : only ? `Import ${only}s` : 'Import images, fonts, documents, videos or audio',
      properties: single ? ['openFile'] : ['openFile', 'multiSelections'],
      filters: only
        ? [groups[only]]
        : [
            {
              name: 'Images, fonts, documents, videos and audio',
              extensions: [...IMPORT_IMAGE_EXTENSIONS, ...FONT_EXTENSIONS, ...DOCUMENT_EXTENSIONS, ...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS]
            },
            groups.image,
            groups.font,
            groups.document,
            groups.video,
            groups.audio
          ]
    });
    return r.canceled ? null : r.filePaths;
  }

  /** The platform's HEIC decoder (sips on macOS), or null where there is none. */
  photoDecoder: PhotoDecoder | null = heicDecoder();

  /** Writing alt text for new images automatically (#4269), when the app has it (app/providers.ts): none in a test without it. */
  autoAlt: AutoAlt | null = null;

  /** Whether `s` is still the project open, and not closing: what automatic alt text asks before each step (#4269). */
  private openNow(s: ProjectSession) {
    return () => this.context.session === s && !this.peers.lifecycle.closing;
  }

  /** Have the pictures of `s` admitted for automatic alt text described (#4269), while it is the project open. */
  altPending(s: ProjectSession) {
    if (this.context.session === s && this.autoAlt && !s.readOnly) this.autoAlt.kick(s, this.openNow(s));
  }

  /** The model new pictures wait for automatic alt text from (#4269), while the switch takes them, else null. */
  altRoute(): DescriberRoute | null {
    return this.autoAlt?.admitting() ?? null;
  }

  /**
   * Pictures an import of `s` just added waiting for automatic alt text (#4269), marked under `route` (`altRoute` when
   * it marked them): admitted for that model alone, and described after the import.
   */
  admitAlt(s: ProjectSession, assets: readonly AssetRecord[], route: DescriberRoute | null) {
    if (this.context.session === s && this.autoAlt && route && assets.some((a) => a.altPending))
      this.autoAlt.admit(s, this.openNow(s), assets, route);
  }

  /** An image added now, waiting for automatic alt text (#4269) when the switch takes it (`route`): one with no words of its own. */
  awaitingAlt(record: AssetRecord, route: DescriberRoute | null): AssetRecord {
    return record.kind === 'image' && !record.altSuggestion?.trim() && route ? { ...record, altPending: true } : record;
  }

  /**
   * Imports into the project one at a time: each batch finds the pictures the one before it added, so the same
   * photo imported twice at once is still one asset. The slow work of a batch happens inside, so a second batch
   * waits for the first.
   */
  private importQueue: Promise<unknown> = Promise.resolve();

  serialImport<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.importQueue.then(fn, fn);
    this.importQueue = p.catch(() => undefined);
    return p;
  }

  /**
   * As serialImport, but `fn` answers before all its work is done: the caller has `answer` at once, and the next import
   * waits for `rest` too (the copies of the pictures an import added, #979).
   */
  private serialImportAnswering<T>(fn: () => Promise<{ answer: T; rest?: Promise<unknown> }>): Promise<T> {
    const p = this.importQueue.then(fn, fn);
    this.importQueue = p
      .then(
        (r) => r.rest,
        () => undefined
      )
      .catch(() => undefined);
    return p.then((r) => r.answer);
  }

  /**
   * Library images whose copies an opening of a project is making now (#979), by ID: by the import that added them, or
   * by copyPending. An opening's own: one that closed while its copies were made never holds up the next one's.
   */
  private copying = new WeakMap<ProjectSession, Set<string>>();

  private copyingIn(s: ProjectSession) {
    let ids = this.copying.get(s);
    if (!ids) this.copying.set(s, (ids = new Set()));
    return ids;
  }

  /** The copy runs under way or waiting their turn, which an export waits for, so the site it builds has every copy. */
  private copyRuns = new Set<Promise<unknown>>();

  /**
   * Images whose copies could not be made because their file is missing or is not the picture recorded (`id:hash`), in
   * this opening: not tried again until the file is located.
   */
  copiesFailed = new Set<string>();

  /**
   * Make the copies of library images added before them (copiesPending, #979), a few at a time, and give the records the
   * copies written: once every COPIES_FILL_MS while they are made, so a long batch keeps what it has made if the app
   * stops, and once at the end. Each is one change (ProjectSession.fillCopies), no step of History. Runs in an import's
   * turn, holding off the asset sweep. Resolves once every copy is made or the project closed. An image still waiting at
   * the end (undone and redone meanwhile, or its copies refused while an AI request ran) is made again, unless the
   * project could not be written; one whose file is missing or another picture waits until it is located.
   */
  private makeCopies(s: ProjectSession, records: readonly AssetRecord[]): Promise<void> {
    const todo = [...records];
    const fence = this.writeFence(s);
    const fills: Array<{ assetId: string; file: string; hash: string; variants: Array<{ width: number; file: string }> }> = [];
    let lastFill = Date.now();
    // Whether the project refused a fill or a write for a reason that holds (it cannot be written now): nothing is made again.
    let stuck = false;
    let filling: Promise<void> | null = null;
    const fill = () => {
      if (filling || !fills.length) return;
      // One batch at a time: copies made while it is saved wait for the next (or the last).
      filling = (async () => {
        const batch = fills.splice(0);
        const r = await s.fillCopies(batch).catch(() => null);
        // Copies refused while an AI request runs are given at the end, when it may have finished.
        if (r?.busy) fills.unshift(...batch);
        else if (!r?.ok) stuck = true;
        filling = null;
      })();
    };
    const lane = async () => {
      for (let r = todo.shift(); r; r = todo.shift()) {
        if (this.context.session !== s || this.peers.lifecycle.closing) return;
        let variants: Array<{ width: number; file: string }> | null;
        try {
          variants = await makePendingCopies(s.dir, r, fence);
        } catch {
          // A write that failed (a full disk): tried again when the library next changes or the project opens.
          stuck = true;
          continue;
        }
        if (!variants) {
          // Copies the project closed before (or a quit) are made when it opens again.
          if (this.context.session === s && !this.peers.lifecycle.closing) this.copiesFailed.add(`${r.id}:${r.hash}`);
          continue;
        }
        fills.push({ assetId: r.id, file: r.file, hash: r.hash, variants });
        // Each change sends the editor the project and writes the library again: copies wait to be given together.
        if (Date.now() - lastFill >= COPIES_FILL_MS) {
          lastFill = Date.now();
          fill();
        }
      }
    };
    const claimed = this.copyingIn(s);
    const run = s
      .withImport(async () => {
        await Promise.all(Array.from({ length: Math.max(1, Math.min(MEDIA_PARALLEL, todo.length)) }, lane));
        while (filling) await filling;
        fill();
        while (filling) await filling;
      })
      .finally(() => {
        for (const r of records) claimed.delete(r.id);
        this.copyRuns.delete(run);
        if (
          !stuck &&
          this.context.session === s &&
          !this.peers.lifecycle.closing &&
          records.some((r) => s.state.assets.assets[r.id]?.copiesPending === true)
        )
          this.copyPending(s);
      });
    this.copyRuns.add(run);
    return run;
  }

  /**
   * Make the copies of every library image still waiting for them that no import is making (#979): ones a quit or a
   * crash left unmade, and ones Undo, Redo, a restored version or an outside edit brought back still waiting. In an
   * import's turn, after any import before it; an export waits for it from now.
   */
  copyPending(s: ProjectSession) {
    // Never while the project closes: its runs stop at once, and the next opening makes what is left.
    if (s.readOnly || this.context.session !== s || this.peers.lifecycle.closing || s.activeRun) return;
    const claimed = this.copyingIn(s);
    const waiting = Object.values(s.state.assets.assets).filter(
      (a) => a.copiesPending === true && !claimed.has(a.id) && !this.copiesFailed.has(`${a.id}:${a.hash}`)
    );
    if (!waiting.length) return;
    for (const a of waiting) claimed.add(a.id);
    const queued: Promise<unknown> = this.serialImport(() =>
      this.context.session === s ? this.makeCopies(s, waiting) : Promise.resolve(waiting.forEach((a) => claimed.delete(a.id)))
    )
      .catch(() => undefined)
      .finally(() => this.copyRuns.delete(queued));
    this.copyRuns.add(queued);
  }

  /** Until the copies being made now, or waiting their turn, are made: a site exported after it has every copy. */
  async copiesMade(): Promise<void> {
    while (this.copyRuns.size) await Promise.all([...this.copyRuns]).catch(() => undefined);
  }

  /**
   * Choose files to import (the chooser, unless `paths` are given) and say what each would become, writing nothing:
   * which HEIC photos and TIFF images are converted, which large photos could be added as web-sized copies, which can't be added.
   */
  async reviewImport(paths?: string[], only?: AssetRecord['kind'], single = false): Promise<ImportReview | null> {
    return timed(
      'controller.reviewImport',
      () => this.reviewImportNow(paths, only, single),
      (r) => ({ rows: r?.rows.length ?? 0 })
    )();
  }

  private async reviewImportNow(paths?: string[], only?: AssetRecord['kind'], single = false): Promise<ImportReview | null> {
    const s = this.context.session;
    if (!s) return null;
    // A read-only project imports nothing: the import that follows says why.
    if (s.readOnly) return { paths: paths ?? [], rows: [] };
    const files = paths ?? (await this.chooseImportFiles(only, single));
    if (!files || this.context.session !== s) return null;
    const rows: ImportReviewRow[] = [];
    for (const f of files) {
      const name = basename(f);
      if ((!only || only === 'image') && isAssetOfKind(f, 'image'))
        rows.push(await reviewImportFile(f, { converter: !!this.photoDecoder, opaque: isOpaquePicture }));
      // A recording the import would refuse is named now, with the import's reason.
      else if ((!only || only === 'audio') && isAssetOfKind(f, 'audio')) rows.push(await reviewAudioFile(f));
      else if (only ? isAssetOfKind(f, only) : isAssetOfKind(f, 'font') || isAssetOfKind(f, 'document') || isAssetOfKind(f, 'video'))
        rows.push({ path: f, name, bytes: 0, action: 'import' });
      // What the import would skip or refuse, the review names, so it is never counted among the files added.
      else
        rows.push({
          path: f,
          name,
          bytes: 0,
          action: 'refuse',
          reason: only
            ? `it is not ${KIND_NOUN[only]}.`
            : 'only JPEG, PNG, WebP, GIF, AVIF, SVG, HEIC and TIFF images, WOFF2, WOFF, TTF or OTF fonts, PDF, Word, Excel, PowerPoint, OpenDocument, text, CSV or ZIP documents, MP4 or WebM videos, and MP3, M4A, Ogg, Opus or WAV audio can be added.'
        });
    }
    return { paths: files, rows };
  }

  /**
   * Import files. `only` limits a picker that can only use one kind, before anything is written to the project.
   * `choices` is what the author confirmed in a review (see reviewImport): it holds for the opening it was made in.
   */
  async importAssets(
    paths?: string[],
    only?: AssetRecord['kind'],
    choices?: ImportChoices,
    library?: LibraryImport,
    stock?: StockImport
  ): Promise<ImportAssetsAnswer> {
    const s = this.context.session;
    if (!s) return { ok: false, assetIds: [] };
    if (library && library.session !== s)
      return { ok: false, assetIds: [], message: 'The project was closed before the font could be added.' };
    if (s.readOnly) return { ok: false, assetIds: [], message: s.readOnly.reason };
    if (choices && choices.opening !== this.peers.lifecycle.workspaceKey)
      return { ok: false, assetIds: [], message: 'The project was closed before the files could be added.' };
    // Only no paths at all opens the chooser: an empty list (a review that left nothing to add) adds nothing.
    const files = paths ?? (await this.chooseImportFiles(only));
    if (!files) return { ok: false, assetIds: [] };
    if (this.context.session !== s) return { ok: false, assetIds: [], message: 'The project was closed before the files could be added.' };
    const picked = only ? files.filter((f) => isAssetOfKind(f, only)) : files;
    const refused = files.length - picked.length;
    const reviewed = new Map((choices?.files ?? []).map((f) => [f.path, f]));
    // One image given as the answer to the question an AI request waits on (#1968): admitted now, so an answer given
    // meanwhile waits for it, and refused unless that question still waits. An edit request holding the project has it
    // saved beside it, as an edit saved while it asks is (#1281); otherwise (an Ask) it is an ordinary import.
    const answering = choices?.answering;
    if (answering) {
      if (only !== 'image' || picked.length !== 1 || refused)
        return { ok: false, assetIds: [], message: 'One image answers the AI’s question. Add just one.' };
      const admitted = this.context.admitAnswerImage(answering.runId, answering.questionId);
      if (!admitted)
        return { ok: false, assetIds: [], message: 'The AI is no longer waiting for that answer, so the image was not added.' };
      try {
        return await this.importAssetsNow(
          s,
          picked,
          refused,
          reviewed,
          only,
          admitted.edit && s.activeRun?.id === answering.runId ? answering.runId : null,
          library,
          stock,
          choices?.preview
        );
      } finally {
        admitted.done();
      }
    }
    return this.importAssetsNow(s, picked, refused, reviewed, only, null, library, stock, choices?.preview);
  }

  private importAssetsNow(
    s: ProjectSession,
    picked: string[],
    refused: number,
    reviewed: Map<string, ImportChoices['files'][number]>,
    only: AssetRecord['kind'] | undefined,
    askingRun: string | null,
    library?: LibraryImport,
    stock?: StockImport,
    preview?: string
  ): Promise<ImportAssetsAnswer> {
    // A switch for automatic alt text that can't take pictures now asks again, for the imports after this one (#4269).
    if (this.autoAlt && !this.autoAlt.accepting()) void this.autoAlt.refresh().catch(() => undefined);
    // Files are written before their asset records exist, so the session holds off sweeping assets meanwhile. The editor
    // has its answer once the pictures have landed; their copies follow in the same turn (#979), which the span covers.
    return this.serialImportAnswering(async () => {
      const span = perf.span('controller.importAssets');
      let added = 0;
      try {
        const { answer, rest } = await s.withImport(
          async (): Promise<{
            answer: ImportAssetsAnswer;
            rest?: Promise<void>;
          }> => {
            const ids: string[] = [];
            // Each file that arrived and the record it is, a match of one already here included (#5389).
            const files: Array<{ path: string; assetId: string }> = [];
            // Fonts already in the library whose missing file this import put back (#1425).
            const restored: string[] = [];
            const errors: string[] = refused
              ? [
                  `${refused} file${refused === 1 ? ' was' : 's were'} skipped because ${refused === 1 ? 'it is' : 'they are'} not ${KIND_NOUN[only ?? 'image']}.`
                ]
              : [];
            const notes: string[] = [];
            const ops: Array<{ type: 'asset.add'; asset: AssetRecord }> = [];
            // The model its pictures wait for words from, as the switch names it now: never one it names later (#4269).
            const altRoute = this.altRoute();
            const backfills = [];
            // Files imported earlier in this batch count as existing too: the same picture dropped twice is one asset.
            const known = Object.values(s.state.assets.assets);
            // One time for the whole import, so the images it adds are listed together and by name.
            const createdAt = new Date().toISOString();
            // A few at a time, as many as the media worker makes at once; what each did is told in the files' order.
            // Written only while the project is still open and this app's; the decoding and converting are done before.
            // A picture lands as soon as its own file is stored, its copies made after (#979).
            // An AI run's family (#2284, #5569) writes nothing once that run is stopped or no longer holds the project.
            const landing = library?.run;
            const stopped = () => !!landing && (landing.signal.aborted || this.context.aiRunId() !== landing.id);
            const held = () => {
              if (stopped()) throw new Error('Canceled');
            };
            const outcomes = await importAssetBatch(
              s.dir,
              picked.map((f) => {
                const r = reviewed.get(f);
                return {
                  path: f,
                  opts: {
                    decoder: this.photoDecoder,
                    createdAt,
                    copiesLater: true,
                    ...(r ? { webCopy: r.webCopy, fingerprint: r.fingerprint } : {})
                  }
                };
              }),
              known,
              this.writeFence(s, held),
              // A project closed or taken over meanwhile gets nothing more: the rest of the batch is not converted for nothing.
              // A font's missing file is put back only while its record still names that file.
              {
                parallel: MEDIA_PARALLEL,
                go: () => this.context.session === s && !this.peers.lifecycle.closing && !stopped(),
                repair: (record) => this.restoreFence(s, record, held)
              }
            );
            const started = outcomes.findIndex((o) => !o);
            // The files that came to each record, by name: those that matched are one record, and the author is told which.
            const matched = new Map<string, { record: AssetRecord; names: string[] }>();
            // A library family is one family: the name of a file of it the project already has (kept as the author
            // named it), else the name its package gives it.
            const kept = library
              ? outcomes.find(
                  (o) =>
                    !!o &&
                    !('error' in o) &&
                    o.existing &&
                    Object.hasOwn(s.state.assets.assets, o.record.id) &&
                    typeof o.record.font?.family === 'string'
                )
              : undefined;
            const libraryFamily =
              kept && !('error' in kept)
                ? kept.record.font!.family
                : library && FONT_FAMILY_RE.test(library.family)
                  ? library.family
                  : undefined;
            for (const [i, o] of (started < 0 ? outcomes : outcomes.slice(0, started)).entries()) {
              if (!o) continue;
              if ('error' in o) {
                errors.push(o.error.message);
                continue;
              }
              const { record, existing, restored: back, font, note } = o;
              const name = originalNameOf(picked[i]);
              files.push({ path: picked[i], assetId: record.id });
              if (back && !restored.includes(record.id)) restored.push(record.id);
              const same = matched.get(record.id);
              if (same) same.names.push(name);
              else {
                matched.set(record.id, { record, names: [name] });
                ids.push(record.id);
                // A later match is not added, so nothing about it says it was.
                if (note) notes.push(note);
              }
              // A library font's file says where it came from, and the same file already imported by hand learns it.
              const fontSource = library?.sources.get(picked[i]);
              if (fontSource && !existing) {
                record.fontSource = fontSource;
                if (record.font && libraryFamily) {
                  record.font = { ...record.font, family: libraryFamily, ...(library!.category ? { category: library!.category } : {}) };
                  record.name = fontName(record.font);
                }
              }
              if (font || (fontSource && existing && !sameFontSource(record.fontSource, fontSource)))
                backfills.push({
                  type: 'asset.update' as const,
                  assetId: record.id,
                  ...(font ? { font } : {}),
                  ...(fontSource && existing ? { fontSource } : {})
                });
              // A stock photo (#5205) keeps its credit, and starts with its title as its alt text when that says what it shows.
              const stocked = stock?.get(picked[i]);
              if (stocked && !existing && record.kind === 'image') {
                record.stockSource = stocked.source;
                if (stocked.alt && !record.altSuggestion?.trim()) record.altSuggestion = stocked.alt;
              }
              if (!existing) ops.push({ type: 'asset.add' as const, asset: this.awaitingAlt(record, altRoute) });
            }
            for (const { record, names } of matched.values()) {
              if (names.length > 1)
                notes.push(`${listNames(names)} match, so Assets keeps only one file for them: ${record.originalName ?? record.name}.`);
            }
            if (started >= 0)
              errors.push(
                `${picked.length - started === 1 ? `${basename(picked[started])} was` : `${picked.length - started} files were`} not added because the project was closed.`
              );
            // A library family lands whole or not at all: never upright without its italic, or without a subset.
            if (library && errors.length) return { answer: { ok: false, assetIds: [], message: errors.join(' ') } };
            if (library) {
              if (restored.length) await this.peers.external.checkAssetFiles(s);
              // Its new files and what the files it already had learn of their origin are one change, to undo as one.
              // A file matching another of this same family (the same bytes under two names) is the record being added.
              const adding = new Set(ops.map((o) => o.asset.id));
              const changes = [...ops, ...backfills.filter((b) => !adding.has(b.assetId))];
              // An AI run's family is one of its own changes, which the run's one History step takes back (#2284), landing only
              // while that run still holds the project; the library's word on where the files came from is trusted.
              const run = library.run;
              const as = run
                ? {
                    source: 'ai' as const,
                    runId: run.id,
                    history: false,
                    fontLibrary: true,
                    guard: () =>
                      run.signal.aborted || this.context.aiRunId() !== run.id
                        ? { code: 'CANCELLED' as const, message: 'Canceled', recoverable: false }
                        : null
                  }
                : { source: 'user' as const };
              const r = changes.length ? await s.apply({ operations: changes }, { label: library.label, ...as }) : null;
              if (r && !r.ok)
                return {
                  answer: {
                    ok: false,
                    assetIds: [],
                    ...(restored.length ? { restoredAssetIds: restored } : {}),
                    message: r.error?.message ?? 'The font could not be added.'
                  }
                };
              return {
                answer: {
                  ok: true,
                  assetIds: ids,
                  ...(restored.length ? { restoredAssetIds: restored } : {}),
                  ...(notes.length ? { note: notes.join(' ') } : {}),
                  ...(run ? { ops: r ? changes : [] } : {})
                }
              };
            }
            // Project health and Assets stop saying a restored font is missing as soon as the answer arrives.
            if (restored.length) await this.peers.external.checkAssetFiles(s);
            if (backfills.length) {
              const r = await s.apply({ operations: backfills }, { label: 'Update font details', source: 'user' });
              if (!r.ok) errors.push(r.error?.message ?? 'The font details could not be updated.');
            }
            // The pictures still to be given their copies, claimed before they land so nothing else starts on them.
            const waiting = ops.map((o) => o.asset).filter((a) => a.copiesPending);
            const claimed = this.copyingIn(s);
            for (const a of waiting) claimed.add(a.id);
            if (ops.length) {
              const kinds = ['font', 'image', 'document', 'video', 'audio'] as const;
              const one = kinds.find((k) => ops.every((o) => o.asset.kind === k));
              const noun = one === 'audio' ? ['recording', 'recordings'] : one ? [one, `${one}s`] : ['file', 'files'];
              const r = await s.apply(
                { operations: ops },
                {
                  label: ops.length === 1 ? `Import ${noun[0]}` : `Import ${ops.length} ${noun[1]}`,
                  source: 'user',
                  ...(askingRun ? { asking: { runId: askingRun, imports: true as const } } : {}),
                  ...(preview ? { preview } : {})
                }
              );
              if (!r.ok) {
                for (const a of waiting) claimed.delete(a.id);
                // A font's file already put back stays back, and is said so.
                return {
                  answer: {
                    ok: false,
                    assetIds: [...restored],
                    ...(restored.length ? { restoredAssetIds: restored } : {}),
                    message: r.error?.message
                  }
                };
              }
            }
            const answer = {
              ok: errors.length === 0,
              assetIds: ids,
              files,
              ...(restored.length ? { restoredAssetIds: restored } : {}),
              message: errors.join(' ') || undefined,
              ...(notes.length ? { note: notes.join(' ') } : {})
            };
            // Their alt text is written after, never in this import's turn (#4269).
            this.admitAlt(
              s,
              ops.map((o) => o.asset),
              altRoute
            );
            // Started inside this import's hold on the asset sweep, so there is no moment between them for a sweep.
            return { answer, rest: waiting.length ? this.makeCopies(s, waiting) : undefined };
          }
        );
        added = answer.assetIds.length;
        return { answer, rest: (rest ?? Promise.resolve()).finally(() => span({ files: picked.length, added })) };
      } catch (e) {
        span({ files: picked.length, added });
        throw e;
      }
    });
  }

  /**
   * An imported font file's bytes, for the editor to draw its samples in the file itself, and the alphabets it covers.
   * Null when the project has moved on (`opening`), the record is not a sound font, or the file can't be read.
   */
  async fontFile(assetId: string, opening: string): Promise<FontFileData | null> {
    const s = this.context.session;
    if (!s || opening !== this.peers.lifecycle.workspaceKey) return null;
    const a = s.state.assets.assets[assetId];
    if (!a || a.id !== assetId || !isValidFontAsset(a)) return null;
    const bytes = await readProjectFont(s.dir, a);
    return bytes && { bytes, coverage: await fontCoverage(bytes) };
  }

  /**
   * What a font family's files offer (#4527): each face's OpenType features and variable axes, for the project's own
   * files of the family and the theme's. Null when the project has moved on (`opening`), or the family has no files
   * the site loads (a system font), so nothing can be said about it.
   */
  async fontTypography(family: string, opening: string): Promise<FamilyTypography | null> {
    const s = this.context.session;
    if (!s || opening !== this.peers.lifecycle.workspaceKey) return null;
    const key = familyKey(family);
    if (!key) return null;
    const faces: FaceTypography[] = [];
    const face = (f: { style: 'normal' | 'italic'; weight: string; unicodeRange?: string }, typography: FontTypography | null) =>
      faces.push({ style: f.style, weight: f.weight, ...(f.unicodeRange ? { unicodeRange: f.unicodeRange } : {}), typography });
    for (const a of Object.values(s.state.assets.assets)) {
      if (!isValidFontAsset(a) || familyKey(a.font!.family) !== key) continue;
      const bytes = await readProjectFont(s.dir, a);
      face({ ...a.font!, unicodeRange: a.fontSource?.unicodeRange }, bytes && (await typographyOf(bytes)));
    }
    const theme = siteTheme(s.state);
    for (const f of installedFonts(s.state)) {
      if (familyKey(f.family) !== key && familyKey(f.name) !== key) continue;
      for (const pf of f.faces) {
        const bytes = await readPackFile(theme.id, pf.file, packFileDigest(theme)).catch(() => null);
        face(pf, bytes && (await typographyOf(bytes)));
      }
    }
    if (this.context.session !== s || opening !== this.peers.lifecycle.workspaceKey) return null;
    return faces.length ? { faces } : null;
  }

  /**
   * One face of a font of the open project's theme, by its CSS family (any case), for Site styles to draw it in itself
   * (#4528). Only a file the theme's pack ships and was checked when it loaded is read. `on` is the release the editor
   * shows, which may not be the one this process has moved on to, so the editor never keeps another release's file as
   * that one's (#5906). Null when the project has moved on (`opening`), the theme has no such font, or its file can't
   * be read.
   */
  async themeFontFace(family: string, opening: string, on: OnTheme): Promise<{ bytes: Uint8Array; weight: string } | null> {
    if (!this.context.session || opening !== this.peers.lifecycle.workspaceKey) return null;
    const theme = siteTheme(on);
    const key = familyKey(family);
    const font = theme.fonts.find((f) => familyKey(f.family) === key);
    const face = font && themeFontSampleFace(font);
    if (!face) return null;
    try {
      return { bytes: await readPackFile(theme.id, face.file, packFileDigest(theme)), weight: face.weight };
    } catch {
      return null;
    }
  }

  /** What a web-sized copy of a large library image would be (see libraryWebCopyPlan). */
  webCopyPlan(assetId: string): Promise<WebCopyPlan> {
    return timed(
      'controller.webCopyPlan',
      () => this.webCopyPlanNow(assetId),
      (r) => ({ plan: !r ? 'none' : 'format' in r ? 'offer' : 'lighter' })
    )();
  }

  private async webCopyPlanNow(assetId: string): Promise<WebCopyPlan> {
    const s = this.context.session;
    const a = s?.state.assets.assets[assetId];
    if (!s || !a) return null;
    // A plan for these very bytes, while the file is as it was read: nothing is read again.
    const known = await this.libraryImages.remembered(s.dir, a);
    if (known && known.hash !== a.hash) return null;
    const plan = known && measuredWebCopyPlan(a, known.hash);
    if (plan) return plan;
    // Otherwise read (with the metadata question about the same picture, asked with this one) and measured: a large
    // photo in the media worker, which never sends it here.
    if (this.libraryImages.viaWorker(a)) {
      const looked = await (await this.libraryImages.look(s.dir, a)).done;
      if (looked) return looked.facts.hash === a.hash ? looked.plan : null;
      // A worker that failed: read here, where a copy already weighed for the same bytes still answers.
    }
    const r = await this.libraryImages.read(s.dir, a);
    return r && r.facts.hash === a.hash ? libraryWebCopyPlan(a, r.bytes, r.facts) : null;
  }

  /**
   * Add a web-sized copy of a large library image to Assets, and with `replace` show it wherever the image is
   * used, in one change that can be undone. The original stays in Assets, so nothing is lost.
   */
  async makeWebCopy(
    assetId: string,
    opts: { replace: boolean; opening: string }
  ): Promise<{ ok: boolean; assetId?: string; entryId?: string; revision?: number; message?: string }> {
    const s = this.context.session;
    if (!s) return { ok: false };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    if (opts.opening !== this.peers.lifecycle.workspaceKey)
      return { ok: false, message: 'The project was closed before the copy could be made.' };
    const record = s.state.assets.assets[assetId];
    if (record?.kind !== 'image') return { ok: false, message: 'That image is no longer in the library.' };
    const name = record.name.trim() || 'The image';
    // The conversation it was asked in (#5168): the copy saves into its branch, whichever is open once it is made.
    const branch = s.branchNow();
    const branchAt = s.checkouts;
    const buf = await readLibraryImage(s.dir, record);
    if (!buf) return { ok: false, message: `The original file of ${name} is missing. Locate it first.` };
    return this.serialImport(() =>
      s.withImport(async () => {
        try {
          const at = { revision: -1 };
          const made = await storeLibraryWebCopy(s.dir, record, buf, Object.values(s.state.assets.assets), this.assetFence(s, record, at));
          if ('lighter' in made)
            return { ok: false, message: `A web-sized copy of ${name} would be less than a third lighter, so it was left as it is.` };
          // The copy says what the image says as it lands: words changed or checked meanwhile are never put back (#4263).
          const described = (): AssetRecord => {
            const { description: _d, altSuggestion: _a, altSuggestionUnchecked: _u, ...file } = made.record;
            void [_d, _a, _u];
            const now = s.state.assets.assets[assetId];
            return {
              ...file,
              ...(now?.description ? { description: now.description } : {}),
              ...(now?.altSuggestion ? { altSuggestion: now.altSuggestion } : {}),
              ...(altUnchecked(now) ? { altSuggestionUnchecked: true as const } : {})
            };
          };
          const opsNow = () => [
            ...(made.existing ? [] : [{ type: 'asset.add' as const, asset: described() }]),
            // The copy is the same picture: every use keeps its alt text, whatever the copy's own suggestion says.
            ...(opts.replace ? [{ type: 'asset.replace' as const, assetId, withAssetId: made.record.id, keepAlt: true }] : [])
          ];
          const label = opts.replace ? `Use a web-sized copy of ${name}` : `Make a web-sized copy of ${name}`;
          // The image, and a library copy reused for it, must still be the pictures they were: a relink meanwhile would
          // otherwise show some other picture in every place the image is used.
          const fresh = () => {
            const now = s.state.assets.assets[assetId];
            const copy = s.state.assets.assets[made.record.id];
            return (
              now?.file === record.file &&
              now.hash === record.hash &&
              (!made.existing || (copy?.file === made.record.file && copy.hash === made.record.hash))
            );
          };
          const changed = { ok: false, message: `${name} changed while its copy was being made, so nothing was changed. Try again.` };
          if (!fresh()) return changed;
          if (made.existing && !opts.replace)
            return { ok: true, assetId: made.record.id, message: `${made.record.name} is already in Assets.` };
          // Only on top of the project as it was when the copy was written (or now, when nothing was written); an
          // unrelated change meanwhile is no reason to fail, as long as both pictures are as they were.
          const apply = (expectedRevision: number) =>
            s.apply({ operations: opsNow(), expectedRevision }, { label, source: 'user', branch, branchAt });
          let r = await apply(at.revision >= 0 ? at.revision : s.revision);
          if (r.error?.code === 'STALE_REVISION' && fresh()) r = await apply(s.revision);
          if (r.error?.code === 'STALE_REVISION') return changed;
          if (!r.ok) return { ok: false, message: r.error?.message ?? `The web-sized copy of ${name} could not be added.` };
          return { ok: true, assetId: made.record.id, entryId: r.entryId, revision: r.revision };
        } catch (e) {
          if (e instanceof AssetChanged)
            return { ok: false, message: `${name} changed while its copy was being made. Look at it again in Assets.` };
          return { ok: false, message: (e as Error).message };
        }
      })
    );
  }

  /**
   * Crop and turn a library image (#1932), or with `edit` null show it as it was: one step that can be undone, which
   * every use of the image follows, with its alt text. The picture is made from the image's source (its own file
   * before any edit), never from an earlier edit's result. `expected` is the image as the editor showed it when the crop
   * was chosen, its picture and its edit: one that has changed since (relinked, edited again, undone) is left as it is,
   * so a crop is never made of a picture it was not chosen on.
   */
  async editImage(
    assetId: string,
    opts: { edit: ImageEdit | null; expected: { hash: string; edit: ImageEdit | null; source: string }; opening: string }
  ): Promise<{ ok: boolean; entryId?: string; revision?: number; message?: string }> {
    const s = this.context.session;
    if (!s) return { ok: false };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    if (opts.opening !== this.peers.lifecycle.workspaceKey)
      return { ok: false, message: 'The project was closed before the picture could be changed.' };
    const before = s.state.assets.assets[assetId];
    if (before?.kind !== 'image') return { ok: false, message: 'That image is no longer in the library.' };
    const name = before.name.trim() || 'The image';
    // Its picture, its edit and the source the edit is made from: two sources can crop to the very same picture.
    const asShown = (a: AssetRecord | undefined): a is AssetRecord =>
      a?.kind === 'image' &&
      a.hash === opts.expected.hash &&
      sameEdit(a.edit, opts.expected.edit) &&
      editSourceOf(a).hash === opts.expected.source;
    const changed = {
      ok: false,
      message: `${name} changed while it was being cropped, so it was left as it is. Open Crop and rotate again.`
    };
    if (!asShown(before)) return changed;
    const settled = opts.edit && settleEdit(opts.edit, editSourceOf(before));
    // Already the picture asked for, its file there: no step, nothing made. One whose file has gone, or is damaged or
    // another picture (#6386), is made again.
    if (
      sameEdit(settled, before.edit) &&
      (!settled || !(await findMissingAssetFiles(s.dir, { [assetId]: { ...before, variants: [] } })).some(originalUnusable))
    )
      return { ok: true };
    // The picture is written before the record names it, so the session holds off sweeping assets meanwhile, and waits
    // for imports in progress.
    return this.serialImport(() =>
      s.withImport(async () => {
        const record = s.state.assets.assets[assetId];
        if (!asShown(record)) return changed;
        try {
          const at = { revision: -1 };
          const fence = this.writeFence(s, () => {
            if (!asShown(s.state.assets.assets[assetId])) throw new AssetChanged();
            // What the record change that follows the write expects to build on: anything landing between is a conflict.
            at.revision = s.revision;
          });
          const stored = await storeImageEdit(s.dir, record, settled, fence);
          // Copies that could not be made of these bytes before (their file went missing) are made of the file written now.
          this.copiesFailed.delete(`${assetId}:${stored.hash}`);
          const label = settled ? `Crop and rotate ${name}` : `Show ${name} as it was`;
          const apply = (expectedRevision: number) =>
            s.apply(
              { operations: [{ type: 'asset.edit', assetId, edit: settled, ...stored }], expectedRevision },
              { label, source: 'user' }
            );
          // Only on top of the project as it was when the picture was written (or now, when going back wrote nothing); an
          // unrelated change meanwhile is no reason to fail, as long as the image is as it was shown.
          let r = await apply(at.revision >= 0 ? at.revision : s.revision);
          if (r.error?.code === 'STALE_REVISION' && asShown(s.state.assets.assets[assetId])) r = await apply(s.revision);
          if (r.error?.code === 'STALE_REVISION') return changed;
          if (!r.ok) return { ok: false, message: r.error?.message ?? `${name} could not be changed.` };
          this.copyPending(s);
          return { ok: true, entryId: r.entryId, revision: r.revision };
        } catch (e) {
          if (e instanceof AssetChanged) return changed;
          return { ok: false, message: (e as Error).message };
        }
      })
    );
  }

  /**
   * Convert a library image in place to AVIF or WebP (#4635): one step that can be undone, which every use of the image
   * follows, with its alt text, its name and its descriptions. `expected` is the image as the editor showed it when the
   * format was chosen (its file and hash): one that has changed since is left as it is. One already in that format is
   * skipped, and one the conversion would not make lighter is left as it is. On any refusal the image and its file stay
   * exactly as they were. `before` and `after` are the file's bytes either side of a conversion.
   */
  async convertImage(
    assetId: string,
    opts: { target: ConvertMime; expected: { file: string; hash: string }; opening: string }
  ): Promise<{ ok: boolean; entryId?: string; revision?: number; message?: string; before?: number; after?: number }> {
    const s = this.context.session;
    if (!s) return { ok: false };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    if (opts.opening !== this.peers.lifecycle.workspaceKey)
      return { ok: false, message: 'The project was closed before the image could be converted.' };
    if (!isConvertMime(opts.target)) return { ok: false, message: 'An image can be converted to AVIF or WebP.' };
    // A lossy copy of a design's picture, or a crop made permanent, is the site's design: refused before anything is made.
    if (contentModeOn(s.state)) return { ok: false, message: `Converting an image changes how it looks. ${CONTENT_MODE_UNLOCK}` };
    const format = CONVERT_LABELS[opts.target];
    const first = s.state.assets.assets[assetId];
    if (first?.kind !== 'image') return { ok: false, message: 'That image is no longer in the library.' };
    const name = first.name.trim() || 'The image';
    // The picture the author chose a format for: a relink, crop or undo meanwhile makes it another.
    const asShown = (a: AssetRecord | undefined): a is AssetRecord =>
      a?.kind === 'image' && a.file === opts.expected.file && a.hash === opts.expected.hash;
    const changed = { ok: false, message: `${name} changed while it was being converted, so it was left as it is. Try again.` };
    if (!asShown(first)) return changed;
    // Already that format: nothing to do, and nothing made.
    if (first.mime === opts.target) return { ok: true, message: `${name} is already ${format}.` };
    // The new file is written before the record names it, so the session holds off sweeping assets meanwhile, and waits
    // for imports in progress.
    return this.serialImport(() =>
      s.withImport(async () => {
        const record = s.state.assets.assets[assetId];
        if (!asShown(record)) return changed;
        try {
          const at = { revision: -1 };
          const fence = this.writeFence(s, () => {
            if (!asShown(s.state.assets.assets[assetId])) throw new AssetChanged();
            // What the record change that follows the write expects to build on: anything landing between is a conflict.
            at.revision = s.revision;
          });
          const stored = await storeImageConversion(s.dir, record, opts.target, fence);
          if ('lighter' in stored) return { ok: false, message: `${name} would be no lighter as ${format}, so it was left as it is.` };
          // Copies that could not be made of these bytes before (their file went missing) are made of the file written now.
          this.copiesFailed.delete(`${assetId}:${stored.hash}`);
          const apply = (expectedRevision: number) =>
            s.apply(
              { operations: [{ type: 'asset.convert', assetId, ...stored }], expectedRevision },
              { label: `Convert ${name} to ${format}`, source: 'user' }
            );
          // Only on top of the project as it was when the file was written; an unrelated change meanwhile is no reason
          // to fail, as long as the image is as it was shown.
          let r = await apply(at.revision >= 0 ? at.revision : s.revision);
          if (r.error?.code === 'STALE_REVISION' && asShown(s.state.assets.assets[assetId])) r = await apply(s.revision);
          if (r.error?.code === 'STALE_REVISION') return changed;
          if (!r.ok) return { ok: false, message: r.error?.message ?? `${name} could not be converted.` };
          this.copyPending(s);
          return { ok: true, entryId: r.entryId, revision: r.revision, before: record.bytes, after: stored.bytes };
        } catch (e) {
          if (e instanceof AssetChanged) return changed;
          return { ok: false, message: (e as Error).message };
        }
      })
    );
  }

  /**
   * Put back the original of a cropped or turned image (#1932) that has left the project folder, from the file the
   * author locates: only its very bytes are taken, and the project itself does not change. `path` skips the dialog.
   */
  async locateEditSource(
    assetId: string,
    expected: { file: string; hash: string },
    path?: string
  ): Promise<{ ok: boolean; message?: string }> {
    const s = this.context.session;
    if (!s) return { ok: false };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    const before = s.state.assets.assets[assetId];
    if (before?.kind !== 'image' || !before.edit) return { ok: false, message: 'That image has no original to locate.' };
    const name = before.name.trim() || 'the image';
    // The original the author is looking for: one the image no longer has is not put back.
    const same = () => {
      const source = s.state.assets.assets[assetId]?.edit?.source;
      return !!source && source.file === expected.file && source.hash === expected.hash;
    };
    const changed = {
      ok: false,
      message: `${before.name.trim() || 'The image'} changed while the file was being chosen. Look at it again in Assets.`
    };
    if (!same()) return changed;
    let file = path;
    if (!file) {
      const r = await dialog.showOpenDialog(this.context.getWindow()!, {
        title: `Locate the original of ${name}`,
        buttonLabel: 'Use this file',
        properties: ['openFile'],
        filters: [{ name: 'Images', extensions: IMAGE_EXTENSIONS }]
      });
      if (r.canceled || !r.filePaths[0]) return { ok: false };
      file = r.filePaths[0];
    }
    if (this.context.session !== s) return { ok: false, message: 'The project was closed before the original could be put back.' };
    // The file is written while no sweep can find it unnamed, after any import in progress.
    return this.serialImport(() =>
      s.withImport(async () => {
        if (!same()) return changed;
        try {
          const written = await restoreEditSource(
            s.dir,
            s.state.assets.assets[assetId],
            file,
            this.writeFence(s, () => {
              if (!same()) throw new AssetChanged();
            })
          );
          return {
            ok: true,
            message: written
              ? `The original of ${name} is back in the project folder.`
              : `The original of ${name} is already in the project folder.`
          };
        } catch (e) {
          if (e instanceof AssetChanged) return changed;
          return { ok: false, message: (e as Error).message };
        }
      })
    );
  }

  /**
   * Find the file of a library image whose original is missing, or give a present one a new file (Replace file, #4640).
   * The same picture is put back where the library expects it, with its smaller copies, and the project itself does
   * not change. A different picture becomes the image's file (one step that can be undone), so every use, with its alt
   * text, shows it. A crop and turn (#1932) carries over to it when it fits, and is cleared with a notice when it
   * doesn't. A font takes only its very file, put back the same way (#1425). `path` skips the dialog.
   */
  async locateAsset(
    assetId: string,
    path?: string
  ): Promise<{ ok: boolean; message?: string; entryId?: string; revision?: number; altReview?: AltReview[]; hash?: string }> {
    const s = this.context.session;
    if (!s) return { ok: false };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    const before = s.state.assets.assets[assetId];
    // A document's, a video's or a recording's file can be swapped for a new version whenever the author likes: its uses follow.
    const audio = before?.kind === 'audio';
    const document = before?.kind === 'document' || before?.kind === 'video' || audio;
    const font = before?.kind === 'font';
    const what = before?.kind === 'video' ? 'video' : audio ? 'recording' : document ? 'document' : font ? 'font' : 'image';
    const gone = { ok: false, message: `That ${what} is no longer in the library.` };
    if (before?.kind !== 'image' && !document && !font) return gone;
    // An image whose file is there gets a new one (Replace file); one whose file has gone is located.
    const replacing =
      before.kind === 'image' &&
      (await Promise.resolve()
        .then(() => fs.lstat(safeJoin(s.dir, before.file)))
        .then(
          (st) => st.isFile(),
          () => false
        ));
    let file = path;
    if (!file) {
      const r = await dialog.showOpenDialog(this.context.getWindow()!, {
        title: document || replacing ? `Choose a file for ${before.name || `the ${what}`}` : `Locate ${before.name || `the ${what}`}`,
        buttonLabel: 'Use this file',
        properties: ['openFile'],
        filters: [
          what === 'video'
            ? { name: 'Videos', extensions: VIDEO_EXTENSIONS }
            : audio
              ? { name: 'Audio', extensions: AUDIO_EXTENSIONS }
              : document
                ? { name: 'Documents', extensions: DOCUMENT_EXTENSIONS }
                : font
                  ? { name: 'Fonts', extensions: FONT_EXTENSIONS }
                  : { name: 'Images', extensions: IMAGE_EXTENSIONS }
        ]
      });
      if (r.canceled || !r.filePaths[0]) return { ok: false };
      file = r.filePaths[0];
    }
    const closed = {
      ok: false,
      message: `The project was closed, or another app took it over, before the ${what} could be ${document ? 'given its file' : 'located'}.`
    };
    if (this.context.session !== s) return closed;
    // A new file is written before the record names it, so the session holds off sweeping assets meanwhile. It waits
    // for imports in progress too, so a batch's duplicate check never meets a record whose file changed under it.
    return this.serialImport(() =>
      s.withImport(async () => {
        // The dialog gave the library time to change: a file chosen for what the image was then is not used for what it is now.
        const record = s.state.assets.assets[assetId];
        if (record?.kind !== before.kind) return gone;
        const name = record.name.trim() || `The ${what}`;
        if (!asItWas(record, before))
          return { ok: false, message: `${name} changed while the file was being chosen. Look at it again in Assets.` };
        try {
          const at = { revision: -1 };
          const found = await locateAssetFile(
            s.dir,
            record,
            file,
            this.assetFence(s, record, at, true),
            Object.values(s.state.assets.assets)
          );
          if (found.same) {
            await this.peers.external.checkAssetFiles(s);
            // An image waiting for copies its missing file kept from being made has them made now.
            if (this.copiesFailed.delete(`${record.id}:${record.hash}`)) this.copyPending(s);
            if (document || font)
              return {
                ok: true,
                message: found.written.length ? `${name} is back in the project folder.` : `${name} already has that file.`
              };
            if (found.failed.length)
              return {
                ok: false,
                message: `${name} is back, but ${missingParts({ original: false, variants: found.failed })} could not be made again. Make the copies again in Assets.`
              };
            // A present image given its own picture again (Replace file) had nothing to put back.
            return {
              ok: true,
              message: found.written.length ? `${name} is back in the project folder.` : `${name} already has that file.`
            };
          }
          const carried = await this.carryEdit(s, record, found.stored, this.assetFence(s, record, at, true));
          if (carried.unchanged) {
            await this.peers.external.checkAssetFiles(s);
            // Copies its file's absence kept from being made are made now that it is back.
            this.copiesFailed.delete(`${record.id}:${record.hash}`);
            this.copyPending(s);
            return { ok: true, message: `${name} already shows that picture.` };
          }
          const op = carried.op;
          // Only on top of the project as it was when the files were written: a relink that landed meanwhile wins.
          const relink = (expectedRevision: number) =>
            s.apply(
              { operations: [op], expectedRevision },
              { label: document || replacing ? `Replace the file of ${name}` : `Relink ${name}`, source: 'user' }
            );
          let r = await relink(at.revision);
          // An unrelated change that landed meanwhile is no reason to fail, as long as the image itself is as it was.
          const still = s.state.assets.assets[assetId];
          if (r.error?.code === 'STALE_REVISION' && still && asItWas(still, record)) r = await relink(s.revision);
          if (r.error?.code === 'STALE_REVISION')
            return {
              ok: false,
              message: `The project changed while ${basename(file)} was being stored, so ${name} was left as it is. Locate the file again.`
            };
          if (!r.ok) return { ok: false, message: r.error?.message ?? `${name} could not be given the new file.` };
          if (op.copiesPending) this.copyPending(s);
          // What the record is called now: a name that came from the old file follows the new one (#2261).
          const named = s.state.assets.assets[assetId]?.name.trim() || name;
          // Links changed with the players, so the result names both (#5986).
          const media = what === 'video' || audio ? mediaUses(s.state, assetId) : undefined;
          if (media?.links)
            return {
              ok: true,
              message: media.players
                ? `${mediaUsesPhrase(media)} of ${named} now use ${basename(file)}.`
                : linksNow(media.links, named, basename(file))
            };
          if (what === 'video') return { ok: true, message: `${basename(file)} now plays wherever ${named} is used.` };
          if (audio) return { ok: true, message: `Every player of ${named} now plays ${basename(file)}.` };
          // A link downloads its file or opens it (LinkValue.open), and replacing the file changes neither (#6463).
          if (document) return { ok: true, message: `Every link to ${named} now goes to ${basename(file)}.` };
          // Every use now shows the new picture with the alt text it had: those are listed for the author to check.
          const altReview = (r.results?.[0]?.altReview ?? []) as AltReview[];
          // Kept with the workspace as soon as the picture is, so a project closed before the editor hears of it still
          // offers the check when it reopens (#1864); the editor's own save of it follows (renderer store keepAltReview).
          if (altReview.length && r.entryId && this.context.session === s) {
            const check: SavedAltReview = { entryId: r.entryId, assetId, withId: assetId, review: altReview, picture: op.hash };
            this.peers.lifecycle.locatedChecks.set(check.entryId, check);
            // Those the editor hasn't named yet, this one among them, are added back by saveLocalState.
            const was = Array.isArray(this.peers.lifecycle.localState.altReviews)
              ? this.peers.lifecycle.localState.altReviews.filter((x) => !this.peers.lifecycle.locatedChecks.has(x?.entryId))
              : [];
            if (this.peers.lifecycle.workspaceKey)
              this.peers.lifecycle.saveLocalState({ altReviews: was }, this.peers.lifecycle.workspaceKey);
            // Closing has begun but not yet written the workspace: it writes this with it.
            else if (!s.readOnly) {
              this.peers.lifecycle.localState = {
                ...this.peers.lifecycle.localState,
                altReviews: [...was, ...this.peers.lifecycle.locatedChecks.values()]
              };
              this.peers.lifecycle.localDirty = true;
            }
          }
          return {
            ok: true,
            message: `${basename(file)} now shows wherever ${named} is used${carried.note}`,
            entryId: r.entryId,
            revision: r.revision,
            altReview,
            hash: op.hash
          };
        } catch (e) {
          if (e instanceof AssetChanged)
            return { ok: false, message: `${name} changed while the file was being chosen. Look at it again in Assets.` };
          return { ok: false, message: (e as Error).message };
        }
      })
    );
  }

  /**
   * The relink that gives `record` the new file `stored` (#4640). An image's crop and turn carries over when it fits the
   * new picture (fitEdit): the edited picture is made of the new file and written now, and the relink names it, with
   * the new file as the edit's source, so the change is still one step. One that no longer fits, or a new file that
   * can't be cropped, is cleared, and `note` says so. `unchanged`: the new file is the edit's own source, and the
   * picture it makes is the one shown already (its file written again if it had gone).
   */
  private async carryEdit(
    s: ProjectSession,
    record: AssetRecord,
    stored: StoredFile,
    fence: WriteFence
  ): Promise<{ op: Extract<EditOperation, { type: 'asset.relink' }>; note: string; unchanged?: boolean }> {
    const plain = { type: 'asset.relink' as const, assetId: record.id, ...stored };
    const edit = record.kind === 'image' ? record.edit : undefined;
    if (!edit) return { op: plain, note: '.' };
    const cleared = (why: string) => ({ op: plain, note: `. Its crop and rotation were cleared: ${why}.` });
    if (!isCopyMime(stored.mime) || !stored.width || !stored.height)
      return cleared('only a JPEG, PNG, WebP or AVIF picture can be cropped or turned');
    const source = {
      file: stored.file,
      mime: stored.mime,
      bytes: stored.bytes,
      hash: stored.hash,
      width: stored.width,
      height: stored.height
    };
    const fitted = fitEdit(edit, edit.source, source);
    if (!fitted) return cleared(`they don’t fit the new picture, which is ${source.width} × ${source.height}`);
    // The new picture cropped to the whole of itself: shown as it is.
    if (!fitted.edit) return { op: plain, note: '.' };
    let made;
    try {
      made = await storeImageEdit(s.dir, { ...record, ...source, variants: undefined, edit: undefined }, fitted.edit, fence);
    } catch (e) {
      // A new picture that moves is still a picture the library takes: it shows as it is.
      if (e instanceof MovingPicture) return cleared('the new picture moves, and only a still picture can be cropped or turned');
      throw e;
    }
    const op = {
      type: 'asset.relink' as const,
      assetId: record.id,
      file: made.file,
      mime: made.mime,
      bytes: made.bytes,
      hash: made.hash,
      width: made.width,
      height: made.height,
      ...(stored.originalName ? { originalName: stored.originalName } : {}),
      edit: { ...fitted.edit, source },
      ...(made.copiesPending ? { copiesPending: true as const } : {})
    };
    if (made.hash === record.hash && made.file === record.file && source.hash === edit.source.hash && sameEdit(fitted.edit, edit))
      return { op, note: '.', unchanged: true };
    const how = fitted.edit.crop && fitted.edit.rotate ? 'cropped and rotated' : fitted.edit.crop ? 'cropped' : 'rotated';
    return { op, note: `, ${how} as before.` };
  }

  /**
   * A font's missing file is put back (restoreFontFile) only while the project is still this one, open and owned by
   * this app, and the font's record still names that file: one removed or relinked meanwhile is not written for.
   */
  private restoreFence(s: ProjectSession, record: AssetRecord, also?: () => void) {
    return this.writeFence(s, () => {
      also?.();
      const now = s.state.assets.assets[record.id];
      if (now?.file !== record.file || now.hash !== record.hash)
        throw new Error(`${record.name.trim() || 'The font'} changed while its file was being put back. Look at it again in Assets.`);
    });
  }

  /**
   * Writes for one library image happen only while the project is still this one, open and owned by this app, and
   * the image still has the file they were made for; the slow part (decoding, resizing) is done before.
   */
  private assetFence(s: ProjectSession, record: AssetRecord, at?: { revision: number }, whole = false) {
    return this.writeFence(s, () => {
      const now = s.state.assets.assets[record.id];
      // Copies are made of the picture shown, whatever it was made of; a new file (`whole`) carries its crop over too.
      if (!now || now.file !== record.file || now.hash !== record.hash || (whole && !asItWas(now, record))) throw new AssetChanged();
      // What the record change that follows the writes expects to build on: anything landing between is a conflict.
      if (at) at.revision = s.revision;
    });
  }

  /**
   * Writes into the project run in its queue, only while it is still the open project, not closing, and owned by this
   * app, all checked when the writes are about to happen. `check` may refuse by throwing.
   */
  writeFence(s: ProjectSession, check?: () => void) {
    return async (write: () => Promise<void>): Promise<boolean> => {
      let wrote = false;
      const open = () => this.context.session === s && !this.peers.lifecycle.closing;
      if (!open()) return false;
      await s.whileOwner(async () => {
        if (!open()) return;
        check?.();
        try {
          await write();
          wrote = true;
        } finally {
          // Written outside the documents (an image, an endpoint, a source's files), even part way: owed a backup.
          this.peers.backups.changed(s);
        }
      });
      return wrote;
    };
  }

  /** Make again the smaller copies a library image lists that are missing from the project folder. */
  async regenerateAssetCopies(assetId: string): Promise<{ ok: boolean; message?: string }> {
    const s = this.context.session;
    if (!s) return { ok: false };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    const record = s.state.assets.assets[assetId];
    if (record?.kind !== 'image') return { ok: false, message: 'That image is no longer in the library.' };
    const name = record.name.trim() || 'The image';
    try {
      const r = await restoreAssetFiles(s.dir, record, undefined, this.assetFence(s, record));
      await this.peers.external.checkAssetFiles(s);
      if (r.failed.length)
        return {
          ok: false,
          message: `${name} still needs ${missingParts({ original: false, variants: r.failed })}, which could not be made again. Import the picture again, or choose another image.`
        };
      return {
        ok: true,
        message: r.written.length
          ? `Made ${missingParts({ original: false, variants: r.written })} of ${name} again.`
          : `${name} has all its copies.`
      };
    } catch (e) {
      if (e instanceof AssetChanged)
        return { ok: false, message: `${name} changed while its copies were being made. Look at it again in Assets.` };
      return { ok: false, message: (e as Error).message };
    }
  }
}
