/**
 * What the running preview serves: its private copy when the project cannot be previewed in place, the revision it
 * has published, its routes, and the shop view it shows.
 */
import { app } from 'electron';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { unservableProject } from '../project-location';
import { LOCAL_DIR, type ProjectSession } from '../project/session';
import type { FolderWatch } from '../folder-watch';
import { createPreviewStage, previewStagePrefix, removePreviewStage, sweepPreviewStages, syncPreviewStage } from '../runtime/stage';
import { nativeStore } from '../runtime/native-store';
import { canonicalDir } from '../../runtime/policy';
import { waitForPreviewPage } from '../../runtime/preview-ready';
import { isTrusted } from '../settings';
import { perf } from '../perf';
import type { ControllerContext, Coordinators } from './context';
import { TRUST_CHANGED, configHash, isInside } from './shared';
import { isShopView, offersVisitorShop, type ShopView } from '@shared/shop-view';

export class PreviewStage {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  /** A private copy for a read-only project or a path too long for the Windows preview process. */
  stage: string | null = null;

  stageSync: Promise<unknown> = Promise.resolve();

  private stageTicket = 0;

  /** The project revision the private copy was last brought up to, and the preview told of (-1 before the first). */
  stagedRevision = -1;

  /** Watches over the files the copy is made from, as the project's own dev server would watch them. */
  stageWatchers: FolderWatch[] = [];

  stageTimer: NodeJS.Timeout | null = null;

  /** The projects whose copy was already replaced once after a mirror failed, so a lasting failure cannot loop: held
   *  weakly, so a closed project is never kept for it (#1039). */
  private restaged = new WeakSet<ProjectSession>();

  /** When the files the preview server shows last changed: the project's own, or its private copy's. */
  filesChangedAt = 0;

  /** The latest revision the running preview has published (a page loaded from it now shows it), or null before one. */
  publishedRevision: number | null = null;

  /** Waits for the preview to publish a revision (previewPublished), each looking again when the preview moves on. */
  private publishWaits = new Set<() => void>();

  /**
   * The running preview server's notifications of a revision, numbered: the last one given, and the last one it has
   * published. A revision number alone does not say a change has been published: a file put back can be published at
   * the revision the project already had, and a server that starts during a save serves the revision before its files.
   */
  noticeTicket = 0;

  publishedTicket = 0;

  /** Prepare a private copy for a project that cannot be previewed in place. */
  async stagePreview(session: ProjectSession): Promise<string | null> {
    const fail = (message: string, detail?: string) => {
      if (this.context.session === session) this.peers.runtime.status({ state: 'error', message, detail });
      return null;
    };
    const own = join(app.getPath('userData'), 'preview-staging');
    // A # in the Windows profile can affect both AppData and TEMP. TMP can still point elsewhere.
    // Only use configured temporary folders, never put a copy beside a read-only project.
    // Include the six characters mkdtemp appends when checking the working directory's length.
    const usable = (dir: string) => !unservableProject(previewStagePrefix(dir) + 'XXXXXX');
    const root = usable(own)
      ? own
      : [tmpdir(), process.env.TMP, process.env.TEMP, process.env.TMPDIR].find(
          (dir) => dir && isAbsolute(dir) && existsSync(dir) && usable(dir)
        );
    if (!root) {
      if (this.context.session === session)
        this.peers.runtime.status({
          state: 'unavailable',
          message:
            'The preview needs a temporary folder without “#” or “?” in its path. Choose a system temporary folder with a short path and restart SiteOrigin Studio.'
        });
      return null;
    }
    // The copies are made, cleared and swept inside this folder, so it must not be (or lead to) the project itself.
    if (isInside(session.dir, root) || isInside(session.dir, canonicalDir(root)))
      return fail('The preview is not available because its temporary folder is inside the project.');
    // Clearing old copies there must never reach a project that lives inside that folder.
    if (isInside(canonicalDir(own), session.dir))
      return fail('The preview is not available for a project kept inside SiteOrigin Studio’s own data folder.');
    this.peers.runtime.status({ state: 'preparing', message: 'Preparing a copy of the project for the preview…' });
    let stage: string;
    try {
      if (root === own) await sweepPreviewStages(root);
      stage = await createPreviewStage(session.dir, root, nativeStore(app.getPath('userData')));
    } catch (e) {
      return fail('The preview copy could not be prepared.', (e as Error).message);
    }
    // The copy runs the project's build settings, which the app editing it may have changed since they were trusted.
    const trusted = await isTrusted(session.dir, await configHash(stage)).catch(() => false);
    if (this.context.session !== session || !trusted) {
      await removePreviewStage(stage).catch(() => undefined);
      return trusted ? null : fail(TRUST_CHANGED);
    }
    return stage;
  }

