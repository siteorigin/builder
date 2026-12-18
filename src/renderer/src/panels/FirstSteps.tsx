import './FirstSteps.css';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, SquarePen } from 'lucide-react';
import {
  firstStepsDone,
  firstStepsFolded,
  furtherOutcome,
  headingTarget,
  type FirstStepId,
  type FirstStepsOutcome,
  type FirstStepsRecord,
  type Heading,
  type VisitorGoal
} from '@shared/first-steps';
import { holdingMode } from '@shared/site-visibility';
import { visitorSetUp, type VisitorRoute } from '@pipeline/visitor-action';
import { isSampleFinding } from '@pipeline/sample-content';
import { getState, saveLocal, setState, toast, useStore } from '../store';
import { openSection } from '../components/ui';
import { leaveStudio, openSiteStyles, selectPage, setMode } from '../lib/actions';
import { openEditorDestination } from '../lib/open-destination';
import { openInsertOn } from '../lib/insert-focus';
import { contentMode } from '../lib/content-mode';
import { shownFirstSteps } from '../lib/first-steps-shown';
import { useMadeDark } from '../lib/first-steps-made-dark';
import { healthDiagnostics, unkeptSamples } from '../lib/sample-review';
import { keepingPages } from '../lib/small-window-pages';
import { headingCodeText, headingElement, headingRef, headingScope, requestHeadingEdit } from '../lib/first-heading';
import { sameRef, type ElementRef } from '@shared/types';
import type { ProjectSnapshot } from '@shared/api';
import { activeWorkspace, canvasCovered } from '../lib/workspace';
import { platformKeys } from './CopyPaste';
import { Tooltip } from '../components/Tooltip';
import { useScheduleTick } from '../lib/schedule-tick';
import { noteLiveDestinations, routeFor } from '../lib/visitor-route';
import { VisitorRoutePanel, visitorStepHint, visitorStepTitle } from './VisitorRoute';

/**
 * Get started (#951): a new Business or Blank site (#3768) opens with a short list, under its pages, of what a first-time author does
 * first. Each step is a button that takes the author to where it is done, and is ticked once the project has it
 * (shared/first-steps), never by hand. The list folds to its heading, and Hide puts it away for good: in this project,
 * and for the projects made after it. It is not a tour: nothing points at the editor or waits on the author.
 * Content mode shows only the steps it allows, and counts only those (#4957). A site that shows a contact or signup
 * form has a route to make it work in place of adding a page (#5878, VisitorRoute), which opens under its step. One whose
 * starter came with sample contact details has its own to add (#6855), where Project health reviews them. Under
 * the steps, while the website still shows sample content, is a way to its review in Project health (#6367): no step of
 * its own, so it is never counted, ticked or asked for.
 */

const STEPS: Record<FirstStepId, { title: string; hint: string }> = {
  heading: { title: 'Rewrite the main heading', hint: 'Type your own words over the heading on your home page.' },
  style: { title: 'Choose your brand color', hint: 'In Site styles on the right, use the Brand color swatch.' },
  contact: { title: 'Add your contact details', hint: 'Opens the starter’s details still on your site, to replace or keep each one.' },
  page: { title: 'Add a page', hint: 'Opens the new page form above your pages.' },
  visitors: { title: visitorStepTitle(null), hint: 'Shows every place your form appears, and whether each one can send.' },
  preview: { title: 'Preview your site', hint: 'Shows the site as visitors see it, with working links.' },
  publish: { title: 'Publish or export your site', hint: 'Opens Publish to web. Export files has the website for a host of your own.' }
};
/** The heading step when the home page has no section with a heading to rewrite. */
const NO_HEADING_HINT = 'Opens the home page, to add a section with a heading from Insert.';

/** What the heading step says it does, for the heading it goes to now (#6420). */
function headingHint(state: ProjectSnapshot['state']): string {
  const h = headingTarget(state);
  return h ? (headingScope(state, h) ?? STEPS.heading.hint) : NO_HEADING_HINT;
}

/** A step's name. A site that began with no heading on its home page (a Blank site) has one to add, not rewrite: the
 *  step is done once a section with a heading leads the home page (shared/first-steps). Content mode adds no section,
 *  and shows the step only for a heading there to rewrite. */
function stepTitle(id: FirstStepId, record: FirstStepsRecord, content: boolean, goal?: VisitorGoal | null): string {
  if (id === 'visitors') return visitorStepTitle(goal);
  return id === 'heading' && !record.start.heading && !content ? 'Add a section with a heading' : STEPS[id].title;
}

