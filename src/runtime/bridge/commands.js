// ---------------------------------------------------------------------------
// Commands from the editor
// ---------------------------------------------------------------------------

import { bridge, measuring, parentWin, PROTOCOL, sessionId } from './state.js';
import { ASKED_KEY, askedFor, leftBehind, shownPath, shownAddress, showsErrorPage } from './navigation.js';
import {
  chainFrom,
  endPassing,
  findAll,
  frameAt,
  pictureAround,
  pictureUnder,
  pinChain,
  innermost,
  keepTyped,
  layoutItem,
  ownOrder,
  plainText,
  reachAgain,
  reachCovered,
  rectOf,
  sameDesc,
  send,
  setEmptySpace,
  TEXT_ATTR,
  textBindAt
} from './dom.js';
import { dropGhost, ghostSpecOf, ghostWanted } from './ghost.js';
import { marksOf, sameMarks, scheduleRects, sendRects } from './rects.js';
import { setCursorOn } from './cursor.js';
import { clearSpacing, measureSpace, settleSpacing, showSpacing, spacingShown, tryHandleEdge } from './spacing.js';
import { clearStyle, stylePreviewMessage } from './style-preview.js';
import { clearTokens, tokenPreviewMessage } from './token-preview.js';
import { endMove, movePreviewMessage, settleMove } from './move-preview.js';
import { endStandIns, settleStandIns, standInMessage } from './stand-ins.js';
import { deletePreviewMessage, endDeletes, settleDeletes } from './delete-preview.js';
import { clearVariants, settleVariants, variantPreviewMessage } from './variant-preview.js';
import { stopKeeping } from './keep-in-view.js';
import {
  clearTop,
  comfortable,
  endRevealing,
  giveWay,
  landsAt,
  restoreScroll,
  REVISION_WAIT_MS,
  SCROLL_WAIT_MS,
  scrollToDesc,
  showChange,
  shownTarget,
  showsAsked,
  stopShowing,
  tookOverSince
} from './scroll-to.js';
import { applyOverlaysShown } from './overlays.js';
import { reconcileReveal, setReveal, setTyped } from './reveal.js';
import { askHidden, hiddenWatched, reconcileHidden, selectionChanged } from './hidden-reveal.js';
import { restoreDisclosures } from './disclosures.js';
import { liveTestForm } from './forms.js';
import { clearFormMark, markForm } from './form-mark.js';
import { pastePlain } from './paste.js';
import { beginTextEdit, commitEdit, committed, editedForm, noteChanged, PLACE_TEXT_MAX, textAt, textNodeNth } from './inline-text.js';
import { setChrome } from './chrome.js';
import { closeLinkEditor, linkChecked } from './link-editor.js';
import { atWidth, firstScreenShown, picturesHeld, settled } from './layout.js';
import { inspect } from './inspect.js';
import { surroundingsOf } from './surroundings.js';
import { computedOf } from './computed.js';
import { FORCE_STATES, setForced } from './forced-states.js';
import { startReplay, stopReplay } from './replay.js';
import { startScrollMotionPreview, stopScrollMotionPreview } from './scroll-motion-preview.js';
import { reportHistory } from './reporting.js';
import { answerReload, leavePage, missedReload } from './reload-hold.js';
import { columnGridMessage } from './column-grid.js';
import { typedText } from '../../shared/typed-text';

/** The id of the editor's page request on its way, if any (see the navigate message). */
let navRequest = null;
/** The editor's port for style previews (see 'stylePort'). */
let stylePort = null;

