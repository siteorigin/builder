import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Check, Mail, Reply, Send, TriangleAlert } from 'lucide-react';
import { Disclosure, DisclosureMark, Segmented, Spinner } from '../components/ui';
import { publicUrl } from '@shared/public-url';
import {
  addressPieces,
  fillNote,
  formDestinationNote,
  formName,
  formRoute,
  formSendNote,
  publishedDestination,
  shortDestination,
  testDestination,
  untestedWhy,
  type FormMarked,
  type FormSend,
  type PracticeResult,
  type PreviewForm,
  type SiteAddress
} from '../lib/form-practice';
import { useStore } from '../store';
import { Tooltip } from '../components/Tooltip';

/**
 * The last send at a glance, in the panel's two words: a practice send, or a real test. They never look alike: a
 * practice send is neutral and marked with the reply glyph; a real test is boxed in its outcome's colour.
 */
function outcomeOf(send: FormSend): {
  lead: string;
  /** The lead on the folded line, which has no room for the rest. */ short?: string;
  tone: 'practice' | 'busy' | 'ok' | 'warn' | 'bad';
} {
  if (send.kind === 'practice') {
    if (send.result === 'sending') return { lead: 'Practice send', tone: 'busy' };
    return { lead: 'Practice send', short: `Practice: ${send.result === 'error' ? 'error' : 'success'} reply`, tone: 'practice' };
  }
  switch (send.result) {
    case 'sending':
      return { lead: 'Sending a real test', tone: 'busy' };
    case 'sent':
      return { lead: 'Real test accepted', tone: 'ok' };
    case 'refused':
      return { lead: 'Real test refused', tone: 'bad' };
    case 'unreadable':
      return { lead: 'Real test unconfirmed', tone: 'warn' };
    default:
      return { lead: 'Real test not sent', tone: 'warn' };
  }
}

/** An address in its own weight, broken for a narrow line only after its separators (lib/form-practice addressPieces). */
function Address({ text }: { text: string }) {
  return (
    <strong className="form-practice-dest">
      {addressPieces(text).map((piece, i) => (
        <Fragment key={i}>
          {i > 0 && <wbr />}
          {/* A piece too long for any line still breaks where it must. */}
          <span className={piece.length <= 32 ? 'nowrap' : undefined}>{piece}</span>
        </Fragment>
      ))}
    </strong>
  );
}

/**
 * Shows a form of the page there: brought into view and ringed for a moment with its name (#6852). Words inside a line,
 * as Show on page is said across the app (Alt text), with the form's name for a screen reader.
 */
function ShowOnPage({
  form,
  name,
  onMark
}: {
  form: PreviewForm;
  name: string;
  onMark: (id: string | null, how?: { show?: boolean; locate?: string }) => void;
}) {
  return (
    <button
      type="button"
      className="link-btn form-practice-show"
      aria-label={`Show on page, ${name}`}
      onClick={() => onMark(form.id, { show: true, locate: name })}
    >
      Show on page
    </button>
  );
}

function OutcomeGlyph({ tone }: { tone: ReturnType<typeof outcomeOf>['tone'] }) {
  if (tone === 'busy') return <Spinner decorative />;
  if (tone === 'ok') return <Check aria-hidden="true" />;
  if (tone === 'practice') return <Reply aria-hidden="true" />;
  return <TriangleAlert aria-hidden="true" />;
}

/**
 * Forms in Preview (issue #193): says before anything is sent that sends are practice, lets the author choose the
 * reply a practice send gets, says what each send did, and offers one real test message after a confirmation that
 * names where it goes. It folds down to one line so the page it describes gets its foot back.
 *
 * The confirmation is tied to the page (#6852): the form a real test would send from is ringed there, with a tag that
 * says so, and brought into view when it is chosen, while the confirmation says what that form holds now and where its
 * answers go. A form named in the forms list, or in a result on a page with several, can be shown on the page too.
 */
