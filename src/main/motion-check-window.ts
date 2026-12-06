/**
 * The motion check of a changed code component (#3512) in a window of its own that is never shown or focused
 * (main/hidden-page), opened for one check and destroyed after it. Its page reaches nothing but the preview it is a page
 * of: a request anywhere else is refused (the visibility of what the component shows does not wait on it). The steps
 * of the check are main/motion-check's.
 */
import type { BrowserWindow } from 'electron';
import { guardedSession, inHiddenPage } from './hidden-page';
import { checkMotionOnPage } from './motion-check';
import type { MotionCheckResult, MotionTarget } from '@shared/motion-check';
import { LIVE_GUEST_HEADER } from '../runtime/policy';

/** The windows' own session: in memory, shared with nothing else. */
const PARTITION = 'siteorigin-motion-check';
/** The name its page is opened under: a measuring frame's (MEASURING_SESSION_PREFIX in the editor). */
const NAME = 'so-measure-motion';
/** A laptop's screen, as the AI's other checks of the desktop layout measure it. */
const WIDTH = 1280;
const HEIGHT = 900;

export interface MotionChecker {
  /** Check the placements `targets` on the page at `route` of the preview at `server`. */
  check(server: string, route: string, targets: MotionTarget[], signal?: AbortSignal): Promise<MotionCheckResult>;
  /** Destroy the window of a check under way. */
  dispose(): void;
}

export function createMotionChecker(): MotionChecker {
  const open = new Set<BrowserWindow>();
  /** The preview the check under way may reach: its address's host, over HTTP or its WebSocket. */
  let allowed: string | null = null;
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
        // Reading only: a page that posts to the site's own endpoints as it opens (a visit counted) changes nothing.
        const reads = details.method === 'GET' || details.method === 'HEAD';
        ok =
          u.protocol === 'data:' ||
          u.protocol === 'blob:' ||
          u.href === 'about:blank' ||
          (allowed !== null && reads && (u.protocol === 'http:' || u.protocol === 'ws:') && u.host === allowed);
      } catch {
        ok = false;
      }
      done({ cancel: !ok });
    });
    // Asked as a live session guest asks (runtime/policy): the project's own proxy rules send none of its requests on.
    ses.webRequest.onBeforeSendHeaders((details, done) =>
      done({ requestHeaders: { ...details.requestHeaders, [LIVE_GUEST_HEADER]: '1' } })
    );
    return ses;
  };
  let busy: Promise<unknown> = Promise.resolve();
  /** Counted up by dispose: a check started before it opens no window after it. */
  let generation = 0;

  const check = (server: string, route: string, targets: MotionTarget[], signal?: AbortSignal): Promise<MotionCheckResult> => {
    // One check at a time: each has the preview it may reach to itself.
    const started = generation;
    const run = busy.then(async (): Promise<MotionCheckResult> => {
      if (signal?.aborted || started !== generation) return { status: 'unchecked', why: 'The check was called off.' };
      let url: string;
      try {
        const base = new URL(server);
        url = new URL(route, base).href;
        if (new URL(url).origin !== base.origin || base.protocol !== 'http:')
          return { status: 'unchecked', why: 'The page is not on the preview.' };
        allowed = base.host;
      } catch {
        return { status: 'unchecked', why: 'The page is not on the preview.' };
      }
      const ses = session();
      try {
        // Each check starts as a first visit: nothing an earlier page stored.
        await ses.clearStorageData().catch(() => undefined);
        if (signal?.aborted || started !== generation) return { status: 'unchecked', why: 'The check was called off.' };
        const done = await inHiddenPage({ session: ses, width: WIDTH, height: HEIGHT, signal, open }, (page, gone) =>
          checkMotionOnPage(page, url, { name: NAME, targets, width: WIDTH, height: HEIGHT, signal: gone })
        );
        if (!done.ok)
          return {
            status: 'unchecked',
            why:
              done.why === 'not-opened'
                ? 'The check’s window did not open.'
                : `The page could not be checked: ${done.error instanceof Error ? done.error.message : String(done.error)}`
          };
        if (done.lost && done.value.status !== 'unchecked') return { status: 'unchecked', why: 'The page stopped responding.' };
        return done.value;
      } finally {
        allowed = null;
      }
    });
    busy = run.catch(() => undefined);
    return run;
  };

  return {
    check,
    dispose() {
      generation++;
      for (const w of open) if (!w.isDestroyed()) w.destroy();
      open.clear();
    }
  };
}
