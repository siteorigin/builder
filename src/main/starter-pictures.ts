/**
 * A new project's home page, pictured for the canvas while its website tools are set up and its preview starts
 * (#3832): the page served from memory (main/starter-page) and photographed by the hidden window that pictures a
 * page kept from a project's last opening (#1766), at the frame the canvas shows it in. The canvas draws the picture
 * as it draws a kept one, and the live page takes its place the same way.
 *
 * One stands in for one opening of the project, and only while the project is as it was made: an edit, a picture of
 * the page's replaced, or the live page settled on the canvas ends it, as does closing the project, a picture that
 * could not be taken, or a few minutes going by.
 */
import { createHash } from 'node:crypto';
import { sameKeptFrame, type KeptFrame, type KeptPageInfo } from '@shared/kept-page';
import type { KeptShot } from './kept-page-shot';
import { serveStarterPage, type StarterPageServer } from './starter-page';

/** What the canvas is given: the picture's description, as a kept picture's, and its bytes. */
export interface StarterPicture {
  info: KeptPageInfo;
  type: string;
  bytes: Uint8Array;
}

export type StarterShoot = (
  server: string,
  route: string,
  frame: KeptFrame,
  signal: AbortSignal,
  headers: Record<string, string>
) => Promise<KeptShot>;

export interface StarterStandInOptions {
  /** The project's folder. */
  dir: string;
  /** Its instrumented files, made with the first picture asked for (generating them is not the editor's opening's to wait on). */
  files: () => ReadonlyMap<string, string>;
  /** Whether the project is still open, and still as it was made: a picture taken otherwise is not the page. */
  current: () => boolean;
  /** The page the editor opens first, and its address. */
  pageId: string;
  route: string;
  shoot: StarterShoot;
  /** Told it can stand in no longer (a picture failed, or its time ran out), so the editor is told. */
  ended: () => void;
  trace?: (message: string) => void;
  /** How long it stands in at most. */
  lifeMs?: number;
  /** Serve the page (serveStarterPage; a test's stand-in). */
  serve?: typeof serveStarterPage;
}

/** How long a new project's page stands in at most: the preview has started by then, or said why it has not. */
export const STARTER_LIFE_MS = 3 * 60_000;
/** The most frames pictured for one opening: the one shown now and the one before it. */
const KEEP_FRAMES = 2;

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

export class StarterStandIn {
  readonly pageId: string;
  readonly route: string;
  private server: Promise<StarterPageServer | null> | null = null;
  private readonly abort = new AbortController();
  private readonly timer: ReturnType<typeof setTimeout>;
  private shots: Array<{ frame: KeptFrame; run: Promise<StarterPicture | null> }> = [];
  /** The pictures asked for, taken one at a time: one asked for before another began is not taken (the canvas has moved on). */
  private queue: Promise<unknown> = Promise.resolve();
  /** The picture asked for last: the one taken next, the others waiting before it passed over. */
  private latest: { frame: KeptFrame; run: Promise<StarterPicture | null> } | null = null;
  private released = false;

  constructor(private readonly opts: StarterStandInOptions) {
    this.pageId = opts.pageId;
    this.route = opts.route;
    this.timer = setTimeout(() => this.end(), opts.lifeMs ?? STARTER_LIFE_MS);
    this.timer.unref?.();
  }

  /** Whether it still stands in. */
  get active(): boolean {
    return !this.released;
  }

  /** Whether the page read the project's file at `path` (relative, with forward slashes) from disk. */
  reads(path: string): boolean {
    return this.servedFrom?.has(path) ?? false;
  }
  private servedFrom: ReadonlySet<string> | null = null;

  /**
   * The page pictured as `frame` shows it, once: null when it cannot be, which ends the stand-in, or when another frame
   * was asked for before its turn came.
   */
  picture(frame: KeptFrame): Promise<StarterPicture | null> {
    if (this.released || frame.pageId !== this.pageId || frame.route !== this.route) return Promise.resolve(null);
    const known = this.shots.find((s) => sameKeptFrame(s.frame, frame));
    if (known) {
      this.latest = known;
      return known.run;
    }
    const entry: { frame: KeptFrame; run: Promise<StarterPicture | null> } = { frame, run: Promise.resolve(null) };
    this.latest = entry;
    entry.run = this.queue.then(() => {
      if (this.latest === entry) return this.take(frame);
      // Passed over: asked for again later, it is taken then.
      this.shots = this.shots.filter((s) => s !== entry);
      return null;
    });
    this.queue = entry.run.catch(() => undefined);
    this.shots = [...this.shots, entry].slice(-KEEP_FRAMES);
    return entry.run;
  }

  /** The page's server, started with the first picture asked for. */
  private serve(): Promise<StarterPageServer | null> {
    const opts = this.opts;
    return (this.server ??= (async () => {
      const server = await (opts.serve ?? serveStarterPage)({ dir: opts.dir, files: opts.files(), route: opts.route, trace: opts.trace });
      if (this.released) {
        server.close();
        return null;
      }
      return server;
    })().catch((e: unknown) => {
      opts.trace?.(`its page could not be served: ${e instanceof Error ? e.message : String(e)}`);
      this.end();
      return null;
    }));
  }

  private async take(frame: KeptFrame): Promise<StarterPicture | null> {
    if (!this.opts.current()) {
      this.end();
      return null;
    }
    const server = await this.serve();
    if (!server || this.released) return null;
    this.servedFrom = server.diskReads;
    const shot = await this.opts
      .shoot(server.origin, this.route, frame, this.abort.signal, server.headers)
      .catch((e: unknown): KeptShot => ({ ok: false, why: e instanceof Error ? e.message : String(e) }));
    if (this.released) return null;
    // Something changed while it was taken: the picture may show the page from before or after it.
    if (!this.opts.current()) {
      this.end();
      return null;
    }
    if (!shot.ok) {
      this.opts.trace?.(`its page was not pictured: ${shot.why}`);
      this.end();
      return null;
    }
    this.opts.trace?.(`its page was pictured at ${frame.width}×${frame.height} (${shot.pixelWidth}×${shot.pixelHeight} px)`);
    return {
      info: { ...frame, token: sha256(shot.picture), pixelWidth: shot.pixelWidth, pixelHeight: shot.pixelHeight },
      type: shot.format === 'png' ? 'image/png' : 'image/jpeg',
      bytes: new Uint8Array(shot.picture)
    };
  }

  /** It stands in no longer: its picture under way is called off and its server closed. */
  release(): void {
    if (this.released) return;
    this.released = true;
    clearTimeout(this.timer);
    this.abort.abort();
    this.shots = [];
    void this.server?.then((s) => s?.close());
  }

  /** Released by itself, and the editor told. */
  private end(): void {
    if (this.released) return;
    this.release();
    this.opts.ended();
  }
}
