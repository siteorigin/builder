import { useRef, useState } from 'react';
import { Check, ChevronDown, CircleAlert, CircleHelp, CircleStop, Cpu, FileText, Info, RotateCw, TriangleAlert } from 'lucide-react';
import { type ChatActivity } from '@shared/api';
import { api, getState, setState, toast, useStore } from '../../store';
import { fullModelId, turnByline, type TurnModel } from '@shared/turn-model';
import { Spinner } from '../../components/ui';
import { Tooltip } from '../../components/Tooltip';
import { useFindOpens, useRevealOnOpen } from './layout';

/** What a failed step the turn later made after all says in place of its failure (#6941). */
export const RETRIED = 'The first try was refused, so it was tried again.';

/** Whether a step reads as tried again: a failed change a later step made after all, on a turn that neither failed nor
 *  was stopped (those keep every failure marked as it was). */
export const retried = (a: ChatActivity, failed?: boolean, stopped?: boolean) =>
  a.status === 'error' && !!a.retriedBy && !failed && !stopped;

/** The detail a step shows: the tried-again line in place of a failure a later step made after all. */
export const shownDetail = (a: ChatActivity, failed?: boolean, stopped?: boolean) => (retried(a, failed, stopped) ? RETRIED : a.detail);

/** A turn's steps. A step that went wrong is marked in red only on a turn that failed: on any other it is a finding the
 *  turn worked past, said in the quiet ink its checks use, or, when a later step made the same change, a step tried
 *  again. */
