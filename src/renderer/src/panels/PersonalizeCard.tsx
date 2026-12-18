import './PersonalizeCard.css';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Sparkles, X } from 'lucide-react';
import { newId } from '@shared/ids';
import {
  PERSONALIZE_ANSWER_MAX,
  CONTACT_KEYS,
  CONTACT_WORDS,
  PERSONALIZE_CONTACT_MAX,
  PERSONALIZE_SITE_LABEL,
  contactBaseValue,
  contactPlan,
  contactSeen,
  keptContactText,
  noticeContactChanges,
  settleContactBase,
  openingStillStarter,
  personalizeOps,
  personalizeSitePlan,
  personalizeTarget,
  sameTarget,
  siteContactOf,
  siteSummaryText,
  type ContactBase,
  type ContactKey,
  type PersonalizeProgress,
  type PersonalizeRecord,
  type PersonalizeScope,
  type SiteDraft
} from '@shared/personalize';
import { readStartupBrief, startupBriefAnswers } from '@shared/startup-brief';
import type { ProjectState } from '@shared/types';
import { api, commitOps, getState, saveLocal, setState, toast, trackHistory, useStore, type UndoTarget } from '../store';
import { checkEmail, checkTelephone } from '@shared/site-identity';
import { setMode } from '../lib/actions';
import { aiFeaturesOn } from '../lib/ai-features';
import { untouchedSite } from '../lib/chatTarget';
import { isRemoteShell } from '../lib/remote-session';
import { samplesLeft } from '../lib/sample-review';
import { openingLeft, personalizeWritable as writable, siteDraftable as marked, starterWordsLeft } from '../lib/personalize-reopen';
import { activeWorkspace, canvasCovered } from '../lib/workspace';
import { Spinner } from '../components/ui';
import { usePersonalizeModel } from '../lib/personalize-model';

/**
 * Personalize with AI (#4996): on a new starter's home page, while an AI model of the app's own (the offline editor, or
 * one bundled with the app) is ready on this computer, a quiet card at the canvas's foot offers to write the site in the
 * author's own business's words from a few plain questions: the whole site (#5507), every section, page's
 * search settings and shared header and footer still holding only the starter's words, with the contact details given set in Site details; or just the home page's opening
 * (its headline, supporting text and main button, and the short label above them where there is one). The draft comes
 * from that model alone (main's ai.personalize), never from a provider set up in Settings, and is written as one edit,
 * checked against the project as it is then, so one Undo takes it back. Manual editing is never held up: a model that is
 * warming up or has stopped keeps the answers for a retry, and the card can be closed for good.
 *
 * A project made from a recommendation of Welcome's startup chat keeps what the author told it (#5341): with no answers
 * of their own yet, the card opens on the two questions already answered from it, to check and draft in one go.
 */

const LABEL = 'Personalize with AI';
const NOT_READY = 'The AI model on this computer is getting ready. Your answers are kept, and you can keep editing meanwhile.';
const setUp = (verb: 'Start' | 'Download') =>
  `${verb} Studio One in App settings, under Downloads, to draft. Your answers are kept, and you can keep editing meanwhile.`;
const CHANGED = 'The home page changed while the draft was written, so nothing was changed.';
const SAME = 'The draft says what the home page already says, so nothing was changed.';
const SITE_CHANGED = 'The site changed while the draft was written, so nothing was changed. Try again.';
const RENAMED = 'The site was renamed while the draft was written, so nothing was changed. Try again.';
const SITE_SAME = 'Everything the draft wrote has been changed since, so nothing was changed.';
const ALL_YOURS = 'Everything the AI could rewrite on your site has your own words now.';
const OPENING_ONLY = 'Only your home page’s opening still has the starter’s words.';
const OPENING_YOURS = 'Your home page’s opening has your own words now, so it is left as it is.';
const NOTHING_NEW = 'The AI had nothing new to write for your site, so nothing was changed. Try again, or say more about your business.';
const AI_TURNED_OFF = 'AI features were turned off as the draft arrived, so nothing was changed.';
const CANT_WRITE = 'Your site can’t be changed from here right now, so nothing was changed. Try again.';
const AI_EDITING = 'The AI is editing your site. Draft once it has finished: your answers are kept.';
const STILL_SAVING = 'A change of yours was still saving, so nothing was changed. Try again.';
/** How long a draft that has arrived waits for an edit of the author's still on its way, or the project to catch up. */
const SAVE_WAIT_MS = 5000;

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
  | { kind: 'drafting'; requestId: string; scope: PersonalizeScope }
  /** The draft is on its way to the project: nothing can stop it now, and its outcome is waited for. */
  | { kind: 'saving'; scope: PersonalizeScope }
  /** `summary`: what a whole-site draft changed, and what it left. */
  | { kind: 'done'; undo: UndoTarget; undoing?: boolean; summary?: string };

