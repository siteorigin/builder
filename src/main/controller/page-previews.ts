/**
 * Isolated previews beside the project's own pages, for the preview server running now: components, saved versions,
 * draft pages and conversation branches' designs. Each is let go of as the preview stops.
 */
import { randomBytes } from 'node:crypto';
import type {
  BranchPagePreview,
  BranchPagePreviewRequest,
  BranchPreviewPage,
  SavedVersionPage,
  SavedVersionPageInfo,
  ThemeReleasePages
} from '@shared/api';
import { packsGeneration } from '@catalogue/index';
import type { FileMap } from '@generator/index';
import { themeReleaseAsk, themeReleasePage, themeReleasePageFiles, themeReleasePages, themeReleaseSides } from '../theme-release-preview';
import type { ProjectState } from '@shared/types';
import type { ProjectSession } from '../project/session';
import type { DesignPin } from '../project/session-branches';
import {
  branchPreviewRequest,
  previewSpec,
  referencedMedia,
  removeComponentPreview,
  writeComponentPreview
} from '../runtime/component-preview';
import { inlinePackFonts } from '../runtime/ai-turn-captures';
import { generateComponentPreview, generatePagePreview, generateSavedEntryPreview, generateSavedPagePreview } from '@generator/preview';
import { PREVIEW_MEDIA_DIR } from '@shared/component-preview';
import { savedEntryOf, savedVersionFirstPage, savedVersionPages, savedVersionTargets } from '@shared/version-review';
import { normalizeRoute } from '@shared/routes';
import { readPackFile } from '../packs/files';
import { perf } from '../perf';
import type { ControllerContext, Coordinators } from './context';

/** A live preview of a conversation branch's design (#5172), by the handle the editor holds for it. */
interface BranchPreview {
  handle: string;
  /** The opening it was prepared in, and that opening's project. */
  opening: string;
  session: ProjectSession;
  /** What it shows now: its files' key and address, the folder they are in, and the design state and page they show. */
  shown: {
    key: string;
    path: string;
    root: string;
    stateRef: string;
    pageId: string;
    pin: DesignPin;
  } | null;
  /** Its preparations, each after the one before. */
  queue: Promise<unknown>;
  /** Let go of: a preparation still under way removes what it wrote. */
  released: boolean;
  /** Its files being written or removed now, each until done: letting go of it waits for them. */
  busy: Set<Promise<void>>;
  /**
   * Whether a sweep soon lets go of what only a design state it lets go of kept (unpinDesign): not once the preview
   * stops or the project closes, when the next sweep is soon enough and a close never waits for one.
   */
  sweep: boolean;
}

/** Said of a handle let go of, by the editor or as the preview stopped: a new one is prepared in its place. */
const BRANCH_PREVIEW_GONE: BranchPagePreview = {
  ok: false,
  reason: 'preview-gone',
  message: 'That preview is no longer there. Prepare it again.'
};

/** The page of `pages` that `page` asks for (BranchPreviewPage), or null when the design has none such. */
function branchPageOf(page: BranchPreviewPage, pages: readonly SavedVersionPageInfo[]): string | null {
  if (page === null) return savedVersionFirstPage(pages);
  if ('pageId' in page) return pages.some((p) => p.id === page.pageId) ? page.pageId : null;
  const route = normalizeRoute(page.route);
  return pages.find((p) => p.route === route)?.id ?? null;
}

export class PagePreviews {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  /** Isolated component previews prepared for the preview server running now, by key, with the folder each is in. */
  private componentPreviews = new Map<string, string>();

  /** Live previews of conversation branches' designs (#5172), by handle, for the preview server running now. */
  private branchPreviews = new Map<string, BranchPreview>();
  /**
   * Branch previews' files being written or removed now, each until done: stopping the preview waits for them, so none
   * writes into a folder it removed, nor is left behind. A preparation not writing yet writes nothing once let go of.
   */
  branchWrites = new Set<Promise<void>>();

  /** Remove the files of every component preview prepared for the preview server running now. */
  async dropComponentPreviews() {
    const previews = [...this.componentPreviews];
    this.componentPreviews.clear();
    await Promise.all(previews.map(([key, root]) => removeComponentPreview(root, key).catch(() => undefined)));
  }