/**
 * The route to the site's main visitor action (#5878), while the list shows: null once it is hidden, in Content mode
 * (where a form sends is the site's setup, which Content mode keeps), and without a record.
 */
function useVisitorRoute(
  record: FirstStepsRecord | null,
  state: ProjectSnapshot['state'] | undefined,
  content: boolean
): VisitorRoute | null {
  const provider = useStore((s) => s.snapshot?.publishStatus?.hostTarget?.provider);
  const url = useStore((s) => s.snapshot?.publishStatus?.hostTarget?.url);
  const checkFailed = useStore((s) => s.snapshot?.publishStatus?.hostTarget?.checkFailed);
  const exported = useStore((s) => s.snapshot?.exportedForms);
  const clock = useScheduleTick();
  return useMemo(
    () =>
      record && !record.hidden && state && !content
        ? routeFor(state, record.visitor, record.outcome, provider ? { provider, url, checkFailed } : null, exported)
        : null,
    [record, state, content, provider, url, checkFailed, exported, clock]
  );
}

/** Whether the list offers the route: the website shows a contact or signup form, and the owner hasn't put it away. */
const offersRoute = (route: VisitorRoute | null, record: FirstStepsRecord | null): route is VisitorRoute =>
  !!route && route.goals.length > 0 && !record?.visitor?.dismissed;

/** The site's forms as the shown steps take them (shownFirstSteps): a route offered, one put away, or no form. */
const formsStep = (route: VisitorRoute | null, record: FirstStepsRecord | null) =>
  !route?.goals.length ? null : record?.visitor?.dismissed ? 'dismissed' : 'offer';

/** A test the owner still has to send and confirm, or to publish or export again for: the list stays open for it rather than folding itself. */
const awaitsTest = (route: VisitorRoute | null) =>
  !!route && ['unpublished', 'unexported', 'live', 'unverified', 'changed'].includes(route.stage);

/** The contact details step as the shown steps take it (shownFirstSteps): null where the starter came with none (#6855). */
const contactStep = (record: FirstStepsRecord | null) =>
  !record?.start.sampleContacts ? null : record.skipContact ? 'dismissed' : 'offer';

/**
 * Whether none of the starter's contact details is left to review (#6855): each replaced or kept on purpose, or their
 * check turned off in Project health. Worked out only while the list asks for them.
 */
function useContactSettled(): boolean {
  return useStore(
    (s) =>
      !!s.snapshot &&
      !s.firstSteps?.hidden &&
      contactStep(s.firstSteps) === 'offer' &&
      !unkeptSamples(s.snapshot.state, s.keptSamples).length
  );
}

/** How many steps there are, in words: the list shows two to six. */
const COUNT_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six'];

/** Change this project's record, in the editor and its workspace file. */
function update(patch: Partial<FirstStepsRecord>) {
  const now = getState().firstSteps;
  if (!now) return;
  const next = { ...now, ...patch };
  saveLocal({ firstSteps: next });
  setState({ firstSteps: next });
}

/**
 * Skip adding a page (#6819): this site's pages are enough, a one-page site most often, so the list stops asking for one
 * without ticking it. Pages can still be added from the Pages view.
 */
function skipAddingPage() {
  const opening = getState().snapshot?.workspaceKey;
  update({ skipPage: true });
  toast(`Get started won’t ask for a new page. You can still add one from Pages.`, 'info', {
    label: 'Undo',
    opening,
    run: () => update({ skipPage: undefined })
  });
}

/** Add a page offered in the list again, from the command menu (#6819): the list opens in Pages to show it. */
export function restorePageStep() {
  update({ skipPage: undefined, folded: false });
  setState({ leftTab: 'pages' });
}

/**
 * Skip adding contact details (#6855): the list stops asking without ticking the step. The starter's details stay listed
 * in Project health and the export's review until they are replaced or kept.
 */
function skipAddingContact() {
  const opening = getState().snapshot?.workspaceKey;
  update({ skipContact: true });
  toast(`Get started won’t ask for your contact details. The starter’s stay listed in Project health.`, 'info', {
    label: 'Undo',
    opening,
    run: () => update({ skipContact: undefined })
  });
}

/** Add your contact details offered in the list again, from the command menu (#6855): the list opens in Pages to show it. */
export function restoreContactStep() {
  update({ skipContact: undefined, folded: false });
  setState({ leftTab: 'pages' });
}

/** The steps the owner can leave out, and the button that does. */
const SKIPS: Partial<Record<FirstStepId, { label: string; run: () => void }>> = {
  contact: { label: 'Skip adding contact details', run: skipAddingContact },
  page: { label: 'Skip adding a page', run: skipAddingPage }
};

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
 * The list is in the Pages view, which stays either way. A heading made of several fields goes to the Inspector too,
 * where all of them show, and one that is a post's title to that title in the post, as the step says (headingScope,
 * #6420).
 */
