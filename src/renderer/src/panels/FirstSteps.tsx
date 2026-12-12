import './FirstSteps.css';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight } from 'lucide-react';
import {
  firstStepsDone,
  firstStepsFolded,
  furtherOutcome,
  headingTarget,
  type FirstStepId,
  type FirstStepsOutcome,
  type FirstStepsRecord
} from '@shared/first-steps';
import { getState, saveLocal, setState, toast, useStore } from '../store';
import { openSection } from '../components/ui';
import { leaveStudio, openSiteStyles, selectPage, setMode } from '../lib/actions';
import { openEditorDestination } from '../lib/open-destination';
import { openInsertSearch } from '../lib/insert-focus';
import { contentMode } from '../lib/content-mode';
import { shownFirstSteps } from '../lib/first-steps-shown';
import { keepingPages } from '../lib/small-window-pages';
import { headingCodeText, headingRef, requestHeadingEdit } from '../lib/first-heading';
import { sameRef, type ElementRef } from '@shared/types';
import type { ProjectSnapshot } from '@shared/api';
import { activeWorkspace, canvasCovered } from '../lib/workspace';
import { platformKeys } from './CopyPaste';
import { Tooltip } from '../components/Tooltip';

/**
 * Get started (#951): a new Business or Blank site (#3768) opens with a short list, under its pages, of what a first-time author does
 * first. Each step is a button that takes the author to where it is done, and is ticked once the project has it
 * (shared/first-steps), never by hand. The list folds to its heading, and Hide puts it away for good: in this project,
 * and for the projects made after it. It is not a tour: nothing points at the editor or waits on the author.
 * Content mode shows only the steps it allows, and counts only those (#4957).
 */

const STEPS: Record<FirstStepId, { title: string; hint: string }> = {
  heading: { title: 'Rewrite the main heading', hint: 'Selects the home page heading on the page, ready to type over.' },
  style: { title: 'Choose your brand color', hint: 'Opens Site styles at Brand color.' },
  page: { title: 'Add a page', hint: 'Opens the new page form above your pages.' },
  preview: { title: 'Preview your site', hint: 'Shows the site as visitors see it, with working links.' },
  publish: { title: 'Publish or export your site', hint: 'Opens Publish to web. Export files has the website for a host of your own.' }
};
/** The heading step when the home page has no section with a heading to rewrite. */
const NO_HEADING_HINT = 'Opens the home page, to add a section with a heading from Insert.';

/** A step's name. A site that began with no heading on its home page (a Blank site) has one to add, not rewrite: the
 *  step is done once a section with a heading leads the home page (shared/first-steps). Content mode adds no section,
 *  and shows the step only for a heading there to rewrite. */
function stepTitle(id: FirstStepId, record: FirstStepsRecord, content: boolean): string {
  return id === 'heading' && !record.start.heading && !content ? 'Add a section with a heading' : STEPS[id].title;
}

/** How many steps there are, in words: the list shows two to five. */
const COUNT_WORDS = ['no', 'one', 'two', 'three', 'four', 'five'];

/** Change this project's record, in the editor and its workspace file. */
function update(patch: Partial<FirstStepsRecord>) {
  const now = getState().firstSteps;
  if (!now) return;
  const next = { ...now, ...patch };
  setState({ firstSteps: next });
  saveLocal({ firstSteps: next });
}

/** Edit again, for a step taken in Preview: what Edit selects again leaves the list showing. */
function backToEdit() {
  if (getState().mode !== 'edit') keepingPages(() => setMode('edit'));
}

/** Choose your brand color: Site styles at Brand color, in Basics. */
function openColors() {
  if (!getState().snapshot) return;
  // A site-wide step: the selection the author left is no edit begun, and the list stays (lib/small-window-pages).
  keepingPages(openSiteStyles);
  requestAnimationFrame(() => openSection('tok-basics', { focus: 'button[data-color-pick]' }));
}

/**
 * Rewrite the main heading (#4994): its words selected on the page to type over, as the Welcome screen shows, with the
 * page kept at its size (no right panel opens for it). Where the canvas cannot do that (a read-only project, a heading
 * with no words for the page to show, no canvas, or a page that never shows it), its field in the Inspector instead.
 * The list is in the Pages view, which stays either way.
 */
