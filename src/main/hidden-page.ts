/**
 * A page in a window of its own that is never shown or focused (tests and people never see it), opened for one job and
 * destroyed after it, so nothing of one page (a late request, a timer, a crashed renderer) reaches the next; or held
 * for the next job of its kind once its page has gone (HiddenPageHolder), when its job went as it should. Its page
 * may go nowhere of its own accord, open nothing, ask for nothing and download nothing, as Insert's thumbnails are
 * taken (main/thumb-capture). The job speaks to the page through the window's DevTools session only, so a test's
 * headless Chromium can run exactly the same steps (main/review-shot, main/page-check).
 */
import { BrowserWindow, session as electronSession, type Session, type WebContents } from 'electron';
import type { CdpPage } from './review-shot';
import { quietRequest } from '@shared/integrations';
import { perf } from './perf';

/** How long a new window gets to open its blank page. */
export const OPEN_MS = 10000;

const guarded = new Set<string>();

/**
 * The in-memory session of `partition`, shared with nothing else, that grants no permission, downloads nothing, and
 * sends no visit to the site's analytics (quietRequest). A job that filters requests itself keeps quietRequest in its
 * own filter: a session has one.
 */
export function guardedSession(partition: string): Session {
  const ses = electronSession.fromPartition(partition);
  if (guarded.has(partition)) return ses;
  guarded.add(partition);
  ses.setPermissionRequestHandler((_wc, _permission, done) => done(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', (e) => e.preventDefault());
  ses.webRequest.onBeforeRequest((details, done) => done({ cancel: quietRequest(details.url, details.resourceType) }));
  return ses;
}

/** `p`, or `fallback` once OPEN_MS have passed. */
export function within<T>(p: Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<T>((resolve) => (timer = setTimeout(() => resolve(fallback), OPEN_MS)))]).finally(() =>
    clearTimeout(timer)
  );
}

export interface HiddenPageOptions {
  session: Session;
  /** The window's width and height, in CSS pixels. */
  width: number;
  height?: number;
  /** Ends the job under way: its window is destroyed. */
  signal?: AbortSignal;
  /** Where the window is kept while it is open, so its owner can destroy it. */
  open?: Set<BrowserWindow>;
  /** Set the new window's page up before it loads anything (a website's inspection keeps WebRTC off the network). */
  prepare?: (wc: WebContents) => void;
  /**
   * Rules every window of the job's kind keeps, set once on each new one: unlike `prepare`, a window held for the next
   * job of the kind (with the same `guard`) has them already, so it may still be held.
   */
  guard?: (wc: WebContents) => void;
}

/**
 * What became of a job: its value, and whether the window was lost (its renderer, the window itself, or its DevTools
 * session) while it ran; or that the window never opened its blank page (`ended` when it was lost or called off
 * meanwhile, rather than slow), or that the job threw.
 */
export type HiddenPageOutcome<T> =
  { ok: true; value: T; lost: boolean } | { ok: false; why: 'not-opened'; ended: boolean } | { ok: false; why: 'threw'; error: unknown };

/** How long a window held between jobs (HiddenPageHolder) is kept after its last one. */
export const HELD_IDLE_MS = 30_000;

/**
 * One hidden window kept between jobs of one kind, run one at a time, so a run of them (a picture after each pause in
 * editing) makes one window and one renderer rather than one each. Only a window whose job went as it should is held,
 * its DevTools session ended (every override and script the job set goes with it) and its page left for about:blank
 * (every request, timer and connection of the job's page with it); a window that was lost, called off, or whose job
 * failed is destroyed, as is the window held once `idleMs` pass without a job.
 */
export class HiddenPageHolder {
  private w: BrowserWindow | null = null;
  private idle: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly idleMs = HELD_IDLE_MS) {}

  /** The window held, for the next job: null when none is, or its renderer has gone meanwhile (it is destroyed then). */
  take(): BrowserWindow | null {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    const w = this.w;
    this.w = null;
    if (!w || w.isDestroyed()) return null;
    if (w.webContents.isCrashed()) {
      w.destroy();
      return null;
    }
    return w;
  }

  /** Hold `w` for the next job, until `idleMs` pass without one. */
  hold(w: BrowserWindow) {
    this.dispose();
    this.w = w;
    this.idle = setTimeout(() => this.dispose(), this.idleMs);
    this.idle.unref?.();
  }

  /** Destroy the window held, if any. */
  dispose() {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    const w = this.w;
    this.w = null;
    if (w && !w.isDestroyed()) w.destroy();
  }
}

/** Load about:blank in `wc`: false when it did not within OPEN_MS, or `gone` ended first. */
async function blank(wc: WebContents, gone?: AbortSignal): Promise<boolean> {
  let ready: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    wc.loadURL('about:blank').then(
      () => true,
      () => false
    ),
    new Promise<false>((resolve) => {
      ready = setTimeout(() => resolve(false), OPEN_MS);
      if (gone?.aborted) resolve(false);
      else gone?.addEventListener('abort', () => resolve(false), { once: true });
    })
  ]).finally(() => clearTimeout(ready));
}

