import { useEffect, useRef } from 'react';
import { activeWorkspace, canvasCovered } from '../../lib/workspace';
import { codeTextDesc, codeTextTarget, resolveRef, type BridgeDesc, type CodeTextTarget } from '@shared/model';
import { type ElementRef, sameRef } from '@shared/types';
import { aiActivity, getState, setState, toast, useStore } from '../../store';
import { newFrameNav, samePath } from '../../lib/frame-nav';
import { canInlineEdit, canInlineEditCode, canvasTextMultiline, chromeCodeText, heldCodeText, structuralTarget } from '../../lib/actions';
import { takeHeadingEdits } from '../../lib/first-heading';
import { shownView } from '@shared/template-view';
import { NO_HISTORY } from '../../lib/preview-history';
import { copyGrant } from '../../lib/copy-only';
import { chromeLabel, siblings, TYPE_HINT } from './SelectionChrome';
import { clearWantedVisit, siteNow } from './navigation';
import { editDescKey, frameTextFocus, inlineEdit, type PendingTextEdit } from './inline-edit-state';
import { canvasDraftBase, canvasView, releaseCanvasDrafts, restoreSeen } from '../../lib/canvas-drafts';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';
import type { PageMeasures } from './usePageMeasures';
import type { SelectionAids } from './useSelectionAids';
import type { OpenEdits } from './useOpenEdits';
import type { FrameLoading } from './useFrameLoad';
import type { CanvasPane } from './useCanvasSize';
import type { PreviewAddress } from './usePreviewAddress';
import type { FrameReloads } from './useFrameReloads';

/** How long Get started's heading waits for its page to show in Edit before going to its field in the Inspector. */
const HEADING_WAIT_MS = 5000;

/**
 * Editing text in place on the page: beginning an edit, ending one, and offering back what a lost page was
 * holding.
 */
