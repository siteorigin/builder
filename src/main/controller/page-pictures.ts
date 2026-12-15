/**
 * The pictures that stand in for a page while its preview starts: the one kept from the project's last opening
 * (#1766), and a new project's first page as its starter made it (#3832).
 */
import type { ExportHashes } from '../export';
import type { ProjectSession } from '../project/session';
import { generateProject } from '@generator/index';
import { cloudFiles } from '../runtime/cloud-files';
import { canonicalDir } from '../../runtime/policy';
import { trace } from '../trace';
import { KeptPages } from '../kept-pages';
import type { KeptPageStore } from '../kept-page-store';
import type { KeptShot } from '../kept-page-shot';
import { takeInputs } from '../kept-page-inputs';
import { StarterStandIn, type StarterPicture, type StarterShoot } from '../starter-pictures';
import { readKeptFrame, readKeptPlace, type KeptFrame, type KeptPageInfo } from '@shared/kept-page';
import type { ControllerContext, Coordinators } from './context';

export class PagePictures {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  /**
   * Pictures of the project's page kept for its next opening, shown while its preview starts (#1766); set up by the
   * app (keepPages), which has the store, the camera (main/kept-page-capture) and the build.
   */
  kept: KeptPages | null = null;

  /** The picture this opening may show of its first page, when the one kept from the last was still the page (#1766). */
  keptPage: KeptPageInfo | null = null;

  /** A new project's first page as its starter made it, standing in while its tools are set up and its preview starts (#3832). */
  starter: { session: ProjectSession; standIn: StarterStandIn } | null = null;

  /** Takes the pictures a starter's page stands in with: the kept pages' hidden window (keepPages). */
  private starterShoot: StarterShoot | null = null;

  /** The frame the canvas last showed a settled page in, in any opening: a new project's page is pictured in it first. */
  private lastCanvasFrame: KeptFrame | null = null;

  /** The revision `keptPage` is the page of: any change after it, before the page has shown, is not on the picture. */
  keptRevision = -1;

  /** The opening being closed, while a picture of its page may still be finishing (closeNow). */
  keptClosing: string | null = null;

  /**
   * Keep pictures of the project's pages for their next opening (#1766), in `store`, taken by `shoot`; `build` names
   * the app's build and theme packs, which make the page from the project's files.
   */
  keepPages(setup: {
    store: KeptPageStore;
    shoot: (server: string, route: string, frame: KeptFrame, signal: AbortSignal, headers?: Record<string, string>) => Promise<KeptShot>;
    build: () => string;
  }) {
    let build: string | null = null;
    this.starterShoot = setup.shoot;
    this.kept = new KeptPages(
      {
        current: () => {
          const s = this.context.session;
          // The opening open now, or the one closing, whose last picture is still being taken (closeNow).
          const opening = this.peers.lifecycle.workspaceKey ?? this.keptClosing;
          // Only a project of this computer's, written to here and previewed from its own folder, held as its files are.
          if (!s || !opening || s.readOnly || this.peers.previewStage.stage || this.context.remote.active || !s.heldAsOnDisk) return null;
          return {
            dir: s.dir,
            opening,
            revision: s.revision,
            state: s.state,
            settleMs: s.settleMs,
            hashes: this.hashesOf(s),
            docs: s.heldDocs
          };
        },
        previewServer: () => (this.context.dev?.status.state === 'ready' ? (this.context.dev.status as { url: string }).url : null),
        settle: async () => {
          const session = this.context.session;
          if (!session) return false;
          await session.exclusive(async () => undefined);
          return this.context.session === session && (await this.peers.previewStage.previewPublished(session.revision, 10_000));
        },
        shoot: setup.shoot,
        inputs: (dir, hashes, settleMs) => takeInputs(dir, { cache: hashes, settleMs }),
        build: () => (build ??= setup.build()),
        trace: (message) => trace('kept-page', message)
      },
      setup.store
    );
  }

  /** The editor's frame shows the page `frame` describes in `opening`, settled: it is pictured for the next opening (#1766). */
  keepPage(opening: unknown, frame: unknown) {
    const f = readKeptFrame(frame);
    if (typeof opening !== 'string' || !f) return;
    this.lastCanvasFrame = f;
    // The live page has settled in the frame: a new project's page standing in for it has done its part (#3832).
    if (opening === this.peers.lifecycle.workspaceKey && this.starter?.session === this.context.session) {
      this.dropStarter();
      this.peers.snapshots.broadcast();
    }
    this.kept?.want(opening, f);
  }