function rewriteHeading(snap: ProjectSnapshot, h: Heading) {
  if (h.entry) {
    backToEdit();
    return openEditorDestination({ kind: 'entry', ...h.entry, field: 'title' });
  }
  if (!h.prop)
    return keepingPages(() => openEditorDestination({ kind: 'element', owner: { kind: 'page', id: h.pageId }, nodeId: h.nodeId }, 'pages'));
  const field = () =>
    keepingPages(() =>
      openEditorDestination(
        { kind: 'prop', owner: { kind: 'page', id: h.pageId }, nodeId: h.nodeId, prop: h.prop, control: 'replace' },
        'pages'
      )
    );
  const code = headingCodeText(snap.state, h);
  if (snap.readOnly || !h.value || h.parts || (!code && !headingElement(snap.state, h))) return field();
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
 * says it closed by an event (PagesPanel), and the heading step lasts while what it selected stays selected, or the
 * post whose title it is stays open.
 */
function stepOpen(id: FirstStepId, s: ReturnType<typeof getState>, selected: ElementRef | null, entryId?: string): boolean | null {
  // The route opens under its own step: nothing else is opened to wait for.
  if (id === 'visitors') return null;
  if (id === 'style') return s.dockOpen && s.rightTab === 'styles';
  if (id === 'preview') return s.mode === 'preview';
  if (id === 'publish') return s.modal?.kind === 'export';
  if (id === 'contact') return s.modal?.kind === 'health';
  if (id === 'heading') return entryId ? s.post?.entryId === entryId : !!selected && sameRef(s.selection, selected);
  return null;
}

function go(id: FirstStepId) {
  const s = getState();
  const snap = s.snapshot;
  if (!snap || !s.firstSteps || id === 'visitors') return;
  if (id === 'heading') {
    const h = headingTarget(snap.state);
    if (h) return rewriteHeading(snap, h);
    // No section on the home page has a heading now: the page opens, with Insert ready to add one, as the empty
    // page's own Add a section does. A read-only project takes no new section, and only opens the page.
    backToEdit();
    selectPage(snap.state.site.homePageId, null);
    if (!snap.readOnly) openInsertOn('sections');
    return;
  }
  if (id === 'style') return openColors();
  if (id === 'contact') return setState({ modal: { kind: 'health', section: 'contacts' } });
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
        if (!r.outcome && (s.snapshot?.exportedForms || s.snapshot?.recentExports.some((e) => e.kind === 'site')))
          update({ online: true, outcome: 'exported' });
        // What the live site's forms send to, whenever the host is up to date with the project (#5878).
        if (s.snapshot?.publishStatus?.hostTarget?.state === 'live') noteLiveDestinations();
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

/** The finished list's heading: how far the site got, which the count beside it does not say. `short` is what a
 *  narrow sidebar has room for beside the count and Hide (FirstSteps.css). */
function doneTitle(outcome: FirstStepsOutcome | undefined): { full: string; short: string } {
  if (outcome === 'live') return { full: 'Site online', short: 'Site online' };
  if (outcome === 'pushed') return { full: 'Pushed to Git', short: 'In Git' };
  if (outcome === 'exported') return { full: 'Files exported', short: 'Exported' };
  return { full: 'All set', short: 'All set' };
}

/**
 * What the finished list says is left, by how far the site got: what still stands between it and visitors first.
 * `stale` is an export whose files don't have the form the route follows as it is now (#6859).
 */
function doneText(outcome: FirstStepsOutcome | undefined, steps: number, stale: boolean): string {
  const all = `You’ve done all ${COUNT_WORDS[steps]} steps`;
  if (outcome === 'live') return `${all}, and visitors can reach your site.`;
  if (outcome === 'pushed') return `Connect a host that builds from your Git repository so visitors can reach your site. ${all}.`;
  if (stale) return `Export your site again before you upload its files to a host. ${all}.`;
  if (outcome === 'exported') return `Upload your site’s files to a host so visitors can reach it. ${all}.`;
  // Every step shown is done and none of them published (Content mode leaves publishing out): nothing is owed.
  return `${all}.`;
}

/** The finished heading, in its short words in a narrow sidebar: whichever shows is the one read, so a spoken command
 *  can name what is on screen. */
function DoneTitle({ outcome }: { outcome: FirstStepsOutcome | undefined }) {
  const { full, short } = doneTitle(outcome);
  if (full === short) return <>{full}</>;
  return (
    <>
      <span className="gs-title-full">{full}</span>
      <span className="gs-title-short">{short}</span>
    </>
  );
}

/** Show Get started again (the command menu): here, and for the projects made after this one. */
export function showGetStarted() {
  // The route to the site's form comes back with it, if the owner put it away (#5878).
  // A skipped Add a page stays skipped (#6819): a list finished without it shows finished. Bring back Add a page does that.
  const visitor = getState().firstSteps?.visitor;
  update({ hidden: false, folded: false, ...(visitor?.dismissed ? { visitor: { ...visitor, dismissed: undefined } } : {}) });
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
  const route = useVisitorRoute(record, state, content);
  const madeDark = useMadeDark(state);
  const contactDone = useContactSettled();
  const done =
    record && !record.hidden && state ? firstStepsDone(state, record, !!route && visitorSetUp(route.stage), madeDark, contactDone) : null;
  const forms = formsStep(route, record);
  const skipped = !!record?.skipPage;
  const contact = contactStep(record);
  const shown = useMemo(
    () => (state ? shownFirstSteps(state, content, forms, skipped, contact) : []),
    [state, content, forms, skipped, contact]
  );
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
        : `${done[changed] ? 'Done' : 'Not done any more'}: ${stepTitle(changed, record!, content, route?.goal)}. ${count} of ${steps.length} steps done.`
    );
  }, [key, opening]);
  return (
    <span className="sr-only" role="status" aria-atomic="true">
      {said}
    </span>
  );
}