export function useTextEditing(canvas: {
  site: CanvasSite;
  frame: FrameSession;
  measures: PageMeasures;
  aids: SelectionAids;
  edits: OpenEdits;
  load: FrameLoading;
  pane: CanvasPane;
  visitor: PreviewAddress;
  reloads: FrameReloads;
}) {
  const { selection, snapshot, definitionMode, url, workspaceKey } = canvas.site;
  const { showsStudio, studioAt, post, frameAt, nav, readyNow, frameRef, arrivalScrolled, session } = canvas.frame;
  const { descFor } = canvas.measures;
  const { setAnnouncement } = canvas.aids;
  const { pendingEdits, setEditing, setOpenEdit, markTypedEdits, selTextsAt, selTexts, typeHint } = canvas.edits;
  const { pageBehind } = canvas.load;
  const { currentZoom } = canvas.pane;
  const { setJourney } = canvas.visitor;
  const { remoteReloadOwed, reloadRemoteFrame } = canvas.reloads;

  /** How many text edits the canvas has asked the page to begin: one begun since a request is the author's. */
  const editsBegun = useRef(0);
  /** The inline edit is over (committed, cancelled, or its page went away): shortcuts work again. */
  function endInlineEdit(editId?: string) {
    // Edits whose page went away (it crashed, or loaded again) without handing their text back: what was kept of it
    // is offered back (lib/canvas-drafts).
    const lost = editId === undefined ? [...pendingEdits.current.keys()] : [];
    if (editId === undefined) pendingEdits.current.clear();
    else pendingEdits.current.delete(editId);
    if (lost.length) releaseCanvasDrafts(lost);
    inlineEdit.active = pendingEdits.current.size > 0;
    setEditing(inlineEdit.active);
    setOpenEdit([...pendingEdits.current.values()].at(-1) ?? null);
    markTypedEdits();
    // A reload of the host's preview waited for the edit (#766): its text is on its way to the host now.
    if (!inlineEdit.active && remoteReloadOwed.current) setTimeout(reloadRemoteFrame);
  }
  /** Start editing an element's text on the page (a double-click, or Edit text in its menu). A double-click passes
   *  its gesture id (`hit`) so the edit starts at the word clicked. Text a code placement's author marked (`code`) is
   *  edited where `desc` finds it, while `ref` (the placement, or its part) stays selected. `all` begins it with the
   *  whole text selected, to type over; `fallback` is what to do should the page find nothing to edit (#4994). `from`:
   *  a double-click on one of Compare sizes' pages that asked for it (#5506), for the copy of the text and the word it
   *  was on there (lib/compare-pick). `how`: begun for the author, or asked for as any text's is (#6366).
   *  Whether it was asked of the page: not while the page is about to show other text. */
  function beginTextEdit(
    ref: ElementRef,
    desc: BridgeDesc,
    hit?: string,
    code?: CodeTextTarget,
    within?: BridgeDesc,
    restore?: { id: string; seed: { text: string } | { rich: unknown } },
    opts?: { all?: boolean; fallback?: (reason?: string) => void; from?: { nth?: number; place?: unknown }; how?: PendingTextEdit['how'] }
  ): boolean {
    // A Component Studio preview made before the project's latest change shows text that may be gone: typing over it
    // would put it back. The next preview is on its way.
    if (showsStudio() && studioAt.current!.revision !== getState().snapshot?.revision) {
      toast('The preview is catching up with the latest change. Try again in a moment.', 'info');
      return false;
    }
    // Nor is text on a page a save has not reached yet (#755): it is about to be replaced.
    if (pageBehind()) return false;
    // Kept text put back carries on as the draft it was kept as.
    const editId = restore?.id ?? Math.random().toString(36).slice(2);
    editsBegun.current++;
    // Where it is typed, to keep its text through a crash (lib/canvas-drafts).
    const kept = canvasDraftBase(getState(), { ref, desc, code, within });
    const pending: PendingTextEdit = {
      ref,
      desc: editDescKey(desc),
      base: getState().snapshot,
      ai: aiActivity(),
      ...(code ? { code } : {}),
      ...(kept ? { kept } : {}),
      ...(restore ? { restored: true } : {}),
      ...(opts?.fallback ? { fallback: opts.fallback } : {}),
      ...(opts?.how ? { how: opts.how } : {})
    };
    pendingEdits.current.set(editId, pending);
    inlineEdit.active = true;
    setEditing(true);
    setOpenEdit(pending);
    // Marked text is edited as the text its property is: the page refuses an element that shows it otherwise.
    // The canvas zoom, so the page draws its formatting toolbar at the editor's size, and the site's pages, which its
    // link field suggests (as the Inspector's does).
    // A field that keeps its lines (#6329): the page keeps the line breaks it shows, and Shift+Enter starts another.
    const snap = getState().snapshot;
    // Read from the field as the project declares it now: a kept draft's target may predate a change to it.
    const multiline = !!snap && canvasTextMultiline(snap, { ref, ...(code ? { code } : {}) });
    post('beginTextEdit', {
      desc,
      editId,
      hit,
      scale: currentZoom(),
      pages: linkPages(),
      ...(code ? { rich: code.rich } : {}),
      ...(multiline ? { multiline: true } : {}),
      ...(within ? { within } : {}),
      ...(copyGrant(getState().snapshot) ? { copyOnly: true } : {}),
      ...(kept ? { keep: true } : {}),
      ...(restore ? { seed: restore.seed } : {}),
      ...(opts?.all ? { all: true } : {}),
      ...(opts?.from ? { from: opts.from } : {})
    });
    return true;
  }
  /**
   * A kept draft being put back on its element (lib/canvas-drafts): its edit begins, with the kept words in it, once the
   * frame shows the view it was typed in and has caught up with the project. A frame that never gets there in a while
   * gives up, and the draft stays on offer.
   */
  const canvasRestore = useStore((s) => s.canvasRestore);
  // This render's, which posts to the frame shown now: Try again may have replaced the one there when the wait began.
  const beginTextEditNow = useRef(beginTextEdit);
  beginTextEditNow.current = beginTextEdit;
  useEffect(() => {
    if (!canvasRestore) return;
    const began = Date.now();
    let timer: ReturnType<typeof setInterval> | undefined;
    const finish = () => {
      clearInterval(timer);
      if (getState().canvasRestore === canvasRestore) setState({ canvasRestore: null });
    };
    const tick = () => {
      const s = getState();
      const o = s.canvasDrafts.find((d) => d.id === canvasRestore.id && d.opening === canvasRestore.opening);
      if (s.canvasRestore !== canvasRestore || !o || s.snapshot?.workspaceKey !== canvasRestore.opening) return finish();
      const shown = s.snapshot ? shownView(s.snapshot.state, s.pageId, s.templateMode) : null;
      const there =
        showsStudio() || (!!shown?.route && !!frameAt.current && samePath(frameAt.current, shown.route) && !nav.current.request);
      if (
        !readyNow.current ||
        s.mode !== 'edit' ||
        canvasView(s) !== o.draft.view ||
        !there ||
        pageBehind() ||
        inlineEdit.active ||
        canvasCovered(activeWorkspace(s))
      ) {
        if (Date.now() - began < 10000) return;
        toast('That text could not be put back on the page. Copy it from its notice instead.', 'error');
        return finish();
      }
      // Its element (or the pages its links go to) changed while the page caught up: the notice says how, to look at again.
      if (restoreSeen(s, o) !== canvasRestore.seen) {
        toast('The text there changed while yours was being put back. Check its notice, then put it back again.', 'info');
        return finish();
      }
      frameRef.current?.focus();
      // Begun before the wait ends, so the draft is never left neither on its way back nor in an edit (see restoringCanvasDraft).
      beginTextEditNow.current(o.draft.ref, o.draft.desc, undefined, o.draft.code, o.draft.within, {
        id: o.id,
        seed: Array.isArray(o.draft.value) ? { rich: o.draft.rich } : { text: o.draft.value }
      });
      finish();
    };
    // Not at once: the frame hears it is in Edit from an effect of this same render, which runs after this one.
    timer = setInterval(tick, 150);
    return () => clearInterval(timer);
  }, [canvasRestore]); // eslint-disable-line react-hooks/exhaustive-deps
  /**
   * Get started's Rewrite the main heading (#4994): the heading's words, selected on the page to type over, once the
   * frame shows its page in Edit and has caught up with the project. The author moving on ends the wait with nothing
   * done: another selection or project, a dialog, focus taken somewhere else, a text edit begun, or a newer request. A
   * frame that never gets there in a while, or a heading the page cannot edit there, goes to its field in the Inspector.
   */
  const headingWait = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  useEffect(() => {
    const stop = takeHeadingEdits((req) => {
      clearInterval(headingWait.current);
      const began = Date.now();
      // Where focus was as it was asked for (the step's button): focus somewhere else since is the author's. A text
      // edit open then is let finish (the click on the step ends it); one begun since is the author's too.
      const from = document.activeElement;
      const begun = editsBegun.current;
      const finish = () => {
        clearInterval(headingWait.current);
        headingWait.current = undefined;
      };
      const tick = () => {
        const s = getState();
        const focus = document.activeElement;
        if (
          s.snapshot?.workspaceKey !== req.opening ||
          !sameRef(s.selection, req.ref) ||
          s.modal ||
          editsBegun.current !== begun ||
          (focus !== from && !!focus && focus !== document.body && focus !== frameRef.current)
        )
          return finish();
        const shown = s.snapshot ? shownView(s.snapshot.state, s.pageId, s.templateMode) : null;
        const there =
          req.ref.owner.kind === 'page' &&
          s.pageId === req.ref.owner.id &&
          !s.definitionMode &&
          !s.templateMode &&
          !!shown?.route &&
          !!frameAt.current &&
          samePath(frameAt.current, shown.route) &&
          !nav.current.request;
        if (!readyNow.current || s.mode !== 'edit' || !there || pageBehind() || inlineEdit.active || canvasCovered(activeWorkspace(s))) {
          if (Date.now() - began < HEADING_WAIT_MS) return;
          finish();
          return req.fallback();
        }
        finish();
        const within = descFor(req.ref);
        if (req.code && within && canInlineEditCode(req.code)) {
          frameRef.current?.focus();
          return beginTextEditNow.current(req.ref, codeTextDesc(req.code), undefined, req.code, within, undefined, {
            all: true,
            how: 'begun-for-them',
            fallback: req.fallback
          });
        }
        if (!req.code && within && canInlineEdit(req.ref)) {
          frameRef.current?.focus();
          return beginTextEditNow.current(req.ref, within, undefined, undefined, undefined, undefined, {
            all: true,
            how: 'begun-for-them',
            fallback: req.fallback
          });
        }
        req.fallback();
      };
      // Not at once: the page chosen for it is opened by an effect of the render the selection sets off.
      headingWait.current = setInterval(tick, 100);
    });
    return () => {
      stop();
      clearInterval(headingWait.current);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  /** The site's pages, in the editor's order, as the canvas link field suggests them. */
  function linkPages() {
    const live = getState().snapshot?.state;
    return live
      ? live.site.pageOrder
          .filter((p) => Object.hasOwn(live.pages, p))
          .map((p) => ({ title: live.pages[p].title, route: live.pages[p].route }))
      : [];
  }
  /** Edit text from the editor's own controls (the chip's Edit text, or the menu's): the page takes focus for it,
   *  after a menu has closed and handed focus back, so the edit keeps the focus it is given. */
  function startTextEditFromChrome(ref: ElementRef) {
    setState({ selection: ref });
    setTimeout(() => {
      // Escape (or another pick) let it go meanwhile: nothing is edited.
      if (pageBehind() || !sameRef(getState().selection, ref)) return;
      const desc = descFor(ref);
      if (desc && canInlineEdit(ref)) {
        frameRef.current?.focus();
        beginTextEdit(ref, desc, undefined, undefined, undefined, undefined, { how: 'asked' });
        return;
      }
      // A code placement, or its part: the first text its author marked in it, as a double-click would type over it.
      const marked = chromeTextFor(ref, selTextsAt.current);
      if (!marked || !desc) return;
      frameRef.current?.focus();
      // Words pressed that the page cannot type over where they show (an SVG's, say) leave the selection's first text.
      const first = () => {
        const next = sameRef(getState().selection, ref) ? chromeTextFor(ref, selTextsAt.current, false) : null;
        if (next) beginTextEdit(ref, next.desc, undefined, next.code, desc, undefined, { how: 'asked' });
      };
      beginTextEdit(ref, marked.desc, undefined, marked.code, desc, undefined, {
        how: 'asked',
        ...(marked.held ? { fallback: first } : {})
      });
    }, 60);
  }
  /** The marked text Edit text begins on for `ref` (see chromeCodeText), from the page's report `at` for the selection
   *  it measured: none from a report measured for anything else. */
  function chromeTextFor(ref: ElementRef | null, at = selTexts, pressed = true) {
    // The words a press on the page landed on as it made this selection come first (#6360).
    const held = pressed ? heldCodeText(ref) : null;
    if (held) return { ...held, held: true };
    if (!ref || !at.texts.length || JSON.stringify(descFor(ref) ?? null) !== at.desc) return null;
    const first = chromeCodeText(at.texts);
    return first && { ...first, held: false };
  }
  /** Whether Edit text, from the chip or the menu, has text to begin on for `ref`. */
  const canEditTextFromChrome = (ref: ElementRef) => (canInlineEdit(ref) && !!descFor(ref)) || !!chromeTextFor(ref);
  /** Whether the selection's toolbar says how to type in the text pressed: while that text can still be typed into. */
  const typeHintShown =
    !!typeHint &&
    !!selection &&
    !!snapshot &&
    !snapshot.readOnly &&
    typeHint.opening === snapshot.workspaceKey &&
    sameRef(typeHint.selected, selection) &&
    (typeHint.bind ? !definitionMode && canInlineEditCode(codeTextTarget(snapshot.state, typeHint.bind)) : canInlineEdit(typeHint.ref));
  useEffect(() => {
    if (!typeHintShown) return;
    setAnnouncement(TYPE_HINT);
    // Gone with the words shown, so the next text selected says it again.
    return () => setAnnouncement((said) => (said === TYPE_HINT ? '' : said));
  }, [typeHintShown]);
  /** Run a move of the selection and tell screen readers where it went among its siblings, from and to. */
  async function announcedMove(move: () => Promise<unknown>) {
    const before = getState().snapshot?.state;
    const t = structuralTarget(getState().selection);
    const from = before && t ? siblings(before, t) : null;
    const name = before && t ? chromeLabel(before, t) : '';
    await move();
    const after = getState().snapshot?.state;
    const to = after && t && resolveRef(after, t).node ? siblings(after, t) : null;
    if (!from || !to || from.index === to.index) return;
    setAnnouncement(`${name} moved from position ${from.index + 1} to ${to.index + 1} of ${to.count}.`);
  }
  // A new page load (another server, Try again) or closing the editor ends any edit the old page had open.
  useEffect(() => {
    frameAt.current = null;
    nav.current = newFrameNav();
    arrivalScrolled.current = null;
    // Where the old frame's visitor went is not where the new one is (it opens the editor's page, or the address visited).
    if (getState().sitePreviewAt !== null) setState({ sitePreviewAt: null });
    frameTextFocus.active = false;
    endInlineEdit();
  }, [url, session]); // eslint-disable-line react-hooks/exhaustive-deps
  // A new frame (another server, Try again) or another project starts a fresh journey, on the site as it is now.
  useEffect(() => setJourney({ ...NO_HISTORY, site: siteNow() }), [url, session, workspaceKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // An address visited in one opening of a project (a post previewed) is nothing to another.
  useEffect(() => {
    clearWantedVisit();
  }, [workspaceKey]);
  useEffect(() => () => endInlineEdit(), []); // eslint-disable-line react-hooks/exhaustive-deps

  return { endInlineEdit, beginTextEdit, startTextEditFromChrome, canEditTextFromChrome, typeHintShown, announcedMove };
}

export type TextEditing = ReturnType<typeof useTextEditing>;