  /** Let go of every branch preview (#5172): its handle is no use after, and its files and the state it pinned go. */
  async dropBranchPreviews() {
    const previews = [...this.branchPreviews.values()];
    this.branchPreviews.clear();
    // No sweep is asked for, by these or by a write or removal of theirs under way.
    for (const p of previews) p.sweep = false;
    await Promise.all(previews.map((p) => this.retireBranchPreview(p)));
  }

  /**
   * Branch preview `p` is let go of: nothing more is shown under its handle, once its files being written or removed
   * are done.
   */
  private async retireBranchPreview(p: BranchPreview) {
    p.released = true;
    await this.unshowBranch(p);
    // A write under way finds the handle let go, and removes what it wrote, before this is done.
    while (p.busy.size) await Promise.allSettled([...p.busy]);
  }

  /**
   * Mark branch preview `p`'s files as being written or removed until the function returned is called: letting go of
   * `p`, and stopping the preview, wait for it.
   */
  private branchBusy(p: BranchPreview): () => void {
    let done!: () => void;
    const busy = new Promise<void>((r) => (done = r));
    p.busy.add(busy);
    this.branchWrites.add(busy);
    return () => {
      p.busy.delete(busy);
      this.branchWrites.delete(busy);
      done();
    };
  }

  /**
   * Remove what branch preview `p` shows now, if anything: its files, then the pin on the design state they were made
   * from, which keeps what they show until they are gone.
   */
  private async unshowBranch(p: BranchPreview) {
    const shown = p.shown;
    p.shown = null;
    if (!shown) return;
    const done = this.branchBusy(p);
    try {
      await removeComponentPreview(shown.root, shown.key).catch(() => undefined);
      p.session.unpinDesign(shown.pin, p.sweep);
    } finally {
      done();
    }
  }

  /**
   * Prepare an isolated preview of one component (see @shared/component-preview) for the preview server running now:
   * its files are written under a new key, and the address the server shows it at is returned. Release it with
   * releaseComponentPreview once it is no longer shown.
   */
  async prepareComponentPreview(
    request: unknown
  ): Promise<{ ok: true; key: string; path: string; definitionId: string } | { ok: false; message: string }> {
    if (!perf.on) return this.preparedComponentPreview(request);
    // The whole preparation, as the editor waits for it (scripts/perf: the studioEdit scenario).
    const end = perf.span('componentPreview.prepare');
    const r = await this.preparedComponentPreview(request);
    end({ ok: r.ok });
    return r;
  }

  /**
   * A component preview's files written for the preview server running now. `at`: a revision of the project other
   * than the one open now (a picture of how a component looked before an AI turn, #3466), whose own stylesheets and
   * theme fonts the preview then carries, so the files the project has now change nothing of it.
   */
  async preparedComponentPreview(
    request: unknown,
    at?: ProjectState
  ): Promise<{ ok: true; key: string; path: string; definitionId: string } | { ok: false; message: string }> {
    const session = this.context.session;
    const dev = this.context.dev;
    if (!session || !dev || dev.status.state !== 'ready') return { ok: false, message: 'The preview is not running.' };
    // A project another app took over is previewed from a copy once its preview restarts: nothing is written into its
    // folder meanwhile.
    if (!this.peers.previewStage.stage && session.readOnly) return { ok: false, message: 'The preview is not running.' };
    const spec = previewSpec(request);
    if (!spec) return { ok: false, message: 'That is not a component preview request.' };
    // What one preview costs the main process to make, and what it is made of (scripts/perf: the thumbs scenario).
    const endGenerate = perf.span('componentPreview.generate');
    let made = generateComponentPreview(at ?? session.state, spec, at ? { ownStyles: true } : {});
    endGenerate({ files: 'error' in made ? 0 : made.files.size });
    if (at && !('error' in made)) {
      const inlined = await inlinePackFonts(made.files, at, readPackFile);
      made = 'error' in inlined ? inlined : { ...made, files: inlined.files };
    }
    if (perf.on && !('error' in made)) {
      let bytes = 0;
      for (const content of made.files.values()) bytes += Buffer.byteLength(content);
      perf.count('componentPreview.files', made.files.size);
      perf.count('componentPreview.bytes', bytes);
    }
    if ('error' in made) return { ok: false, message: made.error };
    const root = this.peers.previewStage.stage ?? session.dir;
    // The lock is read again before writing into the project: a takeover the heartbeat has not seen yet gets nothing.
    if (!this.peers.previewStage.stage && !(await session.stillOwner())) return { ok: false, message: 'The preview is not running.' };
    let written: { key: string; path: string };
    const endWrite = perf.span('componentPreview.write');
    try {
      written = await writeComponentPreview(root, made.files);
    } catch (e) {
      endWrite();
      return { ok: false, message: `The component preview could not be prepared: ${(e as Error).message}` };
    }
    endWrite();
    // The preview server it was made for stopped (or started stopping) meanwhile: its files go with it.
    if (
      this.context.dev !== dev ||
      dev.status.state !== 'ready' ||
      this.context.session !== session ||
      (this.peers.previewStage.stage ?? session.dir) !== root
    ) {
      await removeComponentPreview(root, written.key).catch(() => undefined);
      return { ok: false, message: 'The preview is not running.' };
    }
    this.componentPreviews.set(written.key, root);
    return { ok: true, ...written, definitionId: made.definitionId };
  }