  /**
   * A new project's first page, as its starter made it, stands in for the page while its website tools are set up and
   * its preview starts (#3832): served from the files it was made with, pictured at the frame the canvas shows it in.
   * Begun as the editor is given the project, and pictured at once in the frame the canvas last showed a page in, so
   * the picture is usually ready by the time the canvas asks for it.
   */
  beginStarter(session: ProjectSession) {
    this.dropStarter();
    const shoot = this.starterShoot;
    const home = session.state.pages[session.state.site.homePageId];
    if (!shoot || !home || home.route !== '/' || session.readOnly || this.context.remote.active) return;
    // The project exactly as it was made: a change replaces the session's state, so the page is never pictured from one
    // that has landed before its change is told (which then ends the stand-in).
    const made = session.state;
    const standIn = new StarterStandIn({
      dir: session.dir,
      // Made as the preview's own files are made from the project as it was written.
      files: () => generateProject(made, { instrument: true }),
      current: () => this.context.session === session && session.state === made,
      pageId: home.id,
      route: home.route,
      shoot,
      ended: () => {
        if (this.starter?.standIn !== standIn) return;
        this.starter = null;
        if (this.context.session === session) this.peers.snapshots.broadcast();
      },
      trace: (message) => trace('starter-page', message)
    });
    this.starter = { session, standIn };
  }

  /** Once the editor has the new project: its page pictured now in the frame the canvas last showed a page in. */
  pictureStarterAhead(session: ProjectSession) {
    const starter = this.starter;
    const frame = this.lastCanvasFrame;
    if (!starter || starter.session !== session || this.context.session !== session || !frame) return;
    void starter.standIn.picture({ ...frame, pageId: starter.standIn.pageId, route: starter.standIn.route });
  }

  /** The new project's page stands in no longer. */
  dropStarter() {
    this.starter?.standIn.release();
    this.starter = null;
  }

  /** The new project's first page, as its starter made it, pictured as the canvas's `frame` shows it in `opening` (#3832). */
  async starterPicture(opening: unknown, frame: unknown): Promise<StarterPicture | null> {
    const f = readKeptFrame(frame);
    const starter = this.starter;
    if (
      typeof opening !== 'string' ||
      !f ||
      !starter ||
      opening !== this.peers.lifecycle.workspaceKey ||
      starter.session !== this.context.session
    )
      return null;
    const picture = await starter.standIn.picture(f);
    // Still the page: nothing changed, and the project still open, while it was taken.
    return picture && this.starter === starter && starter.standIn.active && opening === this.peers.lifecycle.workspaceKey ? picture : null;
  }

  /** The page `frame` shows in `opening` has `place` as its remembered element now, as the next opening selects it (#1766). */
  keepPlace(opening: unknown, frame: unknown, place: unknown) {
    const f = readKeptFrame(frame);
    const p = readKeptPlace(place);
    if (typeof opening === 'string' && f && p) this.kept?.place(opening, f, p);
  }

  /**
   * The picture kept of the page of the project at `dir`, as it is on disk, for the editor to have ready while the
   * project opens (#1766). It is shown only if the opening's snapshot says it is still the page (`keptPage`).
   */
  async keptPicture(dir: unknown): Promise<{ token: string; type: string; bytes: Uint8Array } | null> {
    if (typeof dir !== 'string' || !this.kept || this.context.remote.active) return null;
    const at = canonicalDir(dir);
    const settleMs = this.context.session?.settleMs ?? 3000;
    const kept = this.kept;
    const found = await kept.peek(at, settleMs, { check: false }).catch(() => null);
    // Its check begins too, unless a cloud drive left some of the project's files in the cloud only (#3413): each read
    // would then wait on a download of its own, holding one of the few threads every file read here shares. The open
    // downloads them first, many at once, and begins the check itself. Leave that to the open if
    // it is already looking. Scanning the same folder twice would compete with it on every file.
    if (found && ![...this.peers.opener.openAborts.values()].includes(at))
      void cloudFiles()
        .cloudOnlyFiles(at, { first: true })
        .then(
          (offloaded) => {
            if (offloaded?.length === 0) void kept.check(at, settleMs);
          },
          () => undefined
        );
    return found
      ? { token: found.token, type: found.format === 'png' ? 'image/png' : 'image/jpeg', bytes: new Uint8Array(found.bytes) }
      : null;
  }

  /**
   * The picture kept of the first page of the project at `dir` (#1766), as Welcome shows it on the project's card: the
   * site as it looked the last time it was open here. Read as it is, with no check of it begun: the card shows the
   * page as it was left, and opening it checks the picture as ever.
   */
  async recentPicture(dir: unknown): Promise<{ token: string; type: string; bytes: Uint8Array } | null> {
    if (typeof dir !== 'string' || !this.kept || this.context.remote.active) return null;
    const found = await this.kept.peek(canonicalDir(dir), this.context.session?.settleMs ?? 3000, { check: false }).catch(() => null);
    return found
      ? { token: found.token, type: found.format === 'png' ? 'image/png' : 'image/jpeg', bytes: new Uint8Array(found.bytes) }
      : null;
  }

  /** The file hashes the open project's last pass over its files took (projectInventory), shared by its exports and kept pictures. */
  hashesOf(s: ProjectSession): ExportHashes {
    let hashes = this.peers.exports.exportHashes.get(s);
    if (!hashes) this.peers.exports.exportHashes.set(s, (hashes = new Map()));
    return hashes;
  }
}
