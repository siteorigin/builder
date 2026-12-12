/**
 * What a project takes from outside it, moved out of the Controller (#3716): the font library, the assistant's images,
 * a theme's sample pictures, component packages exported and imported, the saved components library, and component
 * thumbnails.
 */
import { app, dialog } from 'electron';
import type { ReleasePin } from '../packs/kept-releases';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  ComponentExportResult,
  ComponentImportResult,
  SavedComponent,
  SavedInsertPlace,
  SavedInsertResult,
  SavedRenameResult,
  SaveStyleResult,
  SavedStyleRenameResult,
  SaveToLibraryResult
} from '@shared/api';
import { presetIsEmpty, type SavedStyle, type SchemeColors } from '@shared/style-preset';
import { captureStylePreset } from '@engine/style-preset';
import { captureColorScheme } from '@engine/own-color-scheme';
import { siteTheme, packFileDigest } from '@catalogue/index';
import {
  listSavedStyles,
  removeSavedStyle,
  renameSavedStyle,
  saveColorScheme,
  saveStyle,
  savedStyleName,
  updateColorScheme
} from '../saved-styles';
import type { ApplyResult, EditBatch, EditOperation } from '@shared/ops';
import { formRoutingReview } from '@engine/form-routing';
import type { AssetRecord, FontSource, ProjectState } from '@shared/types';
import type { ThemePack } from '@catalogue/pack';
import { BUNDLED_SAMPLE_LICENSE } from '@catalogue/content';
import { ProjectSession, operationsRefusal } from '../project/session';
import type { CommitOptions } from '../project/session-types';
import { fontInfoInWorker, importImageBytes } from '../project/assets';
import type { AgentFontLibrary, AgentImages, AgentLibrary } from '@agent/orchestrator';
import { downloadRemoteImage, remoteImageAddressProblem } from '../remote-image';
import type { ImageFetcher } from '../sources/run';
import { findMissingAssetFiles } from '../project/asset-files';
import type { FigmaImageDownload } from '../figma/client';
import type { FigmaImages } from '@shared/figma-import';
import { atomicWrite, sha } from '../project/fsutil';
import { projectFontStack } from '@shared/fonts';
import { acquireFamily, fontsourceListing, FontLibraryError, previewFamily, untilStopped } from '../font-library';
import { FONTSOURCE_ID_RE, libraryFamily, type FontsourceListing, type LibraryFontRef } from '@catalogue/font-library';
import type { ComponentThumb } from '@shared/component-thumbs';
import { loadSettings } from '../settings';
import { projectDisplayName } from '@shared/project-name';
import { instancesOf } from '@engine/tree';
import { newId } from '@shared/ids';
import { MAX_PACKAGE_BYTES, packageFileName, type ComponentPackage } from '@shared/component-package';
import { packFileInfo, readPackFile, readRegularFile } from '../packs/files';
import { sampleAssetId, samplesWanted } from '@engine/theme-content';
import {
  codeBrought,
  importedCode,
  missingFontNote,
  packagedDefinitions,
  planComponentPackage,
  reusedComponent,
  reusedDefinitions,
  updatableComponent,
  type ImportPlacement
} from '@engine/component-package';
import { lineageOf } from '@shared/component-lineage';
import { definitionRole } from '@engine/insert-role';
import {
  findSaved,
  hasSavedThumb,
  keepSavedThumb,
  listSaved,
  readSavedThumb,
  removeSaved,
  renameSaved,
  SaveCanceled,
  SaveStale,
  saveToLibrary,
  savedPackagePath
} from '../saved-components';
import {
  buildComponentPackage,
  importRefusedUnsaved,
  preparePackageImport,
  readComponentPackage,
  type PreparedImport
} from '../project/component-package';
import { perf, serializedSize } from '../perf';
import type { ControllerContext, Coordinators } from './context';
import { resourcesDir, isInside } from './shared';
import { STALE_PASTE, type LibraryFontResult, type LandingRun, type LandingFailure } from './support';

const STALE_INSERT = 'The page changed while the component was being inserted. Insert it again.';

/** The font library, component packages and saved components. */
/** The colors of `state` a color scheme keeps (captureColorScheme), or why it can't keep them. */
function schemeColorsOf(state: ProjectState): SchemeColors | string {
  try {
    const colors = captureColorScheme(state);
    return Object.keys(colors).length ? colors : 'This site’s theme has no colors to keep as a scheme.';
  } catch (e) {
    return (e as Error).message;
  }
}

/** A color scheme asked for at a revision the project has left: its colors may not be the ones the author saw. */
const COLORS_MOVED = 'The site changed just now, so its colors may not be the ones shown. Check them and try again.';

export class LibraryCoordinator {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  /**
   * The thumbnail of a project component for Insert, in the opening `opening`, showing the variant options `variants`
   * chooses (see @shared/component-thumbs).
   */
  componentThumb(definitionId: unknown, opening: unknown, have?: unknown, variants?: unknown): Promise<ComponentThumb> {
    if (!perf.on) return this.context.thumbs.get(definitionId, opening, have, variants);
    // Each request the editor makes, and its answer as IPC serializes it (scripts/perf: the thumbs scenario).
    perf.count('thumbs.requests');
    perf.mark('thumbs.asked', { definitionId: typeof definitionId === 'string' ? definitionId : null });
    const end = perf.span('thumbs.answered', { definitionId: typeof definitionId === 'string' ? definitionId : null });
    return this.context.thumbs.get(definitionId, opening, have, variants).then(
      (r) => {
        const bytes = serializedSize(r);
        if (bytes !== null) perf.count('thumbs.bytes', bytes);
        end({ state: r.state, picture: r.state === 'ready' && !!r.url, bytes });
        return r;
      },
      (e: unknown) => {
        end({ state: 'error', bytes: null });
        throw e;
      }
    );
  }