/** How much sample content Project health lists for the author to replace or keep: none in a project open read-only. */
function useSamplesLeft(): number {
  return useStore((s) =>
    s.firstSteps && !s.firstSteps.hidden && s.snapshot && !s.snapshot.readOnly
      ? healthDiagnostics(s.snapshot.state, s.snapshot.diagnostics, s.keptSamples).filter(isSampleFinding).length
      : 0
  );
}

/** The way to the sample content review, which carries on where the author left it (HealthModal). */
function SampleReviewRow({ id }: { id: string }) {
  return (
    <div className="gs-samples">
      <button
        type="button"
        className="gs-step"
        aria-labelledby={id}
        aria-describedby={`${id}-hint`}
        onClick={() => setState({ modal: { kind: 'health', section: 'samples' } })}
      >
        <span className="gs-samples-icon" aria-hidden="true">
          <SquarePen />
        </span>
        <span className="gs-step-text gs-samples-text">
          <span id={id} className="gs-step-title">
            Review sample content
          </span>
          {/* Optional, and how many is Project health's to say: a count here reads as the next assignment (#6748). */}
          <span id={`${id}-hint`} className="gs-samples-optional">
            Optional
          </span>
        </span>
        <ChevronRight className="gs-step-go" aria-hidden="true" />
      </button>
    </div>
  );
}