  /**
   * A page of saved version `versionId` prepared to be looked at as it was saved (#4062), in the opening `opening`, for
   * the preview server running now, as a component preview is: its files written under a new key, made from the
   * version's own documents (its pages, header, footer, components and every stylesheet) with the saved bytes of the
   * media the page shows, so nothing the project holds now changes how it looks, and nothing of the project is changed.
   * `pageId` null opens its Home, else its first page; an entry's (#5897, savedEntryTarget) opens that entry's own page,
   * made from the version's entry and its collection's layout, whatever the site holds there now. Gives back the page
   * shown and every page and entry the version has, to choose another. Release it with releaseComponentPreview once it
   * is no longer shown.
   */
  async prepareSavedVersionPage(versionId: string, pageId: string | null, opening: string): Promise<SavedVersionPage> {
    const notRunning = { ok: false as const, message: 'The preview is not running.' };
    const session = this.peers.lifecycle.openedAs(opening);
    if (!session) return { ok: false, message: 'That project is no longer open.' };
    const dev = this.context.dev;
    if (!dev || dev.status.state !== 'ready') return notRunning;
    // A project another app took over is previewed from a copy once its preview restarts: nothing is written into its
    // folder meanwhile.
    if (!this.peers.previewStage.stage && session.readOnly) return notRunning;
    const site = await session.savedVersionSite(versionId);
    if (!site.ok) return site;
    // Its pages, then the entries it has a page for (#5897).
    const pages = savedVersionTargets(site.state);
    const shown = pageId ?? savedVersionFirstPage(pages);
    if (!shown) return { ok: false, message: `“${site.name}” has no pages.` };
    if (!pages.some((p) => p.id === shown)) return { ok: false, message: 'That page isn’t in this saved version.' };
    // A page that can't be shown still leaves the version's other pages to choose from.
    const failed = (message: string): SavedVersionPage => ({ ok: false, message, pages, pageId: shown });
    const entry = savedEntryOf(shown);
    const made = entry
      ? generateSavedEntryPreview(site.state, entry.collectionId, entry.entryId)
      : generateSavedPagePreview(site.state, shown);
    if ('error' in made) return failed(made.error);
    const inlined = await inlinePackFonts(made.files, site.state, readPackFile);
    if ('error' in inlined) return failed(inlined.error);
    const files = new Map<string, string | Uint8Array>(inlined.files);
    // Every image and font the page names that the version holds, as saved: one deleted or replaced since included.
    const media = await session.savedVersionMedia(versionId, referencedMedia(inlined.files, site.media));
    if (!media) return { ok: false, message: 'That saved version is no longer there.' };
    for (const [path, bytes] of media) files.set(`${PREVIEW_MEDIA_DIR}/${path}`, bytes);
    const stillShown = () =>
      this.context.session === session &&
      this.context.dev === dev &&
      dev.status.state === 'ready' &&
      this.peers.lifecycle.openedAs(opening) === session;
    if (!stillShown()) return notRunning;
    const root = this.peers.previewStage.stage ?? session.dir;
    // The lock is read again before writing into the project: a takeover the heartbeat has not seen yet gets nothing.
    if (!this.peers.previewStage.stage && !(await session.stillOwner())) return notRunning;
    let written: { key: string; path: string };
    try {
      written = await writeComponentPreview(root, files);
    } catch (e) {
      return failed(`The saved version could not be prepared: ${(e as Error).message}`);
    }
    // The preview server it was made for stopped (or started stopping), or the project closed, meanwhile: its files go with it.
    if (!stillShown() || (this.peers.previewStage.stage ?? session.dir) !== root) {
      await removeComponentPreview(root, written.key).catch(() => undefined);
      return notRunning;
    }
    this.componentPreviews.set(written.key, root);
    return { ok: true, ...written, pageId: shown, pages };
  }

