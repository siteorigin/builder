import { useContext, useId, useRef, useState, type ReactNode } from 'react';
import { type ChatCheck } from '@shared/api';
import {
  ArrowRightLeft,
  Check,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  CircleHelp,
  Columns2,
  ExternalLink,
  History,
  KeyRound,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Settings2,
  TriangleAlert
} from 'lucide-react';
import { type ChatMessage } from '@shared/api';
import { api, getState, setState, setViewport, toast, useStore } from '../../store';
import { selectPage } from '../../lib/actions';
import { comparable, openComparison } from '../../lib/theme-rebuild';
import { branchReadNote } from '../../lib/canvas-branch';
import { SWITCH_LABEL, openSwitch, placementRef } from '../../lib/switch-placements';
import { instancesOf } from '@engine/tree';
import { isRemoteShell } from '../../lib/remote-session';
import { turnRecipient } from '../../lib/chatRecipient';
import { type TurnModel } from '@shared/turn-model';
import { storedGeneratedFiles } from '@shared/chat-downloads';
import {
  canOpen,
  changeText,
  checkGroups,
  checkPlace,
  ownChanges as turnOwnChanges,
  storedLocations,
  picturedEntryId,
  reviewNote,
  standingNote,
  undoDropped
} from '../../lib/result';
import { summaryNow, turnState } from '@shared/turns';
import { PROVIDER_BILLING_URLS } from '@shared/links';
import { TurnPictures } from '../../components/TurnPictures';
import { Tooltip } from '../../components/Tooltip';
import { CopyText } from '../../components/CopyText';
import { Facts } from '../../components/ui';
import { summaryOf, outcome, TokenCount } from './turn';
import { putRequestBack } from './putBack';
import { useFindOpens, useRevealOnOpen } from './layout';
import { plainMarkdown } from './transcript';
import { Md } from './Markdown';
import { Locations, openChange } from './Locations';
import { AnswerSources } from './AnswerSources';
import { GeneratedFiles } from './GeneratedFiles';
import { Steps, HandledBy, DeveloperModeOffer, SaveReviewSheet, shownDetail } from './TurnParts';
import { TurnChanges } from './TurnChanges';
import { ForkFromHere, TurnForkContext } from './TurnFork';
import { DesignDirections } from './DesignDirections';

