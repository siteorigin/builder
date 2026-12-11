import './PersonalizeCard.css';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Sparkles, X } from 'lucide-react';
import { isUntouchedStarterSite } from '@catalogue/starter-mark';
import { newId } from '@shared/ids';
import { PERSONALIZE_ANSWER_MAX, personalizeOps, personalizeTarget, sameTarget, type PersonalizeRecord } from '@shared/personalize';
import { readStartupBrief, startupBriefAnswers } from '@shared/startup-brief';
import { api, commitOps, getState, saveLocal, setState, toast, trackHistory, useStore, type UndoTarget } from '../store';
import { setMode } from '../lib/actions';
import { aiHandoffOffered, isRemoteShell } from '../lib/remote-session';
import { activeWorkspace, canvasCovered } from '../lib/workspace';
import { Spinner } from '../components/ui';
import { useBundledModel } from '../lib/bundled-model';

/**
 * Personalize with AI (#4996): on a new starter's home page, while the AI model bundled with the app is ready on this
 * computer, a quiet card at the canvas's foot offers to write the home page's opening (its headline, supporting text
 * and main button, and the short label above them where there is one) from two plain questions. The draft comes from
 * that model alone (main's ai.personalize), never from a provider set up in Settings, and is written as one edit,
 * checked against the project as it was asked for, so one Undo takes it back. Manual editing is never held up: a
 * model that is warming up or has stopped keeps the answers for a retry, and the card can be closed for good.
 *
 * A project made from a recommendation of Welcome's startup chat keeps what the author told it (#5341): with no answers
 * of their own yet, the card opens on the two questions already answered from it, to check and draft in one go.
 */

const LABEL = 'Personalize with AI';
const NOT_READY = 'The AI model on this computer is getting ready. Your answers are kept, and you can keep editing meanwhile.';
const CHANGED = 'The home page changed while the draft was written, so nothing was changed.';
const SAME = 'The draft says what the home page already says, so nothing was changed.';

/** Change this project's record, in the editor and its workspace file. */
function keep(next: PersonalizeRecord) {
  setState({ personalize: next });
  saveLocal({ personalize: next });
}

/** Closed for good: the answers go with it. */
const closeForGood = () => keep({ closed: true });

type Phase =
  | { kind: 'offer' }
  /**
   * `waiting`: the model wasn't ready (when a draft was asked for, or it stopped while it wrote), which is said only
   * while it still isn't.
   */
  | { kind: 'brief'; problem?: string; waiting?: boolean }
  | { kind: 'drafting'; requestId: string }
  /** The draft is on its way to the project: nothing can stop it now, and its outcome is waited for. */
  | { kind: 'saving' }
  | { kind: 'done'; undo: UndoTarget; undoing?: boolean };

/** What the open brief says under its questions: why nothing was written, else that the model isn't ready yet. */
function briefProblem(phase: Extract<Phase, { kind: 'brief' }>, ready: boolean): string | undefined {
  if (phase.waiting) return ready ? undefined : (phase.problem ?? NOT_READY);
  return phase.problem ?? (ready ? undefined : NOT_READY);
}