function rewriteHeading(snap: ProjectSnapshot, h: NonNullable<ReturnType<typeof headingTarget>>) {
  const field = () =>
    keepingPages(() =>
      openEditorDestination(
        { kind: 'prop', owner: { kind: 'page', id: h.pageId }, nodeId: h.nodeId, prop: h.prop, control: 'replace' },
        'pages'
      )
    );
  const code = headingCodeText(snap.state, h);
  if (snap.readOnly || !h.value || (h.prop !== 'text' && !code)) return field();
  const ref = headingRef(h);
  const opening = snap.workspaceKey;
  backToEdit();
  keepingPages(() => selectPage(h.pageId, ref));
  // Should the canvas not begin it, the field opens, unless the author has moved on meanwhile (another selection, a
  // dialog) or the project is closing.
  const fallback = () => {
    const now = getState();
    if (now.screen === 'editor' && !now.modal && now.snapshot?.workspaceKey === opening && sameRef(now.selection, ref)) field();
  };
  if (!requestHeadingEdit({ opening, ref, code, fallback })) field();
}

/**
 * Whether what a step opened is still open, as the store shows it: Site styles, Preview, Export. Add a page's form
 * says it closed by an event (PagesPanel), and the heading step lasts while what it selected stays selected.
 */
function stepOpen(id: FirstStepId, s: ReturnType<typeof getState>, selected: ElementRef | null): boolean | null {
  if (id === 'style') return s.dockOpen && s.rightTab === 'styles';
  if (id === 'preview') return s.mode === 'preview';
  if (id === 'publish') return s.modal?.kind === 'export';
  if (id === 'heading') return !!selected && sameRef(s.selection, selected);
  return null;
}

function go(id: FirstStepId) {
  const s = getState();
  const snap = s.snapshot;
  if (!snap || !s.firstSteps) return;
  if (id === 'heading') {
    const h = headingTarget(snap.state);
    if (h) return rewriteHeading(snap, h);
    // No section on the home page has a heading now: the page opens, with Insert ready to add one, as the empty
    // page's own Add a section does. A read-only project takes no new section, and only opens the page.
    backToEdit();
    selectPage(snap.state.site.homePageId, null);
    if (!snap.readOnly) openInsertSearch();
    return;
  }
  if (id === 'style') return openColors();
  if (id === 'page') {
    backToEdit();
    return void window.dispatchEvent(new Event('builder-add-page'));
  }
  // The step is seeing the site: a component previewed on its own in Component Studio is not it.
  if (id === 'preview') {
    leaveStudio();
    return setMode('preview');
  }
  setState({ modal: { kind: 'export', tab: 'publish' } });
}

/**
 * Notes what the project's own content cannot show: that the author has seen the site in Preview, once its preview is
 * ready (not a loading or failed one), and that a website export finished (an export of the editable project still has
 * to be built, so it is not the step); a publish or a push is noted as it succeeds (noteSitePublished). Mounted with the
 * editor, so neither is missed while the list is folded or the sidebar shows another view.
 */
export function useFirstStepsTracking() {
  useEffect(
    () =>
      useStore.subscribe((s) => {
        const r = s.firstSteps;
        // Recorded while hidden too, since Show Get started can bring the list back.
        if (!r) return;
        if (
          !r.previewed &&
          s.mode === 'preview' &&
          !s.definitionMode?.studio &&
          !s.frameStudio &&
          s.runtime?.state === 'ready' &&
          s.frameReady &&
          !canvasCovered(activeWorkspace(s))
        )
          update({ previewed: true });
        if (!r.outcome && s.snapshot?.recentExports.some((e) => e.kind === 'site')) update({ online: true, outcome: 'exported' });
      }),
    []
  );
}

/**
 * A publish succeeded for the project opened as `opening`: `live` for a host that put the site live, `pushed` for a Git
 * repository that a host still has to build. Either finishes the step; only `live` lets the finished list say the site
 * is online.
 */
export function noteSitePublished(opening: string | undefined, outcome: Exclude<FirstStepsOutcome, 'exported'>) {
  const s = getState();
  const r = s.firstSteps;
  if (!opening || s.snapshot?.workspaceKey !== opening || !r) return;
  const next = furtherOutcome(r.outcome, outcome);
  if (!r.online || next !== r.outcome) update({ online: true, outcome: next });
}

/** What the finished list says is left, by how far the site got. */
function doneText(outcome: FirstStepsOutcome | undefined, steps: number): string {
  const all = `You’ve done all ${COUNT_WORDS[steps]} steps`;
  if (outcome === 'live') return `${all}, and your site is online.`;
  if (outcome === 'pushed')
    return `${all}. Your site is in its Git repository: connect a host that builds from it so visitors can reach it.`;
  return `${all}. Your site’s files are exported: upload them to a host so visitors can reach it.`;
}

/** Show Get started again (the command menu): here, and for the projects made after this one. */
export function showGetStarted() {
  update({ hidden: false, folded: false });
  setState({ leftTab: 'pages' });
}