export function Steps({
  items,
  waiting,
  stopped,
  failed,
  recent
}: {
  items: ChatActivity[];
  waiting?: boolean;
  stopped?: boolean;
  failed?: boolean;
  recent?: number;
}) {
  const [all, setAll] = useState(false);
  const earlier = useRef<HTMLButtonElement>(null);
  // The earlier steps open under their toggle, ahead of the ones already shown.
  useRevealOnOpen(all, earlier, (t) => t.closest('ul'));
  // Folding a single step saves nothing, so at least two fold or none do.
  const extra = recent && items.length > recent + 1 ? items.length - recent : 0;
  // Find in the transcript shows the earlier steps while one of them holds what it looks for (#4541).
  const found = useFindOpens(() => items.slice(0, extra).flatMap((a) => [a.label, shownDetail(a, failed, stopped)]));
  const hidden = all || found ? 0 : extra;
  return (
    <ul className={`activity-list${failed ? ' failed' : ''}`} aria-label="Steps">
      {extra > 0 && (
        <li className="activity earlier">
          <button ref={earlier} className="steps-earlier" aria-expanded={!hidden} onClick={() => setAll(!hidden)}>
            {!hidden ? 'Hide earlier steps' : `Show ${extra} earlier ${extra === 1 ? 'step' : 'steps'}`}
            <ChevronDown aria-hidden="true" />
          </button>
        </li>
      )}
      {items.slice(hidden).map((a) => {
        // A step cut short by Stop is not an error, and a pause for your answer is not work in progress.
        const wasStopped = stopped && a.status === 'error' && !a.detail;
        const again = retried(a, failed, stopped);
        const detail = shownDetail(a, failed, stopped);
        const icon = again ? (
          <RotateCw />
        ) : a.status === 'running' ? (
          waiting ? (
            <CircleHelp className="ask" />
          ) : (
            <Spinner decorative />
          )
        ) : a.status === 'done' ? (
          <Check />
        ) : wasStopped ? (
          <CircleStop />
        ) : failed ? (
          <CircleAlert className="bad" />
        ) : (
          <TriangleAlert className="bad" />
        );
        return (
          <li key={a.id} className={`activity ${again ? 'retried' : wasStopped ? 'stopped' : a.status}`}>
            <span className="activity-icon" aria-hidden="true">
              {icon}
            </span>
            <span className="activity-text">
              {a.label}
              {wasStopped && <span className="sr-only"> (stopped)</span>}
              {again && <span className="sr-only"> (tried again)</span>}
              {a.status === 'error' && !wasStopped && !again && <span className="sr-only"> (failed)</span>}
              {detail && <span className="detail">{detail}</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** The model a finished turn went to, as its details say it. */
export function HandledBy({ recipient }: { recipient: TurnModel }) {
  return (
    <p className="turn-handled">
      <Cpu aria-hidden="true" />
      <Tooltip label={fullModelId(recipient)}>
        <span>
          {recipient.unanswered ? 'Sent to ' : 'Handled by '}
          {turnByline(recipient, 'details')}
        </span>
      </Tooltip>
    </p>
  );
}

/**
 * A finished turn that changed nothing, left nothing unfinished and found nothing to act on: an answer, read as one.
 * Its words lead with no card around them; under them, one quiet line says the site is unchanged and opens what the
 * turn did on the way (its steps, any passed checks, the model).
 */
/** Whether a turn's Developer mode offer puts its request back to edit and try again: under the latest turn only, for a
 *  request that needed Developer mode, once it is on. The request it puts back keeps its target in sight meanwhile. */
export const offersDeveloperRetry = (result: { needs?: 'developer-mode' } | undefined, latest: boolean, devMode: boolean) =>
  latest && devMode && result?.needs === 'developer-mode';

/** Settings, opened at the Developer mode switch over the conversation, which stays as it is. */
const openDeveloperMode = () => setState({ modal: { kind: 'settings', tab: 'general', focus: 'developer-mode' } });

/**
 * Where Developer mode is turned on, under a turn (or the user's own waiting question) that said the request needs it
 * while it is off (#1329). Turning it on stays the user's to do in Settings; once it is on, a finished turn says to ask
 * again for what needs code (only that: what the turn kept stays), as an edit when it was a question, and puts the
 * request back in the message box to trim and send while there is one to write in (#2049). A request still waiting
 * started without it, so says no more.
 */
export function DeveloperModeOffer({
  question = false,
  waiting = false,
  onRetry
}: {
  question?: boolean;
  waiting?: boolean;
  onRetry?: () => void;
}) {
  const devMode = useStore((s) => !!s.settings?.developerMode);
  if (devMode && waiting) return null;
  return (
    <div className="scope-note developer-mode-offer" role="note">
      <Info aria-hidden="true" />
      {devMode ? (
        <span>
          Developer mode is on now. Ask again{question ? ', as an edit,' : ''} for what needs code.
          {onRetry && (
            <>
              {' '}
              <button className="link" onClick={onRetry}>
                Edit and try again
              </button>
            </>
          )}
        </span>
      ) : (
        <span>
          Custom code needs Developer mode, which is off. Turn it on in App settings › General, then ask again for what needs code
          {waiting ? ' once this request finishes' : ''}.{' '}
          <button className="link" onClick={openDeveloperMode}>
            Open App settings
          </button>
        </span>
      )}
    </div>
  );
}

/**
 * "Save HTML review sheet…" for the client review edition a turn captured (#1984): the edition saved as one file that
 * opens from disk, as Client review saves it. Closing the chooser says nothing; what came of it is said in a toast.
 */
export function SaveReviewSheet({ editionId }: { editionId: string }) {
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (saving) return;
    const opening = getState().snapshot?.workspaceKey;
    setSaving(true);
    try {
      const r = await api.project.exportReviewSheet(editionId);
      // Another project opened meanwhile: what came of it is not this one's to say.
      if (getState().snapshot?.workspaceKey !== opening) return;
      if (r.ok) toast(r.message, 'success', { label: 'Show file', run: () => void api.projects.reveal(r.path) });
      else if (r.message) toast(r.message, 'error');
    } catch (e) {
      if (getState().snapshot?.workspaceKey === opening) toast(`The review pages were not saved: ${(e as Error).message}`, 'error');
    } finally {
      setSaving(false);
    }
  };
  // Held, not disabled, while the chooser is open: the button keeps focus for when it closes.
  return (
    <button
      className="btn btn-sm btn-primary"
      onClick={() => void save()}
      aria-disabled={saving || undefined}
      aria-busy={saving || undefined}
    >
      <FileText /> Save HTML review sheet…
    </button>
  );
}