/** What the card says to a screen reader as its phase changes, from one live region that stays put. */
function phaseSaid(phase: Phase, ready: boolean): string {
  switch (phase.kind) {
    case 'drafting':
      return 'Drafting on this computer…';
    case 'saving':
      return 'Writing the draft into your home page…';
    case 'done':
      return 'Drafted on this computer. Nothing was sent online.';
    case 'brief':
      return briefProblem(phase, ready) ?? '';
    default:
      return '';
  }
}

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
  const [model, latestModel] = useBundledModel(local);
  const ready = model.state === 'ready';
  const [phase, setPhase] = useState<Phase>({ kind: 'offer' });
  // The answers the startup brief gives, while the author has written none of their own: read as the card is made for
  // this opening, so a brief the first request to the assistant takes meanwhile leaves them as they were.
  const [prefill] = useState(() => {
    if (record?.doing?.trim() || record?.next?.trim()) return null;
    const brief = readStartupBrief(getState().snapshot?.localState?.startupBrief);
    return brief ? startupBriefAnswers(brief) : null;
  });
  const [doing, setDoing] = useState(record?.doing || prefill?.doing || '');
  const [next, setNext] = useState(record?.next || prefill?.next || '');
  /** The card has shown in this opening: a model that stops after that leaves it up, saying so. */
  const [seen, setSeen] = useState(false);
  /** The request the card waits on: an answer to any other is dropped. */
  const asked = useRef<string | null>(null);
  /** The card is still the one shown: an outcome that arrives after it has gone changes nothing. */
  const mounted = useRef(true);
  /** The author asked for the brief (Start, or the card's own Undo): its first question takes focus. */
  const focusBrief = useRef(false);
  /** The draft the card last wrote and saw undone: a Redo from History brings it back, whatever the brief did since. */
  const undoneDraft = useRef<UndoTarget | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const id = useId();

  // A request still under way when the card goes (the project closes, or another opens) is stopped.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const was = asked.current;
      asked.current = null;
      if (was) void api.ai.cancelPersonalize(was).catch(() => undefined);
    };
  }, []);

  const target = state ? personalizeTarget(state) : undefined;
  const fresh = !!state && !!state.manifest.starterKit && isUntouchedStarterSite(state);
  // Answers kept from an earlier opening, never drafted with: the brief is offered again, to finish.
  const resumable = !!record && !record.drafted && !!(record.doing?.trim() || record.next?.trim());
  // Offered on a new starter's home page while the model is ready; once taken up, it stays until it is done with.
  const engaged = phase.kind !== 'offer';
  const eligible = offered && !record?.closed && !!target && (engaged || ((fresh || resumable) && (ready || seen)));
  const shown = eligible && onHome;
  useEffect(() => {
    if (shown && !seen) setSeen(true);
  }, [shown, seen]);
  // Undone, from the card or from History: the draft is gone, and the brief is offered again with its answers. Only an
  // entry History shows unapplied counts: one it no longer lists (dropped as History grew) still has its words on the
  // page. Redone: the draft is back.
  const retrying = phase.kind === 'brief' || phase.kind === 'drafting';
  const watched = phase.kind === 'done' ? phase.undo : retrying ? undoneDraft.current : null;
  const caughtUp = !!watched && snapshot?.workspaceKey === watched.workspaceKey && snapshot.revision >= watched.revision;
  const entry = caughtUp ? snapshot!.history.entries.find((e) => e.id === watched!.entryId) : undefined;
  const undone = phase.kind === 'done' && entry?.applied === false;
  const redone = retrying && entry?.applied === true;
  // History no longer lists it: the draft stays, and only History's own controls are left to change it.
  const undoGone = phase.kind === 'done' && caughtUp && !entry;
  useEffect(() => {
    if (!undone || phase.kind !== 'done') return;
    undoneDraft.current = phase.undo;
    setPhase({ kind: 'brief' });
    if (!getState().personalize?.closed) keep({ doing, next });
  }, [undone]);
  useEffect(() => {
    const back = undoneDraft.current;
    if (!redone || !back) return;
    // A draft under way would now write over the one brought back: it is stopped.
    const was = asked.current;
    asked.current = null;
    if (was) void api.ai.cancelPersonalize(was).catch(() => undefined);
    undoneDraft.current = null;
    setPhase({ kind: 'done', undo: back });
    if (!getState().personalize?.closed) keep({ doing, next, drafted: true });
  }, [redone]);
  // Focus moves only for the author's own action, or when the control it was on has gone with the phase it was in,
  // and only while it is still in the card or nowhere: never away from what they are editing elsewhere.
  const focusWasHere = !!cardRef.current?.contains(document.activeElement);
  useLayoutEffect(() => {
    const explicit = focusBrief.current && phase.kind === 'brief';
    focusBrief.current = false;
    const free = document.activeElement === document.body || document.activeElement === null;
    const inCard = !!cardRef.current?.contains(document.activeElement);
    // Read now as well as at render: a control elsewhere that took focus in between keeps it.
    if (!(explicit && (free || inCard)) && !(focusWasHere && free)) return;
    cardRef.current?.querySelector<HTMLElement>('[data-first]')?.focus({ preventScroll: true });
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
    if (!ready) return setPhase({ kind: 'brief', waiting: true });
    const before = personalizeTarget(snap.state);
    if (!before) return;
    const requestId = newId('personalize');
    asked.current = requestId;
    setPhase({ kind: 'drafting', requestId });
    const r = await api.ai
      .personalize({ requestId, opening, revision: snap.revision, doing, next })
      .catch((e: unknown) => ({ ok: false as const, reason: 'failed' as const, message: e instanceof Error ? e.message : String(e) }));
    if (asked.current !== requestId || !mounted.current) return;
    asked.current = null;
    if (!r.ok) {
      // Unavailable while the model says it is ready (it failed to open): said until the next try, not hidden.
      setPhase({
        kind: 'brief',
        problem: r.reason === 'cancelled' ? undefined : r.message,
        waiting: r.reason === 'unavailable' && latestModel.current.state !== 'ready'
      });
      return;
    }
    // Written only into the project as the draft found it: the same opening and revision, the opening section saying
    // what it said, and no edit of the author's still on its way.
    const now = getState();
    if (
      now.snapshot?.workspaceKey !== opening ||
      now.snapshot.revision !== r.revision ||
      now.pendingSave > 0 ||
      !sameTarget(r.target, personalizeTarget(now.snapshot.state)) ||
      !sameTarget(before, r.target)
    )
      return setPhase({ kind: 'brief', problem: CHANGED });
    setPhase({ kind: 'saving' });
    const done = await commitOps(personalizeOps(r.target, r.draft), LABEL, undefined, r.revision, { replanStale: true });
    if (!mounted.current || getState().snapshot?.workspaceKey !== opening) return;
    // Refused: the store has said why (the AI at work on the project, a save that failed).
    if (!done) return setPhase({ kind: 'brief', problem: 'The draft could not be written.' });
    if (!done.ok) return setPhase({ kind: 'brief', problem: CHANGED });
    if (!done.entryId) return setPhase({ kind: 'brief', problem: SAME });
    // Drafted: not offered again on reopening, while the answers stay for the brief its Undo brings back.
    if (!getState().personalize?.closed) keep({ doing, next, drafted: true });
    undoneDraft.current = null;
    setPhase({ kind: 'done', undo: { entryId: done.entryId, workspaceKey: done.workspaceKey, revision: done.revision } });
  };

  // The card's own Undo: the brief comes back once History has undone the draft (undone), and stays away if it
  // refuses (a later edit in its way, the AI at work), which it says.
  const undo = () => {
    if (phase.kind !== 'done' || phase.undoing) return;
    const { entryId, workspaceKey } = phase.undo;
    setPhase({ ...phase, undoing: true });
    focusBrief.current = true;
    const settle = () => {
      if (!mounted.current) return;
      focusBrief.current = false;
      setPhase((p) => (p.kind === 'done' && p.undo.entryId === entryId ? { ...p, undoing: false } : p));
    };
    void trackHistory(() => api.project.undoEntry(entryId, workspaceKey)).then(
      (res) => {
        if (res?.ok) return;
        toast(res?.error?.message ?? 'The draft could not be undone. Undo it from History.', 'error');
        settle();
      },
      () => {
        toast('The draft could not be undone. Undo it from History.', 'error');
        settle();
      }
    );
  };

  const titleId = `${id}-title`;
  const closeButton = (
    <button type="button" className="icon-btn sm" aria-label={`Close ${LABEL}`} onClick={close}>
      <X aria-hidden="true" />
    </button>
  );
  // The questions answered from the startup brief, shown before Start: said, and told what stops a draft, as the open brief.
  const shownPhase: Phase = phase.kind === 'offer' && prefill ? { kind: 'brief' } : phase;
  const said = (
    <span className="sr-only" role="status" aria-atomic="true">
      {phaseSaid(shownPhase, ready)}
    </span>
  );

  // One element stays for every phase (laid out as its contents), so its live region is there before what it says.
  const wrap = (card: ReactNode) => (
    <div ref={cardRef} className="personalize">
      {said}
      {card}
    </div>
  );

  // Answered from the startup brief already: the questions show at once, with no Start to press first.
  if (phase.kind === 'offer' && !prefill)
    return wrap(
      <div className="canvas-notice personalize-offer" role="group" aria-labelledby={titleId}>
        <span className="canvas-notice-icon">
          <Sparkles aria-hidden="true" />
        </span>
        <span className="canvas-notice-text">
          <strong id={titleId}>{LABEL}</strong>{' '}
          <span className="canvas-notice-more">Write your home page’s opening for {state.site.name}.</span>
        </span>
        <span className="canvas-notice-actions">
          <button
            type="button"
            className="btn btn-sm btn-primary"
            data-first
            onClick={() => {
              focusBrief.current = true;
              setPhase({ kind: 'brief' });
            }}
          >
            Start
          </button>
          {closeButton}
        </span>
      </div>
    );

  if (phase.kind === 'done')
    return wrap(
      <div className="canvas-notice personalize-done" role="group" aria-labelledby={titleId}>
        <span className="canvas-notice-icon">
          <Check aria-hidden="true" />
        </span>
        <span className="canvas-notice-text">
          <strong id={titleId}>Drafted on this computer</strong> <span className="canvas-notice-more">Nothing was sent online.</span>
        </span>
        <span className="canvas-notice-actions">
          {!undoGone && (
            <button type="button" className="btn btn-sm btn-ghost" aria-disabled={phase.undoing || undefined} onClick={undo}>
              Undo
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm btn-primary"
            data-first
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
  const busy = drafting || phase.kind === 'saving';
  const problem = shownPhase.kind === 'brief' ? briefProblem(shownPhase, ready) : undefined;
  // Answers changed from the brief's are the author's: the first change takes the card up, so it stays while they write
  // (whatever happens to the site meanwhile), and a blur keeps them. Answers left as the brief gave them are not kept,
  // so a later opening offers nothing on their account alone.
  const edit = (set: (v: string) => void) => (v: string) => {
    set(v);
    if (phase.kind === 'offer') setPhase({ kind: 'brief' });
  };
  const keepTyped = () => {
    const kept = getState().personalize;
    if (kept?.closed) return;
    // Back to the brief's own words: answers kept from an earlier change go, so they offer nothing later either.
    if (prefill && doing === prefill.doing && next === prefill.next) {
      if (kept?.doing !== undefined || kept?.next !== undefined) keep({});
      return;
    }
    keep({ doing, next });
  };
  return wrap(
    <form
      className="personalize-card"
      aria-labelledby={titleId}
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void draft();
      }}
    >
      <div className="personalize-head">
        <Sparkles aria-hidden="true" />
        <h2 id={titleId}>{LABEL}</h2>
        {/* Not while the draft is on its way to the project: its outcome, and its Undo, are still to be shown. */}
        {phase.kind !== 'saving' && closeButton}
      </div>
      <div className="personalize-body">
        <p className="personalize-lead">
          Two questions about {state.site.name}, and the AI model on this computer writes your home page’s opening. Nothing is sent online.
        </p>
        <label className="personalize-question">
          <span>What do you do, and for whom?</span>
          <textarea
            className="textarea"
            data-first
            rows={2}
            maxLength={PERSONALIZE_ANSWER_MAX}
            readOnly={busy}
            value={doing}
            onChange={(e) => edit(setDoing)(e.target.value)}
            onBlur={keepTyped}
          />
        </label>
        <label className="personalize-question">
          <span>What should visitors do next?</span>
          <textarea
            className="textarea"
            rows={2}
            maxLength={PERSONALIZE_ANSWER_MAX}
            readOnly={busy}
            value={next}
            onChange={(e) => edit(setNext)(e.target.value)}
            onBlur={keepTyped}
          />
        </label>
      </div>
      <p className="personalize-problem">
        {busy ? (
          <>
            <Spinner decorative /> {drafting ? 'Drafting on this computer…' : 'Writing the draft into your home page…'}
          </>
        ) : (
          (problem ?? '')
        )}
      </p>
      <div className="personalize-actions">
        {drafting ? (
          // Keyed apart, so the click that cancels is never taken by the submit button drawn in its place.
          <button
            key="cancel"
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
          <button
            key="draft"
            type="submit"
            className="btn btn-sm btn-primary"
            aria-disabled={busy || !ready || !doing.trim() || !next.trim() || undefined}
          >
            Draft my home page
          </button>
        )}
      </div>
    </form>
  );
}
