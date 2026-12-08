import './PersonalizeCard.css';
import { useEffect, useId, useRef, useState } from 'react';
import { Check, Sparkles, X } from 'lucide-react';
import { isUntouchedStarterSite } from '@catalogue/starter-mark';
import { newId } from '@shared/ids';
import {
  PERSONALIZE_ANSWER_MAX,
  personalizeOps,
  personalizeTarget,
  sameTarget,
  type BundledModelStatus,
  type PersonalizeRecord
} from '@shared/personalize';
import { api, commitOps, getState, saveLocal, setState, undoAction, undoAvailable, useStore, type UndoTarget } from '../store';
import { setMode } from '../lib/actions';
import { aiHandoffOffered, isRemoteShell } from '../lib/remote-session';
import { activeWorkspace, canvasCovered } from '../lib/workspace';
import { Spinner } from '../components/ui';

/**
 * Personalize with AI (#4996): on a new starter's home page, while the AI model bundled with the app is ready on this
 * computer, a quiet card at the canvas's foot offers to write the home page's opening (its headline, supporting text
 * and main button, and the short label above them where there is one) from two plain questions. The draft comes from
 * that model alone (main's ai.personalize), never from a provider set up in Settings, and is written as one edit,
 * checked against the project as it was asked for, so one Undo takes it back. Manual editing is never held up: a
 * model that is warming up or has stopped keeps the answers for a retry, and the card can be closed for good.
 */

const LABEL = 'Personalize with AI';
const NOT_READY = 'The AI model on this computer is getting ready. Your answers are kept, and you can keep editing meanwhile.';

/** The bundled model's status, followed for as long as the editor shows this computer's own project. */
function useBundledModel(local: boolean): BundledModelStatus {
  const [status, setStatus] = useState<BundledModelStatus>({ state: 'unavailable' });
  useEffect(() => {
    if (!local) return;
    let live = true;
    // Heard first, then asked: an answer to the question that comes after a change already heard is older, and dropped.
    let heard = false;
    const off = api.on('ai:bundledModel', (s) => {
      heard = true;
      if (live) setStatus(s);
    });
    void api.ai.bundledModel().then(
      (s) => {
        if (live && !heard) setStatus(s);
      },
      () => undefined
    );
    return () => {
      live = false;
      off();
    };
  }, [local]);
  return status;
}

/** Change this project's record, in the editor and its workspace file. */
function keep(next: PersonalizeRecord) {
  setState({ personalize: next });
  saveLocal({ personalize: next });
}

/** Closed for good: the answers go with it. */
const closeForGood = () => keep({ closed: true });

type Phase =
  | { kind: 'offer' }
  | { kind: 'brief'; problem?: string }
  | { kind: 'drafting'; requestId: string }
  | { kind: 'done'; undo: UndoTarget };

