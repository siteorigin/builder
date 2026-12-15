import { useEffect, useRef } from 'react';
import { api, getState, setState } from '../../store';
import { newSessionId } from '@shared/bridge';
import { samePath } from '../../lib/frame-nav';
import { descOf } from '@shared/model';
import { capturingSurround, surroundAnswer, swapHold, type StudioCapture, type StudioSurround } from '@shared/studio';
import { settleStudioSurround } from '../../lib/actions';
import { perfCount, perfMark, perfOn } from '../../lib/perf';
import { packsGeneration } from '@catalogue/index';
import { inlineEdit } from './inline-edit-state';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';
import type { PageMeasures } from './usePageMeasures';
import type { PageProblem } from './usePageProblem';
import type { OpenEdits } from './useOpenEdits';
import type { FrameLoading } from './useFrameLoad';
import type { TextEditing } from './useTextEditing';

/**
 * How long Component Studio opened from a placement waits for its page's surroundings (#4533): the frame getting to the
 * page, a save the page has not shown yet, and the answer, before its first preview shows on the site's own surface.
 */
const SURROUND_WAIT_MS = 1500;
/** How often Component Studio's request for surroundings checks the frame is ready for it (#4533). */
const SURROUND_POLL_MS = 100;

/** Component Studio's preview: the surroundings it is shown in, and each preview prepared and loaded. */
export function useStudioPreview(canvas: {
  site: CanvasSite;
  frame: FrameSession;
  measures: PageMeasures;
  problem: PageProblem;
  edits: OpenEdits;
  load: FrameLoading;
  typing: TextEditing;
}) {
  const { studioView, view, url, workspaceKey, snapshot, loadedPacks } = canvas.site;
  const { measureWaiters, showsStudio, readyNow, readySession, session, frameAt, post, studioAt, setSession, ready } = canvas.frame;
  const { placementRef, shownPlacement } = canvas.measures;
  const { setFrameError, setRetrying } = canvas.problem;
  const { editing } = canvas.edits;
  const {
    studioScheme,
    pageBehind,
    studioLoads,
    studioRequest,
    studioRetry,
    studioFrom,
    studioPending,
    frameApplied,
    swapStudio,
    studioSwap
  } = canvas.load;
  const { endInlineEdit } = canvas.typing;

  // Component Studio opened from a placement on the page (#4533): the page in the frame is asked, once, for the
  // surroundings of that placement (the one the last pick went through, else the one editing everywhere was entered
  // from), and the studio's previews are shown in them. It is asked only once the frame is ready on that page and the
  // page shows the latest save, checked every SURROUND_POLL_MS up to one deadline from the request (the frame loading
  // again, or on its way back from another page, arrives in that time). No answer by then (the placement gone, the
  // page never there) leaves the site's own surface. Only the studio that asked takes the answer: one opened again
  // since has a request of its own, or none.
  const surroundAsked = studioView?.studio && capturingSurround(studioView.studio) ? (studioView.studio.surround as StudioCapture) : null;
  const surroundBy = useRef<{ asked: StudioCapture; at: number } | null>(null);
  const studioSchemeNow = useRef(studioScheme);
  studioSchemeNow.current = studioScheme;
  const routeNow = useRef(view?.route);
  routeNow.current = view?.route;
  useEffect(() => {
    const asked = surroundAsked;
    if (!asked) return;
    if (surroundBy.current?.asked !== asked) surroundBy.current = { asked, at: Date.now() + SURROUND_WAIT_MS };
    const by = surroundBy.current.at;
    const left = by - Date.now();
    const s = getState();
    const st = s.snapshot?.state;
    const placement = [placementRef.current, s.definitionMode?.returnSelection].find(shownPlacement);
    const page = st && s.pageId && Object.hasOwn(st.pages, s.pageId) ? st.pages[s.pageId] : undefined;
    if (left <= 0 || !st || !placement || !page) return settleStudioSurround(asked, null);
    const requestId = Math.random().toString(36).slice(2);
    let done = false;
    let sent = false;
    const stop = () => {
      done = true;
      clearInterval(poll);
      clearTimeout(timer);
      measureWaiters.current.delete(requestId);
    };
    const finish = (got: StudioSurround | null) => {
      if (done) return;
      stop();
      settleStudioSurround(asked, got);
    };
    const tryAsk = () => {
      if (done || sent) return;
      const now = getState().snapshot?.state;
      // A check held up past the deadline (a busy editor) asks nothing: the timer settles it.
      if (Date.now() >= by) return finish(null);
      if (!now || !shownPlacement(placement) || showsStudio()) return finish(null);
      // That page, ready in this frame, with the latest save on it: measured before it, a move undone could still show.
      const route = routeNow.current;
      if (!readyNow.current || readySession.current !== session || !route || !samePath(route, frameAt.current) || pageBehind()) return;
      sent = true;
      // In the palette the page says it measured them in, else the one the canvas shows as it is asked; named as the
      // page is named then.
      const scheme = studioSchemeNow.current;
      const title = Object.hasOwn(now.pages, page.id) ? now.pages[page.id].title : page.title;
      measureWaiters.current.set(requestId, (raw) => finish(surroundAnswer(raw, title, scheme)));
      post('measureSurroundings', { requestId, desc: descOf(now, placement) });
    };
    const timer = setTimeout(() => finish(null), left);
    const poll = setInterval(tryAsk, SURROUND_POLL_MS);
    tryAsk();
    // Gone before the answer (the canvas closed, the frame made again): asked again, as the studio is still asking.
    return stop;
  }, [surroundAsked, session]); // eslint-disable-line react-hooks/exhaustive-deps

  // Component Studio: a preview of what it shows, prepared again whenever that or the project changes (a quick run of
  // changes is one more preview once it pauses). While an inline text edit is open the frame is left as it is, since replacing it would
  // lose what is being typed: the edit's own commit changes the project, and the preview after it follows.
  useEffect(() => {
    const loads = studioLoads.current!;
    if (!studioRequest || !url || editing) return void loads.supersede();
    const revision = getState().snapshot?.revision;
    // The preview shown already (an inline edit cancelled, say, changes nothing) is kept, with what the author opened in it.
    const from = JSON.stringify([studioRequest, revision, url, workspaceKey, studioRetry, packsGeneration()]);
    if (from === studioFrom.current && showsStudio()) {
      // Back to what is shown (Long copy, then Starting content again, before it arrived): what was on its way is
      // dropped, and the preview on screen takes picks again.
      loads.supersede();
      if (studioPending.current && readySession.current === session) {
        studioPending.current = false;
        setState({ frameReady: true });
      }
      return;
    }
    const request = loads.begin();
    // A preview of this revision is asked for (scripts/perf: the studioEdit scenario).
    if (perfOn) perfMark('studio.asked', { revision: revision ?? null });
    const spec = JSON.parse(studioRequest) as { definitionId: string };
    // Until the first preview of this component is there, what the frame shows (the page, or another component) is
    // not what is being edited: it takes no picks.
    const first = !showsStudio() || studioAt.current!.definitionId !== spec.definitionId;
    if (first) {
      studioPending.current = true;
      setState({ frameReady: false });
    }
    const server = url;
    const failed = (message: string) => {
      if (!loads.latest(request)) return;
      setFrameError(message);
      setRetrying(false);
    };
    // A single edit is prepared at once; a quick run of them, once it pauses (StudioLoads.settle).
    const wait = loads.settle(performance.now(), first);
    const timer = setTimeout(() => {
      if (perfOn) perfMark('studio.prepareStart', { revision: revision ?? null });
      api.project.prepareComponentPreview(spec).then(
        (prepared) => {
          if (!prepared.ok) return failed(prepared.message);
          // Out of date already: released.
          if (!loads.latest(request)) return void loads.prepared(request, prepared.key);
          if (perfOn) perfMark('studio.prepared', { revision: revision ?? null });
          // Taken (and the preview it replaces released) only as it goes in the frame: one made out of date while it
          // waits is released instead.
          const show = () => {
            // An inline edit begun while it waited keeps the frame it is typed in: the preview is released.
            if (inlineEdit.active) loads.supersede();
            if (!loads.prepared(request, prepared.key)) return;
            studioAt.current = { url: server, path: prepared.path, revision, definitionId: prepared.definitionId };
            studioFrom.current = from;
            // Each prepared preview is loaded in a frame of its own.
            perfCount('studio.frames');
            setSession(newSessionId());
          };
          // A component's first preview replaces a page, or another component, that has no save of this one to apply.
          const hold = first ? 0 : swapHold(wait, revision, frameApplied.current);
          if (hold === 0) return show();
          // One waits at a time: one still waiting is out of date now, and goes (released) first.
          swapStudio();
          const held = setTimeout(swapStudio, hold);
          studioSwap.current = { revision: revision!, show: () => (clearTimeout(held), show()) };
        },
        (e: unknown) => failed(`The component preview could not be prepared: ${e instanceof Error ? e.message : String(e)}`)
      );
    }, wait);
    return () => clearTimeout(timer);
  }, [studioRequest, snapshot?.revision, url, workspaceKey, editing, studioRetry, loadedPacks]); // eslint-disable-line react-hooks/exhaustive-deps
  // Revisions start again with another preview server.
  useEffect(() => void (frameApplied.current = null), [url]);
  // The studio's frame says it shows the component, as of the revision its preview was prepared from (scripts/perf:
  // studioEdit). Only once this frame's bridge has said so: until then `ready` is still the frame's before it.
  useEffect(() => {
    if (perfOn && ready && readySession.current === session && showsStudio())
      perfMark('studio.shown', { revision: studioAt.current!.revision ?? null });
  }, [ready, session]); // eslint-disable-line react-hooks/exhaustive-deps
  // Leaving the studio releases its preview, and the frame opens the page again.
  // An inline edit still open there is finished first (committed, or kept for the author when it no longer can be), so
  // leaving never loses what was typed; a preview that does not answer is left without it after a while.
  const inStudio = !!studioView;
  useEffect(() => {
    if (inStudio) return;
    studioLoads.current!.end();
    studioFrom.current = null;
    // Left before the first preview arrived: the page it stopped taking picks is opened again.
    const pending = studioPending.current;
    studioPending.current = false;
    if (!studioAt.current) return void (pending && setSession(newSessionId()));
    if (editing) {
      post('commitTextEdit');
      // A preview that does not answer at all can no longer give the text back.
      const t = setTimeout(() => endInlineEdit(), 10000);
      return () => clearTimeout(t);
    }
    studioAt.current = null;
    // The component preview is no page: nothing starts from it (a visitor's journey, a Preview still going).
    frameAt.current = null;
    setSession(newSessionId());
  }, [inStudio, editing]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => studioLoads.current?.end(), []);
}