  /**
   * A page of a variation's draft (#5176) prepared to be measured, in the opening `opening`, for the preview server
   * running now: made from the draft's site alone (`state`, never the project's documents), as a branch's page is
   * (preparedBranchPage), so the page, its components and every stylesheet are the draft's, and nothing of the project or
   * the canvas changes. Its files go under a key of their own, like a component preview's, and go with the preview
   * server or the project; release them with releaseComponentPreview once the page is measured.
   */
  async prepareDraftPage(
    state: ProjectState,
    pageId: string,
    opening: string
  ): Promise<{ ok: true; key: string; path: string } | { ok: false; message: string }> {
    const notRunning = { ok: false as const, message: 'The preview is not running.' };
    const session = this.peers.lifecycle.openedAs(opening);
    if (!session) return { ok: false, message: 'That project is no longer open.' };
    const dev = this.context.dev;
    if (!dev?.url) return notRunning;
    // A project another app took over is previewed from a copy once its preview restarts: nothing is written into its
    // folder meanwhile.
    if (!this.peers.previewStage.stage && session.readOnly) return notRunning;
    const made = generatePagePreview(state, pageId, 'That page isn’t in this variation.');
    if ('error' in made) return { ok: false, message: made.error };
    const inlined = await inlinePackFonts(made.files, state, readPackFile);
    if ('error' in inlined) return { ok: false, message: inlined.error };
    const stillShown = () =>
      this.context.session === session && this.context.dev === dev && !!dev.url && this.peers.lifecycle.openedAs(opening) === session;
    if (!stillShown()) return notRunning;
    const root = this.peers.previewStage.stage ?? session.dir;
    // The lock is read again before writing into the project: a takeover the heartbeat has not seen yet gets nothing.
    if (!this.peers.previewStage.stage && !(await session.stillOwner())) return notRunning;
    // Looked at again with nothing awaited before the write starts: from here, stopping the preview waits for the write,
    // and for its files to go again if they are no longer wanted.
    if (!stillShown() || (this.peers.previewStage.stage ?? session.dir) !== root) return notRunning;
    let done!: () => void;
    const busy = new Promise<void>((r) => (done = r));
    this.branchWrites.add(busy);
    try {
      let written: { key: string; path: string };
      try {
        written = await writeComponentPreview(root, inlined.files);
      } catch (e) {
        return { ok: false, message: `The variation’s page could not be prepared: ${(e as Error).message}` };
      }
      // The preview server it was made for stopped (or started stopping), or the project closed, meanwhile: its files go
      // with it.
      if (!stillShown() || (this.peers.previewStage.stage ?? session.dir) !== root) {
        await removeComponentPreview(root, written.key).catch(() => undefined);
        return notRunning;
      }
      this.componentPreviews.set(written.key, root);
      return { ok: true, ...written };
    } finally {
      this.branchWrites.delete(busy);
      done();
    }
  }

