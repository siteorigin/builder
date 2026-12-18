import { useEffect, useRef } from 'react';
import { api, getState, setState } from '../../store';
import { samePath } from '../../lib/frame-nav';
import { reloadingFrame } from '../../lib/scroll-memory';
import { canHandoffPage } from '../../lib/frame-handoff';
import { isRemoteShell } from '../../lib/remote-session';
import { shownView } from '@shared/template-view';
import { addressPath } from '../../lib/preview-history';
import { createBuildErrorRecovery, type BuildErrorRecovery, type BuildErrorWhere } from '../../lib/build-error-recovery';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';
import type { PageProblem } from './usePageProblem';
import type { FrameLoading } from './useFrameLoad';

/** Brings back a page that failed to load or to build, once the preview can serve it. */
export function useFrameRecovery(canvas: { site: CanvasSite; frame: FrameSession; problem: PageProblem; load: FrameLoading }) {
  const { snapshot, origin } = canvas.site;
  const {
    recoverySeq,
    frameRef,
    frameAt,
    frameLoadFailed,
    shownNow,
    showsStudio,
    handoffExpiredRef,
    endedFrame,
    handoffFrame,
    scrollMemory,
    nav,
    session,
    sessionNow,
    reloadFrame
  } = canvas.frame;
  const { retrying, reverting, frameError, setFrameError, setRetrying } = canvas.problem;
  const { studioDefName } = canvas.load;

  /** The preview serves `path` and the frame is loading it: a page the editor asked for there has been sent for (#6937). */
  const sentFor = (path: string) => {
    const request = nav.current.request;
    if (request && samePath(request.path, path)) request.unsent = false;
  };
  /** The recovery that stopped with the page still not there, by its number in `recoverySeq`. */
  const gaveUp = useRef<number | null>(null);
  const recoverRoute = (route: string, revision: number, openingSession: string) => {
    const seq = ++recoverySeq.current;
    void (async () => {
      for (let attempt = 0; attempt < 4; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 2500));
        const frame = frameRef.current;
        if (seq !== recoverySeq.current || !frame || frame.name !== openingSession) return;
        if (samePath(route, frameAt.current) && !frameLoadFailed.current) return;
        const live = getState().runtime;
        if (live.state !== 'ready') continue;
        const canServe = await api.project.previewRouteReady(route, revision).catch(() => false);
        if (seq !== recoverySeq.current || !canServe || frameRef.current !== frame) continue;
        if (samePath(route, frameAt.current) && !frameLoadFailed.current) return;
        // A build error stands on this page: its loads are build recovery's, within its cap (#4509). Once that is over
        // with the page still not there, the next change tries again here.
        const target = recovering() ? recoveryTarget() : null;
        if (target && samePath(route, targetRoute(target))) break;
        frameLoadFailed.current = false;
        const now = getState();
        if (
          canHandoffPage({
            url: live.url,
            shown: shownNow.current,
            opening: now.snapshot?.workspaceKey ?? null,
            previewing: now.mode === 'preview',
            studio: showsStudio() || !!now.definitionMode?.studio,
            expired: handoffExpiredRef.current,
            ended: endedFrame.current
          })
        ) {
          handoffFrame(route);
          return;
        }
        // The same page, loaded again: it comes back where the author had it (#4511).
        reloadingFrame(scrollMemory.current, openingSession);
        sentFor(route);
        frame.src = live.url + route;
        // A newly added route can still hit SvelteKit's transient hydration error on the first reload. Keep checking
        // until its frame reports the route, within this bounded recovery window.
      }
      gaveUp.current = seq;
    })();
  };
  /**
   * The page the editor asked for never came, and its recovery gave up: a change made since may be what brings it, so it
   * is tried again. The page before it stays on screen, out of reach, until then.
   */
  const tryAgain = () => {
    const request = nav.current.request;
    const revision = getState().snapshot?.revision;
    if (request && revision !== undefined && gaveUp.current === recoverySeq.current && !showsStudio())
      recoverRoute(request.path, revision, sessionNow.current);
  };
  useEffect(tryAgain, [snapshot?.revision]); // eslint-disable-line react-hooks/exhaustive-deps
  /**
   * The way back from a build error on the page (#4509, lib/build-error-recovery): Vite's overlay, or an update that
   * failed to compile. `buildIssue` is the problem shown for it; while it is the canvas's problem, the preview is asked
   * now and then whether the page can be served, and the page is loaded again (as Try again does) once it can.
   */
  const buildIssue = useRef<string | null>(null);
  /** Where the page with the build error is (lib/build-error-recovery). */
  const buildWhere = useRef<BuildErrorWhere>('frame');
  const recoveryHooks = useRef({ probe: async () => false, reload: () => {} });
  const buildRecovery = useRef<BuildErrorRecovery | null>(null);
  buildRecovery.current ??= createBuildErrorRecovery({
    probe: () => recoveryHooks.current.probe(),
    reload: () => recoveryHooks.current.reload()
  });
  /** Whether the problem shown is the build error recovery is for, in a frame recovery can load again. */
  const recovering = () => {
    const s = getState();
    return !!buildIssue.current && s.previewIssue === buildIssue.current && !showsStudio() && !isRemoteShell(s);
  };
  /**
   * The page build recovery asks about and loads again: in Edit, the editor's page; in Preview, the page's own address
   * when it is known (named by the page, or where the frame's page said it was ready), never the address the frame last
   * named for an error that may be another page's, nor one other than a page the editor asked for and is opening.
   */
  const recoveryTarget = (): string | null => {
    const s = getState();
    if (!s.snapshot) return null;
    // A layout with no entry to show has no route of its own: the page behind it is the frame's.
    if (s.mode !== 'preview') return shownView(s.snapshot.state, s.pageId, s.templateMode)?.route ?? frameAt.current;
    const where = buildWhere.current;
    const at = typeof where === 'object' ? where.address : where === 'frame' && s.frameReady ? frameAt.current : null;
    const asked = nav.current.request?.path;
    return at && (!asked || samePath(targetRoute(at), asked)) ? at : null;
  };
  /** A target's route as the project spells it: its path, unescaped as the bridge reads one ("/お問い合わせ/"). */
  const targetRoute = (at: string) => {
    const path = addressPath(at);
    try {
      return decodeURI(path);
    } catch {
      return path;
    }
  };
  /** What the last question was about: a page loads again only when it is the one the preview said it can serve. */
  const recoveryAsked = useRef<string | null>(null);
  recoveryHooks.current = {
    probe: async () => {
      const s = getState();
      recoveryAsked.current = null;
      if (!recovering() || !s.snapshot || s.runtime.state !== 'ready') return false;
      const target = recoveryTarget();
      if (!target) return false;
      const ready = (await api.project.previewRouteReady(targetRoute(target), s.snapshot.revision).catch(() => false)) === true;
      if (ready) recoveryAsked.current = target;
      return ready;
    },
    reload: () => {
      // Try again or Revert is loading the page already.
      if (!recovering() || retrying || reverting) return;
      const s = getState();
      const target = recoveryTarget();
      if (!target || target !== recoveryAsked.current) return;
      const shown = s.snapshot ? shownView(s.snapshot.state, s.pageId, s.templateMode)?.route : undefined;
      const frame = frameRef.current;
      // A visitor previewing an address of their own is shown it again, in place: a new frame would open the editor's
      // page. Without its fragment, so the address is loaded again rather than scrolled to (#4511 keeps the place).
      if (s.mode === 'preview' && frame && s.runtime.state === 'ready' && !(shown && target === shown)) {
        reloadingFrame(scrollMemory.current, session);
        sentFor(targetRoute(target));
        frame.src = s.runtime.url + target.split('#')[0];
        return;
      }
      reloadFrame();
    }
  };
  // The problem shown is no longer the build error (the page works again, another page is shown, another problem took
  // its place): the asking ends.
  useEffect(() => {
    if (frameError !== null && frameError === buildIssue.current) return;
    buildIssue.current = null;
    buildRecovery.current!.stop();
  }, [frameError]);
  // A change saved (an edit, Undo, a file changed outside the app and taken in) may be the fix: asked about again soon.
  useEffect(() => buildRecovery.current!.nudge(), [snapshot?.revision]);
  // So may the window coming back to the front, after the file was fixed in another program.
  useEffect(() => {
    const recovery = buildRecovery.current!;
    const onFocus = () => recovery.nudge();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') recovery.nudge();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      recovery.stop();
    };
  }, []);
  useEffect(
    () =>
      api.on('preview:load-failed', ({ url: failedUrl, frame: failedFrame }) => {
        const frame = frameRef.current;
        if (!origin || !frame || frame.name !== session) return;
        // Only a failure the main process found in this frame is the canvas's: another frame's showing the same page (the
        // code workspace's preview), or one it could not tell the frame of, never resets a canvas that may be fine.
        if (failedFrame !== session) return;
        let failed: URL;
        try {
          failed = new URL(failedUrl);
        } catch {
          return;
        }
        if (failed.origin !== origin) return;
        const requested = nav.current.request?.path;
        const loaded = frameAt.current;
        const initial = new URL(frame.src).pathname;
        if (![requested, loaded, initial].some((path) => path && samePath(failed.pathname, path))) return;
        frameLoadFailed.current = true;
        frameAt.current = null;
        setState({ frameReady: false });
        // The frame is Component Studio's: the page is not loaded into it. Try again prepares the preview anew.
        if (showsStudio()) {
          setFrameError(`${studioDefName() ?? 'The component'} couldn’t be loaded.`);
          setRetrying(false);
          return;
        }
        const s = getState();
        const shown = s.snapshot ? shownView(s.snapshot.state, s.pageId, s.templateMode) : null;
        if (shown?.route) recoverRoute(shown.route, s.snapshot!.revision, session);
      }),
    [origin, session]
  ); // eslint-disable-line react-hooks/exhaustive-deps

  return { recoverRoute, tryAgain, buildIssue, buildWhere, buildRecovery };
}

export type FrameRecovery = ReturnType<typeof useFrameRecovery>;