/**
 * Run `job` on a page of a hidden window, given the page's DevTools session and a signal that ends once the window is
 * lost or `opts.signal` ends. The window is destroyed after the job, whatever became of it; with `keep`, a window
 * whose job went as `keep.reuse` says it should is held in `keep.holder` for the next job instead, and the next job
 * takes it (a job with `opts.prepare` always has a new one). Until it is held the window stays the job's: in
 * `opts.open`, and let go if the job is called off or the window lost while its page goes.
 */
export async function inHiddenPage<T>(
  opts: HiddenPageOptions,
  job: (page: CdpPage, gone: AbortSignal) => Promise<T>,
  keep?: {
    holder: HiddenPageHolder;
    /** Whether the window may be held once its page has gone, asked after that (the job's value at hand). */
    reuse: (value: T) => boolean;
    /** Called once the job is done and before its page goes, when the window may be held: the page is to reach nothing more. */
    release?: () => void;
  }
): Promise<HiddenPageOutcome<T>> {
  const { signal } = opts;
  const width = opts.width;
  const height = opts.height ?? 900;
  const held = keep && !opts.prepare ? keep.holder.take() : null;
  let w: BrowserWindow;
  if (held) {
    w = held;
    const [cw, ch] = w.getContentSize();
    if (cw !== width || ch !== height) w.setContentSize(width, height);
  } else {
    perf.count('hiddenPage.windows');
    w = new BrowserWindow({
      show: false,
      focusable: false,
      skipTaskbar: true,
      useContentSize: true,
      width,
      height,
      paintWhenInitiallyHidden: true,
      webPreferences: {
        session: opts.session,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        webviewTag: false,
        spellcheck: false,
        disableDialogs: true,
        // Hidden for good, so timers and painting must not wait for it to be seen.
        backgroundThrottling: false
      }
    });
    w.webContents.setAudioMuted(true);
    // Only the job opens the page; the page itself goes nowhere and opens nothing.
    w.webContents.on('will-navigate', (e) => e.preventDefault());
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    opts.guard?.(w.webContents);
  }
  opts.open?.add(w);
  const wc = w.webContents;
  // The window lost (its renderer, the window itself, or its DevTools session) ends the job at once.
  const gone = new AbortController();
  let lost = false;
  const lose = () => {
    lost = true;
    gone.abort();
  };
  wc.on('render-process-gone', lose);
  wc.once('destroyed', lose);
  wc.debugger.on('detach', lose);
  const stop = () => gone.abort();
  // Called off while the window was being made: an abort listened for only now would never be heard.
  if (signal?.aborted) stop();
  else signal?.addEventListener('abort', stop, { once: true });
  const listeners = new Set<(method: string, params: Record<string, unknown>, sessionId?: string) => void>();
  const onMessage = (_e: unknown, method: string, params: Record<string, unknown>, sessionId?: string) =>
    listeners.forEach((l) => l(method, params, sessionId || undefined));
  let done: { value: T } | null = null;
  try {
    // Inside the try: a window whose preparation threw is destroyed with the rest.
    if (!held) opts.prepare?.(wc);
    // A window that has loaded nothing has no page to speak to yet: its DevTools session would never answer. A window
    // held was left at about:blank.
    if (!held && !(await blank(wc, gone.signal))) return { ok: false, why: 'not-opened', ended: gone.signal.aborted };
    if (gone.signal.aborted) return { ok: false, why: 'not-opened', ended: true };
    wc.debugger.attach('1.3');
    wc.debugger.on('message', onMessage);
    const page: CdpPage = {
      send: (method, params, sessionId) => wc.debugger.sendCommand(method, params, sessionId),
      listen: (l) => (listeners.add(l), () => void listeners.delete(l))
    };
    const value = await job(page, gone.signal);
    done = { value };
    return { ok: true, value, lost };
  } catch (error) {
    return { ok: false, why: 'threw', error };
  } finally {
    let hold = false;
    if (!w.isDestroyed()) {
      wc.debugger.removeListener('message', onMessage);
      // Its own end of the session is no loss.
      wc.debugger.removeListener('detach', lose);
      if (wc.debugger.isAttached()) wc.debugger.detach();
      if (done && keep && !opts.prepare && !lost && !gone.signal.aborted) {
        keep.release?.();
        // Held only once its page has gone, with nothing to go back to, and nothing ended it meanwhile.
        hold = (await blank(wc, gone.signal)) && !gone.signal.aborted && !w.isDestroyed() && !wc.isCrashed() && keep.reuse(done.value);
      }
    }
    signal?.removeEventListener('abort', stop);
    opts.open?.delete(w);
    if (hold && keep) {
      // The next job listens for its own losses; a window destroyed takes these with it.
      wc.removeListener('render-process-gone', lose);
      wc.removeListener('destroyed', lose);
      wc.navigationHistory.clear();
      keep.holder.hold(w);
    } else if (!w.isDestroyed()) w.destroy();
  }
}