  /**
   * One of the site's pages as it is and as it would be on the newer release of its theme it is offered (#6335), in the
   * opening `opening`, for the preview server running now. Both are made from one revision of the project, the second
   * from a copy of its documents the very update is applied to in memory (theme-release-preview.ts), so the project, its
   * files, its History and the release it is on stay as they are whatever becomes of this. Their files go under keys of
   * their own, like a component preview's: both are there, or neither is. Asked of a revision or an offer that is another
   * by now, at the start or once both are written, it says so and leaves nothing. Release each with
   * releaseComponentPreview. A collection's archive pages and the not-found page are not among the pages it makes.
   */
  async prepareThemeReleasePages(request: unknown, opening: string): Promise<ThemeReleasePages> {
    const failed = (message: string) => ({ ok: false as const, reason: 'failed' as const, message });
    const asked = themeReleaseAsk(request);
    if (!asked) return failed('That is not a theme update to compare.');
    const session = this.peers.lifecycle.openedAs(opening);
    if (!session) return failed('That project is no longer open.');
    const dev = this.context.dev;
    // No update is offered a project open read-only, and nothing is written into its folder.
    if (!dev?.url || session.readOnly) return failed('The preview is not running.');
    const stale = { ok: false as const, reason: 'stale' as const, message: 'The site has changed since this update was listed.' };
    const packs = packsGeneration();
    const unmoved = () => session.revision === asked.revision && packsGeneration() === packs;
    if (!unmoved()) return stale;
    let sides: ReturnType<typeof themeReleaseSides>;
    try {
      sides = themeReleaseSides(session.state, asked.operation);
    } catch (e) {
      return { ...stale, message: (e as Error).message };
    }
    const pages = themeReleasePages(sides);
    const pageId = themeReleasePage(pages, asked.pageId);
    if (!pageId)
      return {
        ok: false,
        reason: 'unreached',
        message:
          asked.operation.type === 'theme.apply'
            ? 'None of the site’s pages can be compared here. Listing pages, such as a blog’s index, aren’t shown.'
            : 'This update changes none of the pages that can be compared here. Listing pages, such as a blog’s index, aren’t shown.'
      };
    // A page that can't be shown still leaves the others to choose from.
    const notThis = (message: string): ThemeReleasePages => ({ ...failed(message), pages, pageId });
    const files: FileMap[] = [];
    for (const state of [sides.before, sides.after]) {
      const made = themeReleasePageFiles(state, pageId);
      if ('error' in made) return notThis(made.error);
      const inlined = await inlinePackFonts(made.files, state, readPackFile);
      if ('error' in inlined) return unmoved() ? notThis(inlined.error) : stale;
      files.push(inlined.files);
    }
    const root = this.peers.previewStage.stage ?? session.dir;
    const running = () =>
      this.context.session === session &&
      this.context.dev === dev &&
      !!dev.url &&
      this.peers.lifecycle.openedAs(opening) === session &&
      (this.peers.previewStage.stage ?? session.dir) === root;
    const stopped = failed('The preview is not running.');
    // The lock is read again before writing into the project: a takeover the heartbeat has not seen yet gets nothing.
    if (!this.peers.previewStage.stage && !(await session.stillOwner())) return stopped;
    // Looked at again with nothing awaited before the write starts: from here, stopping the preview waits for both
    // writes, and for their files to go again if they are no longer wanted.
    if (!running()) return stopped;
    if (!unmoved()) return stale;
    let done!: () => void;
    const busy = new Promise<void>((r) => (done = r));
    this.branchWrites.add(busy);
    const written: Array<{ key: string; path: string }> = [];
    let kept = false;
    try {
      for (const side of files) written.push(await writeComponentPreview(root, side));
      if (!running()) return stopped;
      if (!unmoved()) return stale;
      for (const w of written) this.componentPreviews.set(w.key, root);
      kept = true;
      return { ok: true, before: written[0], after: written[1], pageId, pages };
    } catch (e) {
      return notThis(`The page could not be prepared: ${(e as Error).message}`);
    } finally {
      if (!kept) for (const w of written) await removeComponentPreview(root, w.key).catch(() => undefined);
      this.branchWrites.delete(busy);
      done();
    }
  }

  /** Whether the isolated preview under `key` is still there to be shown (prepareDraftPage): gone once its server stopped. */
  hasComponentPreview(key: string): boolean {
    return this.componentPreviews.has(key);
  }

