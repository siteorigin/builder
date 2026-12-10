import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Camera, CircleAlert, CircleCheck, CircleStop, Info, Trash2, TriangleAlert } from 'lucide-react';
import type { ProjectState } from '@shared/types';
import {
  DEFAULT_REVIEW_WIDTHS,
  MAX_REVIEW_NOTE,
  MAX_REVIEW_ROUND,
  MAX_REVIEW_WIDTH,
  MIN_REVIEW_WIDTH,
  TABLET_REVIEW_WIDTH,
  missingPictureWords,
  reviewChoices,
  reviewMissingPictures,
  reviewState,
  reviewWidths,
  type ReviewCaptureStep,
  type ReviewChoice,
  type ReviewDrafts,
  type ReviewEditionManifest,
  type ReviewMissingPicture,
  type ReviewWidth
} from '@shared/review-edition';
import { publishedState } from '@engine/published-state';
import { draftTarget, publicationPlan, type DraftLink } from '@generator/checks';
import { api, confirmDialog, getState, withdrawConfirm } from '../store';
import { Facts, Spinner } from '../components/ui';
import { settleEdits } from '../lib/leave';
import { afterEditsSettle } from '../lib/pending';
import { Tooltip } from '../components/Tooltip';
import { DisclosureMark } from '../components/Disclosure';
import { ExportPath } from './ExportPath';

/** What the review section is doing: picturing pages, saving an edition as one file, or deleting one. */
export type ReviewBusy = 'capture' | 'save' | 'delete';

/** What the work came to; `stopped` (the author stopped a capture) is said as news, neither a success nor a failure. */
type Outcome = { ok: boolean; message: string; path?: string; editionId?: string; stopped?: boolean; missing?: ReviewMissingPicture[] };

const STOPPED_EARLY = 'The capture was stopped before it began. No edition was kept.';

/** How a page is chosen: a published page by its address, a draft by its page's or entry's ID, so a page that changes between the two is chosen again (#1848, #2327). */
const choiceKey = (p: ReviewChoice): string => (p.pageId ? `draft:${p.pageId}` : p.entryId ? `draft-entry:${p.entryId}` : p.route);

/** The pages the author can choose in `state` (#1848): the published site's, and the drafts a review can show. */
const choicesOf = (state: ProjectState): ReviewChoice[] => reviewChoices(state, publishedState(state));

/** The first link of the review of `state` showing the drafts `drafts` to a draft it leaves out, which stops its build as it stops the website's; or null. */
const linkToDraft = (state: ProjectState, drafts: ReviewDrafts): DraftLink | null =>
  publicationPlan(reviewState(state, publishedState(state), drafts).state).draftLinks[0] ?? null;

/** The widths offered as ticks: the defaults, ticked to start with, and a tablet's. */
const PRESET_WIDTHS: readonly ReviewWidth[] = [DEFAULT_REVIEW_WIDTHS[0], TABLET_REVIEW_WIDTH, DEFAULT_REVIEW_WIDTHS[1]];

/** The question asked before an edition is deleted, so it can be taken back. */
const DELETE_QUESTION = 'delete-review-edition';

/**
 * The widths ticked and the custom one typed (blank for none), widest first, as a capture asks for them; or what is
 * wrong with them.
 */
function chosenWidths(ticked: readonly number[], custom: string): ReviewWidth[] | { error: string } {
  const typed = custom.trim();
  const range = `The custom width must be a whole number of pixels from ${MIN_REVIEW_WIDTH} to ${MAX_REVIEW_WIDTH}.`;
  if (typed && !/^\d+$/.test(typed)) return { error: range };
  const width = Number(typed);
  if (typed && (width < MIN_REVIEW_WIDTH || width > MAX_REVIEW_WIDTH)) return { error: range };
  const asked = [...PRESET_WIDTHS.filter((w) => ticked.includes(w.width)), ...(typed ? [{ label: 'Custom', width }] : [])];
  return reviewWidths(asked.sort((a, b) => b.width - a.width));
}

/** An edition as a button on it names it. */
const editionName = (m: ReviewEditionManifest): string =>
  `${m.round ? `${m.round}, ` : ''}the edition of ${madeAt(m.createdAt)}, ${editionSummary(m)}`;