export function FirstSteps() {
  const record = useStore((s) => s.firstSteps);
  const state = useStore((s) => s.snapshot?.state);
  // A project open read-only takes no new page (see PagesPanel).
  const held = useStore((s) => !!s.snapshot?.readOnly);
  const content = useStore((s) => contentMode(s.snapshot));
  const listId = useId();
  const samples = useSamplesLeft();
  const route = useVisitorRoute(record, state, content);
  const visitors = offersRoute(route, record);
  const madeDark = useMadeDark(state);
  const contactDone = useContactSettled();
  const done = record && state ? firstStepsDone(state, record, !!route && visitorSetUp(route.stage), madeDark, contactDone) : null;
  const forms = formsStep(route, record);
  const skipped = !!record?.skipPage;
  const contact = contactStep(record);
  const shown = useMemo(
    () => (state ? shownFirstSteps(state, content, forms, skipped, contact) : []),
    [state, content, forms, skipped, contact]
  );
  const steps = done ? shown : [];
  const count = done ? steps.filter((id) => done[id]).length : 0;
  const allDone = !!done && steps.every((id) => done[id]);
  // Folded as the author left it or, until they choose, once the site has grown past its start (#5315); kept open while
  // a live test of the form waits for the owner (#5878), or a site already out still shows the starter's contact details
  // (#6855).
  const unreachable = !!record?.online && steps.includes('contact') && !contactDone;
  const folded = !!record && !!state && firstStepsFolded(state, record, (visitors && awaitsTest(route)) || unreachable);
  // The route under its step, opened from it (#5878).
  const [routeOpen, setRouteOpen] = useState(false);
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
  // Content mode turned on or off takes controls with it (a step, or Hide this list), as does the last sample item
  // replaced or kept (the way to their review) or the last contact detail (its step's Skip), and the list folding itself takes them all: focus that was on one of
  // them goes to the heading. Read as the list is drawn again, while the control is still there.
  const cardRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const focusWasHere = !!cardRef.current?.contains(document.activeElement);
  const shownKey = `${steps.join()}${samples ? ':samples' : ''}${folded ? ':folded' : ''}${allDone ? ':done' : ''}${contactDone ? ':contact' : ''}`;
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
    const now = getState().snapshot?.state;
    const entryId = underway === 'heading' && now ? headingTarget(now)?.entry?.entryId : undefined;
    const check = (s: ReturnType<typeof getState>) => {
      if (underway === 'heading' && !selected && s.selection) selected = s.selection;
      const open = stepOpen(underway, s, selected, entryId);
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
              {all ? <DoneTitle outcome={record.outcome} /> : 'Get started'}
            </span>
            <span className="get-started-count">
              {/* The one measure of progress: "0 of 5", or "0/5" in a narrow sidebar (FirstSteps.css), read as "0 of 5"
                  either way. The ticks say which; no meter repeats it. */}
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
      <div ref={bodyRef} id={`${listId}-body`} className="get-started-body" hidden={folded}>
        {all ? (
          <div className="get-started-done">
            {/* A website export or a push to a repository ticks the step too, but neither puts the site where visitors
                can reach it: said, so nobody sends a client to a site that was never deployed. */}
            <p>{doneText(record.outcome, steps.length, visitors && route.stage === 'unexported' && !holdingMode(state!.site))}</p>
            {/* What is left of the form's route once every step is done: a real test from the live site, confirmed. */}
            {visitors && <VisitorRoutePanel route={route} id={`${listId}-route`} held={held} dismissable={false} />}
            <div className="get-started-close-row">
              <button
                ref={closeRef}
                type="button"
                className="btn btn-sm get-started-close"
                onClick={hide}
                aria-describedby={`${listId}-close-note`}
              >
                Hide this list
              </button>
              <span id={`${listId}-close-note`} className="get-started-close-note">
                Also hides it in new projects.
              </span>
            </div>
          </div>
        ) : (
          <ol className="get-started-list">
            {steps.map((id) => {
              const isDone = done[id];
              const isNext = id === next;
              const isRoute = id === 'visitors' && visitors;
              const skip = SKIPS[id];
              // What a heading that isn't one text on the page is made of is said whenever the step can be taken (#6420).
              const lead = id === 'heading' && !isDone ? headingTarget(state!) : undefined;
              const hinted = isNext || (!!lead && !!headingScope(state!, lead));
              return (
                <li key={id}>
                  <button
                    type="button"
                    className={`gs-step${isDone ? ' done' : ''}${isNext ? ' next' : ''}${isRoute && routeOpen ? ' open' : ''}`}
                    onClick={() => {
                      if (isRoute) return setRouteOpen((on) => !on);
                      setUnderway(id);
                      go(id);
                    }}
                    disabled={(id === 'page' || id === 'contact') && held}
                    aria-labelledby={`${listId}-${id}`}
                    aria-describedby={hinted ? `${listId}-${id}-hint` : undefined}
                    {...(isRoute ? { 'aria-expanded': routeOpen, 'aria-controls': `${listId}-route` } : {})}
                  >
                    <span className="gs-step-mark" aria-hidden="true">
                      {isDone && <Check />}
                    </span>
                    <span className="gs-step-text">
                      <span id={`${listId}-${id}`} className="gs-step-title">
                        {isDone && <span className="sr-only">Done: </span>}
                        {stepTitle(id, record, content || !!lead, route?.goal)}
                      </span>
                      {hinted && (
                        <span id={`${listId}-${id}-hint`} className="gs-step-hint">
                          {isRoute ? visitorStepHint(route) : id === 'heading' ? headingHint(state!) : STEPS[id].hint}
                        </span>
                      )}
                    </span>
                    {isRoute ? (
                      <ChevronDown className="gs-step-go" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="gs-step-go" aria-hidden="true" />
                    )}
                  </button>
                  {isRoute && routeOpen && <VisitorRoutePanel route={route} id={`${listId}-route`} held={held} dismissable />}
                  {/* A site whose pages are enough, a one-page site most often, can finish without another (#6819), and one
                      that gives no contact details without those (#6855). */}
                  {skip && !isDone && !held && (
                    <button type="button" className="btn btn-ghost btn-sm gs-skip" onClick={skip.run}>
                      {skip.label}
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
        )}
        {samples > 0 && <SampleReviewRow id={`${listId}-samples`} />}
      </div>
    </section>
  );
}