export function ResultCard({
  m,
  recipient,
  undoable: newest,
  reviewEntry: reviewStep,
  latest,
  canCompose,
  onUndo,
  onReview,
  onContinue,
  onRetry,
  continueNote,
  continueReach,
  children
}: {
  m: ChatMessage;
  /** The model the turn went to, said in its steps when it is not said under the turn. */
  recipient?: TurnModel | null;
  undoable: boolean;
  reviewEntry?: string;
  latest: boolean;
  canCompose: boolean;
  onUndo: (runId: string) => void;
  /** Open History at the turn's step to review it: of its changes `items` only, when given (#4549). */
  onReview: (entryId: string, items?: string[]) => void;
  onContinue?: () => void;
  onRetry?: () => void;
  /** The note Continue and Resend now are read with: what goes with them, when that is news to the model. */
  continueNote?: string;
  /** How Continue carries on ("carries on across the whole site"), said beside it when the request reaches further than the composer does now. */
  continueReach?: string;
  children?: ReactNode;
}) {
  const history = useStore((s) => s.snapshot?.history);
  const workspaceKey = useStore((s) => s.snapshot?.workspaceKey);
  const owner = useStore((s) => s.snapshot?.designOwner);
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const chat = useStore((s) => s.conversation?.id);
  const forks = useContext(TurnForkContext);
  // A copied reply has the original run ID. Its diff is still useful here, but only the chat that made
  // the change can take it back, and only while its design is on the canvas.
  const entry = history?.entries.find((e) => e.source === 'ai' && !!m.runId && e.runId === m.runId);
  const entryId = entry?.id;
  const elsewhere = entry?.branch && (entry.branch !== chat || entry.branch !== owner) ? entry.branch : undefined;
  const reading = useStore((s) => (elsewhere ? branchReadNote(s.snapshot) : null));
  const original = elsewhere && forks?.source?.(elsewhere);
  const undoable = newest && !elsewhere && !readOnly;
  const reviewEntry = elsewhere ? undefined : reviewStep;
  // The turn as it was said, and where its change stands now: History's to say, however it was undone or redone.
  const turn = turnState(m, history)!;
  /** The turn's History step, when it changed components in place: they are pictured before and after it (#3477). */
  const pictured = picturedEntryId(m, history);
  const r = turn.result;
  const devMode = useStore((s) => !!s.settings?.developerMode);
  const [opened, setOpen] = useState(false);
  const stepsId = useId();
  const stepsToggle = useRef<HTMLButtonElement>(null);
  useRevealOnOpen(opened, stepsToggle);
  /** Project history holds the turn's change as undone now, from chat, the toolbar or History alike (issue 276). */
  const reverted = turn.standing === 'undone';
  // Make it my own (#3478): the design the turn kept, shown beside the original while both are still here.
  const rebuilt =
    !reverted && r.rebuilt && typeof r.rebuilt.from === 'string' && typeof r.rebuilt.definitionId === 'string' ? r.rebuilt : null;
  const canCompare = useStore((s) => !!rebuilt && !!s.snapshot && comparable(s.snapshot.state, rebuilt.from, rebuilt.definitionId));
  // Its placements switch to the design from here (#3479), while the original is placed anywhere, the one the request
  // was asked from first: read from the request, and carried into the comparison too.
  // Not for a live session's guest, whose grant may not reach every placement and who can't undo the host's history.
  const canSwitch = useStore(
    (s) =>
      canCompare &&
      !!rebuilt &&
      !!s.snapshot &&
      !s.snapshot.readOnly &&
      !isRemoteShell(s) &&
      instancesOf(s.snapshot.state, rebuilt.from).length > 0
  );
  const startOf = () => {
    const conv = getState().conversation;
    const request = conv?.messages[conv.messages.findIndex((x) => x.id === m.id) - 1];
    const asked =
      rebuilt && request?.context?.task === 'rebuild' && request.context.rebuild?.definitionId === rebuilt.from
        ? request.context.rebuild
        : undefined;
    return placementRef(asked?.placement);
  };
  const switchFrom = () => rebuilt && openSwitch(rebuilt.from, rebuilt.definitionId, startOf());
  const resultText = summaryOf({ ...r, summary: summaryNow(turn) });
  // Only the conversation's latest turn is ever continued, so only it is told how. What Undo keeps once later changes
  // came after it is said too, beside the way to review it (issue 164).
  const note = standingNote(m, history, latest) ?? (elsewhere || readOnly ? undefined : reviewNote(m, history, latest, !!reviewEntry));
  const reviewId = useId();
  const head = outcome(r);
  const steps = m.activities ?? [];
  const stopped = r.status === 'cancelled';
  /** The run's own changes were rolled back as it ended. */
  const failedOrStopped = r.status === 'failed' || r.status === 'cancelled';
  // A turn undone from project history keeps its record, with its changes listed as undone.
  const undone = failedOrStopped || reverted;
  /** The turn's own changes: a History step it took for the author (#2012) stays in History when they are undone. */
  const ownChanges = turnOwnChanges(r.changes);
  // Only the latest turn asks for a repair: once a later request has gone through, the setup it named works again.
  const repair = latest ? r.repair : undefined;
  // A rejected key, or an account with no credit, is the failed turn's provider's, whatever is chosen now.
  const failedProvider = turnRecipient(m)?.provider;
  const billingUrl =
    repair === 'billing' && (failedProvider === 'openai' || failedProvider === 'anthropic')
      ? PROVIDER_BILLING_URLS[failedProvider]
      : undefined;
  const openAiSettings = () =>
    setState({ modal: { kind: 'settings', tab: 'ai', ...(failedProvider ? { provider: failedProvider } : {}) } });
  // Grouped as the card shows them (#6772): what is still to do, what needs a look, and the checks that passed.
  const groups = checkGroups(r);
  const left = groups.left.map((c) => c.text);
  const stops = groups.stops.map((c) => c.text);
  const issues = groups.attention.filter((c) => c.status === 'issue').map((c) => c.text);
  const unverified = groups.attention.filter((c) => c.status === 'unverified').map((c) => c.text);
  const passes = groups.passes.map((c) => c.text);
  const continueId = useId();
  /** The card's actions row: Continue, and the turn's change list puts Undo all (and Keep all) beside it. */
  const [actionsSlot, setActionsSlot] = useState<HTMLSpanElement | null>(null);
  const locations = storedLocations(r.locations);
  /** The client review edition the turn captured (#1984), offered to be saved however its changes ended. */
  const edition = typeof r.reviewEdition?.editionId === 'string' ? r.reviewEdition.editionId : null;
  /** The files the turn made (#1926): kept however its changes ended, so offered whatever became of them. */
  const files = storedGeneratedFiles(r.files);
  /** The turn's own History step, while History holds it: its changes are listed from it, each to open and undo (#4549). */
  const rowsShown = !!entryId && !!workspaceKey && !!m.runId && r.canUndo && !undone;
  // A turn that could be undone whose History step has aged out keeps its changes listed, and says its way back went.
  const lostUndo = !rowsShown && !undone && undoDropped(m, history);
  const [reportOpened, setShowReport] = useState(false);
  const reportToggle = useRef<HTMLButtonElement>(null);
  const reportId = useId();
  // The report opens under its toggle, in the card's body, with what follows it there.
  useRevealOnOpen(reportOpened, reportToggle, (t) => t.parentElement);
  // Find in the transcript opens the steps, and an undone turn's report, while they hold what it looks for (#4541).
  const stepsFound = useFindOpens(() => [
    ...steps.flatMap((a) => [a.label, shownDetail(a, r.status === 'failed', stopped)]),
    ...issues,
    ...unverified,
    ...passes
  ]);
  const reportFound = useFindOpens(() =>
    reverted
      ? [
          resultText,
          plainMarkdown(resultText),
          ...issues,
          ...unverified,
          ...locations.flatMap((l) => l.path),
          ...r.changes.map((c) => changeText(c).label)
        ]
      : []
  );
  const open = opened || stepsFound;
  const showReport = reportOpened || reportFound;
  // What the final checks found, said beside the outcome so a finished turn never reads cleaner than it was.
  // Once project history holds a turn as undone, that is its outcome; what it reported stays below as its record. Its
  // check counts are left off the header, since they describe changes that are no longer there.
  const variations = Array.isArray(r.variationIds) && r.variationIds.length ? r.variationIds : null;
  const compare = variations && forks?.comparison?.(m.id, variations);
  const shown = reverted
    ? { icon: <RotateCcw />, label: 'Changes undone' }
    : variations
      ? { icon: <Columns2 />, label: 'Design variations' }
      : head;
  const qualifiers = (
    reverted
      ? []
      : [
          issues.length ? { key: 'issue', text: `${issues.length} ${issues.length === 1 ? 'issue' : 'issues'}` } : null,
          unverified.length ? { key: 'unverified', text: `${unverified.length} not checked` } : null
        ]
  ).filter((q): q is { key: string; text: string } => !!q);
  // An older turn that went cleanly and offers nothing to do steps back, so a long thread scans faster: its routine
  // passed checks move into its steps.
  const settled =
    !latest &&
    !reverted &&
    (r.status === 'completed' || r.status === 'no-changes') &&
    !r.incomplete &&
    !issues.length &&
    !unverified.length &&
    !undoable &&
    !onContinue;
  // An older stopped or undone turn is history too: it keeps its retry, on the same quiet card.
  const quiet = settled || (!latest && ((failedOrStopped && !repair) || reverted));
  // Passed checks are routine: they are counted on the card's last row and listed with its steps. When any check found
  // an issue or could not run, the row counts that exception instead, so a mixed result never reads as a clean pass
  // once its header has scrolled away; the passes are still listed under it.
  const exceptions = issues.length + unverified.length > 0;
  // What is still to do and what needs a look are listed in the card's body, under its outcome (#6772), so the steps
  // count and list only the checks that passed; an undone turn's report, folded away, leaves them all to its steps.
  const inBody = !reverted || showReport;
  const exceptionsBelow = exceptions && !inBody;
  const checksText = exceptionsBelow
    ? [
        issues.length ? `${issues.length} ${issues.length === 1 ? 'issue' : 'issues'}` : '',
        unverified.length ? `${unverified.length} not checked` : ''
      ]
        .filter(Boolean)
        .join(', ')
    : passes.length
      ? // Beside the body's issues the count says its checks passed, so it is never read as all of them (#6772).
        exceptions
        ? `${passes.length}`
        : `${passes.length} ${passes.length === 1 ? 'check' : 'checks'}`
      : '';
  const passed = !exceptionsBelow && passes.length > 0;
  const stepsText = steps.length ? `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}` : '';
  const checkCount = (exceptionsBelow ? issues.length + unverified.length : 0) + passes.length;
  // A failed, stopped or undone turn can be tried again from its original request, while there is a composer to write in.
  // Not beside Open billing: rewording the request cannot add credit, and Resend now sends it once there is some.
  // An edit the AI reported but never applied is recorded as no changes with an issue. Give it a way back to
  // the draft too, without offering another request on a clean inspection or a read-only answer.
  const unapplied = r.status === 'no-changes' && !r.ask && !r.needs && !m.guest && issues.length > 0;
  const retryable = (failedOrStopped || reverted || unapplied) && canCompose && !billingUrl;
  const retry = () => putRequestBack(m);
  // Copy is for what the AI wrote: not the app's own words for a request stopped before it said anything, and not an
  // undone turn's report until it is opened.
  const stockStop = r.status === 'cancelled' && /^stopped\.?$/i.test(r.summary.trim());
  const copyable = !!resultText.trim() && !stockStop && (!reverted || showReport);
  // Every settled turn offers Fork from here at its foot (#5173), once the chat offers forking at all.
  const forkable = !!forks && !m.guest;
  // An older card whose only way on is to try again keeps that on its last row, quietly, rather than a footer of its own.
  // Undo all is in the list of the turn's changes, while it is shown (#4549).
  const footUndo = r.canUndo && undoable && !rowsShown;
  const inlineRetry = quiet && retryable && !footUndo && !reviewEntry && !repair && !onContinue && !onRetry && !edition;
  const editRequest = retryable && (
    <Tooltip label="Edit and try again" state="Review the original request before sending">
      <button className={inlineRetry ? 'btn btn-sm btn-ghost turn-retry' : 'btn btn-sm'} onClick={() => void retry()}>
        <Pencil /> Edit and try again
      </button>
    </Tooltip>
  );
  // What the turn reported: its summary, what is left and needs a look, and its changes.
  const report = (
    <>
      <div className="result-summary">
        <Md text={resultText} />
      </div>
      {compare && (
        <button type="button" className="link-btn" onClick={compare}>
          Compare these variations
        </button>
      )}
      {!reverted && note && (
        <p id={reviewId} className="result-standing">
          {note}
        </p>
      )}
      {locations.length > 0 && <Locations list={locations} />}
      <AnswerSources m={m} reverted={reverted} />
      <DesignDirections m={m} />
      {/* What is still to do, then what needs a look, before the list of changes (#6772): each in its own words,
                not left to the summary. */}
      {/* A task left is listed as one; the limit a run stopped at says why the rest is not done, under them, or on
                its own when the run can't say what the rest is. */}
      {left.length > 0 && (
        <div className="result-section">
          <span className="result-label" aria-hidden="true">
            Not finished
          </span>
          <ul className="checks remaining" aria-label="Not finished">
            {left.map((v, i) => (
              <li key={`l${i}`} className="remaining">
                <CircleDashed aria-hidden="true" />
                <span>{v}</span>
              </li>
            ))}
          </ul>
          {stops.map((v, i) => (
            <p key={`s${i}`} className="result-hint">
              {v}
            </p>
          ))}
        </div>
      )}
      {!left.length && stops.length > 0 && (
        <div className="result-section">
          <span className="result-label" aria-hidden="true">
            Why it stopped
          </span>
          <ul className="checks remaining" aria-label="Why it stopped">
            {stops.map((v, i) => (
              <li key={`s${i}`} className="remaining">
                <CircleDashed aria-hidden="true" />
                <span>{v}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {groups.attention.length > 0 && <NeedsLook checks={groups.attention} />}
      {rowsShown ? (
        <TurnChanges
          runId={m.runId!}
          entryId={entryId!}
          workspaceKey={workspaceKey!}
          changes={r.changes}
          conflicted={r.status === 'conflicted'}
          latest={undoable}
          sourceNote={
            elsewhere &&
            (original ? (
              <>
                {reading ? 'These changes are from another chat.' : 'To undo, switch to the original design.'}{' '}
                <Tooltip
                  label="Open original chat"
                  state={
                    reading ? `Read “${original.title}” without switching designs.` : `Switch to “${original.title}” to review its changes.`
                  }
                >
                  <button className="link-btn" type="button" onClick={original.open}>
                    Open original chat
                  </button>
                </Tooltip>
              </>
            ) : elsewhere === chat ? (
              reading ? (
                'The canvas is showing a different design.'
              ) : (
                'To undo, put this conversation’s design on the canvas first.'
              )
            ) : (
              'These changes belong to another conversation.'
            ))
          }
          onUndoTurn={() => onUndo(m.runId!)}
          onReview={onReview}
          actionsSlot={actionsSlot}
        />
      ) : (
        r.changes.length > 0 &&
        !reverted &&
        (undone && ownChanges.length > 0 ? (
          <div className="result-section">
            <span className="result-label">Undone</span>
            <ul aria-label="Changes that were undone">
              {ownChanges.map((c, i) => (
                <li key={i} className="faint">
                  {changeText(c).label}
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="result-section">
            {/* A conflicted turn kept its changes for the author: they are what to review, so they are labelled that way.
                Every other list is labelled too, so a change that can't be opened still reads as one, not as prose. */}
            <span className="result-label">{r.status === 'conflicted' ? 'Changes kept' : 'Changes'}</span>
            <ul className="changes" aria-label={r.status === 'conflicted' ? 'Changes kept for your review' : 'Changes'}>
              {r.changes.map((c, i) => {
                const { label, operations } = changeText(c);
                return (
                  <li key={i}>
                    {/* A change that can be shown is a row that goes there, marked with the way; one that can't is its words. */}
                    {canOpen(c) ? (
                      <button className="change-link" onClick={() => openChange(c)}>
                        <span className="change-label">{label}</span>
                        <ChevronRight className="change-go" aria-hidden="true" />
                      </button>
                    ) : (
                      <span className="change-label">{label}</span>
                    )}
                    {/* Technical detail: the operations behind the change, for people working on the site's code. */}
                    {devMode && operations.length > 0 && (
                      <code className="change-ops">
                        <span className="sr-only">Operations: </span>
                        {operations.join(', ')}
                      </code>
                    )}
                  </li>
                );
              })}
            </ul>
            {lostUndo && !note && (
              <p className="result-hint" data-undo-dropped>
                History no longer holds these changes, so they can’t be undone from here.
              </p>
            )}
            {/* Kept changes with no History entry to review them in are reviewed where they are. Without an undo
                      of their own, the card says so beside them, so nothing promises a way back that isn't there. */}
            {r.status === 'conflicted' && !reviewEntry && (!r.canUndo || r.changes.some(canOpen)) && (
              <p className="result-hint">
                {[
                  r.canUndo ? '' : 'These changes can’t be undone from here.',
                  r.changes.some(canOpen) ? 'Open a change to check it on the page.' : ''
                ]
                  .filter(Boolean)
                  .join(' ')}
              </p>
            )}
          </div>
        ))
      )}
      {/* The components the turn changed, as they looked before it and after it (#3477). */}
      {pictured && workspaceKey && <TurnPictures entryId={pictured} workspaceKey={workspaceKey} load={api.project.aiTurnCaptures} />}
    </>
  );
  return (
    <div className={`result-card ${r.status}${quiet ? ' settled' : ''}${reverted ? ' reverted' : ''}`}>
      <div className="result-head">
        <span className="result-icon" aria-hidden="true">
          {shown.icon}
        </span>
        <span className="result-heading">
          <span className="result-title">{shown.label}</span>
          {qualifiers.length > 0 && (
            <>
              <span className="sr-only">, </span>
              <Facts className="result-qualifiers">
                {qualifiers.map((q) => (
                  <span key={q.key} className={`result-qualifier ${q.key}`}>
                    {q.key === 'issue' && <TriangleAlert aria-hidden="true" />}
                    {q.text}
                  </span>
                ))}
              </Facts>
            </>
          )}
        </span>
      </div>
      <div className="result-body">
        {/* Undone: what was reverted leads, and what the turn reported at the time is kept one click away, so an old
            success or warning is never read as describing the site now. */}
        {reverted && (
          <>
            {ownChanges.length > 0 && (
              <div className="result-section">
                <span className="result-label">Reverted</span>
                <ul aria-label="Changes that were reverted">
                  {ownChanges.map((c, i) => (
                    <li key={i} className="faint">
                      {changeText(c).label}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {/* Whether it can still be continued is about the site now, so it is not tucked away with the old report. */}
            {note && (
              <p id={reviewId} className="result-standing">
                {note}
              </p>
            )}
            <button
              ref={reportToggle}
              className="checks-toggle report-toggle"
              aria-expanded={showReport}
              aria-controls={reportId}
              onClick={() => setShowReport(!showReport)}
            >
              Before the undo
              <ChevronDown aria-hidden="true" />
            </button>
          </>
        )}
        {/* Undone, the report is folded away under its toggle, which controls it; otherwise it is the card's body. */}
        {reverted ? (
          <div id={reportId} className="result-report" hidden={!showReport}>
            {showReport && report}
          </div>
        ) : (
          report
        )}
        {files.length > 0 && <GeneratedFiles files={files} />}
        {children && <div className="result-answers">{children}</div>}
        {/* The same last row as an answer's: its steps to the left, Copy to the right. What it did opens under it. */}
        {(steps.length > 0 || checkCount > 0 || copyable || inlineRetry || forkable) && (
          <div className="turn-foot">
            {(steps.length > 0 || checkCount > 0) && (
              <button
                ref={stepsToggle}
                className="reply-toggle"
                aria-label={[passed ? `${checksText} passed` : checksText, stepsText].filter(Boolean).join(', ')}
                aria-expanded={open}
                aria-controls={stepsId}
                onClick={() => setOpen(!open)}
              >
                <span className="reply-label">
                  {passed && <Check aria-hidden="true" className="turn-check-mark" />}
                  {checksText}
                  {passed && <span className={exceptions ? undefined : 'turn-check-word'}> passed</span>}
                  {checksText && stepsText ? ', ' : ''}
                  {stepsText}
                </span>
                <ChevronDown className="caret" aria-hidden="true" />
              </button>
            )}
            {r.usage && devMode && <TokenCount usage={r.usage} />}
            {/* Copy and Fork stay together at the row's end, whatever wraps before them. */}
            {(copyable || forkable) && (
              <span className="turn-foot-end">
                {copyable && <CopyText text={resultText} what="summary" className="reply-copy" compact />}
                <ForkFromHere m={m} />
              </span>
            )}
            {/* An older card's way back has a row of its own under the rest, and comes after it in the keyboard's order too. */}
            {inlineRetry && <span className="turn-retry-row">{editRequest}</span>}
          </div>
        )}
        {(steps.length > 0 || checkCount > 0) && (
          <div id={stepsId} className="reply-details" hidden={!open}>
            {open && (
              <>
                {steps.length > 0 && <Steps items={steps} stopped={stopped} failed={r.status === 'failed'} />}
                {/* The row's two counts, apart: the checks are labelled under the steps, not run on from them. A mixed result
                lists every check, what needs attention first and the passes after it. */}
                {checkCount > 0 && steps.length > 0 && (
                  <span className="result-label" aria-hidden="true">
                    {exceptionsBelow ? 'Checks' : 'Checks passed'}
                  </span>
                )}
                {checkCount > 0 && (
                  <ul className="checks" aria-label={exceptionsBelow ? 'Checks' : 'Checks passed'}>
                    {(exceptionsBelow ? issues : []).map((v, i) => (
                      <li key={`i${i}`} className="issue">
                        <TriangleAlert aria-hidden="true" />
                        <span>
                          <span className="sr-only">Issue: </span>
                          {v}
                        </span>
                      </li>
                    ))}
                    {(exceptionsBelow ? unverified : []).map((v, i) => (
                      <li key={`u${i}`} className="unverified">
                        <CircleHelp aria-hidden="true" />
                        <span>
                          <span className="sr-only">Not checked: </span>
                          {v}
                        </span>
                      </li>
                    ))}
                    {passes.map((v, i) => (
                      <li key={`p${i}`}>
                        <Check aria-hidden="true" />
                        <span>
                          {exceptionsBelow && <span className="sr-only">Passed: </span>}
                          {v}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {recipient && <HandledBy recipient={recipient} />}
              </>
            )}
          </div>
        )}
      </div>
      {/* A turn the foot already offers to edit and try again puts its request back from there alone. */}
      {latest && r.needs === 'developer-mode' && (
        <DeveloperModeOffer question={!!r.ask} onRetry={canCompose && !retryable ? () => void putRequestBack(m, true) : undefined} />
      )}
      {/* Retrying puts the request back in the composer, so it is offered only while there is one to write in. */}
      {!inlineRetry && (footUndo || rowsShown || reviewEntry || retryable || repair || onContinue || onRetry || edition || canCompare) && (
        <div className="result-foot">
          {/* What Continue keeps, read before the choice between it and Undo all, which sit together (#6772). */}
          {onContinue && (
            <p id={continueId} className="result-foot-note">
              {continueText(ownChanges.length > 0 && r.canUndo, continueReach)}
            </p>
          )}
          {onContinue && (
            // Continue sends a new message at once: what goes with it, when that is news to the model, is read with it.
            <button
              className="btn btn-sm btn-primary"
              onClick={onContinue}
              aria-describedby={[continueId, continueNote].filter(Boolean).join(' ')}
            >
              <Play /> Continue
            </button>
          )}
          {/* The turn's change list puts its Undo all, and Keep all, here: the card's one row of actions. */}
          {rowsShown && <span ref={setActionsSlot} className="result-foot-slot" />}
          {footUndo && (
            <button className="btn btn-sm" onClick={() => onUndo(m.runId!)}>
              <RotateCcw /> Undo all
            </button>
          )}
          {edition && <SaveReviewSheet editionId={edition} />}
          {canCompare && rebuilt && (
            <button
              className="btn btn-sm"
              data-compare-rebuilt
              onClick={() =>
                void (
                  openComparison(rebuilt.from, rebuilt.definitionId, startOf()) ||
                  toast('The design or the theme component it was made from is no longer here to compare.', 'info')
                )
              }
            >
              <Columns2 /> Compare with the original
            </button>
          )}
          {canSwitch && rebuilt && (
            <button className="btn btn-sm" data-switch-rebuilt onClick={switchFrom}>
              <ArrowRightLeft /> {SWITCH_LABEL}
            </button>
          )}
          {repair === 'key' && (
            <button className="btn btn-sm btn-primary" onClick={openAiSettings}>
              <KeyRound /> Update API key
            </button>
          )}
          {billingUrl && (
            <button data-external-link className="btn btn-sm btn-primary" onClick={() => void api.app.openExternal(billingUrl)}>
              <ExternalLink /> Open billing
            </button>
          )}
          {repair === 'settings' && (
            <button className="btn btn-sm btn-primary" onClick={openAiSettings}>
              <Settings2 /> Open AI settings
            </button>
          )}
          {/* The same request again, once the setup is fixed: nothing to retype. It too is sent at once, so it is read
              with the same note as Continue. */}
          {onRetry && (
            <Tooltip label="Resend now" state="Send the original request again and keep your current draft">
              <button className="btn btn-sm" onClick={onRetry} aria-describedby={continueNote}>
                <RefreshCw /> Resend now
              </button>
            </Tooltip>
          )}
          {/* An earlier turn is reviewed in History: what it changed, what came after it, and the safe way to undo it. */}
          {reviewEntry && (
            <button className="btn btn-sm" onClick={() => onReview(reviewEntry)} aria-describedby={note ? reviewId : undefined}>
              <History /> Review in history
            </button>
          )}
          {editRequest}
        </div>
      )}
    </div>
  );
}

/** What Continue does, said before it is pressed (#6772): it keeps what the turn did and carries on from the site now. */
function continueText(kept: boolean, reach?: string): string {
  if (reach) return kept ? `Continue keeps these changes and ${reach}.` : `Continue ${reach}.`;
  return kept ? 'Continue keeps these changes and picks up where it stopped.' : 'Continue picks up where it stopped.';
}

/**
 * What a check found, or could not check, each with the way to see it (#6772): a problem the check measured on a page of
 * the site opens that page at the width it was measured at.
 */
function NeedsLook({ checks }: { checks: ChatCheck[] }) {
  const state = useStore((s) => s.snapshot?.state);
  return (
    <div className="result-section">
      <span className="result-label" aria-hidden="true">
        Needs a look
      </span>
      <ul className="checks attention" aria-label="Needs a look">
        {checks.map((c, i) => {
          const issue = c.status === 'issue';
          const place = checkPlace(state, c);
          const where = place ? `${place.title}${place.view ? ` in ${place.view}` : ''}` : '';
          return (
            <li key={i} className={issue ? 'issue' : 'unverified'}>
              {issue ? <TriangleAlert aria-hidden="true" /> : <CircleHelp aria-hidden="true" />}
              <span className="check-text">
                {/* A check that could not run says nothing about the site, so it is not counted as a problem or a pass. */}
                <span className="sr-only">{issue ? 'Issue: ' : 'Not checked: '}</span>
                {c.text}
              </span>
              {place && (
                <button
                  type="button"
                  className="btn btn-sm check-open"
                  aria-label={`Open ${where}`}
                  onClick={() => {
                    selectPage(place.pageId);
                    if (place.width) setViewport(place.width);
                  }}
                >
                  Open
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