/**
 * Says each step that changes, once, as it happens, done or undone again (an Undo), wherever the author is: it is
 * mounted with the editor, never inside the sidebar view, which is hidden while another view shows. Quiet for the
 * steps a project opens with, and once the list is hidden.
 */
export function GetStartedStatus() {
  const record = useStore((s) => s.firstSteps);
  const state = useStore((s) => s.snapshot?.state);
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  const content = useStore((s) => contentMode(s.snapshot));
  const done = record && !record.hidden && state ? firstStepsDone(state, record) : null;
  const shown = useMemo(() => (state ? shownFirstSteps(state, content) : []), [state, content]);
  const steps = done ? shown : [];
  const [said, setSaid] = useState('');
  const last = useRef<{ opening?: string; done: Record<FirstStepId, boolean> } | null>(null);
  const key = done ? steps.map((id) => `${id}:${done[id] ? 1 : 0}`).join() : '';
  useEffect(() => {
    const was = last.current;
    last.current = done ? { opening, done } : null;
    // A new opening, or the list hidden: what was said before is cleared, so the next change is heard even if it reads
    // the same.
    if (!done || !was || was.opening !== opening) return setSaid('');
    const changed = steps.find((id) => done[id] !== was.done[id]);
    // Only which steps show changed (Content mode on or off): what was said names the old count, so it is cleared.
    if (!changed) return setSaid('');
    const count = steps.filter((id) => done[id]).length;
    setSaid(
      count === steps.length
        ? `Get started: all ${COUNT_WORDS[steps.length]} steps done.`
        : `${done[changed] ? 'Done' : 'Not done any more'}: ${stepTitle(changed, record!, content)}. ${count} of ${steps.length} steps done.`
    );
  }, [key, opening]);
  return (
    <span className="sr-only" role="status" aria-atomic="true">
      {said}
    </span>
  );
}