/** When an edition was made: the time today, or the date and time on an earlier day. */
function madeAt(iso: string): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString()
    ? `Today, ${time}`
    : `${d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}, ${time}`;
}

/**
 * What a capture is doing now (#1413): building the website, picturing one page at one width, or keeping the edition.
 * The pictures done count every one tried, taken or not: one a page could not give is said in the outcome.
 */
export function captureStatus(p: ReviewCaptureStep | null, stopping: boolean): string {
  if (stopping) return 'Stopping the capture…';
  if (!p || p.phase === 'build') return 'Building the pages for this review…';
  if (p.phase === 'saving') return `Keeping the edition of ${p.total} ${p.total === 1 ? 'picture' : 'pictures'}…`;
  return `Picturing ${p.title || p.route} at ${p.label}, ${p.done} of ${p.total} done`;
}

function editionSummary(m: ReviewEditionManifest): string {
  // A draft shown to the client is said (#1848): the edition holds a page the website does not have.
  const drafts = m.routes.filter((p) => p.draft).length;
  const pages = `${m.routes.length} ${m.routes.length === 1 ? 'page' : 'pages'}${drafts ? ` (${drafts === m.routes.length ? (drafts === 1 ? 'a draft' : 'all drafts') : `${drafts} ${drafts === 1 ? 'draft' : 'drafts'}`})` : ''}`;
  const taken = m.captures.filter((c) => c.status === 'captured').length;
  const shots =
    m.captures.length === taken ? `${taken} ${taken === 1 ? 'picture' : 'pictures'}` : `${taken} of ${m.captures.length} pictures taken`;
  return `${pages}, ${shots}`;
}