  /** Remove a prepared component preview's files. */
  async releaseComponentPreview(key: unknown): Promise<void> {
    if (typeof key !== 'string') return;
    const root = this.componentPreviews.get(key);
    if (!root) return;
    this.componentPreviews.delete(key);
    await removeComponentPreview(root, key).catch(() => undefined);
  }

  /**
   * A live preview of a page of a conversation branch's design (#5172), in the opening `opening`, for the preview server
   * running now: made from the branch's design state alone (BranchPagePreviewRequest.source), as a saved version's page
   * is (prepareSavedVersionPage), so its page, components and every stylesheet are that design's, whatever the project
   * or any other preview holds, and nothing of the project is changed. Its files go under a key of their own, and every
   * branch can be shown at once. Asked again with the handle the first answer gave, it is prepared anew in its place: a
   * new key once its design state or page is another (the one before goes once the new one is written), the same key
   * when neither is. Preparations of one handle run in the order asked, and of different handles side by side. Release it
   * with releaseBranchPagePreview; closing the project or stopping its preview lets go of every one.
   */
  async prepareBranchPagePreview(request: unknown, opening: string): Promise<BranchPagePreview> {
    const asked = branchPreviewRequest(request);
    if (!asked) return { ok: false, reason: 'invalid-request', message: 'That is not a branch preview request.' };
    const session = this.peers.lifecycle.openedAs(opening);
    if (!session) return { ok: false, reason: 'project-closed', message: 'That project is no longer open.' };
    let preview: BranchPreview | undefined;
    if (asked.handle !== undefined) {
      preview = this.branchPreviews.get(asked.handle);
      if (!preview || preview.session !== session || preview.opening !== opening) return BRANCH_PREVIEW_GONE;
    } else {
      const handle = `b_${randomBytes(12).toString('hex')}`;
      preview = { handle, opening, session, shown: null, queue: Promise.resolve(), released: false, busy: new Set(), sweep: true };
      this.branchPreviews.set(handle, preview);
    }
    const p = preview;
    // A preparation that throws is a failure like any other, and never stops the next one asked of the handle.
    const run = p.queue
      .then(() => this.preparedBranchPage(p, asked))
      .catch((e): BranchPagePreview => ({
        ok: false,
        reason: 'prepare-failed',
        message: `The design could not be prepared: ${e instanceof Error ? e.message : String(e)}`,
        handle: p.handle
      }));
    p.queue = run;
    const made = await run;
    // Let go of meanwhile: nothing is shown under its handle any more, whatever the preparation came to.
    if (!this.branchCurrent(p)) return BRANCH_PREVIEW_GONE;
    // A new handle that never showed anything is not kept for a preparation that failed, unless its page was missing.
    if (!made.ok && made.reason !== 'page-missing' && !p.shown && asked.handle === undefined) {
      this.branchPreviews.delete(p.handle);
      p.released = true;
      return { ok: false, reason: made.reason, message: made.message };
    }
    return made;
  }

  /** Whether branch preview `p` is still the one its handle names, and not let go of. */
  private branchCurrent(p: BranchPreview): boolean {
    return !p.released && this.branchPreviews.get(p.handle) === p;
  }