export function FirstSteps() {
  const record = useStore((s) => s.firstSteps);
  const state = useStore((s) => s.snapshot?.state);
  // A project open read-only takes no new page (see PagesPanel).
  const held = useStore((s) => !!s.snapshot?.readOnly);
  const content = useStore((s) => contentMode(s.snapshot));
  const listId = useId();
  const done = record && state ? firstStepsDone(state, record) : null;
  const shown = useMemo(() => (state ? shownFirstSteps(state, content) : []), [state, content]);
  const steps = done ? shown : [];
  const count = done ? steps.filter((id) => done[id]).length : 0;
  const allDone = !!done && steps.every((id) => done[id]);
  // Folded as the author left it or, until they choose, once the site has grown past its start (#5315).
  const folded = !!record && !!state && firstStepsFolded(state, record);
  const closeRef = useRef<HTMLButtonElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  // The step that finished the list (Preview, pressed from the keyboard) goes with the list: focus lands on Hide this
  // list rather than on nothing, or on the heading of a list that folded itself as it finished. Focus anywhere else
  // (the Inspector, Site styles, Export) stays where it is.
  useLayoutEffect(() => {
    if (!allDone || (document.activeElement && document.activeElement !== document.body)) return;
    const to = folded ? toggleRef.current : closeRef.current;
    to?.focus({ preventScroll: true });
    // In a short sidebar the card's body scrolls: the button is brought into it, the sidebar itself left where it is.
    to?.scrollIntoView({ block: 'nearest' });
  }, [allDone]);
  // Content mode turned on or off takes controls with it (a step, or Hide this list), and the list folding itself
  // takes them all: focus that was on one of them goes to the heading. Read as the list is drawn again, while the
  // control is still there.
  const cardRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const focusWasHere = !!cardRef.current?.contains(document.activeElement);
  const shownKey = `${steps.join()}${folded ? ':folded' : ''}`;
  useLayoutEffect(() => {
    const active = document.activeElement;
    // A control taken away leaves focus on the page; one folded away is still focused until the browser notices.
    const lost = active === document.body || (folded && !!bodyRef.current?.contains(active));
    if (focusWasHere && lost) toggleRef.current?.focus({ preventScroll: true });
  }, [shownKey]);
  // The step the author started from the list, while what it opened is open: it is the one highlighted, rather than the
  // first step still to do, so the list never points at another task while this one is under way. Done, or what it
  // opened closed without it, and the next step to do is suggested again.
  const [underway, setUnderway] = useState<FirstStepId | null>(null);
  useEffect(() => {
    if (!underway) return;
    // Seen open, then closed: the step was left. One whose place never opened (refused, say) lets go after a moment.
    let seen = false;
    let selected: ElementRef | null = null;
    const check = (s: ReturnType<typeof getState>) => {
      if (underway === 'heading' && !selected && s.selection) selected = s.selection;
      const open = stepOpen(underway, s, selected);
      if (open === null) return;
      if (open) seen = true;
      else if (seen) setUnderway(null);
    };
    check(getState());
    const stop = useStore.subscribe(check);
    const closed = () => underway === 'page' && setUnderway(null);
    window.addEventListener('builder-add-page-closed', closed);
    const unseen = setTimeout(() => underway !== 'page' && !seen && setUnderway(null), 1500);
    return () => {
      stop();
      window.removeEventListener('builder-add-page-closed', closed);
      clearTimeout(unseen);
    };
  }, [underway]);
  const underwayDone = !!underway && !!done?.[underway];
  useEffect(() => {
    if (underwayDone) setUnderway(null);
  }, [underwayDone]);
  if (!record || record.hidden || !done) return null;
  const suggested = steps.find((id) => !done[id]);
  const next = underway && steps.includes(underway) && !done[underway] ? underway : suggested;
  const all = !suggested;

  const hide = () => {
    update({ hidden: true });
    // Focus goes to the Pages button, so it is not lost with the list.
    requestAnimationFrame(() => document.querySelector<HTMLElement>('.rail [aria-label="Pages"]')?.focus());
    const opening = getState().snapshot?.workspaceKey;
    toast(`Get started is hidden here and in new projects. Show it again from the command menu (${platformKeys('⌘K')}).`, 'info', {
      label: 'Undo',
      opening,
      run: () => update({ hidden: false })
    });
  };

  return (
    <section ref={cardRef} className={`get-started${folded ? ' folded' : ''}${all ? ' all-done' : ''}`} aria-labelledby={`${listId}-title`}>
      <div className="get-started-head">
        <button
          ref={toggleRef}
          type="button"
          className="get-started-toggle"
          aria-expanded={!folded}
          aria-controls={`${listId}-body`}
          onClick={() => update({ folded: !folded })}
        >
          {folded ? <ChevronRight aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
          <span className="get-started-label">
            <span id={`${listId}-title`} className="get-started-title">
              {all ? 'All set' : 'Get started'}
            </span>
            <span className="get-started-count">
              {/* "0 of 5", or "0/5" in a narrow sidebar (FirstSteps.css), read as "0 of 5" either way. */}
              {count}
              <span className="gs-count-of"> of </span>
              <span className="gs-count-slash" aria-hidden="true">
                /
              </span>
              {steps.length}
            </span>
          </span>
        </button>
        {(!all || folded) && (
          <Tooltip state={`Hides it in new projects too. ${platformKeys('⌘K')} and Show Get started brings it back.`}>
            <button type="button" className="btn btn-ghost btn-sm get-started-hide" onClick={hide}>
              Hide
            </button>
          </Tooltip>
        )}
      </div>
      <div className="get-started-meter" aria-hidden="true">
        <span style={{ width: `${(count / steps.length) * 100}%` }} />
      </div>
      <div ref={bodyRef} id={`${listId}-body`} className="get-started-body" hidden={folded}>
        {all ? (
          <div className="get-started-done">
            {/* A website export or a push to a repository ticks the step too, but neither puts the site where visitors
                can reach it: said, so nobody sends a client to a site that was never deployed. */}
            <p>{doneText(record.outcome, steps.length)} Hiding this list also hides it in new projects.</p>
            <button ref={closeRef} type="button" className="btn btn-sm get-started-close" onClick={hide}>
              Hide this list
            </button>
          </div>
        ) : (
          <ol className="get-started-list">
            {steps.map((id) => {
              const isDone = done[id];
              const isNext = id === next;
              return (
                <li key={id}>
                  <button
                    type="button"
                    className={`gs-step${isDone ? ' done' : ''}${isNext ? ' next' : ''}`}
                    onClick={() => {
                      setUnderway(id);
                      go(id);
                    }}
                    disabled={id === 'page' && held}
                    aria-labelledby={`${listId}-${id}`}
                    aria-describedby={isNext ? `${listId}-${id}-hint` : undefined}
                  >
                    <span className="gs-step-mark" aria-hidden="true">
                      {isDone && <Check />}
                    </span>
                    <span className="gs-step-text">
                      <span id={`${listId}-${id}`} className="gs-step-title">
                        {isDone && <span className="sr-only">Done: </span>}
                        {stepTitle(id, record, content)}
                      </span>
                      {isNext && (
                        <span id={`${listId}-${id}-hint`} className="gs-step-hint">
                          {id === 'heading' && !headingTarget(state!) ? NO_HEADING_HINT : STEPS[id].hint}
                        </span>
                      )}
                    </span>
                    <ChevronRight className="gs-step-go" aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </section>
  );
}