export function PersonalizeCard() {
  const local = useStore((s) => !isRemoteShell(s));
  const offered = useStore((s) => aiHandoffOffered(s) && !isRemoteShell(s) && !s.snapshot?.readOnly);
  const state = useStore((s) => s.snapshot?.state);
  const snapshot = useStore((s) => s.snapshot);
  const opening = snapshot?.workspaceKey;
  const record = useStore((s) => s.personalize);
  // The home page, in Edit, with nothing over the canvas: where the edit it makes shows.
  const onHome = useStore(
    (s) =>
      s.mode === 'edit' &&
      !!s.snapshot &&
      s.pageId === s.snapshot.state.site.homePageId &&
      !s.definitionMode &&
      !s.templateMode &&
      !canvasCovered(activeWorkspace(s))
  );
  const model = useBundledModel(local);
  const ready = model.state === 'ready';
  const [phase, setPhase] = useState<Phase>({ kind: 'offer' });
  const [doing, setDoing] = useState(record?.doing ?? '');
  const [next, setNext] = useState(record?.next ?? '');
  /** The card has shown in this opening: a model that stops after that leaves it up, saying so. */
  const [seen, setSeen] = useState(false);
  /** The request the card waits on: an answer to any other is dropped. */
  const asked = useRef<string | null>(null);
  const firstRef = useRef<HTMLTextAreaElement>(null);
  const id = useId();

  // A request still under way when the card goes (the project closes, or another opens) is stopped.
  useEffect(
    () => () => {
      const was = asked.current;
      asked.current = null;
      if (was) void api.ai.cancelPersonalize(was).catch(() => undefined);
    },
    []
  );

  const target = state ? personalizeTarget(state) : undefined;
  const fresh = !!state && !!state.manifest.starterKit && isUntouchedStarterSite(state);
  // Offered on a new starter's home page while the model is ready; once taken up, it stays until it is done with.
  const engaged = phase.kind !== 'offer';
  const eligible = offered && !record?.closed && !!target && (engaged || (fresh && (ready || seen)));
  const shown = eligible && onHome;
  useEffect(() => {
    if (shown && !seen) setSeen(true);
  }, [shown, seen]);
  // Undone from History or anywhere else: the draft is gone, and the brief is offered again with its answers.
  const undoGone = phase.kind === 'done' && !undoAvailable(phase.undo, snapshot ?? null);
  useEffect(() => {
    if (undoGone) setPhase({ kind: 'brief' });
  }, [undoGone]);
  useEffect(() => {
    if (phase.kind === 'brief') firstRef.current?.focus({ preventScroll: true });
  }, [phase.kind]);

  if (!shown || !state || !opening || !target) return null;

  const close = () => {
    const was = asked.current;
    asked.current = null;
    if (was) void api.ai.cancelPersonalize(was).catch(() => undefined);
    closeForGood();
  };

  const draft = async () => {
    const snap = getState().snapshot;
    if (!snap || snap.workspaceKey !== opening || !doing.trim() || !next.trim()) return;
    keep({ doing, next });
    if (!ready) return setPhase({ kind: 'brief', problem: NOT_READY });
    const before = personalizeTarget(snap.state);
    if (!before) return;
    const requestId = newId('personalize');
    asked.current = requestId;
    setPhase({ kind: 'drafting', requestId });
    const r = await api.ai
      .personalize({ requestId, opening, revision: snap.revision, doing, next })
      .catch((e: unknown) => ({ ok: false as const, reason: 'failed' as const, message: e instanceof Error ? e.message : String(e) }));
    if (asked.current !== requestId) return;
    asked.current = null;
    if (!r.ok) {
      setPhase({ kind: 'brief', problem: r.reason === 'cancelled' ? undefined : r.message });
      return;
    }
    // Written only into the project as the draft found it: the same opening and revision, the opening section saying
    // what it said, and no edit of the author's still on its way.
    const now = getState();
    const changed = 'The home page changed while the draft was written, so nothing was changed. Try again.';
    if (
      now.snapshot?.workspaceKey !== opening ||
      now.snapshot.revision !== r.revision ||
      now.pendingSave > 0 ||
      !sameTarget(r.target, personalizeTarget(now.snapshot.state)) ||
      !sameTarget(before, r.target)
    )
      return setPhase({ kind: 'brief', problem: changed });
    const ops = personalizeOps(r.target, r.draft);
    const done = await commitOps(ops, LABEL, undefined, r.revision, { replanStale: true });
    if (!done) return setPhase({ kind: 'brief', problem: 'The draft could not be written. Try again.' });
    if (!done.ok || !done.entryId) return setPhase({ kind: 'brief', problem: done.ok ? undefined : changed });
    setPhase({ kind: 'done', undo: { entryId: done.entryId, workspaceKey: done.workspaceKey, revision: done.revision } });
  };

  const undo = () => {
    if (phase.kind !== 'done') return;
    undoAction(phase.undo)?.run();
    setPhase({ kind: 'brief' });
  };

  const titleId = `${id}-title`;
  const closeButton = (
    <button type="button" className="icon-btn sm" aria-label={phase.kind === 'done' ? 'Close' : `Close ${LABEL}`} onClick={close}>
      <X aria-hidden="true" />
    </button>
  );

  if (phase.kind === 'offer')
    return (
      <div className="canvas-notice personalize-offer" role="group" aria-labelledby={titleId}>
        <span className="canvas-notice-icon">
          <Sparkles aria-hidden="true" />
        </span>
        <span className="canvas-notice-text">
          <strong id={titleId}>{LABEL}</strong> <span className="canvas-notice-more">Write your home page’s opening for {state.site.name}.</span>
        </span>
        <span className="canvas-notice-actions">
          <button type="button" className="btn btn-sm btn-primary" onClick={() => setPhase({ kind: 'brief' })}>
            Start
          </button>
          {closeButton}
        </span>
      </div>
    );

  if (phase.kind === 'done')
    return (
      <div className="canvas-notice personalize-done" role="group" aria-labelledby={titleId}>
        <span className="canvas-notice-icon">
          <Check aria-hidden="true" />
        </span>
        <span className="canvas-notice-text" role="status">
          <strong id={titleId}>Drafted on this computer</strong>{' '}
          <span className="canvas-notice-more">Nothing was sent online.</span>
        </span>
        <span className="canvas-notice-actions">
          <button type="button" className="btn btn-sm btn-ghost" onClick={undo}>
            Undo
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => {
              closeForGood();
              setMode('preview');
            }}
          >
            Preview your site
          </button>
          {closeButton}
        </span>
      </div>
    );

  const drafting = phase.kind === 'drafting';
  const problem = phase.kind === 'brief' ? (phase.problem ?? (ready ? undefined : NOT_READY)) : undefined;
  return (
    <form
      className="personalize-card"
      aria-labelledby={titleId}
      aria-busy={drafting || undefined}
      onSubmit={(e) => {
        e.preventDefault();
        void draft();
      }}
    >
      <div className="personalize-head">
        <Sparkles aria-hidden="true" />
        <h2 id={titleId}>{LABEL}</h2>
        {closeButton}
      </div>
      <p className="personalize-lead">
        Two questions about {state.site.name}, and the AI model on this computer writes your home page’s opening. Nothing is sent online.
      </p>
      <label className="personalize-question">
        <span>What do you do, and for whom?</span>
        <textarea
          ref={firstRef}
          className="textarea"
          rows={2}
          maxLength={PERSONALIZE_ANSWER_MAX}
          readOnly={drafting}
          value={doing}
          onChange={(e) => setDoing(e.target.value)}
          onBlur={() => keep({ doing, next })}
        />
      </label>
      <label className="personalize-question">
        <span>What should visitors do next?</span>
        <textarea
          className="textarea"
          rows={2}
          maxLength={PERSONALIZE_ANSWER_MAX}
          readOnly={drafting}
          value={next}
          onChange={(e) => setNext(e.target.value)}
          onBlur={() => keep({ doing, next })}
        />
      </label>
      <p className="personalize-problem" role="status">
        {drafting ? (
          <>
            <Spinner decorative /> Drafting on this computer…
          </>
        ) : (
          (problem ?? '')
        )}
      </p>
      <div className="personalize-actions">
        {drafting ? (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              const was = asked.current;
              asked.current = null;
              if (was) void api.ai.cancelPersonalize(was).catch(() => undefined);
              setPhase({ kind: 'brief' });
            }}
          >
            Cancel
          </button>
        ) : (
          <button type="submit" className="btn btn-sm btn-primary" aria-disabled={!ready || !doing.trim() || !next.trim() || undefined}>
            Draft my home page
          </button>
        )}
      </div>
    </form>
  );
}