/** Adds this module's listeners, observers and patches. Run once, at startup (bridge.client.js). */
export function installCommands() {
  window.addEventListener(
    'message',
    (e) =>
      void (async () => {
        if (e.source !== parentWin) return;
        const m = e.data;
        if (!m || m.sessionId !== sessionId || m.protocolVersion !== PROTOCOL) return;
        switch (m.type) {
          case 'firstScreen': {
            // Answered once, for the document asked about: one the frame has since left answers nothing.
            if (leftBehind(m)) break;
            await firstScreenShown(Date.now() + 1500);
            send('firstScreen', {});
            break;
          }
          case 'placeAtTop': {
            // Whether the element the editor names shows on the first screen with the page at its top, as bringing it into
            // view finds it there and moves nothing (scrollToDesc), whatever the page is scrolled to now (#1766).
            if (leftBehind(m)) break;
            const target = m.payload.desc ? shownTarget(m.payload.desc) : null;
            const r = target ? target.getBoundingClientRect() : null;
            // Where it is with the page at its top. One not comfortably in view there is centred (scrollToDesc), clear of
            // the site's header, which moves a page at its top only when that puts its top lower than it is.
            const at = r && { top: r.top + scrollY, bottom: r.bottom + scrollY, height: r.height };
            const clear = target ? clearTop(target) : 0;
            const fits = !!at && (comfortable(at, clear) || at.top - landsAt(target, at, false, clear) <= 0.5);
            send('placeAtTop', { key: String(m.payload.key ?? ''), fits });
            break;
          }
          case 'reload': {
            // The page as the preview now serves it (#6474: the shop shown another way), at its own address, with the
            // visitor's Back and Forward kept as they are. Asked for again (a page a form posted to is never posted to
            // again), without its fragment, which would only scroll.
            location.replace(location.href.split('#')[0]);
            break;
          }
          case 'mode': {
            const next = m.payload.mode === 'preview' ? 'preview' : 'edit';
            // Another mode shows the element as that mode does: a replay stops, and a jump through a rise on its way lets
            // go. The same mode said again lets them finish.
            if (next !== bridge.mode) {
              stopReplay();
              stopScrollMotionPreview();
            }
            bridge.mode = next;
            bridge.canvasFrame = m.payload.canvas === true;
            bridge.formEpoch++;
            // Preview shows the page as it is saved, where the visitor scrolls it.
            if (bridge.mode === 'preview') {
              clearSpacing();
              clearStyle();
              clearTokens();
              clearVariants();
              endMove();
              endStandIns();
              endDeletes();
              stopShowing();
            }
            // A double-click from before the change starts nothing after it.
            bridge.pendingHit = null;
            bridge.clickHit = null;
            if (bridge.editing) commitEdit();
            if (bridge.mode !== 'edit') dropGhost();
            // A form ringed for Preview's real test is not Edit's to show.
            if (bridge.mode !== 'preview') clearFormMark();
            document.documentElement.toggleAttribute('data-so-editing', bridge.mode === 'edit');
            // Preview's links take the pointer over their whole box, as the website's do; Edit reaches what they cover.
            endPassing();
            reachAgain();
            // A button that copies or calls the site's endpoint runs only in the canvas's Preview, as a visitor's click
            // would (generator/button-action.ts): never in Edit, nor in a frame the editor only shows the page in.
            document.documentElement.toggleAttribute('data-so-live-actions', bridge.mode === 'preview' && bridge.canvasFrame);
            // The mode this document took from the editor: its page is hydrated, the bridge is listening and it shows what
            // the editor asked for, in Edit and Preview alike (data-so-editing alone cannot tell a page previewed as visitors
            // see it from one still loading). The editor sends it to every page that reports ready. The test driver reads it.
            document.documentElement.setAttribute('data-so-bridge', bridge.mode);
            // A full-size image a visitor opened in Preview is a modal: it would cover the page being edited.
            if (bridge.mode === 'edit') for (const viewer of document.querySelectorAll('dialog.so-viewer[open]')) viewer.close();
            // Preview shows the page as visitors find it: nothing held in a state.
            if (bridge.mode === 'preview' && bridge.forced) setForced(null);
            bridge.hovered = null;
            bridge.pointerAt = null;
            bridge.pointerEl = null;
            // Preview shows the disclosures as visitors find them; editing reveals the item again, and the selection where
            // the page hides it.
            reconcileReveal();
            reconcileHidden();
            restoreDisclosures();
            applyOverlaysShown();
            scheduleRects();
            break;
          }
          case 'track': {
            const was = { selected: bridge.selected, hovered: bridge.hovered, slots: bridge.trackedSlots, part: bridge.selectedPart };
            bridge.selected = m.payload.selected || null;
            // Left out, the whole placement is what its Style edits: no part is marked.
            bridge.selectedPart = bridge.selected && typeof m.payload.part === 'string' && m.payload.part ? m.payload.part : null;
            // Whether a size handle's drag changes every item of the selected one's list, so it is tried on them all (#4896).
            bridge.sizeEvery = !!bridge.selected && m.payload.sizeEvery === true;
            // Whether the selected part of a code placement takes canvas handles (the sizes and spacing it declares), so it is
            // measured for them (#4900).
            bridge.handlesPart = !!bridge.selected?.part && m.payload.handlesPart === true;
            // The parts of the selected placement its split handles name (shared/part-variables.ts), measured for their
            // dividers: a few part IDs, nothing else.
            bridge.handleParts =
              bridge.selected && Array.isArray(m.payload.handleParts)
                ? m.payload.handleParts.filter((id) => typeof id === 'string' && /^[A-Za-z_$][\w$-]{0,59}$/.test(id)).slice(0, 24)
                : [];
            // Its splits between two parts repeated for each item of a list, each measured in one item's row: two part IDs,
            // and the item (as the page names it) or '' for the first row showing both.
            bridge.handleRows =
              bridge.selected && Array.isArray(m.payload.handleRows)
                ? m.payload.handleRows
                    .filter(
                      (r) =>
                        r &&
                        Array.isArray(r.between) &&
                        r.between.length === 2 &&
                        [r.between[0], r.between[1]].every((id) => typeof id === 'string' && /^[A-Za-z_$][\w$-]{0,59}$/.test(id)) &&
                        r.between[0] !== r.between[1] &&
                        (r.item === undefined || (typeof r.item === 'string' && r.item.length <= 2048))
                    )
                    .slice(0, 8)
                    .map((r) => ({ between: [r.between[0], r.between[1]], item: r.item || '' }))
                : [];
            // Another selection: the replay of the last one stops, and so does a jump through its rise on its way. A
            // change of hover alone lets them finish.
            if (!sameDesc(was.selected, bridge.selected)) {
              stopReplay();
              stopScrollMotionPreview();
            }
            // The page's outline is of what was selected: the editor draws the new selection's own.
            if (!sameDesc(was.selected, bridge.selected)) dropGhost();
            // The author selected something else meanwhile: the element asked for is no longer the one to show. What an Undo
            // or Redo changed (showChange) is shown whatever is selected, until the author selects something else.
            const kept = (p) => (p.change ? sameDesc(p.change.selected, bridge.selected) : sameDesc(p.desc, bridge.selected));
            if (bridge.pendingScroll && !kept(bridge.pendingScroll)) bridge.pendingScroll = null;
            if (bridge.shownHold && !kept(bridge.shownHold)) bridge.shownHold = null;
            if (m.payload.hovered !== undefined) bridge.hovered = m.payload.hovered;
            bridge.trackedSlots = Array.isArray(m.payload.slots)
              ? m.payload.slots.filter((d) => d && typeof d.slot === 'string').slice(0, 50)
              : [];
            const marksWere = bridge.trackedMarks;
            bridge.trackedMarks = marksOf(m.payload.marks);
            setCursorOn(m.payload.cursor === true);
            bridge.comment = m.payload.comment === true;
            bridge.timeRects = m.payload.timed === true;
            // What was shown for the moment where the page hides the last selection is put back, unless this one is inside
            // it too (#4516).
            if (!sameDesc(was.selected, bridge.selected)) {
              selectionChanged();
              reconcileHidden();
            }
            bridge.rectsPosted = '';
            // Only what is hovered changed, and the next frame has nothing to do before it measures (a reveal to put in place, a
            // scroll the editor asked for, the selection held in view): measured at once too, so the editor draws the hover's
            // outline in its next frame, not the one after, and it keeps up with the pointer. The next frame measures again
            // either way, after what the page itself does in it (a component moving what the pointer reached), and reports
            // only what that changed.
            const hoverOnly =
              !sameDesc(was.hovered, bridge.hovered) &&
              sameDesc(was.selected, bridge.selected) &&
              was.part === bridge.selectedPart &&
              was.slots.length === bridge.trackedSlots.length &&
              was.slots.every((d, i) => sameDesc(d, bridge.trackedSlots[i])) &&
              sameMarks(marksWere, bridge.trackedMarks);
            if (hoverOnly && !bridge.revealDirty && !bridge.revealPlace && !bridge.pendingScroll && !bridge.shownHold && !bridge.keepHold)
              sendRects();
            scheduleRects();
            break;
          }
          // What the page draws of the selection's outline while it scrolls, or nothing (see placeGhost).
          case 'outlineGhost':
            bridge.ghostSpec = ghostSpecOf(m.payload.spec);
            if (!ghostWanted()) dropGhost();
            else if (bridge.ghost) {
              bridge.ghost.drawn = '';
              scheduleRects();
            }
            break;
          // The editor draws its own outline again, where the page's is: the page's goes.
          case 'outlineGhostDone':
            if (bridge.ghost && !bridge.ghost.scrolling && !bridge.ghost.shown) dropGhost();
            break;
          case 'emptySpace':
            // Said of a page this frame has since left: the editor says it again for the page shown.
            if (leftBehind(m)) break;
            setEmptySpace(m.payload.space);
            scheduleRects();
            break;
          case 'scrollTo': {
            // Asked about a page this frame has since left: the editor asks again once it knows the page that is here.
            if (leftBehind(m)) break;
            // A newer request replaces one still waiting. One for an element the page does not show yet (just inserted, its
            // hot update still on the way) waits for it while editing, and one about a change the page does not have yet (a
            // section moved, still in its old place here) waits for that change's revision.
            const desc = m.payload.desc;
            const show = !!m.payload.show;
            const instant = m.payload.instant === true;
            const after = Number.isSafeInteger(m.payload.revision) ? m.payload.revision : 0;
            stopShowing();
            // What the editor asks to show now has the last word over a jump through a rise on its way.
            stopScrollMotionPreview();
            // What the editor asks to show has the last word over a scroll back still on its way, and over the place kept
            // for a placement's note going (#4511).
            giveWay();
            // Waited for and held in view in Edit, and on a size beside the canvas asked to show the selection (#5874).
            const wanted = showsAsked() && desc && typeof desc.ctx === 'string' && typeof desc.node === 'string';
            // Where the page hides it (an inactive tab's panel, a closed disclosure, a dialog), what hides it is shown for
            // the moment first, so it is scrolled to where it shows (#4516). Only in Edit: a size beside the canvas shows its
            // page as visitors see it, nothing opened for the editor.
            if (wanted && bridge.mode === 'edit') {
              askHidden(desc, after);
              reconcileHidden();
            }
            if (wanted && after > bridge.revision)
              bridge.pendingScroll = { desc, show, instant, until: performance.now() + REVISION_WAIT_MS, after };
            else if (!scrollToDesc(desc, show, false, false, instant) && wanted)
              bridge.pendingScroll = { desc, show, instant, until: performance.now() + SCROLL_WAIT_MS, after: 0 };
            break;
          }
          case 'restoreScroll': {
            // A page loaded again on the address the author had scrolled (#4511): taken back there. Asked about a page
            // this frame has since left, it is not this one's place.
            if (leftBehind(m)) break;
            restoreScroll(Number(m.payload.y));
            break;
          }
          case 'showChange': {
            // What an Undo or Redo changed, to bring into view unless the first of it that shows is in sight (#4060): asked
            // about a page this frame has since left, it is not this page's change.
            if (leftBehind(m)) break;
            const descs = (Array.isArray(m.payload.descs) ? m.payload.descs : [])
              .filter((d) => d && typeof d.ctx === 'string' && typeof d.node === 'string')
              .slice(0, 20);
            const rev = Number.isSafeInteger(m.payload.revision) ? m.payload.revision : 0;
            const asked = Number.isFinite(m.payload.asked) ? m.payload.asked : 0;
            // Not while the page is previewed, edited in place or showing an item from the inspector; not once the page has
            // moved past the step (another change may have moved or taken what it changed); and not once the author has
            // scrolled or clicked in the page since the step was asked for, which has the last word. Any scroll on its way
            // then goes on: this request has nothing to say about it.
            if (bridge.mode !== 'edit' || bridge.editing || bridge.reveal || !descs.length) break;
            if ((rev && bridge.revision > rev) || (asked && tookOverSince(asked))) break;
            // What was shown for the step before goes no further, a smooth scroll to it included: this one replaces it.
            if (bridge.shownHold?.change || bridge.pendingScroll?.change) stopShowing();
            endRevealing();
            giveWay();
            // Under the selection the editor has, which may reach the page just after this (one the step let go of).
            const change = { selected: 'selected' in m.payload ? (m.payload.selected ?? null) : bridge.selected, rev };
            // One about a revision the page is known not to have yet waits for it.
            if (m.payload.wait === true && rev > bridge.revision)
              bridge.pendingScroll = { descs, change, until: performance.now() + REVISION_WAIT_MS, after: rev };
            else if (!showChange(descs, change))
              bridge.pendingScroll = { descs, change, until: performance.now() + SCROLL_WAIT_MS, after: 0 };
            break;
          }
          case 'handoff': {
            // The replacement frame needs time to read its scripts before another edit changes them.
            if (!measuring && import.meta.hot) import.meta.hot.send('siteorigin:opening', m.payload.next);
            // This page is the one shown until then: a reload on its way to every page leaves it as it is (#6937).
            leavePage();
            break;
          }
          // The editor's answer to a reload the preview server asked for (reload-hold.js).
          case 'reloadAnswer': {
            // About the page that asked, never the next one in the frame.
            answerReload(leftBehind(m) ? null : m.payload.keep === true);
            break;
          }
          case 'navigate': {
            const path = String(m.payload.path || '/');
            if (!path.startsWith('/') || path.startsWith('//')) return;
            // The editor's request, answered once the page is there: only its latest request's answer counts there, so
            // a page reported on the way (or a visitor's link the request overtook) never switches it back.
            const id = Number.isSafeInteger(m.payload.navId) ? m.payload.navId : null;
            navRequest = id;
            stopShowing();
            stopReplay();
            stopScrollMotionPreview();
            askedFor(path);
            if (m.payload.fullReload === true || missedReload()) {
              if (!measuring && import.meta.hot) import.meta.hot.send('siteorigin:opening', sessionId);
              location.assign(path);
              break;
            }
            try {
              const nav = await import('$app/navigation');
              await nav.goto(path);
            } catch {
              // A request the editor has since replaced loads no page of its own.
              if (navRequest === id) location.assign(path);
              break;
            }
            // Shown in place: no load of it is on its way.
            try {
              sessionStorage.removeItem(ASKED_KEY);
            } catch {
              // Nothing was kept.
            }
            if (navRequest !== id) break;
            // A reload came while it was on its way: opened in place, the page has still missed it.
            if (missedReload()) {
              if (!measuring && import.meta.hot) import.meta.hot.send('siteorigin:opening', sessionId);
              location.reload();
              break;
            }
            navRequest = null;
            if (id !== null)
              send('navigated', { path: shownPath(), ...shownAddress(), navId: id, ...(showsErrorPage() ? { error: true } : {}) });
            break;
          }
          // Back or Forward in a visitor's journey: a step to a neighbouring entry of this frame's own history, which
          // the site restores (its page and scroll position) as the browser's Back does. Only while previewing, and only
          // to an entry that is still there; a step that does not happen reports where the page still is.
          case 'traverse': {
            // Back or Forward from the editor's bar: the site puts the page where that entry had it (#4511).
            giveWay();
            stopScrollMotionPreview();
            const nav = window.navigation;
            const key = String(m.payload.key || '');
            const current = nav && nav.currentEntry;
            const list = current ? nav.entries() : [];
            const i = current ? current.index : -1;
            const near = i >= 0 && ((list[i - 1] && list[i - 1].key === key) || (list[i + 1] && list[i + 1].key === key));
            if (bridge.mode !== 'preview' || !near) {
              reportHistory();
              break;
            }
            const step = nav.traverseTo(key);
            // Both promises reject when the step is cancelled or superseded: never an error of the page's.
            step.committed.catch(() => undefined);
            step.finished.catch(() => reportHistory());
            break;
          }
          case 'reveal':
            setReveal(m.payload.target);
            break;
          case 'typedText':
            setTyped(m.payload.target);
            break;
          case 'beginTextEdit':
            setChrome(m.payload);
            // Live writing (#5916) rings whatever text it types in: its page has no selection outline to show it.
            bridge.ringEdits = m.payload.ring === true;
            beginTextEdit(
              m.payload.desc,
              m.payload.editId,
              m.payload.hit,
              m.payload.rich,
              m.payload.copyOnly,
              m.payload.within,
              m.payload.keep,
              m.payload.seed,
              m.payload.all,
              m.payload.from,
              m.payload.report,
              m.payload.multiline
            );
            break;
          case 'chromeScale':
            setChrome(m.payload);
            // How far around the hovered element is looked goes by the zoom (nearby.js).
            scheduleRects();
            break;
          case 'linkChecked':
            linkChecked(m.payload);
            break;
          // The editor is saving, or leaving the project: hand back the text being edited, as leaving it would. A
          // link still being typed is left out, as moving focus away does (a link already there keeps its address),
          // and the editor is told so it can say.
          // The editor kept nothing from that edit and nothing will rebuild: show the element as it was.
          case 'restoreText':
            // Only over the text the author left: anything newer (a rebuild, another edit) stays.
            {
              // Each edit's own record, so a reply for one never answers (or forgets) another.
              const c = committed.get(m.payload.editId);
              // Marked text whose row the page has given another item since is that item's now.
              if (c && c.bind && c.el.getAttribute(TEXT_ATTR) !== c.bind) committed.delete(m.payload.editId);
              else if (c && c.el.isConnected && bridge.editing?.el !== c.el && c.el.innerHTML === c.left) c.el.innerHTML = c.original;
              else if (c && bridge.editing?.el === c.el && bridge.editing.original === c.left) {
                // Edited again before the answer came, from the text that was not kept: with nothing typed yet the saved
                // text comes back, to edit from; anything typed since is the new edit's, and Escape goes back to the saved text.
                bridge.editing.original = c.original;
                // Typed over since: there is no copy of the saved text as it shows to compare, so its markup is compared.
                bridge.editing.base = null;
                if (c.el.innerHTML === c.left) {
                  c.el.innerHTML = c.original;
                  if (!bridge.editing.rich) bridge.editing.before = typedText(plainText(c.el), bridge.editing.multiline);
                  bridge.editing.base = editedForm(c.el, bridge.editing.rich, bridge.editing.multiline);
                  // What is kept of the typing for a reused row is the saved text again, as the page shows.
                  keepTyped();
                  const range = document.createRange();
                  range.selectNodeContents(c.el);
                  getSelection().removeAllRanges();
                  getSelection().addRange(range);
                }
                // Measured against the saved text now: anything typed since reads as a change.
                noteChanged();
              } else if (c) {
                // A later edit of the element began from this text: what that one puts back is what was saved before.
                for (const later of committed.values())
                  if (later !== c && later.el === c.el && later.original === c.left) later.original = c.original;
              }
              committed.delete(m.payload.editId);
            }
            break;
          case 'pastePlain':
            pastePlain(m.payload.editId, m.payload.ask, m.payload.text);
            break;
          case 'commitTextEdit':
            if (!bridge.editing) break;
            // Not in the middle of a composition (an accent, an IME's), whose text is not the author's yet, when the
            // editor asks so: handed back as it ends.
            if (m.payload && m.payload.afterComposition === true && bridge.editing.composing) {
              bridge.editing.commitAfter = true;
              break;
            }
            if (bridge.linkEditor) {
              closeLinkEditor(false);
              send('linkDropped', { desc: bridge.editing.desc, editId: bridge.editing.editId });
            }
            commitEdit();
            break;
          case 'syncScroll': {
            // Design Variations' artboards scrolled together (#5175): this page follows the one the author scrolls, to
            // as far down as it goes. Asked about a page this frame has since left, or without a number, it moves nothing
            // here; nor does the canvas, which is never one of them.
            const y = m.payload.y;
            if (!measuring || typeof y !== 'number' || !Number.isFinite(y) || leftBehind(m)) break;
            window.scrollTo({ top: Math.max(0, y), behavior: 'instant' });
            // Where it got to, a shorter page's end included: its reports from there are the follow's. Said at once, so
            // the editor knows where the follow left it before any scroll of its own after (one back to where it was).
            bridge.followedTo = window.scrollY;
            sendRects();
            break;
          }
          case 'scrollBy': {
            // A drag from the editor's Insert panel turns the wheel over the page into a scroll of the page, which counts as
            // the author's own scrolling (see the wheel listener): nothing waiting scrolls the page back afterwards.
            const y = Number(m.payload.y);
            // A wheel turned over a page this frame has since left scrolls nothing here. One the editor asked for to keep
            // the selection in sight after a zoom (#6978, `after`: when the zoom was made) gives way to the author's own
            // scrolling or clicking in the page since.
            if (!Number.isFinite(y) || !y || leftBehind(m)) break;
            const after = Number(m.payload.after);
            if (Number.isFinite(after) && after > 0 && tookOverSince(after)) break;
            stopKeeping();
            stopShowing();
            giveWay();
            if (bridge.revealScroll) bridge.revealScroll = false;
            window.scrollBy({ top: Math.max(-4000, Math.min(4000, y)), behavior: 'instant' });
            if (bridge.selected) scheduleRects();
            // A size beside the canvas (Compare sizes, #5380) says whether its page can go further, so a wheel at its end
            // scrolls the pane instead.
            if (measuring) {
              const end = document.documentElement.scrollHeight - innerHeight;
              send('scrollEdges', { top: scrollY <= 0, bottom: scrollY >= end - 1 });
            }
            break;
          }
          case 'measure': {
            // Asked of a page this frame has since left: answered as unmeasured, so the editor never takes this page's
            // boxes for that one's, and nothing waits on an answer.
            if (leftBehind(m)) {
              send('measured', { requestId: m.payload.requestId, unmeasured: true });
              break;
            }
            const descs = Array.isArray(m.payload.descs) ? m.payload.descs.slice(0, 200) : [];
            // Each box with its CSS order, which can lay siblings out in another order than the document's (and whether its
            // container orders its items at all), and whether more than one copy of it shows (content a component repeats):
            // the box is only the first copy's.
            send('measured', {
              requestId: m.payload.requestId,
              rects: descs.map((d) => {
                const all = findAll(d);
                // Measured where it first shows: a copy hidden at this width (one a component shows only on phones) is
                // skipped, so content a component shows in one place at a time is found where it is.
                const boxes = all.map(rectOf);
                const first = boxes.findIndex(Boolean);
                if (first < 0) return null;
                const el = all[first];
                const r = boxes[first];
                const shown = boxes.filter(Boolean).length;
                const laid = layoutItem(el);
                const own = ownOrder(laid.item);
                const out = { ...r, order: laid.ordered ? own : 0 };
                if (laid.ordered) out.ordered = true;
                if (own !== out.order) out.cssOrder = own;
                if (shown > 1) out.many = true;
                return out;
              })
            });
            break;
          }
          // What is at a point of the page while the editor drags something over it (the frame takes no pointer then): the
          // editor's elements there, innermost first, and the innermost one's box; and when the point is on a picture, its
          // box, the file it shows, and whether it is a picture (SoImage's) the code component around it draws itself, and
          // the only one. The page's scroll says whether boxes measured earlier still hold.
          case 'pointAt': {
            if (leftBehind(m)) {
              send('pointed', { requestId: m.payload.requestId, unmeasured: true });
              break;
            }
            const x = Number(m.payload.x);
            const y = Number(m.payload.y);
            // An embedded frame shown at the point is what is there, as a click on it picks it (frameAt).
            const at = Number.isFinite(x) && Number.isFinite(y) ? document.elementFromPoint(x, y) : null;
            // A pick and a comment pin reach text another text's link is laid over, as the pointer does in Edit.
            const asPick = m.payload.parts === true;
            const reaches = asPick || m.payload.pin === true;
            const hit = at ? frameAt(reaches ? reachCovered(at, x, y) : at, x, y) : null;
            // What a drag is over: a picture under a card's stretched title link is what is there, its elements included. A
            // pick and a comment pin keep to what was hit.
            const under = hit && !asPick && m.payload.pin !== true && !pictureAround(hit) ? pictureUnder(hit, x, y) : null;
            const target = under || hit;
            const el = target ? innermost(target) : null;
            const pic = target && pictureAround(target);
            let picture = null;
            if (pic) {
              const img = pic.tagName === 'IMG' ? pic : pic.querySelector('img');
              const own =
                el && el.hasAttribute('data-so-code') ? [...el.querySelectorAll('.so-img')].filter((p) => innermost(p) === el) : [];
              // SoImage's picture is its <img> (or placeholder), also when a <picture> around it with other formats is hit.
              const so = pic.tagName === 'PICTURE' ? pic.querySelector('img.so-img') || pic : pic;
              // An address longer than any library file's (an inline picture) is cut short: it names no file either way.
              picture = {
                rect: rectOf(pic),
                src: ((img && img.getAttribute('src')) || '').slice(0, 1000),
                own: own.length === 1 && own[0] === so,
                inside: own.includes(so)
              };
            }
            // A pick asked of a frame that takes no pointer itself (Compare sizes, #5506): named as a click there would name
            // it (edit-mode.js), its parts and empty slots included, with the text its code placement marks there and the
            // word under the point, for a double-click to begin its edit on in the canvas.
            // Each element named with which of its copies on the page it is (`nths`, as findAll lists them), so an edit begun
            // in the canvas is of the copy pressed, wherever another copy shows first.
            const els = [];
            const chain = target ? chainFrom(target, asPick, els) : [];
            const word = asPick && hit ? textAt(x, y) : null;
            // Only for this point: the pointer, if it is on the page, has its own text again.
            if (reaches) {
              endPassing();
              reachAgain();
            }
            const bind = asPick && hit ? textBindAt(hit) : null;
            // The copy of the marked text pressed: the innermost one the point is in, where a copy sits inside another.
            const copies = bind ? findAll(bind) : [];
            let marked = -1;
            copies.forEach((t, i) => {
              if (t === hit || Node.prototype.contains.call(t, hit)) marked = i;
            });
            // Which of the text nodes with the same words the word is in, counted inside each element an edit may begin
            // on (`within`, as `chain` names them, and `withinBind`, the copy of the marked text), so the same words
            // twice in one text begin the edit on the pair pressed.
            const wordNode = word ? word.node.deref() : null;
            const place =
              word && word.text.length <= PLACE_TEXT_MAX
                ? {
                    text: word.text,
                    caret: word.caret,
                    char: word.char,
                    within: els.map((e) => textNodeNth(e, wordNode)),
                    ...(marked >= 0 ? { withinBind: textNodeNth(copies[marked], wordNode) } : {})
                  }
                : null;
            send('pointed', {
              requestId: m.payload.requestId,
              chain,
              ...(asPick ? { nths: els.map((e, i) => findAll(chain[i]).indexOf(e)) } : {}),
              ...(bind ? { bind, ...(marked >= 0 ? { bindNth: marked } : {}) } : {}),
              ...(place ? { place } : {}),
              rect: el ? rectOf(el) : null,
              picture,
              // A comment pin let go here (#4547): every element at the point, parts too, with each one's box.
              ...(m.payload.pin === true ? { pin: hit ? pinChain(hit) : { chain: [], rects: [] } } : {}),
              scroll: [window.scrollX, window.scrollY]
            });
            break;
          }
          case 'measureSpace': {
            if (leftBehind(m)) {
              send('spaceMeasured', { requestId: m.payload.requestId, unmeasured: true });
              break;
            }
            const vars = Array.isArray(m.payload.vars) ? m.payload.vars.slice(0, 500) : [];
            send('spaceMeasured', { requestId: m.payload.requestId, px: measureSpace(vars, m.payload.desc, m.payload.basis) });
            break;
          }
          // Where a side of a part of the selected placement stands at each of a few values of a variable (an edge
          // handle's), tried without painting any of them (spacing.js tryHandleEdge). Only on the page it was asked of.
          case 'tryEdge': {
            const p = m.payload;
            const rects = leftBehind(m) ? null : tryHandleEdge(p.desc, p.owner, p.edge, p.css, p.values, p.weight);
            send('edgeTried', rects ? { requestId: p.requestId, rects } : { requestId: p.requestId, unmeasured: true });
            break;
          }
          // The surroundings of a placement, for Component Studio opened from it (#4533): taken from this page only, so one
          // asked of a page this frame has since left (or one without the placement) is answered as unmeasured.
          case 'measureSurroundings': {
            let surround = null;
            if (!leftBehind(m)) {
              try {
                surround = surroundingsOf(m.payload.desc);
              } catch {
                surround = null;
              }
            }
            send(
              'surroundingsMeasured',
              surround ? { requestId: m.payload.requestId, surround } : { requestId: m.payload.requestId, unmeasured: true }
            );
            break;
          }
          // What the browser computes for some CSS properties of an element, for the Style provenance popover (#4605): from
          // this page only, so one asked of a page this frame has since left is answered as unmeasured.
          case 'measureComputed': {
            let read = null;
            if (!leftBehind(m)) {
              try {
                read = computedOf(m.payload.desc, m.payload.names);
              } catch {
                read = null;
              }
            }
            send(
              'computedMeasured',
              read ? { requestId: m.payload.requestId, ...read } : { requestId: m.payload.requestId, unmeasured: true }
            );
            break;
          }
          // The editor's column grid (#4514): the site's container sizes, sent while it draws the grid.
          case 'columnGrid':
            columnGridMessage(m.payload);
            break;
          // A spacing drag: shown while it moves, handed to the saved change after it, or put back.
          case 'spacingPreview': {
            const drag = String(m.payload.drag || '');
            const p = spacingShown.get(drag);
            if (m.payload.clear) clearSpacing(drag);
            else if (Number.isSafeInteger(m.payload.handoff)) {
              if (p) {
                p.until = m.payload.handoff;
                p.deadline = Date.now() + 8000;
                settleSpacing(drag);
              }
            } else showSpacing(drag, m.payload.desc, m.payload.decls, m.payload.media, m.payload.weight);
            break;
          }
          // A style chosen in the Inspector: shown before its save, handed to the save, or put back.
          case 'stylePreview':
            stylePreviewMessage(m.payload);
            break;
          // A site style changed in Site styles: shown before its save, handed to the save, or put back.
          case 'tokenPreview':
            tokenPreviewMessage(m.payload);
            break;
          // An option of a component's design pointed at or chosen in the Inspector: shown, handed to its save, or taken off
          // (variant-preview.js). Its answers go on the editor's port, which this way round has none.
          case 'variantPreview':
            variantPreviewMessage(m.payload);
            break;
          // A move dropped on the canvas: shown in its new place before its save reaches the page, handed to the save, or put
          // back (move-preview.js). Only one for the page this frame shows is shown.
          case 'movePreview':
            movePreviewMessage(m.payload, !leftBehind(m));
            break;
          // An element inserted or duplicated: shown where it goes before its save reaches the page, handed to the save, or
          // taken away (stand-ins.js). Only one for the page this frame shows is shown.
          case 'standIn':
            standInMessage(m.payload, !leftBehind(m));
            break;
          // An element deleted: taken off the page before its save reaches it, handed to the save, or put back
          // (delete-preview.js). Only one for the page this frame shows is taken off.
          case 'deletePreview':
            deletePreviewMessage(m.payload, !leftBehind(m));
            break;
          // The editor's own port for those, which reaches this page without waiting on the main process (a save keeps it
          // busy). The last one given replaces any before it.
          case 'stylePort': {
            const port = e.ports && e.ports[0];
            if (!port) break;
            if (stylePort) stylePort.close();
            stylePort = port;
            // A site style's change says so (`tokens`), an element inserted or duplicated (`standIn`) and one deleted
            // (`deletion`), each stamped with the page it is for; anything else is a part's style.
            port.onmessage = (ev) =>
              ev.data && ev.data.standIn
                ? standInMessage(ev.data, !leftBehind(ev.data))
                : ev.data && ev.data.deletion
                  ? deletePreviewMessage(ev.data, !leftBehind(ev.data))
                  : ev.data && ev.data.tokens
                    ? tokenPreviewMessage(ev.data)
                    : ev.data && ev.data.variant
                      ? variantPreviewMessage(ev.data, (r) => port.postMessage(r))
                      : stylePreviewMessage(ev.data);
            break;
          }
          case 'inspect': {
            // The page is measured at its frame's whole width: its scrollbar takes none of it (bridge.client.js, #4138).
            // Measure only once web fonts and images have settled: both change line wrapping and widths. Images that
            // still show nothing then get their own, shorter, deadline to be requested again. The editor waits 8s for
            // the answer from its first message: what settling and images leave of 7s goes to the readability checks.
            const started = Date.now();
            let report;
            try {
              // A frame the editor sized for this measurement (a component shown on its own) is measured at that width.
              await atWidth(m.payload.width, started + 2500);
              const waited = await settled(started + 4000, m.payload.animations === true);
              // The page's sections, as the editor lists them, when it asks for the notes on their rhythm.
              const ids = Array.isArray(m.payload.rootIds) ? m.payload.rootIds.filter((id) => typeof id === 'string') : null;
              const page =
                typeof m.payload.ctx === 'string' && /^(page|template|archive):/.test(m.payload.ctx) && ids
                  ? { ctx: m.payload.ctx, rootIds: ids }
                  : null;
              // Elements asked for by the editor (inspect_layout with refs), as descriptors in the order asked.
              const targets = Array.isArray(m.payload.targets) ? m.payload.targets.slice(0, 20) : undefined;
              // Element IDs whose findings alone are listed (validate_project narrowed to them).
              const focus = Array.isArray(m.payload.focus) ? m.payload.focus.filter((id) => typeof id === 'string') : undefined;
              report = await inspect(Math.min(Date.now() + 2500, started + 6000), started + 7000, {
                readability: m.payload.readability === true,
                gaps: m.payload.gaps === true,
                page,
                ...(targets ? { targets } : {}),
                ...(m.payload.markup === true && targets ? { markup: true } : {}),
                ...(focus ? { focus } : {})
              });
              // The device setting the page read while it was measured: on a site with a dark palette, the palette it showed
              // (the editor sets it on the frame), so a check never reports colours it did not measure.
              if (report && typeof report === 'object' && !report.error)
                report.colorScheme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
              // Measured as for a visitor who asks for reduced motion (the author's Reduced motion, or this computer's), said.
              if (report && typeof report === 'object' && !report.error && matchMedia('(prefers-reduced-motion: reduce)').matches)
                report.reducedMotion = true;
              // How long the page took to settle, and the pictures it then held, when the editor asks (its timing marks).
              if (m.payload.timing === true && report && typeof report === 'object') {
                report.settled = waited;
                // Only ever for the marks: a page whose pictures cannot be read is measured all the same.
                try {
                  report.pictures = picturesHeld();
                } catch {
                  report.pictures = null;
                }
              }
            } catch (err) {
              // A failed measurement is answered as one, never left for the editor to time out on.
              report = { error: `The page could not be measured: ${String((err && err.message) || err).slice(0, 200)}` };
            }
            send('inspectResult', { requestId: m.payload.requestId, report });
            break;
          }
          case 'revision':
            bridge.revision = m.payload.revision;
            // An element asked for at this revision is looked for now (#4516).
            if (hiddenWatched()) {
              bridge.hiddenDirty = true;
              scheduleRects();
            }
            stopReplay();
            stopScrollMotionPreview();
            settleMove();
            settleStandIns();
            settleDeletes();
            settleVariants();
            break;
          // Replay the selected element's entrance once (see startReplay). Asked of a page this frame has since left, or of
          // an element that is no longer the selection, it plays nothing.
          case 'replayEntrance': {
            if (leftBehind(m)) break;
            const desc = m.payload.desc;
            // Nor does one sent before a change this page has since taken: the element is no longer the one it was about.
            if (Number.isSafeInteger(m.revision) && m.revision < bridge.revision) break;
            if (!desc || typeof desc.ctx !== 'string' || typeof desc.node !== 'string' || !sameDesc(desc, bridge.selected)) break;
            startReplay(desc, typeof m.payload.preset === 'string' ? m.payload.preset : null);
            break;
          }
          // Scroll the page, in Preview, to a point of the selected container's rise (see startScrollMotionPreview).
          // Asked of a page this frame has since left, before a change it has since taken, or of an element that is no
          // longer the selection, it moves nothing.
          case 'scrollMotionPreview': {
            if (leftBehind(m)) break;
            if (Number.isSafeInteger(m.revision) && m.revision < bridge.revision) break;
            const { id, desc, point } = m.payload || {};
            if (bridge.mode !== 'preview' || typeof id !== 'string' || !id || id.length > 100) break;
            if (point !== 'start' && point !== 'midpoint' && point !== 'end') break;
            if (!desc || typeof desc.ctx !== 'string' || typeof desc.node !== 'string' || !sameDesc(desc, bridge.selected)) break;
            void startScrollMotionPreview(id, desc, point);
            break;
          }
          // The state the Inspector edits, shown on the selected element; a state of null clears it.
          case 'forceState': {
            const p = m.payload || {};
            const next =
              bridge.mode === 'edit' && FORCE_STATES.includes(p.state) && p.desc
                ? { state: p.state, desc: p.desc, part: typeof p.part === 'string' && p.part ? p.part : null }
                : null;
            setForced(next);
            break;
          }
          // The reply practice sends get from now on.
          case 'formPractice':
            bridge.practiceResult = m.payload.result === 'error' ? 'error' : 'success';
            break;
          case 'formLiveTest':
            liveTestForm(String(m.payload.id || ''), String(m.payload.target || ''), String(m.payload.requestId || ''));
            break;
          // The form a real test would send from, ringed while the author confirms it, or one the author asked to see
          // (#6852): '' takes the ring away.
          case 'formMark': {
            const p = m.payload || {};
            markForm(String(p.id || '').slice(0, 100), p.show === true, typeof p.locate === 'string' ? p.locate.slice(0, 120) : '');
            break;
          }
        }
      })()
  );
}