/**
 * What the open brief says under its questions: why nothing was written, else why the model can't draft yet
 * (`notReady`, null while it can).
 */
function briefProblem(phase: Extract<Phase, { kind: 'brief' }>, notReady: string | null): string | undefined {
  if (phase.waiting) return notReady === null ? undefined : (phase.problem ?? notReady);
  return phase.problem ?? notReady ?? undefined;
}

type EditorState = ReturnType<typeof getState>;

/**
 * Waits, for at most `ms`, until `holds` is true of the editor; whether it is. The wait is kept in `waits` while it
 * lasts, so the card can end it (false) when it goes.
 */
function until(holds: (s: EditorState) => boolean, ms: number, waits: Set<() => void>): Promise<boolean> {
  if (holds(getState())) return Promise.resolve(true);
  return new Promise((resolve) => {
    const end = (result: boolean) => {
      clearTimeout(timer);
      off();
      waits.delete(stop);
      resolve(result);
    };
    const stop = () => end(false);
    const off = useStore.subscribe((s) => holds(s) && end(true));
    const timer = setTimeout(() => end(holds(getState())), ms);
    waits.add(stop);
  });
}

/** The home page, in Edit, with nothing over the canvas: where the card shows, and the edit it makes. */
const onHomeOf = (s: EditorState) =>
  s.mode === 'edit' &&
  !!s.snapshot &&
  s.pageId === s.snapshot.state.site.homePageId &&
  !s.definitionMode &&
  !s.templateMode &&
  !canvasCovered(activeWorkspace(s));

/** Why a contact detail given can't be set in Site details, or null when each can. */
function contactProblem(email: string, phone: string): string | null {
  const e = checkEmail(email);
  if (!e.ok) return e.message;
  const p = checkTelephone(phone);
  return p.ok ? null : p.message;
}

/** What the card says while a draft is under way: how far a whole-site draft has got, and what is written where. */
function workingText(phase: Extract<Phase, { kind: 'drafting' | 'saving' }>, progress: PersonalizeProgress | null): string {
  if (phase.kind === 'saving')
    return phase.scope === 'site' ? 'Writing the draft into your site…' : 'Writing the draft into your home page…';
  if (phase.scope !== 'site') return 'Drafting on this computer…';
  return progress && progress.requestId === phase.requestId && progress.total > 1
    ? `Drafting your site on this computer, ${Math.min(progress.done + 1, progress.total)} of ${progress.total}…`
    : 'Drafting your site on this computer…';
}

/** What the card says to a screen reader as its phase changes, from one live region that stays put. */
function phaseSaid(phase: Phase, notReady: string | null, progress: PersonalizeProgress | null): string {
  switch (phase.kind) {
    case 'drafting':
    case 'saving':
      return workingText(phase, progress);
    case 'done':
      return `Drafted on this computer. Nothing was sent online.${phase.summary ? ` ${phase.summary}` : ''}`;
    case 'brief':
      return briefProblem(phase, notReady) ?? '';
    default:
      return '';
  }
}