export function FormPractice({
  forms,
  practice,
  onPractice,
  last,
  liveBusy,
  onLiveTest,
  folded,
  onFold,
  maxHeight,
  previewOrigin,
  sentNote,
  marked,
  onMark,
  aside
}: {
  forms: PreviewForm[];
  practice: PracticeResult;
  onPractice: (result: PracticeResult) => void;
  /** The last send the page reported. */
  last: FormSend | null;
  /** A real test is on its way. */
  liveBusy: boolean;
  onLiveTest: (form: PreviewForm) => void;
  /** Folded to its title line and the last result's lead. Kept by the canvas, so it survives a change of page. */
  folded: boolean;
  onFold: (folded: boolean) => void;
  /** The most height the panel can take and leave the page clear; past it the panel scrolls. */
  maxHeight: number;
  /** The preview server's origin, whose port changes every run: an address there is one of the site's own. */
  previewOrigin: string | null;
  /** What leaves the page, after the title (practiceSentNote). */
  sentNote: string;
  /** What the page says about the form it rings for the real test: what it holds, and whether it is in view. */
  marked: FormMarked | null;
  /** Ring a form on the page: the real test's (null takes it away), or, with `locate`, one the author asked to see. */
  onMark: (id: string | null, how?: { show?: boolean; locate?: string }) => void;
  /** A practice send made on the page while a real test is on its way, said beside that test's status. */
  aside: FormSend | null;
}) {
  const live = forms.filter((f) => f.live);
  /** The published site's address, which a form posting to one of the site's own endpoints sends under once published. */
  const base = useStore((s) => (s.snapshot ? (publicUrl(s.snapshot.state.site) ?? '') : ''));
  const site: SiteAddress = { origin: previewOrigin, base };
  /** The form a real test is being confirmed for; '' while the author has yet to choose one of several. */
  const [confirming, setConfirming] = useState<string | null>(null);
  /** The last send when the confirmation opened: a newer one (a practice send made on the page meanwhile) is shown. */
  const [lastAtOpen, setLastAtOpen] = useState<FormSend | null>(null);
  /** The forms list stays as the author left it across a confirmation, which takes its place for a moment. */
  const [listOpen, setListOpen] = useState(false);
  const target = live.find((f) => f.id === confirming) ?? null;
  const open = !folded && (confirming === '' ? live.length > 1 : !!target);
  /** The form a confirmed real test went from, ringed on the page until its result is in. */
  const [sendingFrom, setSendingFrom] = useState<string | null>(null);
  /** The form ringed on the page for the real test: the one being confirmed, or the one whose test is on its way. */
  const testing = open ? (target?.id ?? null) : liveBusy ? sendingFrom : null;
  // Brought into view when it is chosen, and left where the author scrolls it after that. Taken off the page when the
  // confirmation closes, unless its test is on its way, and once its result is in.
  const ringed = useRef<string | null>(null);
  useEffect(() => {
    if (testing === ringed.current) return;
    ringed.current = testing;
    onMark(testing, { show: !!testing && open });
  }, [testing]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => void (ringed.current && onMark(null)), []); // eslint-disable-line react-hooks/exhaustive-deps
  /** What the page last said about the chosen form: null while it is still being asked. */
  const report = target && marked?.id === target.id ? marked : null;
  /** The chosen form's answers, once the page has found it showing. */
  const fill = report && !report.gone && report.shown ? report : null;
  /** The chosen form's answers in words: what it holds, or why the page cannot say. `short` when it would not send. */
  const answers = !report
    ? { text: 'Checking the form…', short: false, pending: true }
    : report.gone
      ? { text: 'Not on the page now, so nothing can be sent from it.', short: true, pending: false }
      : !report.shown
        ? { text: 'Hidden on the page now. Open it there, or change the width, to check its answers.', short: true, pending: false }
        : { ...fillNote(report), pending: false };
  /** A real test is sent only from a form the page has found showing, so the author sees what they agree to send. */
  const sendable = !!fill;
  // A confirmation names one form with the settings it had: once they change, it no longer stands.
  useEffect(() => {
    if (confirming !== null && !open) setConfirming(null);
  }, [confirming, open]);
  // Focus goes to the first thing to decide when the confirmation opens (the form to test, when there are several;
  // Cancel otherwise), and back to the button that opened it when it closes, unless the author has moved on (into
  // the page, say) by then.
  const panel = useRef<HTMLElement>(null);
  const liveButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const chooser = useRef<HTMLSelectElement>(null);
  const foldButton = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  useEffect(() => {
    const here = !document.activeElement || document.activeElement === document.body || !!panel.current?.contains(document.activeElement);
    if (open && !wasConfirming.current) (chooser.current ?? cancelButton.current)?.focus();
    else if (!open && wasConfirming.current && here) (liveButton.current ?? foldButton.current)?.focus();
    wasConfirming.current = open;
  }, [open]);
  // A new report lights the result up for a moment (the folded line's lead, when folded), so a second send that reads
  // like the first still shows it landed. A real test's box rings in its own tone; a practice send is washed in.
  const outcomeBox = useRef<HTMLDivElement>(null);
  const outcomeId = useId();
  const foldedLead = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = folded ? foldedLead.current : outcomeBox.current;
    if (!last || !el || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const frames =
      last.kind === 'live' && !folded
        ? [{ boxShadow: '0 0 0 3px color-mix(in srgb, var(--tone) 30%, transparent)' }, { boxShadow: '0 0 0 3px transparent' }]
        : [{ backgroundColor: 'var(--active)' }, { backgroundColor: 'transparent' }];
    el.animate(frames, { duration: 800, easing: 'ease-out' });
  }, [last]); // eslint-disable-line react-hooks/exhaustive-deps
  const titleId = useId();
  const bodyId = useId();
  const choiceLabel = useId();
  const choose = useId();
  const confirmText = useId();
  const factsId = useId();
  const outcome = last ? outcomeOf(last) : null;
  /** A form's name for choosing it: forms that would read the same are told apart by their order on the page. */
  const occurrence = (form: PreviewForm) => {
    const same = forms.filter((f) => formName(f) === formName(form));
    return same.length > 1 ? `${same.indexOf(form) + 1} of ${same.length}` : '';
  };
  const choiceName = (form: PreviewForm) => (occurrence(form) ? `${formName(form)} (${occurrence(form)})` : formName(form));
  const only = forms.length === 1 ? forms[0] : null;
  /** The form the author last practiced, named so in the chooser: the one whose answers they just saw answered. */
  const lastPracticed = last?.kind === 'practice' ? last.id : null;
  const optionName = (form: PreviewForm) => (form.id === lastPracticed ? `${choiceName(form)} (just practiced)` : choiceName(form));
  /** The confirmation names the form when the page has more than one, or it has a name of its own. */
  const named = live.length > 1 || forms.length > 1 || !!target?.label;
  // A form chosen to test is said once, with what it holds and where it goes, when the page first reports on it; typing
  // into it afterwards changes the line on screen without saying it again.
  // Cleared when the confirmation closes, so the next one starts silent and says its own form.
  const [chosenSaid, setChosenSaid] = useState('');
  const saidFor = useRef<string | null>(null);
  useEffect(() => {
    if (!target) {
      saidFor.current = null;
      setChosenSaid('');
      return;
    }
    // Said again when the page finds it gone, hidden or back, never for typing in it.
    const state = !report ? '' : `${target.id}:${report.gone ? 'gone' : report.shown ? 'shown' : 'hidden'}`;
    if (!state || saidFor.current === state) return;
    saidFor.current = state;
    const name = named ? `${choiceName(target)}. ` : '';
    setChosenSaid(`${name}Answers: ${answers.text} Sends to ${testDestination(target.destination, site)}.`);
  }, [target?.id, report]); // eslint-disable-line react-hooks/exhaustive-deps
  // Show on page beside the chosen form is there only while the form's tag is out of view: it takes no room from the
  // chooser's names otherwise. Once the form shows again it goes, and focus moves on to the chooser, or Cancel, before
  // the browser would drop it to the page.
  const findButton = useRef<HTMLButtonElement>(null);
  const findIdle = !fill || fill.inView;
  // A form with no name of its own, alone on the page, gets its row only while it is out of view, for the way back.
  const namesForm = named || !findIdle;
  // Whether it held focus when it went: a lone unnamed form's row goes with it, taking the button out of the page.
  const findFocused = useRef(false);
  useLayoutEffect(() => {
    const held = document.activeElement === findButton.current || (findFocused.current && !panel.current?.contains(document.activeElement));
    if (findIdle && held) (chooser.current ?? cancelButton.current)?.focus();
    if (findIdle) findFocused.current = false;
  }, [findIdle]);
  const sentFrom = last ? forms.find((f) => f.id === last.id) : undefined;
  const asideFrom = aside ? forms.find((f) => f.id === aside.id) : undefined;
  // With one form, a result takes the published address's line rather than adding one, so a send does not move the
  // page (and the form's own reply under its button) up out of view. A real test's result says where it went; a
  // practice send's never left. Only a form with an address of its own swaps, since the confirmation names it again:
  // results that name no address, the warning that a form is not connected, and the pointer to testing a Netlify
  // form on Netlify all keep their line.
  const practiced = !!only && only.service === 'endpoint' && last?.kind === 'practice';
  const repeated =
    practiced ||
    (!!only &&
      only.service === 'endpoint' &&
      last?.kind === 'live' &&
      last.id === only.id &&
      ['sending', 'sent', 'refused', 'unreadable'].includes(last.result) &&
      shortDestination(last.destination || only.destination) === shortDestination(only.destination));
  return (
    <section
      ref={panel}
      className="form-practice"
      data-folded={folded || undefined}
      style={{ maxHeight }}
      aria-labelledby={titleId}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return;
        // Escape backs out of the confirmation from anywhere in the panel, and only out of it, not the editor's
        // selection as well.
        e.stopPropagation();
        setConfirming(null);
      }}
    >
      <div className="form-practice-head">
        <Mail aria-hidden="true" />
        <p className="form-practice-title" id={titleId}>
          <strong>Form sends are practice in Preview.</strong>
          {!folded && <> {sentNote}</>}
        </p>
        {folded && outcome && (
          <span ref={foldedLead} className="form-practice-lead" data-tone={outcome.tone} data-kind={last?.kind} aria-hidden="true">
            <OutcomeGlyph tone={outcome.tone} />
            {outcome.short ?? outcome.lead}
          </span>
        )}
        <Tooltip label={folded ? 'Show form practice' : 'Hide form practice'}>
          <button
            ref={foldButton}
            type="button"
            className="icon-btn form-practice-fold"
            aria-expanded={!folded}
            aria-controls={bodyId}
            aria-label={folded ? 'Show form practice' : 'Hide form practice'}
            onClick={() => {
              setConfirming(null);
              onFold(!folded);
            }}
          >
            <DisclosureMark />
          </button>
        </Tooltip>
      </div>
      {/* Stays mounted so sends are announced, folded or not. While a confirmation is open the last result steps out
          of view: it is not about the send being decided. A practice send made on the page while it is open shows
          above it, so what the page just did is said. On a page with several forms, the form a result is about can be
          shown on the page from it; the button sits outside the announcement. */}
      {/* A practice send made while a real test was going out: said above the test's status, never in its place.
          Mounted from the start, empty, so what it comes to say is announced. */}
      <div className={`form-practice-aside${(open && last === lastAtOpen) || folded ? ' sr-only' : ''}`} role="status">
        {aside && (
          <div className="form-practice-outcome" data-kind="practice" data-tone={outcomeOf(aside).tone}>
            <p className="form-practice-lead">
              <OutcomeGlyph tone={outcomeOf(aside).tone} />
              {outcomeOf(aside).lead}
            </p>{' '}
            <p className="form-practice-result">
              {formSendNote(aside, asideFrom, asideFrom && forms.length > 1 ? choiceName(asideFrom) : undefined, site, true)}
            </p>
          </div>
        )}
      </div>
      <div
        ref={outcomeBox}
        className={`form-practice-outcome${(open && last === lastAtOpen) || folded ? ' sr-only' : ''}`}
        data-tone={outcome?.tone}
        data-kind={last?.kind}
      >
        <div className="form-practice-said" id={outcomeId} role="status">
          {outcome && last && (
            <>
              <p className="form-practice-lead">
                <OutcomeGlyph tone={outcome.tone} />
                {outcome.lead}
              </p>
              <p className="form-practice-result">
                {formSendNote(last, sentFrom, sentFrom && forms.length > 1 ? choiceName(sentFrom) : undefined, site)}
              </p>
            </>
          )}
        </div>
        {/* Left out while the forms list is open: the same link is on its row, just below. */}
        {!open && !folded && !listOpen && last && sentFrom && forms.length > 1 && (
          <>
            {' '}
            <ShowOnPage form={sentFrom} name={choiceName(sentFrom)} onMark={onMark} />
          </>
        )}
      </div>
      <div className="form-practice-body" id={bodyId} hidden={folded}>
        {!open &&
          !repeated &&
          (only ? (
            <p className="form-practice-where">
              {only.service === 'endpoint' ? (
                <>
                  When published, this form sends to <Address text={publishedDestination(only.destination, site)} />.
                </>
              ) : (
                formDestinationNote(only, site)
              )}
            </p>
          ) : (
            <Disclosure
              className="form-practice-forms"
              open={listOpen}
              onToggle={(e) => setListOpen(e.currentTarget.open)}
              summary={`Where the ${forms.length} forms send when published`}
            >
              <ul>
                {forms.map((f) => {
                  const route = formRoute(f, site);
                  return (
                    <li key={f.id}>
                      <span className="form-practice-list-name">
                        <span>{choiceName(f)}</span> <ShowOnPage form={f} name={choiceName(f)} onMark={onMark} />
                      </span>
                      <span className="form-practice-list-route">{route.address ? <Address text={route.address} /> : route.text}</span>
                    </li>
                  );
                })}
              </ul>
            </Disclosure>
          ))}
        {!open ? (
          <div className="form-practice-row">
            <div className="form-practice-choice">
              <span className="form-practice-label" id={choiceLabel}>
                Next practice reply
              </span>
              <Segmented
                radio
                labelledBy={choiceLabel}
                value={practice}
                onChange={onPractice}
                options={[
                  { value: 'success', label: 'Success' },
                  { value: 'error', label: 'Error' }
                ]}
              />
            </div>
            {live.length > 0 && (
              // Not disabled while a test is on its way, so focus can stay on it after the confirmation closes.
              <button
                ref={liveButton}
                type="button"
                className="btn btn-sm form-practice-live"
                aria-disabled={liveBusy || undefined}
                aria-describedby={liveBusy ? outcomeId : undefined}
                onClick={() => {
                  if (liveBusy) return;
                  setLastAtOpen(last);
                  setConfirming(live.length > 1 ? '' : live[0].id);
                }}
              >
                <Send aria-hidden="true" /> Send a real test…
              </button>
            )}
          </div>
        ) : (
          <div className="form-practice-confirm" role="group" aria-labelledby={confirmText} aria-describedby={factsId}>
            <p className="form-practice-ask" id={confirmText}>
              <TriangleAlert aria-hidden="true" />
              <strong>Send one real test message?</strong>
            </p>
            {/* What a real test sends, from which form on the page, and to where: the form is ringed on the page too. */}
            <dl className="form-practice-facts" id={factsId}>
              {namesForm && (
                <div>
                  <dt>{live.length > 1 ? <label htmlFor={choose}>Form to test</label> : 'Form to test'}</dt>
                  <dd className="form-practice-from">
                    {live.length > 1 ? (
                      <select
                        ref={chooser}
                        id={choose}
                        className="select sm"
                        value={confirming ?? ''}
                        onChange={(e) => setConfirming(e.target.value)}
                      >
                        <option value="" disabled>
                          Choose a form…
                        </option>
                        {live.map((f) => (
                          <option key={f.id} value={f.id}>
                            {optionName(f)}
                          </option>
                        ))}
                        {/* The forms a real test cannot use, so none seems lost, each with why. */}
                        {forms
                          .filter((f) => !f.live)
                          .map((f) => (
                            <option key={f.id} value={f.id} disabled>
                              {`${choiceName(f)} (${untestedWhy(f)})`}
                            </option>
                          ))}
                      </select>
                    ) : (
                      target && <strong>{choiceName(target)}</strong>
                    )}
                    {target && (
                      <button
                        ref={findButton}
                        type="button"
                        className="link-btn form-practice-show"
                        hidden={findIdle}
                        onFocus={() => (findFocused.current = true)}
                        onBlur={() => (findFocused.current = false)}
                        aria-label={`Show on page, ${choiceName(target)}`}
                        onClick={() => onMark(target.id, { show: true })}
                      >
                        Show on page
                      </button>
                    )}
                  </dd>
                </div>
              )}
              {/* Until a form is chosen there is nothing to say of its answers or its address. */}
              {target && (
                <>
                  <div>
                    <dt>Answers</dt>
                    <dd className="form-practice-fill" data-short={answers.short || undefined} data-pending={answers.pending || undefined}>
                      {answers.short && <TriangleAlert aria-hidden="true" />}
                      <span>{answers.text}</span>
                    </dd>
                  </div>
                  <div>
                    <dt>Sends to</dt>
                    <dd>
                      <Address text={testDestination(target.destination, site)} />
                    </dd>
                  </div>
                </>
              )}
            </dl>
            <p className="sr-only" role="status">
              {chosenSaid}
            </p>
            {/* Cancel first, as in the app's confirmation dialogs. */}
            <div className="form-practice-actions">
              <button ref={cancelButton} type="button" className="btn btn-sm" onClick={() => setConfirming(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                aria-disabled={!sendable || undefined}
                aria-describedby={factsId}
                onClick={() => {
                  if (!target || !sendable) return;
                  setSendingFrom(target.id);
                  setConfirming(null);
                  onLiveTest(target);
                }}
              >
                <Send aria-hidden="true" /> Send one real test message
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