  /** Branch preview `p` prepared as `asked` asks, in its turn (prepareBranchPagePreview). */
  private async preparedBranchPage(p: BranchPreview, asked: BranchPagePreviewRequest): Promise<BranchPagePreview> {
    const { session, opening, handle } = p;
    const notRunning: BranchPagePreview = { ok: false, reason: 'not-running', message: 'The preview is not running.', handle };
    const current = () => this.branchCurrent(p);
    if (!current()) return BRANCH_PREVIEW_GONE;
    if (this.peers.lifecycle.openedAs(opening) !== session)
      return { ok: false, reason: 'project-closed', message: 'That project is no longer open.' };
    const dev = this.context.dev;
    // Not ready, or its process gone (a restart being considered): nothing is prepared for it.
    if (!dev?.url) return notRunning;
    // A project another app took over is previewed from a copy once its preview restarts: nothing is written into its
    // folder meanwhile.
    if (!this.peers.previewStage.stage && session.readOnly) return notRunning;
    const site = await session.branchSite(asked.source);
    if (!site.ok) return { ok: false, reason: 'state-unavailable', message: site.message, handle };
    // Held from here until the preview showing it lets go of it: let go at once unless it is the one shown in the end.
    let pin: typeof site.pin | null = site.pin;
    try {
      if (!current()) return BRANCH_PREVIEW_GONE;
      const pages = savedVersionPages(site.state);
      const pageId = branchPageOf(asked.page, pages);
      if (!pageId) {
        // Nothing of the design before is left on show as if it were this one.
        await this.unshowBranch(p);
        const message = pages.length ? 'That page isn’t in this design.' : 'That design has no pages.';
        return { ok: false, reason: 'page-missing', message, handle, stateRef: site.ref, pages };
      }
      const root = () => this.peers.previewStage.stage ?? session.dir;
      const stillShown = () =>
        current() &&
        this.context.session === session &&
        this.context.dev === dev &&
        !!dev.url &&
        this.peers.lifecycle.openedAs(opening) === session;
      const stopped = () => (current() ? notRunning : BRANCH_PREVIEW_GONE);
      // The same design state and page as it shows already, in the same folder: kept as it is, with its own pin.
      const kept = p.shown;
      if (kept && kept.stateRef === site.ref && kept.pageId === pageId && kept.root === root()) {
        if (!stillShown()) return stopped();
        return { ok: true, handle, key: kept.key, path: kept.path, stateRef: site.ref, pageId, pages };
      }
      // A page that can't be shown leaves what the handle shows as it was.
      const failed = (message: string): BranchPagePreview => ({ ok: false, reason: 'prepare-failed', message, handle });
      const made = generatePagePreview(site.state, pageId);
      if ('error' in made) return failed(made.error);
      const inlined = await inlinePackFonts(made.files, site.state, readPackFile);
      if ('error' in inlined) return failed(inlined.error);
      if (!stillShown()) return stopped();
      const at = root();
      // The lock is read again before writing into the project: a takeover the heartbeat has not seen yet gets nothing.
      if (!this.peers.previewStage.stage && !(await session.stillOwner())) return notRunning;
      // Looked at again with nothing awaited before the write starts: from here, letting go of the handle (or stopping
      // the preview) waits for the write, and for its files to go again if it is no longer wanted.
      if (!stillShown() || root() !== at) return stopped();
      const done = this.branchBusy(p);
      try {
        let written: { key: string; path: string };
        try {
          written = await writeComponentPreview(at, inlined.files);
        } catch (e) {
          return failed(`The design could not be prepared: ${(e as Error).message}`);
        }
        // Released, or the preview server it was made for stopped (or started stopping), or the project closed,
        // meanwhile: its files go with it.
        if (!stillShown() || root() !== at) {
          await removeComponentPreview(at, written.key).catch(() => undefined);
          return stopped();
        }
        const before = p.shown;
        p.shown = { key: written.key, path: written.path, root: at, stateRef: site.ref, pageId, pin: site.pin };
        pin = null;
        // The one it showed before goes once the new one is there to show, and its design state with it.
        if (before) {
          await removeComponentPreview(before.root, before.key).catch(() => undefined);
          session.unpinDesign(before.pin, p.sweep);
        }
        // Let go of, or the server gone, while the one before went: what was written is no longer there to load.
        if (!stillShown()) return stopped();
        return { ok: true, handle, key: written.key, path: written.path, stateRef: site.ref, pageId, pages };
      } finally {
        done();
      }
    } finally {
      if (pin) session.unpinDesign(pin, p.sweep);
    }
  }

  /**
   * Let go of branch preview `handle` (#5172), prepared in the opening `opening`: done once its files are gone, a write
   * under way for it included. A preparation still reading its design shows nothing once it has read it.
   */
  async releaseBranchPagePreview(handle: string, opening: string): Promise<void> {
    const p = this.branchPreviews.get(handle);
    if (!p || p.opening !== opening) return;
    this.branchPreviews.delete(handle);
    await this.retireBranchPreview(p);
  }
}
