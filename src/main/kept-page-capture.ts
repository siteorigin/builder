/**
 * Pictures of a project's page for the next time it opens (#1766), taken in a window of its own that is never shown or
 * focused (main/hidden-page), kept between the pictures a run of pauses in editing asks for while each goes as it
 * should (HiddenPageHolder), and destroyed after any other. Its page reaches nothing but the preview it is a page of:
 * a request anywhere else is refused, and the picture with it, since the page would not be pictured as the canvas
 * shows it. The steps of the picture are main/kept-page-shot's.
 */
import type { BrowserWindow } from 'electron';
import { guardedSession, HiddenPageHolder, inHiddenPage } from './hidden-page';
import { shootKeptPage, type KeptShot } from './kept-page-shot';
import type { KeptFrame } from '@shared/kept-page';
import { LIVE_GUEST_HEADER } from '../runtime/policy';

/** The windows' own session: in memory, shared with nothing else. */
const PARTITION = 'siteorigin-kept-page';
/** The name its page is opened under: a measuring frame's (MEASURING_SESSION_PREFIX in the editor). */
const NAME = 'so-measure-kept-page';

export interface KeptPageCamera {
  /**
   * Photograph the page at `route` of the preview at `server` as `frame` shows it, with `headers` on each of its requests
   * (a new project's page served before its preview runs asks for its secret, main/starter-page).
   */
  shoot(server: string, route: string, frame: KeptFrame, signal?: AbortSignal, headers?: Record<string, string>): Promise<KeptShot>;
  /** Destroy the window of a picture under way. */
  dispose(): void;
}

export function createKeptPageCamera(): KeptPageCamera {
  const open = new Set<BrowserWindow>();
  /** The window of the last picture that went as it should, kept for the next one a pause in editing asks for. */
  const held = new HiddenPageHolder();
  /** The preview the picture under way may reach: its address's host, over HTTP or its WebSocket. */
  let allowed: string | null = null;
  /** The headers the picture under way's requests carry, besides a live session guest's. */
  let extra: Record<string, string> = {};
  let blocked = false;
  let filtered = false;
  const session = () => {
    const ses = guardedSession(PARTITION);
    if (filtered) return ses;
    filtered = true;
    // In place of guardedSession's own filter: the analytics it refuses are on another host, refused here too.
    ses.webRequest.onBeforeRequest((details, done) => {
      let ok = false;
      try {
        const u = new URL(details.url);
        ok =
          u.protocol === 'data:' ||
          u.protocol === 'blob:' ||
          u.href === 'about:blank' ||
          (allowed !== null && (u.protocol === 'http:' || u.protocol === 'ws:') && u.host === allowed);
      } catch {
        ok = false;
      }
      if (!ok) blocked = true;
      done({ cancel: !ok });
    });
    // Asked as a live session guest asks (runtime/policy): the project's own proxy rules send none of the page's
    // requests on to another server, so the picture is made of the project's files alone.
    ses.webRequest.onBeforeSendHeaders((details, done) =>
      done({ requestHeaders: { ...details.requestHeaders, ...extra, [LIVE_GUEST_HEADER]: '1' } })
    );
    return ses;
  };
  let busy: Promise<unknown> = Promise.resolve();

  const shoot = (
    server: string,
    route: string,
    frame: KeptFrame,
    signal?: AbortSignal,
    headers: Record<string, string> = {}
  ): Promise<KeptShot> => {
    // One picture at a time: each has the preview it may reach to itself.
    const run = busy.then(async (): Promise<KeptShot> => {
      if (signal?.aborted) return { ok: false, why: 'The picture was called off.' };
      let url: string;
      try {
        const base = new URL(server);
        url = new URL(route, base).href;
        if (new URL(url).origin !== base.origin || base.protocol !== 'http:') return { ok: false, why: 'The page is not on the preview.' };
        allowed = base.host;
        extra = headers;
      } catch {
        return { ok: false, why: 'The page is not on the preview.' };
      }
      blocked = false;
      /** Whether the page asked for something elsewhere while it was pictured (`blocked` also hears its page go). */
      let shotBlocked = false;
      const ses = session();
      try {
        // Each picture starts as a first visit, as the canvas's page did: nothing an earlier one stored.
        await ses.clearStorageData().catch(() => undefined);
        const done = await inHiddenPage(
          { session: ses, width: frame.width, height: frame.height, signal, open },
          async (page, gone) => {
            const shot = await shootKeptPage(page, url, frame, { name: NAME, signal: gone });
            shotBlocked = blocked;
            return shot;
          },
          {
            holder: held,
            // Its page reaches nothing more while it goes: a request then (one its unloading starts) is refused, and
            // the window is not kept.
            release: () => void ((allowed = null), (extra = {})),
            // Only a window whose page was pictured whole and asked for nothing elsewhere, then or as it went.
            reuse: (shot) => shot.ok && !blocked
          }
        );
        if (!done.ok)
          return {
            ok: false,
            why:
              done.why === 'not-opened'
                ? 'The picture’s window did not open.'
                : `The page could not be pictured: ${done.error instanceof Error ? done.error.message : String(done.error)}`
          };
        if (done.value.ok && shotBlocked) return { ok: false, why: 'The page asks for something from elsewhere than the preview.' };
        if (done.value.ok && done.lost) return { ok: false, why: 'The page stopped responding.' };
        return done.value;
      } finally {
        allowed = null;
        extra = {};
      }
    });
    busy = run.catch(() => undefined);
    return run;
  };

  return {
    shoot,
    dispose() {
      for (const w of open) if (!w.isDestroyed()) w.destroy();
      open.clear();
      held.dispose();
    }
  };
}