export function PersonalizeCard() {
  const local = useStore((s) => !isRemoteShell(s));
  const offered = useStore(writable);
  const snapshot = useStore((s) => s.snapshot);
  const opening = snapshot?.workspaceKey;
  const record = useStore((s) => s.personalize);
  const onHome = useStore(onHomeOf);
  const { ready, setup, readyNow } = usePersonalizeModel(local);
  // The offline editor waits for the author to set it up; anything else gets ready on its own.
  const notReady = ready ? null : setup === 'start' ? setUp('Start') : setup === 'download' ? setUp('Download') : NOT_READY;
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
  const [email, setEmail] = useState(record?.email ?? '');
  const [phone, setPhone] = useState(record?.phone ?? '');
  const [address, setAddress] = useState(record?.address ?? '');
  /** What Site details held for each contact detail as the author entered it here (#6974): one changed there since is kept. */
  const [base, setBase] = useState<ContactBase>(record?.contactBase ?? {});
  /** The base as last set, for a draft that arrives, or a save made, after the render that asked for it. */
  const baseNow = useRef(base);
  /** The contact details as last drawn, for the watch on Site details. */
  const givenNow = useRef({ email, phone, address });
  givenNow.current = { email, phone, address };
  /** The contact details folded open: at first while any is kept, then as the author leaves it. */
  const [contactOpen, setContactOpen] = useState(() => !!(record?.email || record?.phone || record?.address));
  /** How far the whole-site draft under way has got. */
  const [progress, setProgress] = useState<PersonalizeProgress | null>(null);
  /** The card has shown in this opening: a model that stops after that leaves it up, saying so. */
  const [seen, setSeen] = useState(false);
  /** The request the card waits on: an answer to any other is dropped. */
  const asked = useRef<string | null>(null);
  /** The card is still the one shown: an outcome that arrives after it has gone changes nothing. */
  const mounted = useRef(true);
  /** The author asked for the brief (Start, or the card's own Undo): its first question takes focus. */
  const focusBrief = useRef(false);
  /** The draft the card last wrote and saw undone: a Redo from History brings it back, whatever the brief did since. */
  const undoneDraft = useRef<{ undo: UndoTarget; summary?: string } | null>(null);
  /** The waits of a draft on its way to the project, ended when the card goes. */
  const waits = useRef(new Set<() => void>());
  const cardRef = useRef<HTMLDivElement>(null);
  const id = useId();
  /** How many times the author has asked for the brief from elsewhere (#6816): each moves focus to it, as Start does. */
  const [reopened, setReopened] = useState(0);
  const asking = useStore((s) => !!opening && s.personalizeAsked === opening);

  // A request still under way when the card goes (the project closes, or another opens) is stopped.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const stop of [...waits.current]) stop();
      const was = asked.current;
      asked.current = null;
      if (was) void api.ai.cancelPersonalize(was).catch(() => undefined);
    };
  }, []);

  // Held back while the AI was editing: said only until it has finished.
  const aiBusy = !!snapshot?.aiBusy;
  useEffect(() => {
    if (!aiBusy) setPhase((p) => (p.kind === 'brief' && p.problem === AI_EDITING ? { kind: 'brief' } : p));
  }, [aiBusy]);

  const draftingId = phase.kind === 'drafting' && phase.scope === 'site' ? phase.requestId : null;
  // Progress is kept by request: another draft's is never shown (workingText), whenever this effect runs.
  useEffect(() => {
    if (!draftingId) return;
    return api.on('ai:personalizeProgress', (p) => {
      if (p.requestId === draftingId && asked.current === draftingId) setProgress(p);
    });
  }, [draftingId]);

  /** The answers as the project keeps them: the contact details only once given, each with its base (#6974). */
  const answers = (b: ContactBase = baseNow.current): PersonalizeRecord => {
    const given = { email, phone, address };
    const kept = Object.fromEntries(CONTACT_KEYS.flatMap((k) => (given[k] && b[k] !== undefined ? [[k, b[k]]] : [])));
    return {
      doing,
      next,
      ...(email ? { email } : {}),
      ...(phone ? { phone } : {}),
      ...(address ? { address } : {}),
      ...(Object.keys(kept).length ? { contactBase: kept } : {}),
      ...seenNow(given)
    };
  };

  /** What Site details holds now for each detail given, as the record keeps it: what the card last saw there. */
  const seenNow = (given: { email?: string; phone?: string; address?: string }): PersonalizeRecord => {
    const s = getState().snapshot;
    const seen = s && s.workspaceKey === opening ? contactSeen(s.state, given) : {};
    return Object.keys(seen).length ? { contactSeen: seen } : {};
  };

  /** A new base, in the card now (the record follows when the answers are next kept). */
  const setBaseNow = (b: ContactBase) => {
    baseNow.current = b;
    setBase(b);
  };

  // A contact detail given here that Site details changes, from there, the assistant or a collaborator, is the author's
  // newer one from then on (#6974), even if it changes back. Every change the editor hears of is looked at, in order, as
  // it lands; the card's own whole-site draft, its Undo and its Redo are known by their History entry. The record the
  // project keeps says so of the answers it keeps, so they are kept after reopening too.
  useEffect(() => {
    /**
     * Details newly marked changed, in the card; and in the record, of the answers it keeps, with what Site details holds
     * for each now (`seen`), so a change made while the card can't see is known when it opens again.
     */
    const mark = (b: ContactBase, seen: ProjectState) => {
      const changed = CONTACT_KEYS.filter((k) => b[k] === null && baseNow.current[k] !== null);
      if (b !== baseNow.current) setBaseNow(b);
      const kept = getState().personalize;
      if (!kept || kept.closed) return;
      const stored = changed.filter((k) => kept[k]);
      const now = contactSeen(seen, kept);
      const same = CONTACT_KEYS.every((k) => now[k] === kept.contactSeen?.[k]);
      if (!stored.length && same) return;
      keep({
        ...kept,
        ...(stored.length ? { contactBase: { ...kept.contactBase, ...Object.fromEntries(stored.map((k) => [k, null])) } } : {}),
        ...(Object.keys(now).length ? { contactSeen: now } : {})
      });
    };
    // What changed before the card started watching, then every change as it lands.
    const first = getState().snapshot;
    if (first && first.workspaceKey === opening)
      mark(settleContactBase(first.state, givenNow.current, baseNow.current, getState().personalize?.contactSeen), first.state);
    return useStore.subscribe((s, was) => {
      const before = was.snapshot;
      const after = s.snapshot;
      if (!before || !after || before === after || before.workspaceKey !== opening || after.workspaceKey !== opening) return;
      mark(noticeContactChanges(before, after, givenNow.current, baseNow.current), after.state);
    });
  }, []);

  // Look for something to draft only when the card can show. Once taken up it stays until it is done with.
  const engaged = phase.kind !== 'offer';
  const state = offered && onHome && !record?.closed && (engaged || ready || seen) ? snapshot?.state : undefined;
  const target = state ? personalizeTarget(state) : undefined;
  // A starter whose parts are marked can have the whole site drafted (#5507), whatever its home page opens with.
  const siteDraftable = !!state && marked(state);
  // Answers kept from an earlier opening, never drafted with: the brief is offered again, to finish.
  const resumable = !!record && !record.drafted && !!(record.doing?.trim() || record.next?.trim());
  // Only a new offer needs the whole site's fingerprint. Share the composer's check of this same project state.
  const shown = (!!target || siteDraftable) && (engaged || resumable || (!!state?.manifest.starterKit && untouchedSite(state)));
  useEffect(() => {
    if (shown && !seen) setSeen(true);
  }, [shown, seen]);
  // The brief asked for from the command menu (#6816): opened as Start opens it, even on a site already edited or after
  // a Close, which it takes back. A draft under way is left to finish. Nothing is drafted until the author says so.
  useEffect(() => {
    if (!asking) return;
    setState({ personalizeAsked: null });
    if (!writable(getState())) return;
    if (getState().personalize?.closed) {
      // Closed, the answers went with it: the brief opens empty, as it would in a later opening.
      keep({});
      setDoing('');
      setNext('');
      setEmail('');
      setPhone('');
      setAddress('');
      setBaseNow({});
      setContactOpen(false);
    }
    // A draft under way stays: its outcome is still to come. One closed while it drafted was stopped, so it is not.
    if ((phase.kind === 'drafting' && asked.current === phase.requestId) || phase.kind === 'saving') return;
    focusBrief.current = true;
    setPhase({ kind: 'brief' });
    setReopened((n) => n + 1);
  }, [asking]);
  // Undone, from the card or from History: the draft is gone, and the brief is offered again with its answers. Only an
  // entry History shows unapplied counts: one it no longer lists (dropped as History grew) still has its words on the
  // page. Redone: the draft is back.
  const retrying = phase.kind === 'brief' || phase.kind === 'drafting';
  const watched = phase.kind === 'done' ? phase.undo : retrying ? (undoneDraft.current?.undo ?? null) : null;
  const caughtUp = !!watched && snapshot?.workspaceKey === watched.workspaceKey && snapshot.revision >= watched.revision;
  const entry = caughtUp ? snapshot!.history.entries.find((e) => e.id === watched!.entryId) : undefined;
  const undone = phase.kind === 'done' && entry?.applied === false;
  const redone = retrying && entry?.applied === true;
  // History no longer lists it: the draft stays, and only History's own controls are left to change it.
  const undoGone = phase.kind === 'done' && caughtUp && !entry;
  // What Project health still lists of the starter's samples once the draft is in (#6982): the way to them from the
  // result, whether or not Get started shows its own.
  const samples = useStore((s) => (phase.kind === 'done' ? samplesLeft(s.snapshot, s.keptSamples) : 0));
  const reviewable = caughtUp && samples > 0;
  useEffect(() => {
    if (!undone || phase.kind !== 'done') return;
    undoneDraft.current = { undo: phase.undo, ...(phase.summary ? { summary: phase.summary } : {}) };
    setPhase({ kind: 'brief' });
    if (!getState().personalize?.closed) keep(answers());
  }, [undone]);
  useEffect(() => {
    const back = undoneDraft.current;
    if (!redone || !back) return;
    // A draft under way would now write over the one brought back: it is stopped.
    const was = asked.current;
    asked.current = null;
    if (was) void api.ai.cancelPersonalize(was).catch(() => undefined);
    undoneDraft.current = null;
    setPhase({ kind: 'done', undo: back.undo, ...(back.summary ? { summary: back.summary } : {}) });
    if (!getState().personalize?.closed) keep({ ...answers(), drafted: true });
  }, [redone]);
  // Focus moves only for the author's own action, or when the control it was on has gone (with the phase it was in, or
  // as the last sample left to review did), and only while it is still in the card or nowhere: never away from what they are editing elsewhere.
  const focusWasHere = !!cardRef.current?.contains(document.activeElement);
  useLayoutEffect(() => {
    const explicit = focusBrief.current && phase.kind === 'brief';
    // Kept until the brief is there: an Undo asked for is still on its way while what else moves focus here changes.
    if (phase.kind === 'brief') focusBrief.current = false;
    const free = document.activeElement === document.body || document.activeElement === null;
    const inCard = !!cardRef.current?.contains(document.activeElement);
    // Read now as well as at render: a control elsewhere that took focus in between keeps it.
    if (!(explicit && (free || inCard)) && !(focusWasHere && free)) return;
    cardRef.current?.querySelector<HTMLElement>('[data-first]')?.focus({ preventScroll: true });
  }, [phase.kind, reopened, reviewable]);

  if (!shown || !state || !opening) return null;

  const close = () => {
    const was = asked.current;
    asked.current = null;
    if (was) void api.ai.cancelPersonalize(was).catch(() => undefined);
    closeForGood();
  };

  const draft = async (scope: PersonalizeScope) => {
    const snap = getState().snapshot;
    if (!snap || snap.workspaceKey !== opening || !doing.trim() || !next.trim()) return;
    keep(answers());
    // The contact details go to Site details: one it wouldn't take is said now, before the model is asked.
    // Only those it would set: one kept as Site details has it is never sent there, so never stands in the way.
    const kept = scope === 'site' ? contactPlan(snap.state, { email, phone, address }, baseNow.current).kept : [];
    const invalid = scope === 'site' ? contactProblem(kept.includes('email') ? '' : email, kept.includes('phone') ? '' : phone) : null;
    if (invalid) return setPhase({ kind: 'brief', problem: invalid });
    if (!ready) return setPhase({ kind: 'brief', waiting: true });
    // The project takes no other edit until the AI is done with it: a draft written meanwhile could not be put in.
    if (snap.aiBusy) return setPhase({ kind: 'brief', problem: AI_EDITING });
    // Opened again on an edited site (#6816): only what is still the starter's is drafted.
    if (scope === 'site' && !starterWordsLeft(snap.state)) return setPhase({ kind: 'brief', problem: ALL_YOURS });
    const before = scope === 'hero' ? personalizeTarget(snap.state) : undefined;
    if (scope === 'hero' && !before) return;
    if (before && !openingStillStarter(snap.state, before)) return setPhase({ kind: 'brief', problem: OPENING_YOURS });
    const requestId = newId('personalize');
    const offBefore = getState().aiTurnedOff;
    asked.current = requestId;
    setPhase({ kind: 'drafting', requestId, scope });
    const r = await api.ai
      .personalize({ requestId, opening, revision: snap.revision, doing, next, ...(scope === 'site' ? { scope } : {}) })
      .catch((e: unknown) => ({ ok: false as const, reason: 'failed' as const, message: e instanceof Error ? e.message : String(e) }));
    if (asked.current !== requestId || !mounted.current) return;
    asked.current = null;
    if (!r.ok) {
      // Unavailable while the model says it is ready (it failed to open): said until the next try, not hidden.
      setPhase({
        kind: 'brief',
        problem: r.reason === 'cancelled' ? undefined : r.message,
        waiting: r.reason === 'unavailable' && !readyNow()
      });
      return;
    }
    if ('site' in r) return writeSite(r.site, offBefore);
    // Written only into the project as the draft found it: the same opening and revision, the opening section saying
    // what it said, and no edit of the author's still on its way.
    const now = getState();
    if (
      now.snapshot?.workspaceKey !== opening ||
      now.snapshot.revision !== r.revision ||
      now.pendingSave > 0 ||
      !sameTarget(r.target, personalizeTarget(now.snapshot.state)) ||
      !before ||
      !sameTarget(before, r.target)
    )
      return setPhase({ kind: 'brief', problem: CHANGED });
    setPhase({ kind: 'saving', scope });
    const done = await commitOps(personalizeOps(r.target, r.draft), LABEL, undefined, r.revision, { replanStale: true });
    if (!mounted.current || getState().snapshot?.workspaceKey !== opening) return;
    // Refused: the store has said why (the AI at work on the project, a save that failed).
    if (!done) return setPhase({ kind: 'brief', problem: 'The draft could not be written.' });
    if (!done.ok) return setPhase({ kind: 'brief', problem: CHANGED });
    if (!done.entryId) return setPhase({ kind: 'brief', problem: SAME });
    finished({ entryId: done.entryId, workspaceKey: done.workspaceKey, revision: done.revision });
  };

  /** Drafted: not offered again on reopening, while the answers stay for the brief its Undo brings back. */
  const finished = (undo: UndoTarget, summary?: string) => {
    if (!getState().personalize?.closed) keep({ ...answers(), drafted: true });
    undoneDraft.current = null;
    setPhase({ kind: 'done', undo, ...(summary ? { summary } : {}) });
  };

  /**
   * A whole-site draft, written into the project as it is now (#5507): each part only while it is still as the kit made
   * it, so whatever the author changed while it was drafted stays theirs. The author may have been editing all along:
   * an edit still on its way is waited for, and a write that finds the project moved on is planned once more against it,
   * once the editor has caught up with the change.
   */
  const writeSite = async (site: SiteDraft, offBefore: number) => {
    setPhase({ kind: 'saving', scope: 'site' });
    // AI features turned off since the draft was asked for call it off, turned back on again or not: main stops AI
    // work as the change is sent (aiTurnedOff), before the editor's settings say so, and its reply may already be on
    // its way. A settings change under way is waited for.
    const aiOff = () => getState().aiTurnedOff !== offBefore;
    let want = 0;
    for (let attempt = 0; attempt < 2; attempt++) {
      const caught = await until(
        (s) => s.snapshot?.workspaceKey !== opening || (s.snapshot.revision >= want && s.pendingSave === 0 && s.settingsSaving === 0),
        SAVE_WAIT_MS,
        waits.current
      );
      if (!mounted.current) return;
      const state = getState();
      const now = state.snapshot;
      if (now?.workspaceKey !== opening) return;
      // AI features turned off meanwhile, or the project can't be changed by the card now: nothing is written.
      if (aiOff() || !aiFeaturesOn(state)) return setPhase({ kind: 'brief', problem: AI_TURNED_OFF });
      if (!writable(state)) return setPhase({ kind: 'brief', problem: CANT_WRITE });
      if (!caught) return setPhase({ kind: 'brief', problem: STILL_SAVING });
      const plan = personalizeSitePlan(now.state, site, { email, phone, address }, baseNow.current);
      if (!plan) return setPhase({ kind: 'brief', problem: RENAMED });
      if (!plan.operations.length) {
        const why = site.sections.length || site.seo.length ? SITE_SAME : NOTHING_NEW;
        return setPhase({ kind: 'brief', problem: plan.summary.kept.length ? `${why} ${keptContactText(plan.summary.kept)}` : why });
      }
      const done = await commitOps(plan.operations, PERSONALIZE_SITE_LABEL, undefined, now.revision, { replanStale: true });
      if (!mounted.current || getState().snapshot?.workspaceKey !== opening) return;
      if (!done) return setPhase({ kind: 'brief', problem: 'The draft could not be written.' });
      // The project moved on as it was written: planned once more, once the editor has the project as it is now.
      if (!done.ok) {
        want = Math.max(now.revision + 1, done.revision);
        continue;
      }
      if (!done.entryId)
        return setPhase({
          kind: 'brief',
          problem: plan.summary.kept.length ? `${SITE_SAME} ${keptContactText(plan.summary.kept)}` : SITE_SAME
        });
      const summary = siteSummaryText(plan.summary);
      finished({ entryId: done.entryId, workspaceKey: done.workspaceKey, revision: done.revision }, summary);
      // Written while the author was elsewhere in the site: said where they are, with History to take it back.
      if (!onHomeOf(getState())) toast(`Personalized with AI. ${summary} Undo it from History.`);
      return;
    }
    setPhase({ kind: 'brief', problem: SITE_CHANGED });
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
      {phaseSaid(shownPhase, notReady, progress)}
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
          <span className="canvas-notice-more">
            {siteDraftable ? `Write your site’s words for ${state.site.name}.` : `Write your home page’s opening for ${state.site.name}.`}
          </span>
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
          <strong id={titleId}>Drafted on this computer</strong>{' '}
          <span className="canvas-notice-more">Nothing was sent online.{phase.summary ? ` ${phase.summary}` : ''}</span>
        </span>
        <span className="canvas-notice-actions">
          {!undoGone && (
            <button type="button" className="btn btn-sm btn-ghost" aria-disabled={phase.undoing || undefined} onClick={undo}>
              Undo
            </button>
          )}
          {reviewable && (
            <button type="button" className="btn btn-sm" onClick={() => setState({ modal: { kind: 'health', section: 'samples' } })}>
              Review sample content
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
  // Opened again on an edited site (#6816): a site with nothing of the starter's left has nothing to draft, and an opening
  // the author has rewritten is never offered on its own.
  const nothingLeft = siteDraftable && !starterWordsLeft(state);
  const openingOffered = openingLeft(state);
  // The whole site, unless only the home page's opening is left of the starter's words: then the brief is the opening's.
  const wholeSite = siteDraftable && !(nothingLeft && openingOffered);
  const problem =
    shownPhase.kind === 'brief'
      ? (briefProblem(shownPhase, notReady) ?? (nothingLeft ? (wholeSite ? ALL_YOURS : OPENING_ONLY) : undefined))
      : undefined;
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
    if (prefill && doing === prefill.doing && next === prefill.next && !email && !phone && !address) {
      if (kept?.doing !== undefined || kept?.next !== undefined) keep({});
      return;
    }
    keep(answers());
  };
  const unanswered = !doing.trim() || !next.trim();
  const working = phase.kind === 'drafting' || phase.kind === 'saving' ? workingText(phase, progress) : '';
  // The whole site, when its starter's parts are known; the home page's opening, when it has one a draft can write.
  const primary: PersonalizeScope = wholeSite ? 'site' : 'hero';
  // Each contact detail Site details holds a newer one of, or has had cleared, since it was given here (#6974): kept,
  // unless the author chooses this one.
  const newer = wholeSite ? contactPlan(state, { email, phone, address }, base).kept : [];
  const contactField = (
    k: ContactKey,
    label: string,
    value: string,
    set: (v: string) => void,
    type: 'email' | 'tel' | 'text',
    auto: string
  ) => {
    const noteId = `${id}-${k}-newer`;
    const inputId = `${id}-${k}`;
    const now = newer.includes(k) ? siteContactOf(state, k) : null;
    const what = CONTACT_WORDS[k];
    // Entered now, against what Site details holds now: set from here, unless that changes before the draft is written.
    const take = (v: string) => {
      const snap = getState().snapshot;
      setBaseNow({ ...baseNow.current, [k]: snap ? contactBaseValue(siteContactOf(snap.state, k)) : undefined });
      edit(set)(v);
    };
    const useThis = () => {
      const snap = getState().snapshot;
      if (!snap || busy) return;
      const b = { ...baseNow.current, [k]: contactBaseValue(siteContactOf(snap.state, k)) };
      setBaseNow(b);
      const kept = getState().personalize;
      if (!kept?.closed) keep({ ...answers(b), ...(kept?.drafted ? { drafted: true } : {}) });
      // The button goes with the note: the detail it chose keeps the focus.
      document.getElementById(inputId)?.focus();
    };
    return (
      <>
        <label className="personalize-question">
          <span>{label}</span>
          <input
            id={inputId}
            className="input"
            type={type}
            autoComplete={auto}
            maxLength={PERSONALIZE_CONTACT_MAX}
            readOnly={busy}
            value={value}
            aria-describedby={now !== null ? noteId : undefined}
            onChange={(e) => take(e.target.value)}
            onBlur={keepTyped}
          />
        </label>
        {now !== null && (
          <div className="personalize-newer">
            <p id={noteId} className="personalize-note">
              {now
                ? `The draft keeps the ${what} Site details has now: ${now}`
                : `The ${what} was cleared in Site details, so the draft leaves it empty.`}
            </p>
            {!busy && (
              <button type="button" className="btn btn-sm btn-ghost" onClick={useThis}>
                Use this {what}
              </button>
            )}
          </div>
        )}
      </>
    );
  };
  return wrap(
    <form
      className="personalize-card"
      aria-labelledby={titleId}
      // Its own checks say what is wrong (contactProblem), never the browser's, which would block an aria-disabled submit.
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void draft(primary);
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
          {wholeSite
            ? `A few questions about ${state.site.name}, and the AI model on this computer rewrites the starter’s sample words across your site. Sections you have changed stay as they are. Nothing is sent online.`
            : `Two questions about ${state.site.name}, and the AI model on this computer writes your home page’s opening. Nothing is sent online.`}
        </p>
        <label className="personalize-question">
          <span>What do you do, for whom, and where?</span>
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
        {/* Set by a whole-site draft alone: an opening drafted on its own never takes them. */}
        {wholeSite && (
          <details className="personalize-contact" open={contactOpen} onToggle={(e) => setContactOpen(e.currentTarget.open)}>
            <summary>Contact details (optional)</summary>
            <p className="personalize-note">Set in Site details for the whole site. The AI never sees them.</p>
            {contactField('email', 'Email', email, setEmail, 'email', 'email')}
            {contactField('phone', 'Phone', phone, setPhone, 'tel', 'tel')}
            {contactField('address', 'Address', address, setAddress, 'text', 'street-address')}
          </details>
        )}
      </div>
      <p className="personalize-problem">
        {busy ? (
          <>
            <Spinner decorative /> {working}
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
          <>
            {primary === 'site' && openingOffered && (
              <button
                key="hero"
                type="button"
                className="btn btn-sm btn-ghost"
                aria-disabled={busy || !ready || unanswered || undefined}
                onClick={() => {
                  if (!busy) void draft('hero');
                }}
              >
                Home page opening only
              </button>
            )}
            <button
              key="draft"
              type="submit"
              className="btn btn-sm btn-primary"
              aria-disabled={busy || !ready || unanswered || (wholeSite && nothingLeft) || undefined}
            >
              {primary === 'site' ? 'Personalize my site' : 'Draft my home page'}
            </button>
          </>
        )}
      </div>
    </form>
  );
}