/** Every picture an edition does not hold, named, so a partial edition is never saved or shared unawares (#1849). */
function MissingPictures({ missing }: { missing: readonly ReviewMissingPicture[] }) {
  if (!missing.length) return null;
  return (
    <ul
      className="client-review-missing"
      aria-label={missing.length === 1 ? 'The picture not taken' : `The ${missing.length} pictures not taken`}
    >
      {missing.map((p, i) => (
        <li key={`${p.route} ${p.width} ${i}`}>
          <TriangleAlert size={12} aria-hidden />
          <span>{missingPictureWords(p)}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Client review pages in the Export dialog (#1133, #1134): pictures of chosen pages at a desktop and a phone width,
 * kept in the project as a dated edition, and any edition saved as one HTML file a client opens from Downloads with no
 * Builder, server or network. Folded until opened, so the dialog's exports stay first. Capturing builds the website, so
 * it waits on what stops an export (`blocked`); saving an edition only reads the project and is always offered. An
 * edition can be deleted, once the author confirms it, unless the project is `readOnly`.
 */
export function ClientReview({
  state,
  workspaceKey,
  blocked,
  readOnly,
  otherBusy,
  busy,
  onBusy,
  startOpen = false
}: {
  state: ProjectState;
  workspaceKey: string | undefined;
  blocked: boolean;
  readOnly: boolean;
  otherBusy: boolean;
  busy: ReviewBusy | null;
  onBusy: (b: ReviewBusy | null) => void;
  startOpen?: boolean;
}) {
  const bodyId = useId();
  const listId = useId();
  const [open, setOpen] = useState(startOpen);
  const sectionRef = useRef<HTMLElement>(null);
  // Unfolded at the foot of a scrolled dialog, its first contents would stay below the fold (#4210): the section's head is
  // brought to the top of the view, so the intro and Pages to capture show, with focus on its toggle, right above them.
  useEffect(() => {
    if (open) sectionRef.current?.scrollIntoView({ block: 'start' });
  }, [open]);
  const pages = useMemo(() => choicesOf(state), [state]);
  // Chosen by choiceKey: a draft only when the author ticks it, never by default.
  const [chosen, setChosen] = useState<string[]>(() =>
    [pages.find((p) => p.route === '/') ?? pages.find((p) => !p.draft)].flatMap((p) => (p ? [choiceKey(p)] : []))
  );
  const [widthsTicked, setWidthsTicked] = useState<number[]>(() => DEFAULT_REVIEW_WIDTHS.map((w) => w.width));
  const [customWidth, setCustomWidth] = useState('');
  // While a width is being typed, a number below the least one is on its way to a valid width, not yet wrong; once said,
  // the error stays until the width is changed again.
  const [typingWidth, setTypingWidth] = useState(false);
  const [round, setRound] = useState('');
  const [note, setNote] = useState('');
  const [editions, setEditions] = useState<ReviewEditionManifest[] | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const outcomeRef = useRef<HTMLDivElement>(null);
  // Where the capture running from here has got to, and whether the author asked it to stop (#1413).
  const [progress, setProgress] = useState<ReviewCaptureStep | null>(null);
  const [stopping, setStopping] = useState(false);
  // Whether the capture can still be stopped: not once it has answered (its edition listed, say, while the list is read).
  const [stoppable, setStoppable] = useState(false);
  // The ID the capture running from here was asked with: an event of an earlier one, arriving late, is not its.
  const capturing = useRef<string | null>(null);
  // Asked before the capture reached the main process (its edits still being saved): it is never asked for.
  const stopAsked = useRef(false);
  useEffect(() => api.on('review:progress', ({ id, ...p }) => id === capturing.current && setProgress(p)), []);
  // An answer for a project no longer open is never shown.
  const key = useRef(workspaceKey);
  key.current = workspaceKey;
  // Only the latest listing asked for is shown: a slow first one never replaces the one after a capture.
  const asked = useRef(0);
  const load = async (opening = workspaceKey) => {
    const n = ++asked.current;
    const list = await api.project.reviewEditions().catch(() => [] as ReviewEditionManifest[]);
    if (key.current === opening && n === asked.current) setEditions(Array.isArray(list) ? list : []);
  };
  useEffect(() => {
    setEditions(null);
    setOutcome(null);
    if (open) void load();
  }, [open, workspaceKey]);
  // Pages that went away (unpublished, renamed, published from a draft) are no longer chosen, even if another page
  // takes the address later.
  const picked = chosen.filter((k) => pages.some((p) => choiceKey(p) === k));
  const pickedPages = picked.flatMap((k) => pages.filter((p) => choiceKey(p) === k));
  const pickedDrafts = {
    pages: pickedPages.flatMap((p) => (p.pageId ? [p.pageId] : [])),
    entries: pickedPages.flatMap((p) => (p.entryId ? [p.entryId] : []))
  };
  const draftsKey = JSON.stringify(pickedDrafts);
  // The review is built as the website is, with the chosen drafts published: a link to a draft left out stops it.
  const draftLink = useMemo(() => linkToDraft(state, pickedDrafts), [state, draftsKey]);
  const hintId = useId();
  const widths = chosenWidths(widthsTicked, customWidth);
  const widthsError = 'error' in widths ? widths.error : null;
  const typedWidth = customWidth.trim();
  const shownWidthsError =
    widthsError && !(typingWidth && /^\d+$/.test(typedWidth) && Number(typedWidth) < MIN_REVIEW_WIDTH) ? widthsError : null;
  const cannot = blocked || !!draftLink || !!widthsError;
  // What the hint says of it: the draft linked to, and whether it can be chosen here (one at an address the website
  // answers with something else cannot).
  const linked = draftLink && (draftTarget(state, draftLink)?.title || 'a draft');
  const linkedChoosable =
    !!draftLink &&
    pages.some((p) => (draftLink.pageId ? p.pageId === draftLink.pageId : !!draftLink.entryId && p.entryId === draftLink.entryId));
  useEffect(() => {
    if (picked.length !== chosen.length) setChosen(picked);
  }, [pages]);
  const anyBusy = otherBusy || !!busy;
  // As it is now, for an answer that arrives after the question was asked.
  const busyNow = useRef(anyBusy);
  busyNow.current = anyBusy;
  // A question left open when the section goes (the project changed) is taken back, never answered for another.
  useEffect(() => () => withdrawConfirm(DELETE_QUESTION), []);
  // Where focus goes once the work ends (the dialog unlocks then): the outcome to read, or the button that was used.
  const settle = useRef<'outcome' | HTMLButtonElement | null>(null);
  useEffect(() => {
    if (busy || !settle.current) return;
    const target = settle.current === 'outcome' ? outcomeRef.current : settle.current;
    settle.current = null;
    target?.focus();
  }, [busy, outcome]);
  const say = (o: Outcome) => {
    settle.current = 'outcome';
    setOutcome(o);
  };

  const capture = async () => {
    if (anyBusy || cannot || !picked.length || 'error' in widths) return;
    // As they are when Capture is pressed.
    const words = { ...(round.trim() ? { round: round.trim() } : {}), ...(note.trim() ? { note: note.trim() } : {}) };
    const routes = pickedPages.map((p) => p.route);
    const { pages: drafts, entries: draftEntries } = pickedDrafts;
    const opening = workspaceKey;
    const designSeen = getState().snapshot?.designPuts;
    onBusy('capture');
    setOutcome(null);
    setProgress(null);
    setStopping(false);
    setStoppable(true);
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    capturing.current = id;
    stopAsked.current = false;
    try {
      const started = await afterEditsSettle(
        () => settleEdits(),
        async () => {
          const now = getState().snapshot;
          if (!now || now.workspaceKey !== opening) return null;
          if (stopAsked.current) return { ok: false as const, stopped: true as const, message: STOPPED_EARLY };
          // The saved edits may have taken a chosen page away, or changed whether it is a draft: nothing is captured that
          // the list no longer shows as it was chosen.
          const live = choicesOf(now.state);
          const lost = pickedPages.find((c) => !live.some((p) => choiceKey(p) === choiceKey(c) && p.route === c.route));
          if (lost)
            return {
              ok: false as const,
              message:
                lost.draft || live.some((p) => p.route === lost.route)
                  ? 'The pages to capture changed. Check them, then capture again.'
                  : `The website no longer has a page at ${lost.route}. Check the pages to capture, then capture again.`
            };
          return await api.project.captureReviewEdition({
            routes,
            widths,
            ...words,
            id,
            ...(designSeen !== undefined ? { designSeen } : {}),
            ...(drafts.length ? { drafts } : {}),
            ...(draftEntries.length ? { draftEntries } : {})
          });
        }
      );
      if (key.current !== opening) return;
      setStoppable(false);
      // Stopped while the edits were being saved: that is what is said, with what could not be saved.
      if (!started.ok && stopAsked.current)
        return say({ ok: false, stopped: true, message: `${STOPPED_EARLY} A change isn’t saved yet. ${started.problems.join(' ')}` });
      if (!started.ok)
        return say({ ok: false, message: `The pages were not captured, because a change isn’t saved yet. ${started.problems.join(' ')}` });
      const r = started.value;
      if (!r) return;
      // Stopped, nothing was kept: the editions listed are those there were before.
      if (!r.ok) return say({ ok: false, message: r.message, stopped: !!r.stopped });
      // The round is captured: its words are not carried into the next one.
      setRound('');
      setNote('');
      await load(opening);
      say({ ok: true, message: r.message, editionId: r.edition.editionId, missing: reviewMissingPictures(r.edition) });
    } catch (e) {
      say({ ok: false, message: `The pages were not captured: ${(e as Error).message}` });
    } finally {
      capturing.current = null;
      setProgress(null);
      setStopping(false);
      setStoppable(false);
      onBusy(null);
    }
  };

  // Asked of the main process by this capture's ID, so a capture of another editor (one since reloaded) goes on. One
  // whose edits are still being saved has not been asked for yet, and never will be (stopAsked).
  const stop = () => {
    const id = capturing.current;
    if (busy !== 'capture' || !stoppable || stopping || !id) return;
    setStopping(true);
    stopAsked.current = true;
    void api.project.stopReviewCapture(id).catch(() => setStopping(false));
  };

  const save = async (id: string, button: HTMLButtonElement) => {
    if (anyBusy) return;
    const opening = workspaceKey;
    onBusy('save');
    try {
      // A partial edition says again, once saved, which pictures its file shows in their place.
      const kept = editions?.find((m) => m.editionId === id);
      const r = await api.project.exportReviewSheet(id);
      if (key.current !== opening) return;
      if (r.ok) say({ ok: true, message: r.message, path: r.path, editionId: id, missing: kept ? reviewMissingPictures(kept) : undefined });
      else if (r.message) say({ ok: false, message: r.message, editionId: id });
      // The chooser was closed: back where the author was.
      else settle.current = button;
    } catch (e) {
      say({ ok: false, message: `The review pages were not saved: ${(e as Error).message}` });
    } finally {
      onBusy(null);
    }
  };

  const remove = async (m: ReviewEditionManifest) => {
    const opening = workspaceKey;
    if (anyBusy || readOnly || !opening) return;
    const made = madeAt(m.createdAt);
    const confirmed = await confirmDialog({
      key: DELETE_QUESTION,
      title: 'Delete review edition?',
      body: 'Its pictures are removed from the project.',
      subject: m.round ?? made,
      // What it holds and when it was made, said as a phrase: the dialog has no layout to lean on.
      subjectNote: m.round ? `${editionSummary(m)}, made ${made.replace(/^Today/, 'today')}` : editionSummary(m),
      details: [
        { kind: 'keep', text: 'Review files already saved from it stay where they are.' },
        { kind: 'final', text: 'This can’t be undone.' }
      ],
      confirmLabel: 'Delete edition',
      tone: 'danger',
      icon: 'delete'
    });
    // The project as the store has it: this section may be gone, with another project open in its place.
    const live = getState().snapshot;
    if (!confirmed || !live || live.workspaceKey !== opening || live.readOnly || busyNow.current) return;
    onBusy('delete');
    setOutcome(null);
    try {
      const r = await api.project.deleteReviewEdition(m.editionId, opening);
      if (key.current !== opening) return;
      // Read again either way: an edition already gone leaves the list too.
      await load(opening);
      say({ ok: r.ok, message: r.message });
    } catch (e) {
      say({ ok: false, message: `The review edition was not deleted: ${(e as Error).message}` });
    } finally {
      onBusy(null);
    }
  };

  const hasPublished = pages.some((p) => !p.draft);
  // The edition a capture just kept, for the outcome's way to save it.
  const captured = outcome?.editionId ? editions?.find((m) => m.editionId === outcome.editionId) : undefined;
  const allPublished = hasPublished && pages.every((p) => p.draft || picked.includes(choiceKey(p)));
  // Every published page, in the list's order, keeping any draft ticked (the website may link to it).
  const selectPublished = () => setChosen(pages.filter((p) => !p.draft || picked.includes(choiceKey(p))).map(choiceKey));

  return (
    <section className="client-review" ref={sectionRef} aria-labelledby={`${bodyId}-title`}>
      <h3 className="client-review-title disclosure-row" id={`${bodyId}-title`}>
        {/* A whole-row fold led by the house mark. Kept open while it works, so its progress and outcome stay where the
            author is reading. */}
        <button
          type="button"
          className="disclosure-trigger client-review-toggle"
          data-autofocus={startOpen || undefined}
          aria-expanded={open}
          aria-controls={bodyId}
          aria-disabled={(open && !!busy) || undefined}
          onClick={() => !(open && busy) && setOpen(!open)}
        >
          <DisclosureMark />
          Client review pages
        </button>
      </h3>
      <div className="client-review-body" id={bodyId} hidden={!open}>
        <p className="client-review-intro">
          Picture chosen pages at the widths you choose, then save them as one file a client can open without SiteOrigin Builder or the
          internet. Links, menus and forms need a live preview. A draft chosen here is shown in the review only, and stays out of the
          website until it is published.
        </p>
        {open && (
          <>
            <fieldset className="client-review-pages" disabled={anyBusy}>
              <legend>Pages to capture</legend>
              {pages.length > 0 && (
                <div className="client-review-bulk">
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    aria-disabled={!hasPublished || allPublished || undefined}
                    onClick={() => hasPublished && !allPublished && selectPublished()}
                  >
                    Select all published
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    aria-disabled={!picked.length || undefined}
                    onClick={() => setChosen([])}
                  >
                    Clear
                  </button>
                  <span className="client-review-count" role="status">
                    {picked.length} of {pages.length} chosen
                  </span>
                </div>
              )}
              {pages.length === 0 ? (
                <p className="client-review-empty">The website has no pages to capture.</p>
              ) : (
                <ul id={listId}>
                  {pages.map((p) => (
                    <li key={choiceKey(p)}>
                      <label>
                        <input
                          type="checkbox"
                          checked={picked.includes(choiceKey(p))}
                          onChange={(e) =>
                            setChosen(e.target.checked ? [...picked, choiceKey(p)] : picked.filter((k) => k !== choiceKey(p)))
                          }
                        />
                        <span className="grow">{p.title || p.route}</span>
                        {p.draft && <span className="badge client-review-draft">Draft</span>}
                        <span className="client-review-route">{p.route}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </fieldset>
            <fieldset className="client-review-widths" disabled={anyBusy}>
              <legend>Widths</legend>
              {PRESET_WIDTHS.map((w) => (
                <label key={w.width}>
                  <input
                    type="checkbox"
                    checked={widthsTicked.includes(w.width)}
                    onChange={(e) =>
                      setWidthsTicked(e.target.checked ? [...widthsTicked, w.width] : widthsTicked.filter((x) => x !== w.width))
                    }
                  />
                  {w.label} <span className="client-review-px">{w.width} px</span>
                </label>
              ))}
              <label className="client-review-custom-field">
                <span className="client-review-custom-label">Custom width (optional)</span>
                <span className="client-review-custom-input">
                  <input
                    className="input sm client-review-custom"
                    type="text"
                    inputMode="numeric"
                    value={customWidth}
                    placeholder={`${MIN_REVIEW_WIDTH}–${MAX_REVIEW_WIDTH}`}
                    aria-invalid={(!!typedWidth && !!shownWidthsError) || undefined}
                    aria-describedby={shownWidthsError ? `${hintId}-widths` : undefined}
                    onBlur={() => setTypingWidth(false)}
                    onChange={(e) => (setTypingWidth(true), setCustomWidth(e.target.value))}
                  />
                  <span className="client-review-px">px</span>
                </span>
              </label>
              {/* Said under the widths it is about, not beside Capture three fields further down. */}
              {shownWidthsError && (
                <p className="client-review-error" id={`${hintId}-widths`}>
                  <CircleAlert aria-hidden /> {shownWidthsError}
                </p>
              )}
            </fieldset>
            <fieldset className="client-review-round" disabled={anyBusy}>
              <legend className="sr-only">Review round</legend>
              <label className="field">
                <span className="field-label">Round name (optional)</span>
                <input
                  className="input sm"
                  type="text"
                  value={round}
                  maxLength={MAX_REVIEW_ROUND}
                  placeholder="Round 2: Updated pricing"
                  onChange={(e) => setRound(e.target.value)}
                />
              </label>
              <label className="field">
                <span className="field-label">Note for the reviewer (optional)</span>
                <textarea
                  className="textarea"
                  rows={3}
                  value={note}
                  maxLength={MAX_REVIEW_NOTE}
                  placeholder="What to look at in this round"
                  onChange={(e) => setNote(e.target.value)}
                />
              </label>
            </fieldset>
            <div className="client-review-actions">
              <button
                type="button"
                className="btn"
                aria-disabled={anyBusy || cannot || !picked.length || undefined}
                aria-describedby={[...(shownWidthsError ? [`${hintId}-widths`] : []), hintId].join(' ')}
                onClick={() => void capture()}
              >
                <Camera size={14} aria-hidden /> {picked.length > 1 ? `Capture ${picked.length} pages` : 'Capture page'}
              </button>
              {busy === 'capture' && stoppable && (
                <button type="button" className="btn" aria-disabled={stopping || undefined} onClick={stop}>
                  <CircleStop size={13} aria-hidden /> Stop capture
                </button>
              )}
              <span className="client-review-hint" id={hintId} role="status">
                {busy === 'capture' ? (
                  <>
                    <Spinner decorative /> {captureStatus(progress, stopping)}
                  </>
                ) : busy === 'save' ? (
                  <>
                    <Spinner decorative /> Saving the review pages…
                  </>
                ) : busy === 'delete' ? (
                  <>
                    <Spinner decorative /> Deleting the review edition…
                  </>
                ) : blocked ? (
                  'Capturing waits until the website can be exported. Earlier editions can still be saved.'
                ) : shownWidthsError ? (
                  'Check the widths above.'
                ) : draftLink ? (
                  linkedChoosable ? (
                    `The website links to ${linked}, a draft this review leaves out. Choose it too, or change the link, to capture. Earlier editions can still be saved.`
                  ) : (
                    `The website links to ${linked}, a draft a review cannot show. Change the link or publish it to capture. Earlier editions can still be saved.`
                  )
                ) : !picked.length ? (
                  'Choose at least one page.'
                ) : (
                  ''
                )}
              </span>
            </div>
            {outcome && (
              // An edition kept with pictures missing is no plain success: it is said as news, with what is missing.
              <div
                ref={outcomeRef}
                tabIndex={-1}
                className={`scope-note ${outcome.stopped || outcome.missing?.length ? 'instance' : outcome.ok ? 'shared' : 'danger'} client-review-outcome`}
                role={outcome.ok || outcome.stopped ? 'status' : 'alert'}
              >
                {outcome.stopped ? <Info /> : outcome.missing?.length ? <TriangleAlert /> : outcome.ok ? <CircleCheck /> : <CircleAlert />}
                <div className="export-note-body">
                  <strong>{outcome.message}</strong>
                  {outcome.missing && <MissingPictures missing={outcome.missing} />}
                  {outcome.path && <ExportPath path={outcome.path} id={`${hintId}-path`} />}
                  {/* Captured is not yet sendable: the way to the one file a client opens follows the outcome. */}
                  {outcome.ok && !outcome.path && !outcome.stopped && outcome.editionId && captured && (
                    <span className="client-review-reveal">
                      <button
                        type="button"
                        className="btn btn-sm"
                        aria-disabled={anyBusy || undefined}
                        aria-label={`Save as one file: ${editionName(captured)}`}
                        onClick={(e) => void save(captured.editionId, e.currentTarget)}
                      >
                        Save as one file
                      </button>
                    </span>
                  )}
                  {outcome.path && (
                    <span className="client-review-reveal">
                      <button
                        type="button"
                        className="btn btn-sm"
                        aria-describedby={`${hintId}-path`}
                        onClick={() => void api.projects.reveal(outcome.path!)}
                      >
                        Show in folder
                      </button>
                    </span>
                  )}
                </div>
              </div>
            )}
            <div className="client-review-editions">
              <h4>Captured editions</h4>
              {editions === null ? (
                <p className="client-review-empty">Loading…</p>
              ) : editions.length === 0 ? (
                <p className="client-review-empty">No pages captured yet.</p>
              ) : (
                <ul>
                  {editions.map((m) => (
                    // The edition the outcome above is about.
                    <li key={m.editionId} className={outcome?.editionId === m.editionId ? 'is-latest' : undefined}>
                      <div className="grow">
                        <strong>
                          {m.round ? <span dir="auto">{m.round}</span> : <time dateTime={m.createdAt}>{madeAt(m.createdAt)}</time>}
                        </strong>
                        <Facts className="client-review-meta">
                          {m.round && <time dateTime={m.createdAt}>{madeAt(m.createdAt)}</time>}
                          {editionSummary(m)}
                        </Facts>
                        {m.note && (
                          <p className="client-review-note" dir="auto">
                            {m.note}
                          </p>
                        )}
                        <MissingPictures missing={reviewMissingPictures(m)} />
                      </div>
                      <button
                        type="button"
                        className="btn btn-sm"
                        aria-disabled={anyBusy || undefined}
                        aria-label={`Save as one file: ${editionName(m)}`}
                        onClick={(e) => void save(m.editionId, e.currentTarget)}
                      >
                        Save as one file
                      </button>
                      <Tooltip label="Delete edition" state={readOnly ? 'This project is read-only.' : undefined}>
                        <button
                          type="button"
                          className="icon-btn md"
                          aria-disabled={anyBusy || readOnly || undefined}
                          aria-label={`Delete edition: ${editionName(m)}`}
                          onClick={() => void remove(m)}
                        >
                          <Trash2 aria-hidden />
                        </button>
                      </Tooltip>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