  /**
   * Add a family from the font library (#1916) to the project in the opening `key`: one the app ships, or a variable
   * family downloaded from Fontsource. Its files are imported as the project's own fonts, each recording the package
   * and licence it came from, all of them or none, and only into the project that asked: a project closed meanwhile
   * (or a duplicate opened in its place, which may hold the same IDs) gets nothing. A family the project already has
   * from these very files is the same family, with no new history entry. Answers with the family and its stack, for
   * the picker that asked to choose.
   */
  async addLibraryFont(ref: LibraryFontRef, key: string, run?: LandingRun): Promise<LibraryFontResult> {
    const s = this.peers.lifecycle.openedAs(key);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    // The editor's own picker waits for the assistant; an AI run's family (#2284) is that run's, while it still holds the project.
    const held = () => (run ? (run.signal.aborted || this.context.aiRunId() !== run.id ? { ok: false, message: 'Canceled' } : null) : null);
    if (held()) return held()!;
    if (
      (ref.source !== 'bundled' && ref.source !== 'fontsource') ||
      typeof ref.id !== 'string' ||
      !FONTSOURCE_ID_RE.test(ref.id) ||
      (ref.source === 'bundled' && !libraryFamily(ref.id))
    )
      return { ok: false, message: 'That font is not in the font library.' };
    let got: Awaited<ReturnType<typeof acquireFamily>>;
    try {
      // A run stopped meanwhile stops its download (#5569).
      got = await acquireFamily(ref, { resources: resourcesDir(), ...(run ? { signal: run.signal } : {}) });
    } catch (e) {
      return (
        held() ?? { ok: false, message: e instanceof FontLibraryError ? e.message : `The font could not be added: ${(e as Error).message}` }
      );
    }
    // One family from two releases would mix their files, an older one winning wherever their characters overlap.
    const pkg = got.files[0]?.fontSource.package;
    const other = Object.values(s.state.assets.assets).find(
      (a) =>
        a?.kind === 'font' &&
        a.font?.family.toLowerCase() === got.family.toLowerCase() &&
        typeof a.fontSource?.package === 'string' &&
        a.fontSource.package !== pkg
    );
    if (other)
      return {
        ok: false,
        message: `${got.family} is already in your fonts from ${other.fontSource!.package}. Remove its files in Assets first to add ${pkg}.`
      };
    // Every file is read as a font before any is written, so a family with one damaged file changes nothing.
    for (const f of got.files) {
      // Read in the media worker (#4282). One that failed says nothing of the file.
      const read = await fontInfoInWorker(f.bytes);
      if (!read.ok)
        return {
          ok: false,
          message: read.error
            ? `${got.family} was not added because ${f.name} is not a font the site can use (${read.error}). Try again later.`
            : `${got.family} was not added because ${f.name} could not be read. Try again.`
        };
    }
    if (this.peers.lifecycle.openedAs(key) !== s) return { ok: false, message: 'The project was closed before the font could be added.' };
    if (held()) return held()!;
    // The importer reads files: the family is written to a folder of its own, gone once the import has answered.
    const dir = await fs.mkdtemp(join(tmpdir(), 'siteorigin-font-'));
    try {
      const sources = new Map<string, FontSource>();
      for (const f of got.files) {
        const path = join(dir, f.name);
        await fs.writeFile(path, f.bytes);
        sources.set(path, f.fontSource);
      }
      const r = await this.peers.assets.importAssets([...sources.keys()], 'font', undefined, {
        session: s,
        sources,
        label: `Add ${got.family}`,
        family: got.family,
        ...(got.category ? { category: got.category } : {}),
        ...(run ? { run } : {})
      });
      if (!r.ok) return { ok: false, message: r.message ?? `${got.family} could not be added.` };
      // The family as the project names it now: one already there keeps its name.
      const fonts = s.state.assets.assets;
      const family = r.assetIds.map((id) => (Object.hasOwn(fonts, id) ? fonts[id]?.font?.family : undefined)).find((f): f is string => !!f);
      if (!family) return { ok: false, message: `${got.family} could not be added.` };
      return {
        ok: true,
        family,
        stack: projectFontStack(s.state, family),
        assetIds: r.assetIds,
        // What a static family arrived without (the weights past the library's caps), then what the import says.
        ...(got.note || r.note ? { note: [got.note, r.note].filter(Boolean).join(' ') } : {}),
        ...(run ? { ops: r.ops ?? [] } : {})
      };
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /**
   * The font library, as an AI request on the project open now reaches it: the families the app ships (#2284) and any on
   * Fontsource (#5569). One it chose is added as one of run `runId`'s own changes, as the picker adds it (`signal`:
   * aborted when the run is stopped, which stops its download). A Fontsource family is one Fontsource lists, by the ID
   * it lists it under, so nothing is asked of Fontsource for a name the model made up. Null with no project open.
   */
  agentFontLibrary(): AgentFontLibrary | null {
    const opening = this.peers.lifecycle.workspaceKey;
    if (!opening || !this.peers.lifecycle.openedAs(opening)) return null;
    const listed = (signal: AbortSignal) =>
      untilStopped(this.fontsourceFamilies(), signal).catch(() => ({ ok: false as const, message: 'Canceled' }));
    return {
      fontsource: listed,
      add: async (runId, ref, signal) => {
        if (signal.aborted || this.context.aiRunId() !== runId) return { ok: false, message: 'Canceled' };
        if (ref.source === 'fontsource') {
          const families = await listed(signal);
          if (!families.ok) return families;
          if (!families.families.some((f) => f.id === ref.id)) return { ok: false, message: 'That font is not on Fontsource.' };
        }
        return this.addLibraryFont(ref, opening, { id: runId, signal });
      }
    };
  }

  /** How a picture the assistant imports from the web is fetched (#3272): the platform's, or a test's. */
  remoteImageFetch?: ImageFetcher;

  /**
   * The asset library, as an AI request on the project open now adds a picture from the web to it (#3272): downloaded,
   * then imported as a file the author chose is, with its copies made, as one of run `runId`'s own changes, while that
   * run still holds the project. A picture the library already has is that one, with nothing new. Null with no project open.
   */
  agentImages(): AgentImages | null {
    const opening = this.peers.lifecycle.workspaceKey;
    const s = opening ? this.peers.lifecycle.openedAs(opening) : null;
    if (!opening || !s) return null;
    const closed = { ok: false as const, message: 'the project was closed' };
    return {
      problem: remoteImageAddressProblem,
      add: async (runId, image, signal) => {
        const held = () =>
          signal.aborted || this.context.aiRunId() !== runId
            ? { ok: false as const, message: 'Canceled' }
            : this.peers.lifecycle.openedAs(opening) !== s
              ? closed
              : s.readOnly
                ? { ok: false as const, message: s.readOnly.reason }
                : null;
        const before = held();
        if (before) return before;
        const got = await downloadRemoteImage(image.url, {
          signal,
          ...(image.fileName ? { fileName: image.fileName } : {}),
          ...(this.remoteImageFetch ? { fetchImage: this.remoteImageFetch } : {})
        });
        if (!got.ok) return got;
        // Its file is written before its record exists, so the session holds off sweeping meanwhile.
        return this.peers.assets.serialImport(() =>
          s.withImport(async (): Promise<Awaited<ReturnType<AgentImages['add']>>> => {
            const now = held();
            if (now) return now;
            let made: Awaited<ReturnType<typeof importImageBytes>>;
            try {
              // Asked again as its turn to write comes: a run stopped meanwhile writes nothing.
              const wanted = () => {
                if (held()) throw new Error('Canceled');
              };
              made = await importImageBytes(
                s.dir,
                `${got.stem}${got.ext}`,
                got.bytes,
                Object.values(s.state.assets.assets),
                this.peers.assets.writeFence(s, wanted),
                wanted
              );
            } catch (e) {
              // Its reason alone: the importer's messages begin "{its name} was not imported because …".
              return held() ?? { ok: false, message: (e as Error).message.replace(/^.*? was not imported(?::| because)\s*/, '') };
            }
            if (made.restored) await this.peers.external.checkAssetFiles(s);
            if (made.existing)
              return Object.hasOwn(s.state.assets.assets, made.record.id)
                ? { ok: true, asset: s.state.assets.assets[made.record.id], existing: true, ops: [] }
                : { ok: false, message: 'the library changed while it was being added' };
            // One the assistant gave no words waits for them (#4269), written once its request ends.
            const altRoute = this.peers.assets.altRoute();
            const asset: AssetRecord = this.peers.assets.awaitingAlt(
              { ...made.record, ...(image.alt ? { altSuggestion: image.alt } : {}) },
              altRoute
            );
            const ops: EditOperation[] = [{ type: 'asset.add', asset }];
            const r = await s.apply(
              { operations: ops },
              {
                label: 'Import image',
                source: 'ai',
                runId,
                history: false,
                guard: () => (held() ? { code: 'CANCELLED', message: 'Canceled', recoverable: false } : null)
              }
            );
            if (!r.ok) return { ok: false, message: r.error?.message ?? 'the library could not be saved' };
            // Its words are written once the request ends (#4269).
            this.peers.assets.admitAlt(s, [asset], altRoute);
            return { ok: true, asset, existing: false, ops };
          })
        );
      }
    };
  }

  /**
   * Pictures a frame fetched from Figma brought (#5383), written to the project they were fetched for and waiting for
   * the change that places the frame to add their records, by that very opening of the project (one reopened at the
   * same folder is another), each until a few minutes after the last fetch that gave it. Their files are young, so no
   * sweep takes them meanwhile (ASSET_GRACE_MS); one whose change never comes is swept as any import's file that no
   * record names. One that lands keeps waiting, so a frame fetched with it before an Undo took it back still places it.
   */
  private readonly figmaPending = new WeakMap<ProjectSession, Map<string, { record: AssetRecord; until: number }>>();

  /** The pictures from Figma still waiting in `s`, the expired ones gone. */
  private figmaWaiting(s: ProjectSession): Map<string, { record: AssetRecord; until: number }> {
    let held = this.figmaPending.get(s);
    if (!held) this.figmaPending.set(s, (held = new Map()));
    const now = Date.now();
    for (const [id, p] of held) if (p.until <= now) held.delete(id);
    return held;
  }

  /**
   * Write a Figma frame's downloaded pictures (#5383) into the project open as `opening`, as the library's importer writes
   * any picture: checked, cleaned and given its copies, one the library (or this frame, or another frame waiting) already
   * has being that one. Their records wait for the change that places the frame (saveWithFigmaImages), so one Undo takes
   * them back with it. The Asset each picture is, by imageRef; none once the project is closed, read-only or another,
   * or the fetch is called off, and none for a picture the importer refuses.
   */
  async stageFigmaImages(opening: string, images: FigmaImageDownload[], signal: AbortSignal): Promise<FigmaImages> {
    const s = this.peers.lifecycle.openedAs(opening);
    if (!s || s.readOnly || signal.aborted || !images.length) return {};
    const held = () => {
      if (signal.aborted || this.peers.lifecycle.openedAs(opening) !== s || s.readOnly) throw new Error('Canceled');
    };
    return this.peers.assets.serialImport(() =>
      s.withImport(async () => {
        const out: Record<string, string> = {};
        const waiting = this.figmaWaiting(s);
        const known = [...Object.values(s.state.assets.assets), ...[...waiting.values()].map((p) => p.record)];
        let restored = false;
        for (const image of images) {
          try {
            held();
          } catch {
            break;
          }
          try {
            const made = await importImageBytes(
              s.dir,
              `${image.name}${image.ext}`,
              image.bytes,
              known,
              this.peers.assets.writeFence(s, held),
              held
            );
            if (made.restored) restored = true;
            out[image.ref] = made.record.id;
            // One already waiting waits as long again, for this fetch's frame too.
            const id = made.record.id;
            const before = waiting.get(id);
            if (!made.existing) known.push(made.record);
            if (!made.existing || (before && !Object.hasOwn(s.state.assets.assets, id)))
              waiting.set(id, { record: before?.record ?? made.record, until: Date.now() + FIGMA_PICTURES_WAIT_MS });
          } catch {
            // A picture the importer refuses is left out, said with the frame; one called off ends them all.
            if (signal.aborted || this.peers.lifecycle.openedAs(opening) !== s) break;
          }
        }
        if (restored) await this.peers.external.checkAssetFiles(s);
        return signal.aborted || this.peers.lifecycle.openedAs(opening) !== s ? {} : out;
      })
    );
  }

  /** Whether `operations` place a picture from Figma still waiting for its record in `s` (#5383). */
  figmaImagesWanted(s: ProjectSession, operations: readonly unknown[]): boolean {
    const held = this.figmaPending.get(s);
    return !!held?.size && [...assetIdsShown(operations)].some((id) => held.has(id));
  }

  /**
   * Save `batch`, which places pictures a frame from Figma brought (#5383), with their records added in the same change,
   * as saveWithSamples adds a theme's (one History step, so one Undo takes them back with the frame). Only those still
   * waiting, not yet in the library and with their files still on disk: one whose file was removed meanwhile (Free up
   * space) refuses the change rather than name a file that isn't there, and a picture the library has gained meanwhile
   * under another record (the same file imported again) refuses it once it has its turn, to be imported again.
   */
  saveWithFigmaImages(
    session: ProjectSession,
    batch: EditBatch,
    save: (batch: EditBatch, guard?: CommitOptions['guard']) => Promise<ApplyResult>
  ): Promise<ApplyResult> {
    return this.peers.assets.serialImport(() =>
      session.withImport(async () => {
        const waiting = this.figmaWaiting(session);
        const owned = session.state.assets.assets;
        const records = [...assetIdsShown(batch.operations)].flatMap((id) => {
          const p = waiting.get(id);
          return p && !Object.hasOwn(owned, id) ? [p.record] : [];
        });
        if (!records.length) return save(batch);
        // Said in its own words, not as an edit the project moved past (which the editor says as one).
        const refused = (message: string): ApplyResult => ({
          ok: false,
          revision: session.revision,
          error: { code: 'CONFLICT', message, recoverable: false }
        });
        const missing = await findMissingAssetFiles(session.dir, Object.fromEntries(records.map((r) => [r.id, r]))).catch(() => null);
        if (!missing || missing.length)
          return refused('The pictures from Figma were removed before the frame could be placed. Import it again.');
        const route = this.peers.assets.altRoute();
        const added = records.map((r) => ({ type: 'asset.add' as const, asset: this.peers.assets.awaitingAlt(r, route) }));
        const doubled = () => {
          const now = Object.values(session.state.assets.assets);
          return added.some((op) => Object.hasOwn(session.state.assets.assets, op.asset.id) || now.some((a) => a.file === op.asset.file));
        };
        const guard: CommitOptions['guard'] = (next) =>
          next || !doubled()
            ? null
            : {
                code: 'CONFLICT',
                message: 'The project changed while the pictures from Figma were being added. Import the frame again.',
                recoverable: false
              };
        const r = await save({ ...batch, operations: [...added, ...batch.operations] }, guard);
        if (r.ok)
          this.peers.assets.admitAlt(
            session,
            added.map((op) => op.asset),
            route
          );
        return { ...r, ...(r.results ? { results: r.results.slice(added.length) } : {}) };
      })
    );
  }

  /** The theme the open project uses, if a project is open. */
  openThemeId(): string | null {
    return this.context.session?.state.site.themeId ?? null;
  }

  /**
   * Run `fn` while no edit of the open project is being made (ProjectSession.exclusive), or at once when none is open:
   * a reload of development themes (#3781) looks at the themes the project needs and swaps them in one turn.
   */
  async whileProjectQuiet<T>(fn: () => Promise<T>): Promise<T> {
    // A project being closed is no longer the open one before its last writes are made: they are waited for first.
    await this.peers.lifecycle.closing?.catch(() => undefined);
    const session = this.context.session;
    return session ? session.exclusive(fn) : fn();
  }

  /** The themes the open project needs (ProjectSession.themeIdsInUse): none when no project is open. */
  themeIdsInUse(): string[] {
    return this.context.session?.themeIdsInUse() ?? [];
  }

  /**
   * The themes an install may not replace (ProjectSession.themeIdsInstallsKeep): those the open project needs, but for a
   * theme it is open read-only for want of. None when no project is open.
   */
  themeIdsInstallsKeep(): string[] {
    return this.context.session?.themeIdsInstallsKeep() ?? [];
  }

  /** The release of `id` the open project adopted, when an install may replace it (ProjectSession.adoptedReleaseFor). */
  adoptedReleaseFor(id: string): string | null {
    return this.context.session?.adoptedReleaseFor(id) ?? null;
  }

  /** The releases the open project and an AI run's checkpoint record (ProjectSession.themeReleasesInUse): none when none is open. */
  themeReleasesInUse(): ReleasePin[] {
    return this.context.session?.themeReleasesInUse() ?? [];
  }

  /**
   * The theme packs were loaded again with a development release rebuilt (#3781): the open project's files follow its
   * theme as it now is (ProjectSession.themesReloaded), and the editor is sent its theme updates worked out afresh.
   */
  async themesReloaded(): Promise<void> {
    const session = this.context.session;
    if (!session) return;
    const made = await session.themesReloaded().catch((e: Error) => {
      console.warn(`The open project's files were not made again after the themes were reloaded: ${e.message}`);
      return false;
    });
    if (!made && this.context.session === session) this.peers.snapshots.broadcast();
  }

  /**
   * Save `batch` with the sample pictures its page layouts and patterns show that the library doesn't have yet (#4055):
   * their files written to the project, and their records added in the same change as the page or sections that show
   * them, under the IDs the content names them by (sampleAssetId). One History step holds both, so one Undo takes the
   * pictures back with the content and Undo carries on past earlier changes to the library. Planned in the import queue,
   * on the project as it is then; a batch planned at a revision the project has left is saved as it is, to be refused.
   * A picture that can't be added leaves them all out: the content is placed without them (its pictures empty) and
   * `samplePicturesProblem` says why. `save` saves a batch as the author's edits are saved, refused as `guard` says once
   * it has its turn; the results are the batch's.
   */
  saveWithSamples(
    session: ProjectSession,
    batch: EditBatch,
    save: (batch: EditBatch, guard?: CommitOptions['guard']) => Promise<ApplyResult>
  ): Promise<ApplyResult> {
    return this.peers.assets.serialImport(() =>
      session.withImport(async () => {
        const wanted = samplesWanted(session.state, batch.operations);
        const stale = batch.expectedRevision !== undefined && batch.expectedRevision !== session.revision;
        if (!wanted.length || stale || session.readOnly || this.context.session !== session || this.context.aiBusy()) return save(batch);
        // A batch the engine will refuse is refused before any picture is written for it (#4566).
        if (operationsRefusal(batch.operations)) return save(batch);
        const theme = session.state.site.themeId;
        let added: Array<Extract<EditOperation, { type: 'asset.add' }>> = [];
        let problem: string | undefined;
        try {
          for (const { pack, media } of wanted) added.push(...(await this.samplePictures(session, pack, media)));
        } catch (e) {
          added = [];
          problem = (e as Error).message || 'The sample pictures could not be added.';
        }
        // Only those still wanted by the project as it is now: one an Undo or Redo has put back meanwhile is that one, and
        // a theme the site has left meanwhile places its own content, without the last theme's pictures.
        const still = new Set(
          samplesWanted(session.state, batch.operations).flatMap(({ pack, media }) => media.map((id) => sampleAssetId(pack.id, id)))
        );
        added = added.filter((op) => still.has(op.asset.id));
        // Asked again once the save has its turn, after any change queued ahead of it: one that switched the site's theme
        // or put back one of these pictures (an Undo or Redo) refuses it, to be chosen again, rather than save pictures
        // the content no longer shows or add one twice.
        const guard: CommitOptions['guard'] = (next) =>
          next || (session.state.site.themeId === theme && !added.some((op) => Object.hasOwn(session.state.assets.assets, op.asset.id)))
            ? null
            : { code: 'STALE_REVISION', message: 'The project changed while the sample pictures were being added.', recoverable: true };
        const r = await save({ ...batch, operations: [...added, ...batch.operations] }, added.length ? guard : undefined);
        return {
          ...r,
          ...(r.results ? { results: r.results.slice(added.length) } : {}),
          ...(r.ok && problem ? { samplePicturesProblem: problem } : {})
        };
      })
    );
  }

  /**
   * Write theme `pack`'s sample pictures `media` (by ID in the theme) to the project, and the operations that add them to
   * its library under their sample IDs, named and described as the theme's.
   */
  private async samplePictures(
    s: ProjectSession,
    pack: ThemePack,
    media: string[]
  ): Promise<Array<Extract<EditOperation, { type: 'asset.add' }>>> {
    const ops: Array<Extract<EditOperation, { type: 'asset.add' }>> = [];
    for (const id of media) {
      const m = pack.media?.find((x) => x.id === id);
      if (!m || !packFileInfo(pack.id, m.file, packFileDigest(pack))) continue;
      const bytes = await readPackFile(pack.id, m.file, packFileDigest(pack));
      const made = await importImageBytes(
        s.dir,
        `${m.id}.webp`,
        bytes,
        Object.values(s.state.assets.assets),
        this.peers.assets.writeFence(s)
      );
      if (made.restored) await this.peers.external.checkAssetFiles(s);
      // A theme's own words describe it: never AI's unchecked ones of a picture already in the library (#4263), nor a
      // wait for words written automatically (#4269).
      // Nor another theme's licence, from a picture with the same bytes: this theme's is given below (#5061).
      const { originalName: _o, altSuggestionUnchecked: _u, altPending: _p, sampleLicense: _l, ...record } = made.record;
      void [_o, _u, _p, _l];
      ops.push({
        type: 'asset.add',
        asset: {
          ...record,
          id: sampleAssetId(pack.id, m.id),
          name: m.name,
          altSuggestion: m.alt,
          description: `Sample picture from the ${pack.name} theme. Replace it with your own.`,
          // A SiteOrigin theme's picture keeps its licence with it (#5061), for the export's notice to cover it.
          ...(pack.firstParty ? { sampleLicense: BUNDLED_SAMPLE_LICENSE } : {})
        }
      });
    }
    return ops;
  }

  /** The files of a font library family to preview it with, and the words to show (#1916). */
  async fontLibraryPreview(
    ref: LibraryFontRef,
    text = ''
  ): Promise<
    | {
        ok: true;
        files: Array<{ file: string; bytes: Uint8Array; unicodeRange?: string; weight: string }>;
        sample: string;
        facts: { weights: string; steps?: number[]; italic: boolean; license: string };
        missing: string;
        partial: boolean;
      }
    | { ok: false; message: string }
  > {
    if ((ref.source !== 'bundled' && ref.source !== 'fontsource') || typeof ref.id !== 'string' || !FONTSOURCE_ID_RE.test(ref.id))
      return { ok: false, message: 'That font is not in the font library.' };
    try {
      const { files, sample, facts, missing, partial } = await previewFamily(ref, { resources: resourcesDir(), text });
      return {
        ok: true,
        files: files.map((f) => ({
          file: f.file,
          bytes: new Uint8Array(f.bytes),
          weight: f.weight,
          ...(f.unicodeRange ? { unicodeRange: f.unicodeRange } : {})
        })),
        sample,
        facts,
        missing,
        partial
      };
    } catch (e) {
      return { ok: false, message: e instanceof FontLibraryError ? e.message : 'The preview could not be loaded.' };
    }
  }

  /** Fontsource's variable families under a licence the font library takes, for its search (#1916). */
  async fontsourceFamilies(): Promise<{ ok: true; families: FontsourceListing[] } | { ok: false; message: string }> {
    try {
      return { ok: true, families: await fontsourceListing() };
    } catch (e) {
      return {
        ok: false,
        message:
          e instanceof FontLibraryError ? e.message : 'Fontsource could not be reached. Check your internet connection and try again.'
      };
    }
  }

  /**
   * Save a project component as a package file another project can import (#371): the chooser offers a place unless
   * `dest` is given. `notes` says what the package leaves out (links to this site's pages, say).
   */
  async exportComponent(definitionId: string, dest?: string): Promise<ComponentExportResult> {
    const s = this.context.session;
    if (!s) return { ok: false };
    const state = s.state;
    const def = Object.hasOwn(state.components, definitionId) ? state.components[definitionId] : undefined;
    if (!def) return { ok: false, message: 'That component is no longer in this project.' };
    // One that can't travel says so before a chooser opens.
    try {
      planComponentPackage(state, definitionId);
    } catch (e) {
      return { ok: false, message: `“${def.name}” can’t be exported: ${(e as Error).message}` };
    }
    let file = dest;
    if (!file) {
      const r = await dialog.showSaveDialog(this.context.getWindow()!, {
        title: `Export ${def.name}`,
        defaultPath: join(app.getPath('documents'), packageFileName(def.name)),
        filters: [{ name: 'SiteOrigin component', extensions: ['json'] }],
        buttonLabel: 'Export',
        properties: ['showOverwriteConfirmation', 'createDirectory']
      });
      if (r.canceled || !r.filePath) return { ok: false };
      file = r.filePath;
    }
    // A package written into the project would replace one of its own files, outside its history.
    if (isInside(s.dir, file)) return { ok: false, message: 'Choose a location outside the project folder.' };
    try {
      const { text, notes } = await buildComponentPackage(s.dir, state, definitionId, `SiteOrigin Builder ${app.getVersion()}`);
      await atomicWrite(file, text);
      return { ok: true, path: file, notes };
    } catch (e) {
      return { ok: false, message: `“${def.name}” was not exported: ${(e as Error).message}` };
    }
  }

  /**
   * Import a component package (#371): the chooser offers one unless `path` is given. Its images are stored and its
   * components, site styles and image records land together as one change, or nothing lands. Returns the imported
   * component and the history entry to undo it with. A test's own `path` asks nothing: `update` says whether a component
   * of the project's that it matches is updated in place (#2204) rather than joined by a copy.
   */
  async importComponent(path?: string, update = false): Promise<ComponentImportResult> {
    const s = this.context.session;
    if (!s) return { ok: false };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    const closed = { ok: false, message: 'The project was closed before the component could be imported.' };
    let file = path;
    if (!file) {
      const r = await dialog.showOpenDialog(this.context.getWindow()!, {
        title: 'Import a component',
        properties: ['openFile'],
        filters: [{ name: 'SiteOrigin component', extensions: ['json'] }]
      });
      if (r.canceled || !r.filePaths[0]) return { ok: false };
      file = r.filePaths[0];
    }
    if (this.context.session !== s || this.peers.lifecycle.closing) return closed;
    if (this.context.aiBusy()) return { ok: false, message: 'The AI is making changes. Stop it before importing a component.' };
    let pkg: ComponentPackage;
    try {
      pkg = await readComponentPackage(file);
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
    // A path given directly is a test's, which has no one to ask about code (see landPackage).
    return this.landPackage(s, pkg, { ask: !path, closed, update: path ? update : undefined });
  }

  /**
   * Land a package read and checked in this process in the open project `s`, as one change: its images are stored, and
   * its components, site styles and image records (and, with `place`, its placement, at `revision`) land together, or
   * nothing does. Code from a package runs on this computer whenever the site is previewed or built: whoever brings it
   * in decides, knowing that, before anything is written (`ask`; only a test's own path goes without).
   */
  async landPackage(
    s: ProjectSession,
    pkg: ComponentPackage,
    opts: {
      ask: boolean;
      closed: ComponentImportResult;
      opening?: string;
      place?: Omit<ImportPlacement, 'nodeId'>;
      again?: { definitionId: string; place: Omit<ImportPlacement, 'nodeId'> };
      revision?: number;
      label?: string;
      run?: LandingRun;
      update?: boolean;
      pasting?: boolean;
    }
  ): Promise<ComponentImportResult & LandingFailure & { nodeId?: string; ops?: EditOperation[]; results?: unknown[] }> {
    const { closed, run } = opts;
    const current = () =>
      this.context.session === s &&
      !this.peers.lifecycle.closing &&
      (opts.opening === undefined || this.peers.lifecycle.workspaceKey === opts.opening);
    // The editor's own import waits for the assistant; an AI run's insert (#1970) is that run's, while it still holds the project.
    const held = () =>
      run
        ? run.signal.aborted || this.context.aiRunId() !== run.id
          ? { ok: false, message: 'Canceled' }
          : null
        : this.context.aiBusy()
          ? { ok: false, message: 'The AI is making changes. Stop it before importing a component.' }
          : null;
    const name = pkg.definitions.find((d) => d.id === pkg.rootId)?.name ?? 'the component';
    const verb = opts.pasting ? 'pasted' : opts.place ? 'inserted' : 'imported';
    const stale = {
      ok: false,
      stale: true,
      message: opts.pasting
        ? STALE_PASTE
        : opts.place
          ? STALE_INSERT
          : `The project changed while “${name}” was being imported. Import it again.`
    };
    // The code it brings, worked out for the project as the place to put it was: the revision named must be this one.
    if (opts.revision !== undefined && s.revision !== opts.revision) return stale;
    // A file of a component this project has already, the same on either side (#3468), adds nothing: the one here is it,
    // and nothing is asked or written. Inserting one places it, in the change that lands it. Helper files it carries
    // are checked against the project's own as an import checks them, which writes one that has gone.
    const reusable = () => (opts.place || run || pkg.files?.length || held() ? undefined : reusedComponent(s.state, pkg));
    const same = reusable();
    if (same) {
      if (!current()) return closed;
      const fonts = await this.packageFontNote(s, pkg, same.name);
      if (!current()) return closed;
      // Changed while the fonts were looked up: what was found may be another now.
      if (reusable()?.id !== same.id) return stale;
      return {
        ok: true,
        definitionId: same.id,
        name: s.state.components[same.id].name,
        reused: true,
        ...(fonts ? { notes: [fonts] } : {})
      };
    }
    // Worked out for where it goes, as it lands: a component placed inside one it renders lands as a copy (#3468).
    const code = importedCode(s.state, { id: '', pkg, images: {}, ...(opts.place ? { place: { ...opts.place, nodeId: '' } } : {}) });
    // A component of the project's own it matches (#2204) may be updated in place, keeping its placements, rather than
    // joined by a copy of the same name: only the editor's own import of a file asks, before anything is written.
    let replace: { id: string; name: string; revision: number } | undefined;
    const match = opts.place || run ? undefined : updatableComponent(s.state, pkg);
    if (match) {
      let update = opts.update === true;
      // The project as the author was asked about it is the one the update lands on.
      const askedAt = s.revision;
      if (opts.ask) {
        const uses = instancesOf(s.state, match.id).length;
        const r = await dialog.showMessageBox(this.context.getWindow()!, {
          type: 'question',
          buttons: ['Cancel', 'Import as a separate copy', 'Update existing component'],
          defaultId: 2,
          cancelId: 0,
          message: `Update “${match.name}”?`,
          detail: `This project already has “${match.name}”${uses ? `, used ${uses === 1 ? 'once' : `${uses} times`}` : ''}. Updating it brings in the new version everywhere it is used, keeping the content its placements hold wherever the new version still takes it. A separate copy leaves it as it is.`
        });
        if (r.response === 0) return { ok: false };
        if (!current()) return closed;
        update = r.response === 2;
        if (update && s.revision !== askedAt) return stale;
      }
      if (update) replace = { id: match.id, name: match.name, revision: askedAt };
    }
    // Helper files of a developer's own (#2233) are brought in only by the editor, as a developer's code is checked.
    if (run && pkg.files?.length)
      return {
        ok: false,
        message: `“${name}” brings code files of the project’s own, which only the author can bring in. Ask them to insert it from Insert, where their saved components are listed.`
      };
    if ((code.length || pkg.files?.length) && opts.ask) {
      // A run stopped while the package was read asks nothing.
      const before = held();
      if (run && before) return before;
      if (!(await loadSettings()).settings.developerMode)
        return {
          ok: false,
          message: `“${name}” includes code components, which need Developer mode. Turn on Developer mode in Settings to import it.`
        };
      const names = [...code.map((d) => `“${d.name}”`), ...(pkg.files ?? []).map((f) => f.path)].join(', ');
      const r = await dialog.showMessageBox(this.context.getWindow()!, {
        type: 'warning',
        buttons: ['Cancel', 'Import code'],
        defaultId: 0,
        cancelId: 0,
        // Stopping the AI request that asked closes the question, as Cancel.
        ...(run ? { signal: run.signal } : {}),
        message: `“${name}” includes code`,
        detail: `This package brings code (${names}). Its code runs on this computer whenever the site is previewed or built, and the checks it passes can't make code from someone else safe. Import it only from someone you trust.`
      });
      if (run?.signal.aborted) return { ok: false, message: 'Canceled' };
      if (r.response !== 1)
        return run
          ? { ok: false, message: `The author chose not to let the code of “${name}” in, so nothing was inserted.` }
          : { ok: false };
      if (!current()) return closed;
    }
    // Its images are written before their records exist, so the session holds off sweeping meanwhile.
    return this.peers.assets.serialImport(() =>
      s.withImport(async () => {
        if (!current()) return closed;
        const busy = held();
        if (busy) return busy;
        if (s.readOnly) return { ok: false, message: s.readOnly.reason };
        // Waiting its turn behind another import, the project may have moved on from the place it was to go.
        if (opts.revision !== undefined && s.revision !== opts.revision) return stale;
        let prepared: PreparedImport;
        try {
          prepared = await preparePackageImport(s.dir, s.state, pkg, {
            codeAllowed: (await loadSettings()).settings.developerMode,
            fence: this.peers.assets.writeFence(s)
          });
        } catch (e) {
          return { ok: false, message: (e as Error).message };
        }
        // The helper files it brought (#2233) stay unless the import was refused before anything of it was saved.
        let landed = false;
        try {
          const result = await (async (): Promise<
            ComponentImportResult & LandingFailure & { nodeId?: string; ops?: EditOperation[]; results?: unknown[] }
          > => {
            // Asked again now the images are in: Developer mode or the assistant may have changed meanwhile.
            if (!current()) return closed;
            const busyNow = held();
            if (busyNow) return busyNow;
            const nodeId = opts.place ? newId('n') : undefined;
            // Landing as the component a place was planned beside (#3475), on the project as it is now: it goes there. Both
            // places are in one owner, which is all of a place that reuse reads.
            const inside = opts.place?.owner.kind === 'component' ? opts.place.owner.id : undefined;
            const place =
              opts.again &&
              reusedDefinitions(s.state, prepared.input.pkg, undefined, inside).fromProject.get(prepared.input.pkg.rootId) ===
                opts.again.definitionId
                ? opts.again.place
                : opts.place;
            if (place) prepared.input.place = { ...place, nodeId: nodeId! };
            // What the author chose to update must be what is updated: a change to the project since asks them again.
            if (replace) {
              if (s.revision !== replace.revision) return stale;
              prepared.input.replace = replace.id;
            }
            const codeAllowed = (await loadSettings()).settings.developerMode;
            // The code asked about is the code that lands: the project may have changed (another theme, say) while this
            // waited, so code the author wasn't asked about stops it, and the change lands on the project as checked here.
            const asked = new Set(code.map((d) => d.id));
            if (opts.ask && importedCode(s.state, prepared.input).some((d) => !asked.has(d.id))) return stale;
            const operations: EditOperation[] = [...prepared.assets, { type: 'component.import', importId: prepared.input.id }];
            // An AI run's batch is one of its own changes, which the run's one History step takes back; it lands only while
            // that run still holds the project, asked again as the batch gets its turn.
            const asRun = run
              ? {
                  source: 'ai' as const,
                  runId: run.id,
                  history: false,
                  guard: () =>
                    run.signal.aborted || this.context.aiRunId() !== run.id
                      ? { code: 'CANCELLED' as const, message: 'Canceled', recoverable: false }
                      : null
                }
              : { source: 'user' as const };
            let r: Awaited<ReturnType<ProjectSession['apply']>>;
            try {
              r = await s.apply(
                // A placement lands only on the revision its place was worked out on; a file, on the project as just checked.
                { operations, expectedRevision: opts.revision ?? replace?.revision ?? s.revision },
                {
                  label: opts.label ?? (replace ? `Update ${replace.name}` : `Import ${name}`),
                  ...asRun,
                  codeAllowed,
                  componentImport: prepared.input
                }
              );
            } catch (e) {
              landed = true;
              throw e;
            }
            landed = !importRefusedUnsaved(r.error);
            if (!r.ok) {
              if (r.error?.code === 'STALE_REVISION') return stale;
              if (r.error?.code === 'CANCELLED') return { ok: false, message: r.error.message };
              // Where a contact form sends its messages, and which widgets' scripts the site runs (#5511), are the
              // author's to decide: an AI run's insert never decides them.
              const review = run ? formRoutingReview(r.error) : null;
              if (review)
                return {
                  ok: false,
                  message: `“${name}” would ${[review.changes.length ? 'change where a contact form sends its messages' : '', review.widgets ? 'add an embedded widget’s scripts to the site' : ''].filter(Boolean).join(' and ') || 'change where a contact form sends its messages'}, which only the author decides. Ask them to insert it from Insert, where their saved components are listed.`
                };
              // Refused for what it is or where it goes; a conflict with the files on disk is no fault of the place.
              const rejected = r.error?.code === 'VALIDATION_FAILED' || r.error?.code === 'INVALID_ARGUMENT';
              return {
                ok: false,
                ...(rejected ? { rejected: true } : {}),
                message: `${replace ? `“${replace.name}” was not updated` : `“${name}” was not ${verb}`}: ${(r.error?.message ?? 'it could not be added.').replace(/^Operation \d+ \([\w.]+\): /, '')}`
              };
            }
            const last = r.results?.at(-1);
            const definitionId = last?.definitionId;
            const notes = Array.isArray(last?.notes) ? last.notes.filter((n): n is string => typeof n === 'string') : [];
            // The name it has here: an update's keeps its own, and a copy landing beside one of the same name takes its own (#3468).
            const landedName =
              (typeof definitionId === 'string' && Object.hasOwn(s.state.components, definitionId)
                ? s.state.components[definitionId].name
                : undefined) ??
              replace?.name ??
              name;
            const fonts = await this.packageFontNote(s, pkg, landedName);
            if (fonts) notes.push(fonts);
            return {
              ok: true,
              definitionId: typeof definitionId === 'string' ? definitionId : undefined,
              name: landedName,
              ...(last?.reused === true ? { reused: true } : {}),
              ...(replace ? { updated: true } : {}),
              entryId: r.entryId,
              revision: r.revision,
              ...(notes.length ? { notes } : {}),
              ...(nodeId && last?.nodeId === nodeId ? { nodeId } : {}),
              // What a run landed, for its report of the change.
              ...(run ? { ops: operations, results: r.results ?? [] } : {})
            };
          })();
          return result;
        } finally {
          if (!landed) await prepared.discard();
        }
      })
    );
  }

  /** What a package's components use of the fonts of the project it came from that `s` lacks (#1418), said for the author. */
  private async packageFontNote(s: ProjectSession, pkg: ComponentPackage, name: string): Promise<string | undefined> {
    const fontAssets = Object.fromEntries(Object.entries(s.state.assets.assets).filter(([, a]) => a?.kind === 'font'));
    const gone = new Set((await findMissingAssetFiles(s.dir, fontAssets).catch(() => [])).map((m) => m.assetId));
    return missingFontNote(s.state, pkg, name, gone);
  }

  /** The personal component library's folder (#372): on this computer, for every project. */
  private libraryRoot(): string {
    return join(app.getPath('userData'), 'saved-components');
  }

  /** The personal style library's folder (#5312), beside the saved components. */
  private styleRoot(): string {
    return join(app.getPath('userData'), 'saved-styles');
  }

  /** The personal style library (#5312), by name. */
  savedStyles(): Promise<SavedStyle[]> {
    return listSavedStyles(this.styleRoot());
  }

  /**
   * Save the Site styles of the project open as `opening` to the personal style library as `name`: what its author
   * changed of its theme's styles, their own styles, its dark palette, motion style and font loading. A saved style of
   * the same name is replaced.
   */
  async saveStyleToLibrary(name: string, opening: string): Promise<SaveStyleResult> {
    const s = this.peers.lifecycle.openedAs(opening);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    const state = s.state;
    const styles = captureStylePreset(state);
    if (presetIsEmpty(styles))
      return { ok: false, message: 'This site uses its theme’s styles as they are, so there is nothing of its own to save yet.' };
    if (!savedStyleName(name)) return { ok: false, message: 'Give the saved styles a name.' };
    try {
      const theme = siteTheme(state);
      const { style, replaced } = await saveStyle(this.styleRoot(), {
        name,
        styles,
        from: projectDisplayName(state),
        theme: { id: theme.id, name: theme.name }
      });
      this.context.send('library:changed');
      return { ok: true, id: style.id, name: style.name, replaced };
    } catch (e) {
      return { ok: false, message: `The styles were not saved to your library: ${(e as Error).message}` };
    }
  }

  /**
   * Add the colors of the project open as `opening` to the personal style library as a color scheme of its own called
   * `name` (#5601): every color of its theme, shown among the theme's style variations from then on. A project open
   * read-only, a name the library already has, or a project that has moved on from `revision` (the colors the author
   * was shown) is refused.
   */
  async saveColorSchemeToLibrary(name: string, opening: string, revision: number): Promise<SaveStyleResult> {
    const s = this.peers.lifecycle.openedAs(opening);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    if (s.revision !== revision) return { ok: false, message: COLORS_MOVED };
    const n = savedStyleName(name);
    if (!n) return { ok: false, message: 'Give the color scheme a name.' };
    const state = s.state;
    const colors = schemeColorsOf(state);
    if (typeof colors === 'string') return { ok: false, message: colors };
    try {
      const theme = siteTheme(state);
      const r = await saveColorScheme(this.styleRoot(), {
        name: n,
        colors,
        from: projectDisplayName(state),
        theme: { id: theme.id, name: theme.name }
      });
      if (r === 'taken') return { ok: false, message: `Your library already has something called “${n}”. Choose another name.` };
      this.context.send('library:changed');
      return { ok: true, id: r.id, name: r.name };
    } catch (e) {
      return { ok: false, message: `The color scheme was not saved to your library: ${(e as Error).message}` };
    }
  }

  /** Give color scheme `id` the colors the project open as `opening` has at `revision`, keeping its name. */
  async updateSavedColorScheme(id: string, opening: string, revision: number): Promise<SaveStyleResult> {
    const s = this.peers.lifecycle.openedAs(opening);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    if (s.revision !== revision) return { ok: false, message: COLORS_MOVED };
    const state = s.state;
    const colors = schemeColorsOf(state);
    if (typeof colors === 'string') return { ok: false, message: colors };
    try {
      const theme = siteTheme(state);
      const r = await updateColorScheme(this.styleRoot(), id, {
        colors,
        from: projectDisplayName(state),
        theme: { id: theme.id, name: theme.name }
      });
      if (r === 'gone') return { ok: false, message: 'That color scheme is no longer in your library.' };
      this.context.send('library:changed');
      return { ok: true, id: r.id, name: r.name, replaced: true };
    } catch (e) {
      return { ok: false, message: `The color scheme was not updated: ${(e as Error).message}` };
    }
  }

  /** Rename a saved style in the personal style library. */
  async renameSavedStyle(id: string, name: string): Promise<SavedStyleRenameResult> {
    const n = savedStyleName(name);
    if (!n) return { ok: false, message: 'Give the saved styles a name.' };
    try {
      const r = await renameSavedStyle(this.styleRoot(), id, n);
      if (r === 'renamed') {
        this.context.send('library:changed');
        return { ok: true, name: n };
      }
      return {
        ok: false,
        message: r === 'taken' ? `Your library already has saved styles called “${n}”.` : 'Those styles are no longer in your library.'
      };
    } catch (e) {
      return { ok: false, message: `They couldn’t be renamed: ${(e as Error).message}` };
    }
  }

  /** Take a saved style out of the personal style library. */
  async removeSavedStyle(id: string): Promise<'removed' | 'gone'> {
    const r = await removeSavedStyle(this.styleRoot(), id);
    if (r === 'removed') this.context.send('library:changed');
    return r;
  }

  /**
   * The personal component library, for the project open as `opening`: each saved component says whether it would bring
   * code into this project, so Insert lists it only in Developer mode.
   */
  async savedComponents(opening: string): Promise<SavedComponent[]> {
    const s = this.peers.lifecycle.openedAs(opening);
    return s ? this.savedFor(s.state) : [];
  }

  /**
   * The personal library as `state` would take each saved component: whether it brings code is worked out for it, and
   * which of its components it was saved from, when that is in it still (#2205).
   */
  private async savedFor(state: ProjectState): Promise<SavedComponent[]> {
    const root = this.libraryRoot();
    return Promise.all(
      (await listSaved(root)).map(async (c) => {
        // Named whenever this is the project it came from: the panel checks, as its menu opens, that the project has the
        // component now (an Undo can bring it back while the list stays as it was).
        const source = c.origin.projectId === state.manifest.projectId ? c.origin.definitionId : undefined;
        return {
          id: c.id,
          digest: c.digest,
          name: c.name,
          ...(c.description ? { description: c.description } : {}),
          role: c.role,
          ...(c.category ? { category: c.category } : {}),
          ...(c.tags?.length ? { tags: c.tags } : {}),
          // The component saved is the package's root: the one with the ID it had in the project it was saved from.
          kind: c.definitions.find((d) => d.id === c.origin.definitionId)!.kind,
          ...(c.lineage ? { lineage: c.lineage } : {}),
          code: codeBrought(state, c.definitions).length > 0,
          savedAt: c.savedAt,
          ...(c.from ? { from: c.from } : {}),
          ...(c.thumb && (await hasSavedThumb(root, c)) ? { thumb: c.thumb } : {}),
          ...(source ? { source } : {})
        };
      })
    );
  }

  /**
   * Save a project component to the personal library (#372), as the package Export writes, so any project can insert
   * it. Saving it again replaces the earlier copy. `notes` says what the saved copy leaves out.
   */
  async saveComponentToLibrary(
    definitionId: string,
    opening: string,
    stillWanted?: () => boolean,
    replaces?: string
  ): Promise<SaveToLibraryResult> {
    const s = this.peers.lifecycle.openedAs(opening);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    const state = s.state;
    const def = Object.hasOwn(state.components, definitionId) ? state.components[definitionId] : undefined;
    if (!def || def.owner !== 'project' || def.category === 'shell')
      return { ok: false, message: 'That component is no longer in this project.' };
    try {
      const { text, notes, pkg } = await buildComponentPackage(s.dir, state, definitionId, `SiteOrigin Builder ${app.getVersion()}`);
      // An AI request stopped while the package was made or the save waited its turn, or its project closed, saves
      // nothing: the copy saved before stays.
      const wanted = stillWanted ? () => stillWanted() && !!this.peers.lifecycle.openedAs(opening) : undefined;
      const { card, replaced } = await saveToLibrary(
        this.libraryRoot(),
        {
          text,
          name: def.name,
          ...(def.description ? { description: def.description } : {}),
          role: definitionRole(state, definitionId),
          category: def.category,
          tags: def.tags,
          definitions: packagedDefinitions(pkg.definitions),
          from: projectDisplayName(state),
          origin: { projectId: state.manifest.projectId, definitionId },
          lineage: lineageOf(state.components, def),
          ...(replaces !== undefined ? { replaces } : {})
        },
        wanted
      );
      // Its picture is photographed once the save has landed, and only of the component as it was saved: a project
      // changed meanwhile could show something else, so it is left without one.
      if (card.thumb)
        void this.keepSavedPicture(
          card.id,
          card.thumb,
          definitionId,
          opening,
          () => this.peers.lifecycle.openedAs(opening) === s && s.state === state
        );
      return { ok: true, id: card.id, name: card.name, replaced, notes };
    } catch (e) {
      if (e instanceof SaveCanceled) return { ok: false, message: 'Canceled' };
      if (e instanceof SaveStale)
        return {
          ok: false,
          changed: true,
          message: `“${def.name}” was removed from your library or saved again since Insert listed it, so it was not updated.`
        };
      return { ok: false, message: `“${def.name}” was not saved to your library: ${(e as Error).message}` };
    }
  }

  /**
   * The picture of a component just saved to the library (#2205), as its project's thumbnail shows it now, kept beside
   * its card while the card still names picture `thumb`. An Insert panel open lists it again once it is there. Nothing
   * happens when the component can't be pictured now: its row shows the library's mark.
   */
  private async keepSavedPicture(id: string, thumb: string, definitionId: string, opening: string, asSaved: () => boolean): Promise<void> {
    try {
      // Asked once, and only while the project is as it was saved. Not asked again on failure: Insert's own tile spends
      // the thumbnails' retry of a picture that failed by chance, and must keep it.
      if (!asSaved()) return;
      const got = await this.context.thumbs.get(definitionId, opening);
      const url = got.state === 'ready' ? got.url : undefined;
      const png = url?.startsWith('data:image/png;base64,') ? Buffer.from(url.slice('data:image/png;base64,'.length), 'base64') : null;
      if (png && (await keepSavedThumb(this.libraryRoot(), id, thumb, png))) this.context.send('library:changed');
    } catch {
      // A picture is never more than a nicety: the saved component is there without one.
    }
  }

  /** The picture `thumb` of a saved component for Insert, as a data URL, or null when there is none. */
  async savedComponentThumb(id: string, thumb: string): Promise<string | null> {
    const png = await readSavedThumb(this.libraryRoot(), id, thumb).catch(() => null);
    return png ? `data:image/png;base64,${png.toString('base64')}` : null;
  }

  /**
   * Rename generation `digest` of a saved component in the personal library (#2205). Inserting it from then on names
   * the component that way, as does Export, and saving it again from its project keeps the name.
   */
  async renameSavedComponent(id: string, digest: string, name: string): Promise<SavedRenameResult> {
    try {
      const r = await renameSaved(this.libraryRoot(), id, digest, name);
      if (r.result === 'renamed') return { ok: true, name: r.card.name };
      return {
        ok: false,
        changed: true,
        message:
          r.result === 'gone'
            ? 'That component is no longer in your library.'
            : 'It was saved again since Insert listed it. Rename it again to rename the newer copy.'
      };
    } catch (e) {
      return { ok: false, message: `It couldn’t be renamed: ${(e as Error).message}` };
    }
  }

  /**
   * Save generation `digest` of a saved component as a package file another project can import (#2205): the file the
   * library keeps for it, written where the chooser says unless `dest` is given.
   */
  async exportSavedComponent(id: string, digest: string, dest?: string): Promise<ComponentExportResult> {
    const root = this.libraryRoot();
    const listed = await findSaved(root, id);
    const changed = {
      ok: false,
      changed: true,
      message:
        'That component was removed from your library or saved again since Insert listed it. Export it again from the list as it is now.'
    };
    if (!listed || listed.digest !== digest) return changed;
    let file = dest;
    if (!file) {
      const r = await dialog.showSaveDialog(this.context.getWindow()!, {
        title: `Export ${listed.name}`,
        defaultPath: join(app.getPath('documents'), packageFileName(listed.name)),
        filters: [{ name: 'SiteOrigin component', extensions: ['json'] }],
        buttonLabel: 'Export',
        properties: ['showOverwriteConfirmation', 'createDirectory']
      });
      if (r.canceled || !r.filePath) return { ok: false };
      file = r.filePath;
    }
    // Never into the open project, outside its history, nor over the library's own files.
    if (this.context.session && isInside(this.context.session.dir, file))
      return { ok: false, message: 'Choose a location outside the project folder.' };
    if (isInside(root, file)) return { ok: false, message: 'Choose a location outside your library’s folder.' };
    try {
      // The generation listed, still the library's and read as it is now: one saved again, renamed or removed while the
      // chooser was open is not written, even while its old package waits to be tidied away.
      if ((await findSaved(root, id))?.digest !== digest) return changed;
      const bytes = await readRegularFile(savedPackagePath(root, listed), MAX_PACKAGE_BYTES).catch(() => null);
      if (!bytes || sha(bytes).slice(0, 24) !== digest) return changed;
      await atomicWrite(file, bytes);
      return { ok: true, path: file };
    } catch (e) {
      return { ok: false, message: `“${listed.name}” was not exported: ${(e as Error).message}` };
    }
  }

  /** Take generation `digest` of a component out of the personal library; a newer save of it stays (`changed`). */
  async removeSavedComponent(id: string, digest: string): Promise<'removed' | 'changed' | 'gone'> {
    return removeSaved(this.libraryRoot(), id, digest);
  }

  /**
   * Insert a saved component (#372) into the project open as `opening`, still at `revision`: its package is read from
   * the library and imported, with the component placed at `place` as its role says, as one change, so one Undo takes
   * both back. A saved file may have been changed by anything on this computer since it was saved, so code it would
   * bring always needs Developer mode and the author's say-so, as a file chosen to import does.
   */
  async insertSavedComponent(
    id: string,
    digest: string,
    place: SavedInsertPlace,
    opening: string,
    revision: number,
    run?: LandingRun
  ): Promise<SavedInsertResult & LandingFailure & { ops?: EditOperation[]; results?: unknown[] }> {
    const s = this.peers.lifecycle.openedAs(opening);
    const closed = { ok: false, message: 'The project was closed before the component could be inserted.' };
    if (!s) return closed;
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    if (run ? run.signal.aborted || this.context.aiRunId() !== run.id : this.context.aiBusy())
      return { ok: false, message: run ? 'Canceled' : 'The AI is making changes. Stop it before inserting a component.' };
    const root = this.libraryRoot();
    const gone = { ok: false, gone: true, message: 'That component is no longer in your library.' };
    const card = await findSaved(root, id);
    if (!card) return gone;
    // Saved again since the list was shown: the author picked the copy they saw, so the list is shown afresh first.
    if (card.digest !== digest)
      return {
        ok: false,
        gone: true,
        message: `“${card.name}” was saved again since Insert listed it. Choose it again to insert the newer copy.`
      };
    let pkg: ComponentPackage;
    try {
      pkg = await readComponentPackage(savedPackagePath(root, card));
    } catch (e) {
      // Removed or saved again while it was being read.
      if ((await findSaved(root, id))?.digest !== digest) return gone;
      return { ok: false, message: `“${card.name}” could not be read from your library. ${(e as Error).message}` };
    }
    if (!this.peers.lifecycle.openedAs(opening)) return closed;
    const name = pkg.definitions.find((d) => d.id === pkg.rootId)?.name ?? card.name;
    return this.landPackage(s, pkg, {
      ask: true,
      closed,
      opening,
      revision,
      place: { ...place, role: card.role },
      label: `Insert ${name}`,
      ...(run ? { run } : {})
    });
  }

  /**
   * The personal library as an AI request on the project open now reaches it (#1970): listed for the project as the
   * request reads it, a project component saved to it, and a saved component inserted as one of the run's own changes,
   * which the run's History step takes back. Code a saved component brings asks the author first, as Insert does.
   * Null with no project open.
   */
  agentLibrary(): AgentLibrary | null {
    const opening = this.peers.lifecycle.workspaceKey;
    if (!opening || !this.peers.lifecycle.openedAs(opening)) return null;
    return {
      list: (state) => (this.peers.lifecycle.openedAs(opening) ? this.savedFor(state) : Promise.resolve([])),
      save: async (definitionId, stillWanted) => {
        const r = await this.saveComponentToLibrary(definitionId, opening, stillWanted);
        // An Insert panel already open lists the copy saved.
        if (r.ok) this.context.send('library:changed');
        return r;
      },
      insert: (runId, id, digest, place, revision, signal) =>
        this.insertSavedComponent(id, digest, place, opening, revision, { id: runId, signal })
    };
  }
}

/** How long a picture from Figma waits for the change that places its frame (#5383): well inside the asset sweep's grace. */
const FIGMA_PICTURES_WAIT_MS = 5 * 60_000;

/** The library Assets `operations` show as pictures: an Image's, or a background picture's layer. */
function assetIdsShown(operations: readonly unknown[]): Set<string> {
  const ids = new Set<string>();
  for (const o of operations) {
    if (!o || typeof o !== 'object') continue;
    const op = o as { type?: unknown; field?: unknown; property?: unknown; value?: unknown };
    if (op.type === 'node.setContent' && op.field === 'image' && typeof op.value === 'string') ids.add(op.value);
    if (op.type === 'node.setStyle' && op.property === 'backgroundImage' && op.value && typeof op.value === 'object') {
      const layers = (op.value as { layers?: unknown }).layers;
      if (Array.isArray(layers))
        for (const l of layers) {
          const id = (l as { assetId?: unknown } | null)?.assetId;
          if (typeof id === 'string') ids.add(id);
        }
    }
  }
  return ids;
}