  /**
   * The project revision the running preview serves, once any copy under way has finished, or null without a preview.
   * The preview runs from the project's own folder, whose generated files are written before a change is announced,
   * or from a private copy brought up to a revision at a time.
   */
  async previewRevision(): Promise<number | null> {
    const session = this.context.session;
    if (!this.context.dev || !session) return null;
    if (!this.stage) return session.revision;
    await this.stageSync.catch(() => undefined);
    return this.stage && this.context.session === session ? this.stagedRevision : null;
  }

  /**
   * Resolves once the running preview has published `revision` and every change it was told of before now, so a page
   * loaded from it shows them (their files are in Vite's hands: see onPublished): true at once when it already has, or
   * when no preview is up and running (a page check then says so, as it would have); false when `capMs` pass first, and
   * a page loaded then could show the project from before. A page measured for the assistant waits for this, rather
   * than a fixed time, before it is loaded.
   */
  previewPublished(revision: number, capMs: number): Promise<boolean> {
    const ticket = this.noticeTicket;
    const done = () =>
      !this.context.dev ||
      this.context.dev.status.state !== 'ready' ||
      (this.publishedRevision !== null && this.publishedRevision >= revision && this.publishedTicket >= ticket);
    if (done()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const look = () => {
        if (done()) finish(true);
      };
      const finish = (published: boolean) => {
        clearTimeout(timer);
        this.publishWaits.delete(look);
        resolve(published);
      };
      const timer = setTimeout(() => finish(false), capMs);
      this.publishWaits.add(look);
    });
  }

  /** The running preview's address, or null while none is up and running. */
  previewServerUrl(): string | null {
    return this.context.dev?.status.state === 'ready' ? (this.context.dev.status as { url: string }).url : null;
  }

  /** A newly generated route can briefly return 404 while Vite takes the latest files. */
  async previewRouteReady(route: string, revision: number): Promise<boolean | null> {
    if (!route.startsWith('/') || route.startsWith('//') || !Number.isSafeInteger(revision)) return false;
    const dev = this.context.dev;
    if (!dev || dev.status.state !== 'ready') return null;
    // Timed in two parts, the wait for the revision's publication and the page served (scripts/perf: pageSwitch), with
    // the requests the second made.
    const published = perf.span('preview.routePublished');
    const ok = await this.previewPublished(revision, 10_000);
    published({ ok });
    if (!ok || this.context.dev !== dev || !dev.url) return false;
    let requests = 0;
    const request: typeof fetch = perf.on ? (input, init) => (requests++, fetch(input, init)) : fetch;
    const served = perf.span('preview.routeServed');
    try {
      await waitForPreviewPage(dev.url, route, request, 10_000);
      served({ ok: true, requests });
      return this.context.dev === dev;
    } catch {
      served({ ok: false, requests });
      return false;
    }
  }

  /**
   * Compile the modules of the page at `route` in the running preview ahead of it being opened (src/runtime/worker.ts
   * warmRoute): what the canvas's check and the page's load then ask for is already transformed. Nothing of the page
   * runs, and Vite keeps each result only until its file changes, as a request's.
   */
  warmPreviewRoute(route: string): void {
    if (!route.startsWith('/') || route.startsWith('//') || route.length > 2048) return;
    this.context.dev?.warmRoute(route);
  }

  /** The project session whose preview is to show the shop as visitors see it (setPreviewShopView); another, samples. */
  visitorShop: ProjectSession | null = null;
  /** The session whose preview shows it so now, published (what the snapshot says): a page loaded from it shows it. */
  private visitorShopShown: ProjectSession | null = null;

  /** How the open project's preview shows its shop (shared/shop-view.ts, #6474): what the editor's snapshot says. */
  get shopView(): ShopView {
    const session = this.context.session;
    return !!session && this.visitorShopShown === session && offersVisitorShop(session.state) ? 'visitors' : 'samples';
  }

  /**
   * Show the open project's shop as `view` in its preview (#6474): the editor's samples, or what visitors see while the
   * site has a shop and no store to read. Kept for this session's later preview servers, and said in its snapshot once
   * a page loaded from the preview shows it: after a save being published (a hold lasts at most a minute), never before.
   * Resolves with the view, or null when it cannot be shown: no project or preview, a live session's guest, or a site
   * with no visitors' view (a store connected, no shop components).
   */
  async setPreviewShopView(view: unknown): Promise<ShopView | null> {
    const session = this.context.session;
    const dev = this.context.dev;
    if (!isShopView(view) || !session || !dev || this.context.remote.active) return null;
    if (view === 'visitors' && !offersVisitorShop(session.state)) return null;
    this.visitorShop = view === 'visitors' ? session : null;
    dev.setShopView(view);
    if (dev.status.state === 'ready') {
      // The revision the preview already serves, told again so its publication says the connection module went with it.
      const revision = this.publishedRevision ?? (this.stage ? Math.max(0, this.stagedRevision) : session.revision);
      this.notifyPreview(revision);
      await this.previewPublished(revision, 65_000);
    }
    if (this.context.session !== session) return null;
    // The latest asked for: a switch made meanwhile is said by its own publication, or this one.
    this.visitorShopShown = this.visitorShop;
    this.peers.snapshots.broadcast();
    return view;
  }

  /** Tell the running preview server of a revision, numbered so its publication can be told apart (previewPublished). */
  notifyPreview(revision: number) {
    if (this.context.dev) this.context.dev.notifyRevision(revision, ++this.noticeTicket);
  }

  /** The preview published a revision, or started or stopped: waits for one look again. */
  publishMoved() {
    for (const look of [...this.publishWaits]) look();
  }

  /**
   * Mirror the project into the private copy, then tell the preview which revision it shows. Requests made while one
   * runs collapse into the latest. A copy that cannot be brought up to date is replaced by a fresh one, which reports
   * any problem.
   */
  syncStage(session: ProjectSession) {
    const stage = this.stage;
    const ticket = ++this.stageTicket;
    this.stageSync = this.stageSync
      .then(async () => {
        if (!stage || this.stage !== stage || this.context.session !== session || this.stageTicket !== ticket) return;
        // The copy's files reach its preview as one update, as a save's do.
        const dev = this.context.dev;
        const release = dev ? await dev.hold() : null;
        let copied: string[] = [];
        let revision: number | undefined;
        try {
          // The mirror reads the dev variants and their hashes before the ordinary site. If another save
          // lands between them, the preview can discard the editor variant or hydrate different HTML.
          // Wait for the server above, outside the writer queue, then copy one complete revision.
          await session.exclusive(async () => {
            if (this.stage !== stage || this.context.session !== session || this.stageTicket !== ticket) return;
            copied = await syncPreviewStage(session.dir, stage);
            revision = session.revision;
          });
        } finally {
          release?.(copied);
        }
        if (this.stage === stage && revision !== undefined) {
          this.filesChangedAt = Date.now();
          this.stagedRevision = revision;
          this.notifyPreview(revision);
        }
      })
      .catch(() => {
        if (this.stage !== stage || this.context.session !== session || this.restaged.has(session)) return;
        this.restaged.add(session);
        void this.peers.runtime.startRuntime().catch(() => undefined);
      });
  }

  /** Follow the files the copy is made from (generated pages, public files, the editor's variants), read-only. */
  watchStageSources(session: ProjectSession) {
    const onChange = () => {
      if (this.stageTimer) clearTimeout(this.stageTimer);
      this.stageTimer = setTimeout(() => this.syncStage(session), 300);
    };
    for (const rel of ['src', 'static', join(LOCAL_DIR, 'cache', 'dev')]) {
      try {
        const dir = join(session.dir, rel);
        if (!existsSync(dir)) continue;
        // If a watch stops, accepted document changes still sync.
        // An external app may rewrite a file in place while a macOS recursive watch stays silent. The explicit tree
        // watch polls file metadata as a fallback for this read-only copy's source files.
        this.stageWatchers.push(this.peers.external.watchFolder(session, dir, onChange, process.platform === 'darwin'));
      } catch {
        /* watching is best-effort: accepted document changes still bring the copy up to date */
      }
    }
  }
}
